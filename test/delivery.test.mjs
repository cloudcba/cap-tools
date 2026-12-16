import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {Catalog,inspect} from '../app/catalog.mjs';
import {PluginDisplay} from '../app/plugin-display.mjs';
import {pluginBounds} from '../app/activity.mjs';
import {run} from '../examples/json-health/main.mjs';

const launch=promisify(execFile);
const repo=resolve(import.meta.dirname,'..');
test('plugin focus fills content and a native fullscreen exit restores existing rail width',()=>{
  const d=new PluginDisplay();
  assert.equal(d.command('focus',false),null);assert.equal(d.focus,false);
  assert.equal(d.command('focus',true),null);assert.equal(d.focus,true);
  assert.deepEqual(pluginBounds(1010,700,false,d.focus),{x:0,y:54,width:1010,height:646});
  assert.equal(d.command('fullscreen',true),true);assert.deepEqual(d.status(),{focus:true,fullscreen:true});
  d.event(true);assert.equal(d.command('exit',true),false);d.event(false);
  assert.deepEqual(d.status(),{focus:false,fullscreen:false});
  assert.equal(pluginBounds(1010,700,true,d.focus).x,52);
  d.command('fullscreen',true);d.event(true);d.event(false);
  assert.deepEqual(d.status(),{focus:false,fullscreen:false});
  d.event(true);assert.equal(d.command('exit',true),null,'do not exit OS fullscreen when not owned by the plugin host');
});
test('shareable report uses a real clean ZIP reimport and ships predictable sample and browser fallback',async t=>{
  const base=join(repo,'examples','json-health'),d=await mkdtemp(join(tmpdir(),'cap-delivery-'));
  const first=await new Catalog(join(d,'a')).open();
  t.after(async()=>{first.db.close();await rm(d,{recursive:true,force:true});});
  const installed=await first.import(base),zip=join(d,'report.zip');
  const manifest=JSON.parse(await readFile(join(base,'plugin.json'),'utf8'));
  assert.equal(installed.active,manifest.version);
  assert.equal(await first.exportZip(installed.id,installed.active,async()=>zip),true);
  const result=await launch(process.execPath,[join(repo,'tools','check-plugin.mjs'),zip],{cwd:repo});
  assert.equal(JSON.parse(result.stdout).executed,false);
  assert.equal(JSON.parse(result.stdout).fixtureCheck.status,'not-requested');
  const checked=JSON.parse((await launch(process.execPath,[join(repo,'tools','check-plugin.mjs'),zip,'--run-fixtures'],{cwd:repo})).stdout);
  assert.equal(checked.importCheck.status,'passed');
  assert.equal(checked.runtimeCheck.verified,false);
  assert.equal(checked.fixtureCheck.status,'passed');
  assert.equal(checked.fixtureCheck.rows.length,4);
  assert.ok(checked.fixtureCheck.rows.some(x=>x.command==='profile-structured'&&x.passed));
  assert.equal(checked.executed,true);
  assert.equal(checked.nativeAppVerified,false);
  assert.equal(JSON.parse(result.stdout).digest,first.digest(installed.id,installed.active));
  const template=await readFile(join(base,'ui','index.html'),'utf8');
  assert.match(template,/id="host-required"/);assert.match(template,/id="run" disabled/);
  const there=await inspect(base),p=there.commands.get('profile');
  const input={text:await readFile(join(base,'sample.json'),'utf8')};
  assert.equal(p.inputValidator(input),true);
  const report=await run(input);assert.equal(p.outputValidator(report),true);
  assert.deepEqual([report.count,report.fields,report.allFields,report.missing],[11,5,3,5]);
  await assert.rejects(run({text:'{'}),/无法解析/);
  assert.match(await readFile(join(base,'README.md'),'utf8'),/内置插件[\s\S]+插件 ZIP/);
});

test('fixture self-check rejects untested or failed delivery and emits no script values or logs',async t=>{
  const d=await mkdtemp(join(tmpdir(),'cap-delivery-check-'));
  t.after(()=>rm(d,{recursive:true,force:true}));
  const tool=join(repo,'tools','check-plugin.mjs');
  const validate=async p=>{
    try{
      await launch(process.execPath,[tool,p,'--run-fixtures'],{cwd:repo});
      assert.fail('Invalid or unsupported fixtures must fail the requested stage');
    }catch(e){assert.equal(e.code,1);return JSON.parse(e.stdout);}
  };
  const p=join(d,'p');
  await cp(join(repo,'examples','json-formatter'),p,{recursive:true});
  const absent=await validate(p);
  assert.equal(absent.executed,false);
  assert.equal(absent.fixtureCheck.status,'not-configured');
  await writeFile(join(p,'acceptance.json'),JSON.stringify({cases:[{id:'mismatch',command:'format',
    input:{text:'{"private":"synthetic-value"}'},expect:{formatted:'intentional-mismatch'}}]}));
  const failed=await validate(p);
  assert.equal(failed.executed,true);
  assert.equal(failed.fixtureCheck.rows[0].code,'assertion');
  assert.doesNotMatch(JSON.stringify(failed),/synthetic-value|intentional-mismatch/);
  const m=JSON.parse(await readFile(join(p,'plugin.json'),'utf8'));
  m.commands[0].confirm='必须人工确认';
  delete m.commands[0].automation;
  await writeFile(join(p,'plugin.json'),JSON.stringify(m));
  const blocked=await validate(p);
  assert.equal(blocked.executed,false);
  assert.equal(blocked.fixtureCheck.status,'manual-required');
});

test('each public starter packs without execution and its ZIP passes both runnable fixtures',async t=>{
  const d=await mkdtemp(join(tmpdir(),'cap-starter-delivery-'));
  t.after(()=>rm(d,{recursive:true,force:true}));
  const runTool=(name,...args)=>launch(process.execPath,[join(repo,'tools',name+'.mjs'),...args],{cwd:repo});
  for(const mode of ['ui','cli']){
    const source=join(d,mode),zip=join(d,mode+'.zip'),id='local.starter-'+mode;
    await runTool('create-plugin',source,id,'入门插件','--template',mode);
    await assert.rejects(runTool('pack-plugin',source,join(source,'inside.zip')),/源码目录之外/);
    const packed=JSON.parse((await runTool('pack-plugin',source,zip)).stdout);
    assert.equal(packed.executed,false);
    const bytes=await readFile(zip);
    await assert.rejects(runTool('pack-plugin',source,zip),/未覆盖/);
    assert.deepEqual(await readFile(zip),bytes);
    const checked=JSON.parse((await runTool('check-plugin',zip,'--strict','--run-fixtures')).stdout);
    assert.equal(checked.digest,packed.digest);
    assert.equal(checked.importCheck.status,'passed');
    assert.equal(checked.fixtureCheck.status,'passed');
    assert.equal(checked.fixtureCheck.rows.length,2);
    assert.equal(checked.nativeAppVerified,false);
    const c=await new Catalog(join(d,'receiver-'+mode)).open();
    try{
      const installed=await c.import(zip);
      assert.equal(installed.id,id);
      assert.equal(Object.hasOwn(installed.manifest.commands[0],'automation'),mode==='cli');
      assert.match(await readFile(join(c.entry(id,installed.active),'README.md'),'utf8'),/验收与升级/);
    }finally{c.db.close();}
  }
});
