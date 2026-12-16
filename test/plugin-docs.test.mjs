import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {cp,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Catalog} from '../app/catalog.mjs';
import {Automation} from '../app/automation.mjs';
import {AutomationBridge} from '../app/automation-bridge.mjs';
import {readPluginDocs} from '../app/plugin-docs.mjs';

const repo=resolve(import.meta.dirname,'..'),plugin='local.json-normalizer';
const run=promisify(execFile);
async function setup(t){
  const tmp=await mkdtemp(join(tmpdir(),'cap-plugin-doc-test-'));
  const root=join(tmp,'workbench');
  const catalog=await new Catalog(root).open();
  const automation=new Automation(catalog,{});
  const bridge=new AutomationBridge(root,p=>automation.dispatch(p));
  t.after(async()=>{await bridge.stop();catalog.db.close();await rm(tmp,{recursive:true,force:true});});
  const install=async (version,content)=>{
    const folder=join(tmp,'candidate');
    await rm(folder,{recursive:true,force:true});
    await cp(join(repo,'examples','json-normalizer'),folder,{recursive:true});
    const manifest=join(folder,'plugin.json'),m=JSON.parse(await readFile(manifest,'utf8'));
    await writeFile(manifest,JSON.stringify({...m,version}));
    const doc=join(folder,'README.md');
    if(content===null)await rm(doc,{force:true});
    else await writeFile(doc,content);
    await catalog.import(folder);
    return catalog.entry(plugin,version);
  };
  const cli=(...args)=>run(process.execPath,[join(repo,'cli','cap-tools.mjs'),'--data-dir',root,...args],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}}).then(r=>JSON.parse(r.stdout));
  return {tmp,catalog,automation,bridge,install,cli};
}

test('desktop docs are per installed version; optional and bounded UTF-8; changed bytes fail validation',async t=>{
  const {catalog,install}=await setup(t);
  const path=await install('1.0.0','# 已发布\n第一版');
  await install('2.0.0',null);
  assert.deepEqual(await readPluginDocs(catalog,plugin),{plugin,version:'2.0.0',format:'markdown',available:false});
  assert.deepEqual(await readPluginDocs(catalog,plugin,'1.0.0'),
    {plugin,version:'1.0.0',format:'markdown',available:true,text:'# 已发布\n第一版'});
  await writeFile(join(path,'README.md'),'tampered');
  await assert.rejects(readPluginDocs(catalog,plugin,'1.0.0'),/校验失败/);
  await install('3.0.0','A'.repeat(64*1024+1));
  await assert.rejects(readPluginDocs(catalog,plugin),/64 KiB/);
  await install('4.0.0',Buffer.from([0xff,0x00]));
  await assert.rejects(readPluginDocs(catalog,plugin),/UTF-8/);
  await assert.rejects(readPluginDocs(catalog,'../../secret'),/无效的插件 ID/);
  await assert.rejects(readPluginDocs(catalog,plugin,'../README.md'),/无效的插件版本/);
});

test('symlink replacements and README terminal control characters are refused',async t=>{
  const {tmp,catalog,install}=await setup(t);
  await install('1.0.0','prefix\x1b[31m');
  await assert.rejects(readPluginDocs(catalog,plugin),/控制字符/);
  const path=await install('2.0.0','normal file');
  const target=join(tmp,'outside.md');
  await writeFile(target,'external');await rm(join(path,'README.md'));
  try{await symlink(target,join(path,'README.md'));}
  catch(e){if(['EPERM','EACCES','ENOSYS'].includes(e.code))return t.skip('environment does not permit symlinks');throw e;}
  await assert.rejects(readPluginDocs(catalog,plugin),/校验失败/);
});

test('real CLI can read documentation from active CLI commands only and respects opt-outs',async t=>{
  const {automation,bridge,install,cli}=await setup(t);
  await install('1.0.0','## 命令说明\n不应自动执行此内容');
  const permit=()=>{const c=automation.commands().find(c=>c.plugin===plugin);automation.grant(c.plugin,c.command,c.version,c.digest,true);return c.command;};
  await bridge.start();
  assert.ok((await cli('capabilities')).operations.includes('plugin-doc'));
  const command=automation.commands().find(c=>c.plugin===plugin).command;
  automation.setPluginCliEnabled(plugin,false);
  await assert.rejects(cli('plugin-doc',plugin,command),/CLI 调用已关闭/);
  automation.setPluginCliEnabled(plugin,true);
  permit();
  assert.equal((await cli('plugin-doc',plugin,command)).text,'## 命令说明\n不应自动执行此内容');
  await assert.rejects(cli('plugin-doc',plugin,'ungranted'),/未授权/);
  await install('2.0.0','updated document');
  await assert.rejects(cli('plugin-doc',plugin,command),/未授权|版本已变化/);
  permit();
  assert.equal((await cli('plugin-doc',plugin,command)).version,'2.0.0');
  automation.setPluginCliEnabled(plugin,false);
  await assert.rejects(cli('plugin-doc',plugin,command),/CLI 调用已关闭/);
});
