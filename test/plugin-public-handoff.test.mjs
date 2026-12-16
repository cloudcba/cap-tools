import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile,spawn } from 'node:child_process';
import { mkdtemp,readFile,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { promisify } from 'node:util';
import { Catalog } from '../app/catalog.mjs';
import { Automation } from '../app/automation.mjs';
import { AutomationBridge } from '../app/automation-bridge.mjs';
import { RunQueue } from '../app/queue.mjs';
import { execute } from '../app/runner.mjs';

const repo=resolve(import.meta.dirname,'..');
const tool=(...args)=>promisify(execFile)(process.execPath,args,{cwd:repo});
const plugin='local.store-status';
const sample={rows:[{name:'甲店',status:'ready'},{name:'乙店',status:'held'}]};
const bad={rows:[{name:'测试门店',status:'unknown'}]};
const result={ready:1,held:1};

async function authorUsingQuickstart(dir){
  // The author uses the public scaffold and edits its files, without importing application code.
  await tool('tools/create-plugin.mjs',dir,plugin,'门店状态','--template','cli');
  const write=(name,contents)=>writeFile(join(dir,name),contents);
  const writeJson=(name,value)=>write(name,JSON.stringify(value,null,2)+'\n');
  const manifest=JSON.parse(await readFile(join(dir,'plugin.json'),'utf8'));
  manifest.description='按状态汇总合成门店数据，不修改资料。';
  Object.assign(manifest.commands[0],{id:'summarize',title:'汇总门店状态'});
  await Promise.all([
    writeJson('plugin.json',manifest),
    writeJson('input.json',{type:'object',additionalProperties:false,required:['rows'],properties:{
      rows:{type:'array',minItems:1,maxItems:30,items:{type:'object',additionalProperties:false,required:['name','status'],
        properties:{name:{type:'string',minLength:1,maxLength:80},status:{type:'string',minLength:1,maxLength:24}}}}}
    }),
    writeJson('output.json',{type:'object',additionalProperties:false,required:['ready','held'],
      properties:{ready:{type:'integer',minimum:0},held:{type:'integer',minimum:0}}}),
    writeJson('acceptance.json',{cases:[
      {id:'both-badges',command:'summarize',input:sample,expect:result},
      {id:'unknown-status',command:'summarize',input:bad,reject:true}
    ]}),
    write('main.mjs',`export async function run({ rows }) {
  const summary = { ready: 0, held: 0 };
  for (const row of rows) {
    if (!Object.hasOwn(summary, row.status)) throw Error('未知门店状态');
    summary[row.status]++;
  }
  return summary;
}\n`),
    write('ui/index.html',`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>门店状态</title><link rel="stylesheet" href="./tool.css"><script type="module" src="./tool.js"></script></head>
<body><main><h1>门店状态</h1><p>合成门店验收</p><ul><li id="ready">已放行：—</li><li id="held">待放行：—</li></ul>
<button id="sample" type="button">运行示例</button><p id="status" role="status"></p></main></body></html>`),
    write('ui/tool.css','body{font:16px system-ui}main{max-width:32rem;margin:auto}ul{display:flex;gap:1rem;padding:0}li{list-style:none;border:1px solid currentColor;border-radius:1rem;padding:.6rem}'),
    write('ui/tool.js',`const $ = id => document.getElementById(id);
const active = new Set(['queued', 'starting', 'running', 'stopping']);
$('sample').onclick = async () => {
  $('sample').disabled = true;
  try {
    const id = await window.capTools.start('summarize', ${JSON.stringify(sample)});
    for (let check = 0; check < 50; check++) {
      const row = await window.capTools.result(id);
      if (!row) throw Error('找不到运行');
      if (active.has(row.status)) { await new Promise(resolve => setTimeout(resolve, 120)); continue; }
      if (row.status !== 'succeeded') throw Error(row.error ?? '汇总失败');
      $('ready').textContent = '已放行：' + row.result.ready;
      $('held').textContent = '待放行：' + row.result.held;
      $('status').textContent = '汇总完成'; return;
    }
    throw Error('仍在运行，请稍后查看历史结果');
  } catch (e) { $('status').textContent = e.message; }
  finally { $('sample').disabled = false; }
};\n`),
    write('README.md', '# 门店状态\n\nCap Tools Host API v1。打开页面并点击「运行示例」，显示已放行和待放行各 1。\n\nCLI 授权后可运行 summarize：rows 是门店数组，status 仅支持 ready / held；返回两类门店数。\n')
  ]);
}

test('public quickstart: a new badge plugin is authored, packaged, received and callable by default with opt-out',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cap 门店交接 '));
  const author=join(dir,'author'),zip=join(dir,'门店状态.zip'),profile=join(dir,'recipient');
  let catalog,bridge;
  t.after(async()=>{await bridge?.stop();catalog?.db.close();await rm(dir,{recursive:true,force:true});});
  await authorUsingQuickstart(author);
  await tool('tools/pack-plugin.mjs',author,zip);
  const {stdout}=await tool('tools/check-plugin.mjs',zip,'--strict','--run-fixtures');
  const check=JSON.parse(stdout);
  assert.deepEqual([check.id,check.ui,check.importCheck.status,check.fixtureCheck.status,check.nativeAppVerified],
    [plugin,'ui/index.html','passed','passed',false]);
  assert.equal(check.fixtureCheck.rows.length,2);

  catalog=await new Catalog(profile).open();
  const imported=await catalog.import(zip);
  const root=catalog.entry(plugin,imported.active);
  assert.match(await readFile(join(root,'ui','index.html'),'utf8'),/已放行.*待放行/);
  const queue=new RunQueue({store:catalog,run:async({p,command,data,check},job)=>{
    check();
    if(!job.running())return {status:'cancelled'};
    const run=await execute({runtime:{type:'javascript'},entry:join(p.root,p.bundle.manifest.runtime.entry),
      wrapper:join(repo,'app/js-wrapper.cjs'),input:data,workDir:profile,control:job.control,timeout:5000});
    if(run.status==='succeeded')assert.ok(command.outputValidator(run.data));
    return run;
  }});
  const automation=new Automation(catalog,queue);
  bridge=new AutomationBridge(profile,req=>automation.dispatch(req));await bridge.start();
  const cli=(args,input)=>new Promise((yes,no)=>{
    const bundled=process.env.CAP_TOOLS_TEST_CLI_RUNTIME;
    const child=spawn(bundled||process.execPath,[process.env.CAP_TOOLS_TEST_CLI_ENTRY||join(repo,'cli/cap-tools.mjs'),
      '--data-dir',profile,...args],{stdio:'pipe',env:bundled?{...process.env,PATH:join(dir,'empty-path'),NODE_OPTIONS:''}:process.env});
    let out='',err='';child.stdout.setEncoding('utf8').on('data',x=>out+=x);child.stderr.setEncoding('utf8').on('data',x=>err+=x);
    child.on('error',no);child.on('close',code=>yes({code,data:out?JSON.parse(out):null,err}));
    child.stdin.end(input===undefined?undefined:JSON.stringify(input));
  });
  const doctor=await cli(['doctor','--json']);assert.equal(doctor.code,0,doctor.err);
  assert.equal(doctor.data.connected,true);
  assert.deepEqual((await cli(['list'])).data.map(x=>x.authorization),['local-default']);
  automation.setPluginCliEnabled(plugin,false);
  assert.deepEqual((await cli(['list'])).data,[]);
  const command=automation.commands().find(x=>x.plugin===plugin);
  assert.equal(command.allowed,false);assert.notEqual(command.canDirect,true);
  const denied=await cli(['--json','describe',plugin,'summarize']);
  assert.equal(denied.code,1);assert.equal(denied.data,null);assert.equal(JSON.parse(denied.err).ok,false);
  automation.setPluginCliEnabled(plugin,true);
  const list=await cli(['list']);assert.equal(list.code,0,list.err);
  assert.deepEqual(list.data.map(x=>[x.plugin,x.command]),[[plugin,'summarize']]);
  const description=await cli(['describe',plugin,'summarize']);assert.equal(description.code,0,description.err);
  const success=await cli(['run',plugin,'summarize','--wait','10'],sample);assert.equal(success.code,0,success.err);
  assert.equal(success.data.status,'succeeded');assert.deepEqual(success.data.result,result);
  assert.deepEqual((await cli(['result',success.data.id])).data.result,result);
  const rejected=await cli(['run',plugin,'summarize','--wait','10'],bad);
  assert.equal(rejected.code,0,rejected.err);assert.equal(rejected.data.status,'failed');
  assert.match(rejected.data.note,/插件执行失败/);assert.equal(rejected.data.result,undefined);
});
