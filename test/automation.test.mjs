import {randomUUID} from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { cp,mkdir,mkdtemp,readFile,rm,writeFile } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile,spawn } from 'node:child_process';
import { promisify } from 'node:util';
import {agentQuickstart} from '../renderer/agent-quickstart.js';
import {pluginCliExample} from '../app/plugin-cli-example.mjs';
import { Catalog,inspect } from '../app/catalog.mjs';
import { Automation } from '../app/automation.mjs';
import { AutomationBridge } from '../app/automation-bridge.mjs';
import { execute,pythonStatus } from '../app/runner.mjs';
import { RunQueue } from '../app/queue.mjs';

const exec=promisify(execFile);
const repo=resolve(import.meta.dirname,'..');
const normal='local.json-normalizer', health='local.json-health';
const input={text:'[{"A":true,"B":null},{"A":false,"B":6}]'};
const pause=(ms=18)=>new Promise(r=>setTimeout(r,ms));
async function fixture(t,override){
  const dir=await mkdtemp(join(tmpdir(),'cap-auto-test-')),root=join(dir,'workbench');
  const catalog=await new Catalog(root).open();
  for(const name of ['json-normalizer','json-health','file-rename','excel-cleaner'])await catalog.import(join(repo,'examples',name));
  const fired=[];
  let clock=Date.parse('2026-11-28T02:00:00Z');
  const run=async({p,command,data,check},job)=>{
    fired.push(p.id);
    check();
    if(override)await override(p,job);
    const workDir=join(dir,job.id);await mkdir(workDir);
    check();
    if(!job.running())return {status:'cancelled'};
    const python=p.bundle.manifest.runtime.type==='python';
    const pythonInfo=python?await pythonStatus():null;
    if(python)assert.ok(pythonInfo.ok,pythonInfo.error);
    const r=await execute({runtime:python?{type:'python',path:pythonInfo.path}:{type:'javascript'},entry:join(p.root,p.bundle.manifest.runtime.entry),
      input:data,workDir,timeout:4000,wrapper:join(repo,'app',python?'py-wrapper.py':'js-wrapper.cjs'),control:job.control,onProgress:job.progress,onLog:job.log});
    if(r.status==='succeeded'&&!command.outputValidator(r.data))throw Error('schema');
    return r;
  };
  const queue=new RunQueue({store:catalog,run});
  const make=(options={})=>new Automation(catalog,queue,{clock:()=>clock,wait:pause,...options});
  const auto=make(), bridge=new AutomationBridge(root,x=>auto.dispatch(x));
  t.after(async()=>{await bridge.stop();await until(()=>!auto.size);catalog.db.close();await rm(dir,{recursive:true,force:true});});
  return {auto,bridge,root,dir,catalog,fired,queue,make,time:delta=>clock+=delta};
}
async function until(fn){
  for(let i=0;i<250;i++){const x=fn();if(x)return x;await pause();}
  throw Error('test polling timeout');
}
const done=(auto,id)=>until(()=>{
  const r=auto.status(id,null,{result:true});
  return ['queued','running','stopping'].includes(r.status)?null:r;
});
function grant(a){
  const c=a.commands().filter(x=>x.plugin===normal||x.plugin===health&&x.command!=='profile-json');
  assert.deepEqual([...new Set(c.map(x=>x.plugin))].sort(),[normal,health].sort());
  for(const x of c)a.grant(x.plugin,x.command,x.version,x.digest,true);
}
function flow(a){return a.createFlow('JSON 体检',normal+'/format',health+'/profile');}
function call(root,args,data){
  return new Promise((ok,no)=>{
    const child=spawn(process.execPath,[join(repo,'cli','cap-tools.mjs'),'--data-dir',root,...args],{stdio:['pipe','pipe','pipe']});
    let out='',err='';
    child.stdout.on('data',x=>out+=x);child.stderr.on('data',x=>err+=x);
    child.stdin.on('error',()=>{});
    child.stdin.end(data===undefined?'':JSON.stringify(data));
    child.on('error',no);
    child.on('close',status=>{try{ok({status,out:out&&JSON.parse(out),err});}catch(e){no(e);}});
  });
}

async function invoke(root,args,data){
  const {status,out,err}=await call(root,args,data);
  if(status!==0)throw Error(err);
  return out;
}

test('generated CLI starter executes with default local permission; UI-only stays absent',async t=>{
  const {auto,bridge,root,dir,catalog}=await fixture(t);
  const {createPlugin}=await import('../tools/create-plugin.mjs');
  for(const mode of ['ui','cli']){
    const dest=join(dir,'generated-'+mode);
    await createPlugin(dest,'local.generated-'+mode,'生成的入门插件',mode);
    await catalog.import(dest);
  }
  await bridge.start();
  const discovered=await invoke(root,['list']);
  assert.ok(discovered.some(x=>x.plugin==='local.generated-cli'&&x.authorization==='local-default'&&!x.schedulable));
  assert.ok(!discovered.some(x=>x.plugin==='local.generated-ui'));
  const c=auto.commands().find(x=>x.plugin==='local.generated-cli');
  assert.ok(c?.cliRunnable);
  assert.ok(!auto.commands().some(x=>x.plugin==='local.generated-ui'));
  const doc=await invoke(root,['plugin-doc',c.plugin,c.command]);
  assert.match(doc.text,/默认可调用/);
  const result=await invoke(root,['run',c.plugin,c.command,'--wait','5'],{text:'{"数量":2}'});
  assert.equal(result.status,'succeeded');
  assert.equal(result.result.formatted,'{\n  "数量": 2\n}');
  assert.equal((await call(root,['--json','run','local.generated-ui','format'],{text:'[]'})).status,1);
});

test('installed CLI support comes from the active command contracts, independently of grants and connection',async t=>{
  const {auto,catalog,dir}=await fixture(t);
  const support=(id,connected=false)=>auto.cliSupport(catalog.get(id),{connected});
  assert.equal(support(normal).level,'supported');
  assert.deepEqual(support(health).commands.map(c=>c.mode),['workflow-only','workflow-only','standalone']);
  assert.equal(support(health).level,'supported');
  assert.equal(support('local.excel-cleaner').level,'none');
  assert.equal(support(normal).commands[0].availability,'bridge-off');
  assert.equal(support(normal,true).commands[0].availability,'local-default');
  grant(auto);
  assert.equal(support(normal).commands[0].availability,'bridge-off');
  assert.equal(support(normal,true).commands[0].availability,'authorized');
  auto.setPluginCliEnabled(normal,false);
  const previous=catalog.get(normal).active, d=join(dir,'partial');
  await cp(join(repo,'examples','json-normalizer'),d,{recursive:true});
  const path=join(d,'plugin.json'),partial=JSON.parse(await readFile(path,'utf8'));
  partial.version='1.2.0';delete partial.commands[1].automation;
  await writeFile(path,JSON.stringify(partial));
  await catalog.import(d);
  catalog.activate(normal,partial.version);
  assert.equal(support(normal,true).commands[0].availability,'plugin-cli-off');
  auto.setPluginCliEnabled(normal,true);
  const stage=support(normal,true);
  assert.equal(stage.version,'1.2.0');assert.equal(stage.level,'partial');
  assert.deepEqual(stage.commands.map(c=>[c.mode,c.availability??null]),[['standalone','not-authorized'],['desktop-only',null]]);
  assert.deepEqual(auto.commands(true).filter(c=>c.plugin===normal),[]);
  catalog.setFlag(normal,'enabled',false);
  assert.equal(support(normal,true).level,'partial');
  assert.equal(support(normal,true).commands[0].availability,'disabled');
  catalog.setFlag(normal,'enabled',true);
  catalog.activate(normal,previous);
  auto.revokePlugin(normal);
  assert.equal(support(normal,true).commands[0].availability,'local-default');
});

test('CLI detail has four contract modes and keeps authorization independent of both switches',async t=>{
  const {auto,bridge,root,catalog}=await fixture(t);
  for(const plugin of ['commerce-dashboard','table-compare'])await catalog.import(join(repo,'examples',plugin));
  const cases=[
    [normal,'format','standalone'],['local.table-compare','clean-managed','csv-file'],
    ['local.commerce-dashboard','snapshot-csv','csv-file'],[health,'profile','workflow-only'],
    ['local.excel-cleaner','clean','desktop-only']
  ];
  const detail=(plugin,command,options={})=>{
    const info=auto.cliSupport(catalog.get(plugin),options);
    return [info,info.commands.find(c=>c.id===command)];
  };
  for(const [plugin,command,mode] of cases){
    const [info,row]=detail(plugin,command);
    assert.equal(row.mode,mode);
    assert.equal(row.authorization,mode==='desktop-only'?'not-applicable':mode==='workflow-only'?'not-authorized':'local-default');
    assert.equal(info.cliEnabled,true);
    assert.equal(info.globalEnabled,false);
    assert.equal(info.bridgeEnabled,false);
  }
  await bridge.start();
  assert.deepEqual([...new Set((await invoke(root,['list'])).map(x=>x.cliMode))].sort(),['csv-file','standalone']);
  for(const [plugin,command,mode] of cases.slice(0,-1)){
    const x=auto.commands().find(c=>c.plugin===plugin&&c.command===command);
    auto.grant(plugin,command,x.version,x.digest,true);
    assert.equal((await invoke(root,['describe',plugin,command])).cliMode,mode);
    auto.setPluginCliEnabled(plugin,false);
    const [info,row]=detail(plugin,command,{connected:false,globalEnabled:true});
    assert.equal(info.globalEnabled,true);
    assert.equal(info.bridgeEnabled,false);
    assert.equal(info.cliEnabled,false);
    assert.equal(row.authorization,'authorized');
    assert.equal(row.availability,'plugin-cli-off');
    auto.setPluginCliEnabled(plugin,true);
    assert.equal(detail(plugin,command)[1].availability,'bridge-off');
  }
});

test('copied POSIX direct and CSV validation examples run against the actual CLI and do not enqueue a run',{skip:process.platform==='win32'},async t=>{
  const {auto,bridge,root,dir,catalog,fired}=await fixture(t);
  await catalog.import(join(repo,'examples','table-compare'));
  await bridge.start();
  const opts={cliPath:join(repo,'cli','cap-tools.mjs'),cliRuntimePath:process.execPath,dataDir:root,platform:'linux'};
  const paramsFile=join(dir,"args 'entry' $HOME.json"),csvFile=join(dir,"sample 'sheet' $HOME.csv");
  await writeFile(paramsFile,'{}');
  await writeFile(csvFile,'order,qty\nSO-1,2\n');
  for(const [plugin,id,extra] of [
    [normal,'format',{sample:{text:'[{"order":"SO-1","qty":2}]'}}],
    ['local.table-compare','clean-managed',{csvFile,paramsFile}]
  ]){
    const x=auto.commands().find(c=>c.plugin===plugin&&c.command===id);
    auto.grant(plugin,id,x.version,x.digest,true);
    const command=auto.cliSupport(catalog.get(plugin),{connected:true}).commands.find(c=>c.id===id);
    const snippet=pluginCliExample(opts,plugin,command,extra);
    const validate=snippet.split('\n').find(line=>!line.startsWith('#')&&line.includes(' validate '));
    const result=JSON.parse((await exec('sh',['-c',validate],{encoding:'utf8'})).stdout);
    assert.equal(result.valid,true);
    if(id==='clean-managed')assert.match(result.csvSha256,/^[a-f0-9]{64}$/);
    assert.match(snippet,/^# .* run /m);
  }
  assert.deepEqual(fired,[]);
});

test('per-plugin CLI defaults on for eligible commands, persists Off and guards every CLI path without affecting desktop',async t=>{
  const {auto,bridge,root,catalog,make}=await fixture(t);
  assert.equal(auto.cliEnabledFor(normal),true);
  assert.throws(()=>auto.setPluginCliEnabled(normal,'yes'),/设置无效/);
  await bridge.start();
  assert.ok((await invoke(root,['list'])).some(x=>x.plugin===normal&&x.authorization==='local-default'));
  assert.throws(()=>flow(auto),/未授权/);
  grant(auto);
  const flowId=flow(auto);
  assert.ok((await invoke(root,['list'])).some(c=>c.plugin===normal));
  assert.equal((await invoke(root,['check-link',normal+'/format',health+'/profile'])).compatible,true);
  const proposal=await invoke(root,['task-propose'],{name:'测试提议',first:normal+'/format',second:health+'/profile'});
  assert.equal(auto.setPluginCliEnabled(normal,false),false);
  assert.equal(make().cliEnabledFor(normal),false);
  assert.equal(auto.cliSupport(catalog.get(normal),{connected:true}).commands[0].availability,'plugin-cli-off');
  assert.deepEqual([...new Set((await invoke(root,['list'])).map(c=>c.plugin))].sort(),[health,'local.file-rename'].sort());
  assert.deepEqual(await invoke(root,['flows']),[]);
  assert.equal(auto.flows()[0].available,true);
  for(const [args,data] of [
    [['describe',normal,'format']], [['plugin-doc',normal,'format']],
    [['validate',normal,'format'],input], [['run',normal,'format'],input],
    [['check-link',normal+'/format',health+'/profile']],
    [['task-propose'],{name:'禁用提议',first:normal+'/format',second:health+'/profile'}],
    [['flow',flowId],input]
  ]){
    const response=await call(root,args,data);
    assert.notEqual(response.status,0,args.join(' '));assert.match(response.err,/CLI 调用已关闭/,args.join(' '));
  }
  assert.ok(proposal.id);
  await assert.rejects(auto.reviewTask(proposal.id,'approve'),/CLI 调用已关闭/);
  assert.equal((await done(auto,auto.startFlow(flowId,input,'desktop'))).status,'succeeded');
  assert.equal(auto.setPluginCliEnabled(normal,true),true);
  const command=await invoke(root,['run',normal,'format','--wait','5'],input);
  assert.equal(command.status,'succeeded');
  const started=await invoke(root,['flow',flowId],input);
  assert.equal((await done(auto,started.id)).status,'succeeded');
  auto.revokePlugin(normal);
  auto.setPluginCliEnabled(normal,false);auto.setPluginCliEnabled(normal,true);
  assert.ok((await invoke(root,['list'])).some(c=>c.plugin===normal&&c.authorization==='local-default'));
  assert.throws(()=>flow(auto),/未授权/);
  assert.ok(!(await invoke(root,['list'])).some(c=>c.plugin==='local.excel-cleaner'||c.plugin==='local.file-rename'&&c.command!=='plan-names'));
});

test('closing the second plugin while an existing CLI flow is running prevents its next worker',async t=>{
  let release;
  const gate=new Promise(r=>release=r);
  const {auto,bridge,root,fired}=await fixture(t,p=>p.id===normal?gate:undefined);
  grant(auto);
  const id=flow(auto);await bridge.start();
  const run=await invoke(root,['flow',id],input);
  try{
    await until(()=>fired.includes(normal));
    auto.setPluginCliEnabled(health,false);
  }finally{release();}
  const result=await done(auto,run.id);
  assert.equal(result.status,'failed');
  assert.match(result.note,/CLI 调用已关闭/);
  assert.deepEqual(fired,[normal]);
  assert.equal((await invoke(root,['status',run.id])).status,'failed');
});

test('doctor reports disabled, empty and authorized connections without emitting secrets or running a plugin',async t=>{
  const {auto,bridge,root,fired}=await fixture(t);
  let diagnostic=await call(root,['doctor','--json']);
  assert.equal(diagnostic.status,2);
  assert.equal(diagnostic.out.connected,false);
  assert.equal(diagnostic.out.error.code,'BRIDGE_NOT_CONNECTED');
  await bridge.start();
  diagnostic=await call(root,['doctor','--json']);
  assert.equal(diagnostic.status,0);
  assert.equal(diagnostic.out.ok,true);
  assert.equal(diagnostic.out.next,'DISCOVER_TOOLS');
  assert.equal(diagnostic.out.authorization.grantedCommands,4);
  grant(auto);
  const connected=await invoke(root,['doctor','--json']);
  assert.equal(connected.authorization.grantedCommands,6);
  assert.equal(connected.next,'DISCOVER_TOOLS');
  assert.equal(connected.runReceiptVersion,1);
  assert.match(connected.cliVersion,/^\d+\.\d+\.\d+$/);
  assert.deepEqual(fired,[]);
  const {token}=JSON.parse(await readFile(join(root,'agent-bridge.json'),'utf8'));
  assert.ok(!JSON.stringify(connected).includes(token));
  assert.ok(!JSON.stringify(connected).includes(root));
});

test('CLI rejects run before dispatch when desktop does not support recoverable receipts',async t=>{
  const {bridge,root}=await fixture(t);
  const ops=[];
  bridge.dispatch=x=>{ops.push(x.op);return {protocol:2};};
  await bridge.start();
  const rejected=await call(root,['--json','run',normal,'format'],input);
  assert.equal(rejected.status,1);
  assert.equal(JSON.parse(rejected.err).error.code,'UPDATE_DESKTOP');
  assert.deepEqual(ops,['capabilities']);
  ops.length=0;
  bridge.dispatch=x=>{ops.push(x.op);return {protocol:2,runReceipt:{version:1}};};
  const older=await call(root,['--json','run',normal,'format','--expect-version','1.0.0'],input);
  assert.equal(JSON.parse(older.err).error.code,'UPDATE_DESKTOP');
  assert.deepEqual(ops,['capabilities']);
  ops.length=0;
  const discovery=await call(root,['--json','discover',normal]);
  assert.equal(JSON.parse(discovery.err).error.code,'UPDATE_DESKTOP');
  assert.deepEqual(ops,['capabilities']);
});

test('run receipt is replayed across reconnection, detects conflicts and keeps the preview and timed result equivalent',async t=>{
  const {auto,bridge,root,fired,make,time}=await fixture(t);
  grant(auto);
  await bridge.start();
  const id=randomUUID(), args=['run',normal,'format','--request-id',id];
  const previewId=auto.startCommand(normal,'format',input);
  const preview=await done(auto,previewId);
  const [first,duplicate]=await Promise.all([invoke(root,args,input),invoke(root,args,input)]);
  assert.equal(first.id,id);
  assert.equal(duplicate.id,id);
  assert.deepEqual([first.replayed,duplicate.replayed].sort(),[false,true]);
  const completed=await invoke(root,[...args,'--wait','5'],input);
  assert.equal(completed.replayed,true);
  assert.equal(completed.waitTimedOut,false);
  assert.equal(completed.status,'succeeded');
  assert.deepEqual(completed.result,preview.result);
  assert.equal(completed.plugin_versions[0].plugin,normal);
  assert.equal(completed.plugin_versions[0].command,'format');
  assert.equal(fired.length,2);
  assert.equal(auto.recent().filter(r=>r.id===id).length,1);
  assert.ok(!Object.hasOwn(completed,'cli_fingerprint'));
  const differs=await call(root,['--json',...args],{text:'[]'});
  assert.equal(differs.status,1);
  assert.equal(JSON.parse(differs.err).error.code,'RUN_ID_CONFLICT');
  assert.equal(JSON.parse(differs.err).id,id);
  await bridge.stop();
  const resumed=make();
  bridge.dispatch=request=>resumed.dispatch(request);
  await bridge.start();
  assert.equal((await invoke(root,args,input)).replayed,true);
  assert.deepEqual((await invoke(root,['result',id])).result,preview.result);
  assert.equal(fired.length,2);
  const plan=await resumed.createCommandPlan({name:'订单 JSON 格式化样例',plugin:normal,command:'format',input,minutes:1});
  const trial=resumed.runCommandPlan(plan);
  assert.equal((await done(resumed,trial)).status,'succeeded');
  resumed.enableCommandPlan(plan,true);
  resumed.tick(time(60000));
  const scheduled=await until(()=>resumed.recent().find(r=>r.schedule===plan&&r.source==='schedule'));
  assert.deepEqual((await done(resumed,scheduled.id)).result,preview.result);
  assert.equal(fired.length,4);
});

test('wait budget leaves accepted run intact; closing CLI does not require resubmission',async t=>{
  let release;
  const gate=new Promise(r=>release=r);
  const {auto,bridge,root,fired}=await fixture(t,()=>gate);
  try{
    grant(auto);await bridge.start();
    const id=randomUUID();
    const pending=await invoke(root,['run',normal,'format','--wait','1','--request-id',id],input);
    assert.equal(pending.id,id);
    assert.equal(pending.waitTimedOut,true);
    assert.ok(['queued','running'].includes(pending.status));
    release();
    await done(auto,id);
    assert.equal((await invoke(root,['result',id])).status,'succeeded');
    assert.deepEqual(fired,[normal]);
  }finally{release();}
});

test('recover a committed run whose CLI acknowledgement was lost',async t=>{
  const {auto,bridge,root,fired}=await fixture(t);
  grant(auto);
  let delayed=false;
  bridge.dispatch=async request=>{
    const result=await auto.dispatch(request);
    if(request.op==='run'&&!delayed){delayed=true;await pause(5100);}
    return result;
  };
  await bridge.start();
  const id=randomUUID(),args=['run',normal,'format','--request-id',id];
  const lost=await call(root,['--json',...args],input);
  const error=JSON.parse(lost.err);
  assert.equal(lost.status,1);
  assert.equal(error.id,id);
  assert.equal(error.error.code,'BRIDGE_TIMEOUT');
  const found=await invoke(root,['result',id]);
  assert.equal(found.status,'succeeded');
  assert.equal((await invoke(root,args,input)).replayed,true);
  assert.deepEqual(fired,[normal]);
});

test('real CLI denies closed or unauthorized access and runs for its own local principal only',async t=>{
  const {auto,bridge,root}=await fixture(t);
  await assert.rejects(invoke(root,['list']),/未连接/);
  await bridge.start();
  assert.ok((await invoke(root,['list'])).some(x=>x.plugin===normal));
  const unavailable=await call(root,['--json','run',health,'profile'],input);
  assert.equal(unavailable.status,1);
  assert.equal(JSON.parse(unavailable.err).error.code,'COMMAND_UNAVAILABLE');
  grant(auto);
  const workbookDenied=await call(root,['--json','run','local.excel-cleaner','clean'],{inputFile:'/fake.xlsx'});
  assert.equal(workbookDenied.status,1);
  assert.equal(JSON.parse(workbookDenied.err).error.code,'COMMAND_UNAVAILABLE');
  const invalid=await invoke(root,['run',normal,'format','--wait','5'],{wrongField:true});
  assert.equal(invalid.status,'failed');
  assert.equal(invalid.failure_code,'preflight');
  assert.ok(!Object.hasOwn(invalid,'result'));
  const descriptor=JSON.parse(await readFile(join(root,'agent-bridge.json'),'utf8'));
  const found=await invoke(root,['list']);assert.equal(found.length,6);
  assert.ok(!JSON.stringify(found).includes(descriptor.token));
  assert.equal((await invoke(root,['describe',normal,'format'])).input.properties.text.type,'string');
  await assert.rejects(invoke(root,['run',health,'profile'],input),/受控产物/);
  const direct=await invoke(root,['run',normal,'format'],input);
  assert.equal((await done(auto,direct.id)).status,'succeeded');
  assert.ok((await invoke(root,['result',direct.id])).result.formatted);
  const ui=auto.startCommand(normal,'format',input);
  await assert.rejects(invoke(root,['status',ui]),/未找到/);
  assert.equal((await done(auto,ui)).status,'succeeded');
  await bridge.stop();
  await assert.rejects(invoke(root,['list']),/未连接/);
});

test('two pinned plugins execute through real workers and only consume a same-run owned artifact',async t=>{
  const {auto,bridge,root,catalog,fired}=await fixture(t);
  grant(auto);const f=flow(auto);await bridge.start();
  assert.ok((await invoke(root,['flows'])).some(x=>x.id===f));
  const {id}=await invoke(root,['flow',f],input), report=await done(auto,id);
  assert.equal(report.status,'succeeded');assert.deepEqual(fired,[normal,health]);
  assert.equal(report.result.missing,1);
  assert.equal(report.result.allFields,1);
  const a=catalog.db.prepare('SELECT * FROM auto_artifacts WHERE id=?').get(report.artifact);
  assert.equal(a.owner,id);assert.equal(a.media,'json-text');
  assert.throws(()=>auto.status(a.child,'local-cli'),/未找到/);
  const bad=auto.startFlow(f,{text:'NOT JSON'});
  assert.equal((await done(auto,bad)).status,'failed');
  assert.deepEqual(fired,[normal,health,normal]);
  const records=JSON.stringify(auto.recent());
  assert.ok(!records.includes('NOT JSON'));assert.ok(!records.includes(input.text));
});

test('withdrawal prevents a later step, and cancellation stops a pending run',async t=>{
  let allow;
  const gate=new Promise(r=>allow=r);
  const {auto,fired}=await fixture(t,async p=>{if(p.id===normal)await gate;});
  grant(auto);const f=flow(auto),r=auto.startFlow(f,input);
  await until(()=>fired.includes(normal));
  auto.revokePlugin(health);
  allow();
  assert.equal((await done(auto,r)).status,'failed');
  assert.deepEqual(fired,[normal]);
  assert.throws(()=>auto.startFlow(f,input),/撤回|未授权/);
  const next=auto.startCommand(normal,'format',input,'local-cli');assert.equal(auto.dispatch({op:'cancel',id:next}).cancelled,true);
  assert.equal((await done(auto,next)).status,'cancelled');
});

test('interval plans skip overlap and missed restart ticks without duplicate execution',async t=>{
  let release;
  const wait=new Promise(r=>release=r);
  const {auto,time,make,fired}=await fixture(t,async p=>{if(p.id===normal)await wait;});
  grant(auto);const f=flow(auto);
  await assert.rejects(auto.createSchedule(f,1,{wrong:'bad'}),/参数/);
  const plan=await auto.createSchedule(f,1,input);
  assert.equal(auto.recent().length,0);
  auto.tick(time(60000));await until(()=>fired.length===1);
  auto.tick();assert.equal(auto.recent().length,1);
  auto.tick(time(60000));assert.ok(auto.recent().some(x=>x.status==='skipped'));
  release();
  const row=auto.recent().find(x=>x.status!=='skipped');assert.equal((await done(auto,row.id)).status,'succeeded');
  time(60000+10000);
  const resumed=make();
  assert.ok(resumed.recent().some(x=>x.status==='skipped'&&x.note.includes('关闭')));
  resumed.tick();
  assert.equal(fired.length,2);
  resumed.setSchedule(plan,false);resumed.tick(time(360000));assert.equal(fired.length,2);
});
test('automation registration rejects path-based and confirmation-gated commands',async t=>{
  const {dir}=await fixture(t),d=join(dir,'copy');
  await cp(join(repo,'examples','json-normalizer'),d,{recursive:true});
  const path=join(d,'plugin.json'),m=JSON.parse(await readFile(path,'utf8'));
  m.commands[0].paths={text:'file'};await writeFile(path,JSON.stringify(m));
  await assert.rejects(inspect(d),/无外部文件/);
  delete m.commands[0].paths;m.commands[0].confirm=true;await writeFile(path,JSON.stringify(m));
  await assert.rejects(inspect(d),/无交互权限/);
});

const proposal={name:'Agent JSON 体检',first:`${normal}/format`,second:`${health}/profile`,schedule:{minutes:12,input}};
test('a real CLI task proposal cannot persist or execute without desktop review; approved interval is disabled',async t=>{
  const {auto,bridge,root,catalog,fired,time}=await fixture(t);
  await bridge.start();
  const capabilities=await invoke(root,['capabilities']);
  assert.deepEqual(capabilities.taskProposal,{steps:2,review:'desktop',proposedSchedules:'paused',ttlSeconds:600});
  await assert.rejects(invoke(root,['task-propose'],proposal),/未授权/);
  grant(auto);
  await assert.rejects(invoke(root,['task-propose'],{...proposal,schedule:{minutes:0,input}}),/分钟/);
  await assert.rejects(invoke(root,['task-propose'],{...proposal,schedule:{minutes:12,input:{bad:'schema'}}}),/参数/);
  await assert.rejects(invoke(root,['task-propose'],{...proposal,enabled:true}),/任务请求/);
  const pending=await invoke(root,['task-propose'],proposal);
  assert.deepEqual(Object.keys(pending).sort(),['expires','id','status']);
  assert.equal(pending.status,'pending');
  const rows=auto.pendingTasks();
  assert.deepEqual(rows.map(r=>r.id),auto.pendingTaskIds());
  assert.equal(rows[0].first.version,catalog.get(normal).active);
  assert.ok(!('lease' in rows[0].first));
  assert.deepEqual(rows[0].schedule,proposal.schedule);
  assert.deepEqual(await invoke(root,['flows']),[]);
  assert.deepEqual(auto.schedules(),[]);
  assert.deepEqual(fired,[]);
  assert.throws(()=>auto.dispatch({op:'task-approve',id:pending.id}),/不支持/);
  const approved=await auto.reviewTask(pending.id,'approve');
  assert.deepEqual(await invoke(root,['task-status',pending.id]),approved);
  assert.equal(approved.status,'approved');
  assert.equal(auto.schedules()[0].enabled,0);
  assert.equal(auto.schedules()[0].id,approved.schedule);
  await assert.rejects(auto.reviewTask(pending.id,'approve'),/已处理/);
  auto.tick(time(60*60*1000));
  assert.deepEqual(fired,[]);
  const {id}=await invoke(root,['flow',approved.flow],input);
  assert.equal((await done(auto,id)).status,'succeeded');
  assert.deepEqual(fired,[normal,health]);
});

test('CLI candidate is not saved after rejection, withdrawal, expiry, or permission renewal',async t=>{
  const {auto,bridge,root,time}=await fixture(t);
  grant(auto);await bridge.start();
  const submit=()=>invoke(root,['task-propose'],proposal);
  const a=await submit(),b=await submit(),c=await submit();
  assert.equal((await auto.reviewTask(a.id,'reject')).status,'rejected');
  assert.equal((await invoke(root,['task-withdraw',b.id])).status,'withdrawn');
  auto.revokePlugin(health);
  const healthCommand=auto.commands().find(x=>x.plugin===health);
  auto.grant(healthCommand.plugin,healthCommand.command,healthCommand.version,healthCommand.digest,true);
  await assert.rejects(auto.reviewTask(c.id,'approve'),/授权|变化/);
  time(600001);
  assert.equal((await invoke(root,['task-status',c.id])).status,'expired');
  await assert.rejects(auto.reviewTask(c.id,'approve'),/过期/);
  assert.deepEqual(auto.flows(),[]);
  assert.deepEqual(auto.schedules(),[]);
  const d=await submit();
  auto.clearTaskRequests();
  await assert.rejects(invoke(root,['task-status',d.id]),/未找到/);
});

test('failed plan save rolls back its flow; concurrent reviews cannot write twice',async t=>{
  const {auto,catalog}=await fixture(t);
  grant(auto);
  const req=await auto.proposeTask(proposal);
  catalog.db.exec("CREATE TRIGGER reject_plan BEFORE INSERT ON auto_schedules BEGIN SELECT RAISE(ABORT, 'fixture denied'); END;");
  await assert.rejects(auto.reviewTask(req.id,'approve'),/fixture denied/);
  assert.equal(auto.flows().length,0);
  assert.equal(auto.pendingTasks().length,1);
  catalog.db.exec('DROP TRIGGER reject_plan');
  const first=auto.reviewTask(req.id,'approve');
  const duplicate=auto.reviewTask(req.id,'approve');
  await assert.rejects(duplicate,/正被审阅/);
  assert.equal((await first).status,'approved');
  assert.equal(auto.flows().length,1);
  assert.equal(auto.schedules().length,1);
});

test('scheduler does not poll when idle and rearms at the next enabled deadline',async t=>{
  const {make,time,fired}=await fixture(t);
  const timers=new Map();
  let nextId=0;
  const auto=make({
    setTimer: (fn,delay)=>{const id=++nextId;timers.set(id,{fn,delay});return id;},
    clearTimer: id=>timers.delete(id),
  });
  t.after(()=>auto.stopTimer());
  auto.startTimer();
  assert.equal(timers.size,0);
  grant(auto);
  const id=await auto.createSchedule(flow(auto),1,input,{enabled:false});
  assert.equal(timers.size,0);
  auto.setSchedule(id,true);
  assert.equal(timers.size,1);
  const [rid,timer]=[...timers][0];
  assert.equal(timer.delay,60_000);
  timers.delete(rid);time(timer.delay);timer.fn();
  const row=auto.recent()[0];
  assert.equal(row.schedule,id);
  assert.equal((await done(auto,row.id)).status,'succeeded');
  assert.deepEqual(fired,[normal,health]);
  assert.equal(timers.size,1);
  auto.setSchedule(id,false);
  assert.equal(timers.size,0);
});

test('desktop rows and real CLI expose the same sanitized failure and step progress',async t=>{
  let release;
  const blocked=new Promise(r=>{release=r;});
  const {auto,bridge,root,catalog}=await fixture(t,async(_p,job)=>{
    job.running();job.progress(0.35);await blocked;
    throw Error('raw-test-error=/private/work/API_KEY=value');
  });
  t.after(release);
  grant(auto);await bridge.start();
  let id;
  try{
    ({id}=await invoke(root,['run',normal,'format'],input));
    await until(()=>auto.status(id,null).progress===0.35);
    const cli=await invoke(root,['status',id]);
    assert.equal(cli.step,1);
    assert.equal(cli.progress,0.35);
    assert.deepEqual(cli,auto.recent().find(x=>x.id===id));
  }finally{release();}
  await done(auto,id);
  const bad=await invoke(root,['status',id]);
  assert.equal(bad.status,'failed');
  assert.equal(bad.failure_code,'preflight');
  assert.equal(bad.progress,null);
  assert.deepEqual(bad,auto.recent().find(x=>x.id===id));
  assert.doesNotMatch(JSON.stringify(bad),/raw-test-error|API_KEY|input|logs/);
  assert.equal(Object.hasOwn(await invoke(root,['result',id]),'result'),false);
  assert.equal(catalog.record(catalog.db.prepare('SELECT child FROM auto_runs WHERE id=?').get(id).child).failure_code,'preflight');
});

test('real CLI exposes execution roles and validates authorized inputs without running a plugin',async t=>{
  const {auto,bridge,root,fired}=await fixture(t);
  await bridge.start();
  assert.equal((await invoke(root,['validate',normal,'format'],input)).valid,true);
  assert.deepEqual(fired,[]);
  grant(auto);
  const commands=await invoke(root,['list']);
  assert.equal(commands.find(c=>c.plugin===normal).schedulable,true);
  assert.equal(commands.find(c=>c.plugin===health).cliRunnable,false);
  assert.equal(commands.find(c=>c.plugin===health).workflowRole,'consumer');
  const description=await invoke(root,['describe',normal,'format']);
  assert.equal(description.workflowRole,'producer');assert.equal(description.cliRunnable,true);
  assert.equal((await invoke(root,['validate',normal,'format'],input)).valid,true);
  await assert.rejects(invoke(root,['validate',normal,'format'],{}),/参数.*text/);
  await assert.rejects(invoke(root,['validate',health,'profile'],input),/受控产物/);
  assert.deepEqual(fired,[]);assert.deepEqual(auto.recent(),[]);
});

test('single-command plans hold a pinned input and require a successful trial; withdrawal pauses them',async t=>{
  const {auto,catalog,time,make,fired}=await fixture(t);
  grant(auto);
  const plan=(plugin=normal,command='format',value=input)=>auto.createCommandPlan({name:'格式化订单',plugin,command,minutes:1,input:value});
  await assert.rejects(plan(health,'profile'),/独立执行/);
  await assert.rejects(plan(normal,'format',{}),/参数.*text/);
  const id=await plan();
  assert.equal(auto.commandPlan(id).enabled,false);
  assert.throws(()=>auto.enableCommandPlan(id,true),/试跑/);
  const trial=await done(auto,auto.runCommandPlan(id));
  assert.equal(trial.status,'succeeded');
  assert.equal(trial.schedule,id);
  assert.equal(auto.commandPlan(id).trialPassed,true);
  assert.equal(auto.commandPlan(id).lastScheduledSuccess,null);
  auto.enableCommandPlan(id,true);time(60_000);auto.tick();
  const run=auto.commandPlanRuns().find(x=>x.source==='schedule');
  assert.equal(run.schedule,id);
  assert.deepEqual((await done(auto,run.id)).result,trial.result);
  assert.equal(auto.commandPlan(id).lastScheduledSuccess,run.started);
  assert.equal(make().commandPlan(id).enabled,true);
  const x=auto.commands().find(c=>c.plugin===normal);
  auto.grant(x.plugin,x.command,x.version,x.digest,false);
  assert.equal(auto.commandPlan(id).available,false);
  assert.equal(auto.commandPlan(id).enabled,false);
  auto.grant(x.plugin,x.command,x.version,x.digest,true);
  assert.throws(()=>auto.runCommandPlan(id),/版本|授权/);
  assert.deepEqual(fired,[normal,normal]);
  assert.equal(auto.removeCommandPlan(id),true);
  assert.equal(auto.commandPlanRuns().length,2);
  assert.equal(catalog.db.prepare('SELECT COUNT(*) AS n FROM auto_flows').get().n,0);
});

test('copy a stale plugin plan after reauthorization preserves calendar and source, but not enable, trial or result',async t=>{
  const {auto,catalog}=await fixture(t);grant(auto);
  const originConversationId='12345678-0000-1234-1234-123456789000',calendar={time:'09:00',weekdays:[1,5]};
  const id=await auto.createCommandPlan({name:'旧计划',plugin:normal,command:'format',input,calendar,originConversationId});
  const c=auto.commands().find(v=>v.plugin===normal&&v.command==='format');
  assert.equal(auto.commandPlan(id).canCopy,false);
  auto.grant(c.plugin,c.command,c.version,c.digest,false);
  await assert.rejects(auto.copyCommandPlan(id),/重新授权/);
  auto.grant(c.plugin,c.command,c.version,c.digest,true);
  const copied=await auto.copyCommandPlan(id),plan=auto.commandPlan(copied);
  assert.notEqual(id,copied);assert.equal(auto.commandPlan(id).available,false);
  assert.equal(plan.originConversationId,originConversationId);
  assert.equal(plan.nextRunAt,null);assert.equal(plan.enabled,false);assert.equal(plan.trialPassed,false);
  assert.deepEqual(plan.calendar,calendar);
  assert.deepEqual(JSON.parse(catalog.db.prepare('SELECT params FROM auto_command_schedules WHERE id=?').get(copied).params),input);
});

test('command scheduling reports repeat collisions and pauses an unfinished run on restart',async t=>{
  let blocked=false, release;
  const {auto,catalog,time,make}=await fixture(t,()=>blocked?new Promise(r=>release=r):undefined);
  grant(auto);
  const add=async name=>{
    const id=await auto.createCommandPlan({name,plugin:normal,command:'format',minutes:1,input});
    assert.equal((await done(auto,auto.runCommandPlan(id))).status,'succeeded');
    auto.enableCommandPlan(id,true);return id;
  };
  const a=await add('A');time(5000);const b=await add('B');
  blocked=true;
  for(let i=0;i<3;i++){
    time(i===0?55000:50000);auto.tick();
    await until(()=>release);
    const scheduledFor=auto.commandPlan(b).nextRunAt;
    time(5000);auto.tick();assert.equal(auto.commandPlan(b).overlapSkips,i+1);
    const overlap=auto.commandPlanRuns(b)[0];
    assert.equal(overlap.scheduleReason,'overlap');assert.equal(overlap.scheduledFor,scheduledFor);
    time(5000);release();release=null;await until(()=>!auto.size);
  }
  assert.equal(auto.commandPlan(b).lastScheduledSuccess,null);
  assert.equal(auto.commandPlanRuns().filter(x=>x.schedule===b&&x.status==='skipped').length,3);
  blocked=false;
  catalog.db.prepare("INSERT INTO auto_runs(id,source,status,target,schedule,started) VALUES('simulated-crash','schedule','running','A',?,?)")
    .run(a,new Date(time(0)).toISOString());
  const restarted=make();
  assert.equal(restarted.status('simulated-crash').status,'interrupted');
  assert.equal(restarted.commandPlan(a).enabled,false);
  assert.throws(()=>restarted.enableCommandPlan(a,true),/试跑/);
});

test('CLI and old flow host exchange structured records by versioned contract, not field name',async t=>{
  const {auto,bridge,root,catalog,fired}=await fixture(t);
  const a=normal+'/format-structured',b=health+'/profile-structured';
  await bridge.start();
  await assert.rejects(invoke(root,['check-link',a,b]),/未授权/);
  grant(auto);
  const port=(await invoke(root,['describe',normal,'format-structured'])).io.outputContract;
  assert.deepEqual(port,{field:'records',type:'json.records',version:1});
  const link=await invoke(root,['check-link',a,b]);
  assert.deepEqual(link,{compatible:true,kind:'json',type:'json.records',version:1,from:'records',to:'documents'});
  await assert.rejects(invoke(root,['check-link',normal+'/format',b]),/不能与旧文本产物混接/);
  assert.deepEqual(fired,[]);
  const request=await invoke(root,['task-propose'],{name:'结构化体检',first:a,second:b,schedule:{minutes:5,input:{source:input.text}}});
  const review=await auto.reviewTask(request.id,'approve');
  const {id}=await invoke(root,['flow',review.flow],{source:input.text});
  assert.equal((await done(auto,id)).status,'succeeded');
  const result=await invoke(root,['result',id]);
  assert.equal(result.step,2);assert.equal(result.result.records,2);assert.equal(result.result.missing,1);
  assert.equal(catalog.db.prepare('SELECT media FROM auto_artifacts WHERE owner=?').get(id).media,'json:json.records@1');
  assert.deepEqual(fired,[normal,health]);
});

test('an incompatible declared version, container or received JSON stops downstream execution',async t=>{
  const {auto,catalog,dir,fired}=await fixture(t);
  grant(auto);
  const addReceiver=async(kind,configure)=>{
    const d=join(dir,kind);await cp(join(repo,'examples','json-health'),d,{recursive:true});
    const manifest=join(d,'plugin.json'),schemaPath=join(d,'structured-input.json');
    const m=JSON.parse(await readFile(manifest,'utf8')),schema=JSON.parse(await readFile(schemaPath,'utf8'));
    m.id='local.'+kind;
    configure(m.commands.find(x=>x.id==='profile-structured').automation.inputContract,schema.properties);
    await writeFile(manifest,JSON.stringify(m));await writeFile(schemaPath,JSON.stringify(schema));
    await catalog.import(d);
    const c=auto.commands().find(c=>c.plugin===m.id&&c.command==='profile-structured');
    auto.grant(c.plugin,c.command,c.version,c.digest,true);return c.plugin+'/'+c.command;
  };
  const producer=normal+'/format-structured';
  const other=await addReceiver('other-protocol',p=>p.version=2);
  await assert.rejects(auto.checkLink(producer,other),/json\.records@1.*json\.records@2/);
  const object=await addReceiver('wrong-shape',(_p,s)=>s.documents={type:'object',additionalProperties:true});
  await assert.rejects(auto.createVerifiedFlow('不匹配',producer,object),/对象与数组不可互接/);
  const strict=await addReceiver('strict-receiver',(_p,s)=>{
    s.documents.items={type:'object',properties:{orderId:{type:'string'}},required:['orderId'],additionalProperties:true};
  });
  const flowId=await auto.createVerifiedFlow('检查实际数据',producer,strict);
  const result=await done(auto,auto.startFlow(flowId,{source:input.text}));
  assert.equal(result.status,'failed');assert.equal(result.step,2);
  assert.match(result.note,/参数.*documents/);assert.deepEqual(fired,[normal]);
});

test('plugin calendar keeps its trial requirement and advances by local date without replay',async t=>{
  const {auto,make,time,fired}=await fixture(t);
  grant(auto);
  const calendar={time:'17:20',weekdays:[1,3,5]};
  const id=await auto.createCommandPlan({name:'Fixed clock',plugin:normal,command:'format',calendar,input});
  const created=auto.commandPlan(id);
  assert.deepEqual(created.calendar,calendar);assert.equal(created.intervalMinutes,null);assert.equal(created.enabled,false);
  assert.throws(()=>auto.enableCommandPlan(id,true),/试跑/);
  assert.equal((await done(auto,auto.runCommandPlan(id))).status,'succeeded');
  auto.enableCommandPlan(id,true);
  const first=Date.parse(auto.commandPlan(id).nextRunAt);
  assert.equal(new Date(first).getHours(),17);
  assert.equal(new Date(first).getMinutes(),20);
  assert.ok(calendar.weekdays.includes(new Date(first).getDay()));
  assert.throws(()=>auto.setCommandPlanTiming(id,{minutes:6}),/请暂停/);
  time(first-Date.parse('2026-11-28T02:00:00Z'));auto.tick();
  await until(()=>!auto.size);
  assert.equal(fired.length,2);
  assert.equal(auto.commandPlanRuns()[0].status,'succeeded');
  const second=Date.parse(auto.commandPlan(id).nextRunAt);
  time(second-first+70_000);
  const restarted=make();
  const missed=restarted.commandPlanRuns()[0];
  assert.equal(missed.status,'skipped');assert.equal(missed.scheduleReason,'offline-window');
  assert.equal(missed.scheduledFor,new Date(second).toISOString());
  assert.equal(fired.length,2);
  restarted.enableCommandPlan(id,false);
  assert.equal(restarted.setCommandPlanTiming(id,{minutes:5}).intervalMinutes,5);
  assert.equal(restarted.commandPlan(id).calendar,null);
});

test('manual-only command plans forbid enabling and execute the pinned input only on demand',async t=>{
  const {auto,time,make,fired}=await fixture(t);
  grant(auto);
  const descriptor={name:'手动格式化',plugin:normal,command:'format',manualOnly:true,input};
  await assert.rejects(auto.createCommandPlan({...descriptor,minutes:1}),/不能指定/);
  const id=await auto.createCommandPlan(descriptor);
  const plan=auto.commandPlan(id);
  assert.equal(plan.manualOnly,true);assert.equal(plan.nextRunAt,null);assert.equal(plan.intervalMinutes,null);
  assert.throws(()=>auto.enableCommandPlan(id,true),/仅手动/);
  time(3600_000);auto.tick();assert.deepEqual(fired,[]);
  const reopened=make();
  assert.equal(reopened.commandPlan(id).manualOnly,true);reopened.tick();assert.deepEqual(fired,[]);
  const result=await done(auto,auto.runCommandPlan(id));
  assert.equal(result.status,'succeeded');assert.equal(result.source,'desktop');
  assert.deepEqual(fired,[normal]);
  auto.setCommandPlanTiming(id,{minutes:4});
  assert.equal(auto.commandPlan(id).manualOnly,false);assert.equal(auto.commandPlan(id).enabled,false);
  auto.setCommandPlanTiming(id,{manualOnly:true});
  assert.equal(auto.commandPlan(id).nextRunAt,null);
});

test('a Cron command starts only at its selected minute and continues on the next matching minute',async t=>{
  const {auto,time,fired}=await fixture(t);grant(auto);
  const start=Date.parse('2026-11-28T02:00:00Z');
  const id=await auto.createCommandPlan({name:'定时格式化',plugin:normal,command:'format',calendar:{cron:'2,7 * * * *'},input});
  assert.equal(auto.commandPlan(id).enabled,false);
  await done(auto,auto.runCommandPlan(id));auto.enableCommandPlan(id,true);
  const due=Date.parse(auto.commandPlan(id).nextRunAt);
  time(due-start-1);auto.tick();assert.equal(fired.length,1);
  time(1);auto.tick();
  const run=auto.commandPlanRuns(id).find(row=>row.source==='schedule');assert.ok(run);
  assert.equal(run.scheduledFor,new Date(due).toISOString());assert.equal(run.scheduleReason,undefined);
  await done(auto,run.id);assert.equal(fired.length,2);
  assert.equal(new Date(auto.commandPlan(id).nextRunAt).getMinutes(),7);
});

test('a linked plugin command retains its origin and exposes its child only for the same completed task',async t=>{
  const {auto,make,catalog}=await fixture(t);grant(auto);
  const originConversationId='aa123456-0000-1234-1234-000000000000',
    originMessageId='cc123456-0000-1234-1234-000000000000:reply';
  const descriptor={name:'Linked output',plugin:normal,command:'format',manualOnly:true,input};
  const linked=await auto.createCommandPlan({...descriptor,originConversationId,originMessageId});
  const other=await auto.createCommandPlan({...descriptor,originConversationId});
  assert.deepEqual(auto.commandPlans(originConversationId).map(x=>x.id),[linked]);
  const runId=auto.runCommandPlan(linked);
  assert.equal(auto.commandPlanChild(runId,other),null);
  const result=await done(auto,runId);assert.equal(result.status,'succeeded');
  const child=auto.commandPlanChild(runId,linked);
  assert.ok(child);assert.deepEqual(catalog.record(child).result,result.result);
  assert.equal(make().commandPlan(linked).originMessageId,originMessageId);
});

test('a recurring plugin plan from ordinary chat requires a trial, runs on Cron, and stops after grant withdrawal',async t=>{
  const {Chat}=await import('../app/chat.mjs');
  const {readRequestedTaskProposal}=await import('../renderer/task-proposal.js');
  const {verifyTaskOrigin}=await import('../app/chat-task-links.mjs');
  const {auto,time,catalog,fired}=await fixture(t);grant(auto);
  const firstAt=Date.parse('2026-11-28T02:00:00Z');
  let modelCalls=0;
  const proposal={name:'JSON 定时整理',kind:'plugin',plugin:normal,command:'format',input,timing:{mode:'cron',expression:'2,7 * * * *'}};
  const chat=new Chat(catalog,{compatible:{send:async()=>{modelCalls++;return '\x60\x60\x60cap-task\n'+JSON.stringify(proposal)+'\n\x60\x60\x60';}}});
  chat.save({kind:'compatible',label:'模拟模型',model:'model',base:'https://fixture.invalid/v1'});
  const conversationId=chat.create('定时插件');
  await chat.startFromComposer(conversationId,'请创建插件定时任务，每小时第 2 和第 7 分钟整理 JSON',{
    commands:()=>auto.commands(true).filter(c=>c.schedulable)});
  await until(()=>!chat.state(conversationId).active);
  const reply=chat.state(conversationId).messages.at(-1),candidate=readRequestedTaskProposal(reply);
  verifyTaskOrigin(chat.state(conversationId).messages,reply.id,'plugin');
  assert.equal(auto.commandPlans().length,0);
  const id=await auto.createCommandPlan({name:candidate.name,plugin:candidate.plugin,command:candidate.command,input:candidate.input,
    calendar:{cron:candidate.timing.expression},originConversationId:conversationId,originMessageId:reply.id});
  assert.throws(()=>auto.enableCommandPlan(id,true),/试跑/);
  const trial=await done(auto,auto.runCommandPlan(id));assert.equal(trial.status,'succeeded');
  auto.enableCommandPlan(id,true);
  const due=Date.parse(auto.commandPlan(id).nextRunAt);
  time(due-firstAt);auto.tick();
  const scheduled=auto.commandPlanRuns(id).find(r=>r.source==='schedule');assert.ok(scheduled);
  const actual=await done(auto,scheduled.id);
  assert.equal(actual.status,'succeeded');assert.deepEqual(JSON.parse(actual.result.formatted),JSON.parse(input.text));
  assert.equal(modelCalls,1);assert.equal(fired.length,2);
  const following=Date.parse(auto.commandPlan(id).nextRunAt);
  const {version,digest}=auto.commands().find(c=>c.plugin===normal&&c.command==='format');
  auto.grant(normal,'format',version,digest,false);
  time(following-due);auto.tick();
  assert.equal(auto.commandPlan(id).enabled,false);
  assert.equal(fired.length,2);
});

test('editing an enabled plugin schedule validates new input and preserves its identity',async t=>{
  const {auto,fired}=await fixture(t);grant(auto);
  const target=auto.commands(true).find(c=>c.plugin===normal&&c.command==='format');assert.ok(target);
  const id=await auto.createCommandPlan({name:'old',plugin:target.plugin,command:target.command,minutes:60,input:{text:'[]'}});
  auto.enableCommandPlan(id,true,{allowWithoutTrial:true});
  const updated=await auto.updateCommandPlan(id,{name:'new',plugin:target.plugin,command:target.command,calendar:{time:'09:00',weekdays:[1,2,3,4,5,6,0]},input:{text:'[1]'}});
  assert.equal(updated.id,id);assert.equal(updated.name,'new');assert.equal(updated.enabled,true);assert.equal(updated.calendar.time,'09:00');assert.deepEqual(auto.commandPlanInput(id),{text:'[1]'});assert.deepEqual(fired,[]);
  await assert.rejects(auto.updateCommandPlan(id,{name:'bad',plugin:target.plugin,command:target.command,minutes:60,input:{}}));
  assert.equal(auto.commandPlan(id).name,'new');
});

test('reviewed exact JSON bundle: opt-in direct CLI, no schedule privilege, and revocation',async t=>{
  const {auto,bridge,root,catalog,dir}=await fixture(t);
  const find=()=>auto.commands().find(x=>x.plugin===normal&&x.command==='format');
  const c=find();
  assert.ok(c.canDirect,'review registry must match the shipped sample');
  await bridge.start();
  assert.equal((await invoke(root,['describe',normal,'format'])).authorization,'local-default');
  const normalizer=await import('../examples/json-normalizer/main.mjs');
  assert.throws(()=>auto.grant(normal,'format','0.0.1',c.digest,true,'local-direct'),/变化/);
  const h=auto.commands().find(x=>x.plugin===health);
  assert.throws(()=>auto.grant(h.plugin,h.command,h.version,h.digest,true,'local-direct'),/未经/);
  assert.ok(auto.grant(c.plugin,c.command,c.version,c.digest,true,'local-direct'));
  const listed=await invoke(root,['list']);
  assert.deepEqual(listed.filter(x=>x.localDirect).map(x=>[x.plugin,x.command,x.localDirect,x.schedulable]),[[normal,'format',true,false]]);
  assert.equal((await invoke(root,['describe',normal,'format'])).schedulable,false);
  assert.equal((await invoke(root,['validate',normal,'format'],input)).valid,true);
  assert.equal(auto.commands(true).length,0);
  assert.throws(()=>flow(auto),/未授权/);
  const cli=await invoke(root,['run',normal,'format','--wait','5'],input);
  assert.match(JSON.stringify(cli),/(succeeded|completed)/);
  assert.ok(JSON.stringify(cli).includes(JSON.stringify((await normalizer.run(input)).formatted)));
  assert.equal((await invoke(root,['run',normal,'format','--wait','5'],{text:'{'})).status,'failed');
  await bridge.stop();
  assert.notEqual((await call(root,['list'])).status,0);
  await bridge.start();
  assert.throws(()=>auto.grant(c.plugin,c.command,'0.0.1',c.digest,false),/变化/);
  auto.grant(c.plugin,c.command,c.version,c.digest,false);
  assert.ok(!(await invoke(root,['list'])).some(x=>x.plugin===normal&&x.command==='format'));
  auto.grant(c.plugin,c.command,c.version,c.digest,true,'local-direct');
  const upgrade=join(dir,'new-json');
  await cp(join(repo,'examples','json-normalizer'),upgrade,{recursive:true});
  const path=join(upgrade,'plugin.json'), m=JSON.parse(await readFile(path,'utf8'));
  await writeFile(path,JSON.stringify({...m,version:'9.0.0'}));
  await catalog.import(upgrade);
  assert.equal(find().version,'9.0.0');
  assert.ok(!(await invoke(root,['list'])).some(x=>x.plugin===normal&&x.command==='format'));
  assert.throws(()=>auto.grant(normal,'format',find().version,find().digest,true,'local-direct'),/未经/);
  auto.grant(normal,'format',find().version,find().digest,true);
  assert.equal(auto.commands(true).length,1,'normal third-party grant still works');
});

test('the real JSON page, host queue, and installed CLI produce the same output',async t=>{
  const {auto,bridge,root,catalog,queue}=await fixture(t);
  const p=catalog.get(normal), path=catalog.entry(normal,p.active), bundle=await inspect(path);
  await bridge.start();
  const selected=auto.commands().find(x=>x.plugin===normal&&x.command==='format');
  auto.grant(selected.plugin,selected.command,selected.version,selected.digest,true,'local-direct');
  const nodes=new Map();
  const document={documentElement:{dataset:{}},getElementById(id){
    if(!nodes.has(id))nodes.set(id,{value:''});
    return nodes.get(id);
  }};
  const pageHost={
    info:async()=>({name:p.manifest.name}),
    prefs:async()=>({}),
    records:async()=>[],
    async start(id,input){
      const command=bundle.commands.get(id), data=JSON.parse(JSON.stringify(input));
      assert.equal(command.inputValidator(data),true);
      return queue.enqueue(p,id,{p:{id:p.id,version:p.active,root:path,bundle},command,data,grants:new Map(),check(){}});
    },
    async result(id){return catalog.record(id,p.id);}
  };
  const source=await readFile(join(path,'ui','tool.js'),'utf8');
  await vm.runInNewContext('(async()=>{'+source+'})()',{
    document,window:{capTools:pageHost},capTools:pageHost,setTimeout
  });
  const sample={text:'{"数量":0,"通过":false}',indent:4};
  nodes.get('source').value=sample.text;
  nodes.get('indent').value=String(sample.indent);
  await nodes.get('format').onclick();
  const pageResult=nodes.get('output').value;
  assert.match(nodes.get('status').textContent,/格式化完成/);
  const cli=await invoke(root,['run',normal,'format','--wait','5'],sample);
  assert.equal(cli.status,'succeeded');
  assert.equal(cli.result.formatted,pageResult);
});


test('installed plugins with independently usable commands are discovered and run by the real CLI with no grants',async t=>{
  const {auto,bridge,root,catalog}=await fixture(t);
  for(const p of ['json-formatter','product-art-studio','model-chat'])await catalog.import(join(repo,'examples',p));
  await bridge.start();
  const listed=await invoke(root,['list']);
  const names=new Set(listed.map(x=>x.plugin+'/'+x.command));
  const inputs=[
    ['local.json-formatter','format',{text:'{"ok":true}'}],
    [health,'profile-json',{text:'[{"a":0},{"a":null}]'}],
    ['local.file-rename','plan-names',{names:['X.txt','A-X.txt','Y.txt'],prefix:'A-'}],
    ['local.product-art-studio','encode-png',{target:'inline',base64:'iVBORw0KGgoAAAANSUhEUgAAAAYAAAAECAIAAAAiZtkUAAAAFElEQVR42mPc2BbCgAqYGDAAcUIAdAcBkyhqTfwAAAAASUVORK5CYII=',format:'png',width:6,height:4}]
  ];
  for(const [id,command] of inputs)assert.ok(names.has(id+'/'+command));
  async function run(id,command,input){
    const r=await invoke(root,['run',id,command,'--wait','5'],input);
    assert.equal(r.status,'succeeded',JSON.stringify(r));
    return r.result;
  }
  assert.match((await run(...inputs[0])).formatted,/"ok": true/);
  assert.equal((await run(...inputs[1])).missing,1);
  const rename=await run(...inputs[2]);
  assert.deepEqual(rename.rows.map(r=>[r.toName,r.conflict]),[['A-X.txt',true],['A-Y.txt',false]]);
  assert.match(Buffer.from((await run(...inputs[3])).pngBase64,'base64').toString('hex'),/^89504e47/);
  assert.equal(auto.commands(true).length,0);
  for(const [id,command,reason] of [
    ['local.file-rename','apply','desktop-confirmation'],['local.excel-cleaner','clean','plugin-database'],
    ['local.model-chat','describe','foreground-model']
  ]){
    assert.ok(!names.has(id+'/'+command));
    assert.equal(auto.cliSupport(catalog.get(id)).commands.find(c=>c.id===command).reason,reason);
    assert.equal((await call(root,['--json','run',id,command],{})).status,1);
  }
  assert.equal((await invoke(root,['run','local.file-rename','plan-names','--wait','5'],{names:['../escape.txt'],prefix:'A-'})).status,'failed');
  auto.setPluginCliEnabled('local.file-rename',false);
  assert.ok(!(await invoke(root,['list'])).some(x=>x.plugin==='local.file-rename'));
});


test('CLI discovers the same capability contract as the desktop without granting access',async t=>{
  const {auto,catalog,bridge,root}=await fixture(t);
  await bridge.start();
  const data=await invoke(root,['discover',normal]);
  assert.equal(data.plugin,normal);
  const desktop=auto.cliSupport(catalog.get(normal),{connected:true});
  assert.deepEqual(data.commands,desktop.commands);
  const d=await invoke(root,['describe',normal,'format']);
  const current=data.commands.find(x=>x.id==='format');
  assert.deepEqual(d.schema,current.schema);
  assert.deepEqual(d.io,current.io);
  assert.deepEqual(d.requirements,current.requirements);
  const only=await invoke(root,['discover','local.excel-cleaner']);
  assert.equal(only.commands[0].reason,'plugin-database');
  auto.setPluginCliEnabled(normal,false);
  assert.equal((await invoke(root,['discover',normal])).commands[0].availability,'plugin-cli-off');
  await assert.rejects(invoke(root,['describe',normal,'format']),/已关闭/);
  assert.throws(()=>auto.dispatch({op:'discover',plugin:'/etc/passwd'}),/无效/);
});

test('CLI pins the expected release on new requests and replays the original receipt after upgrade',async t=>{
  const {catalog,bridge,root,dir,fired}=await fixture(t);
  await bridge.start();
  const base=(await invoke(root,['describe',normal,'format'])).version;
  const id=randomUUID(),args=['run',normal,'format','--expect-version',base,'--request-id',id];
  const initial=await invoke(root,[...args,'--wait','5'],input);
  assert.equal(initial.status,'succeeded');
  assert.equal(initial.plugin_versions[0].version,base);
  const source=join(dir,'new-release'),manifest=join(source,'plugin.json');
  await cp(join(repo,'examples','json-normalizer'),source,{recursive:true});
  const m=JSON.parse(await readFile(manifest,'utf8'));m.version='9.3.1';await writeFile(manifest,JSON.stringify(m));
  await catalog.import(source);
  const replay=await invoke(root,args,input);
  assert.equal(replay.replayed,true);
  assert.equal((await invoke(root,['result',id])).plugin_versions[0].version,base);
  const wrongId=randomUUID();
  const refused=await call(root,['--json','run',normal,'format','--expect-version',base,'--request-id',wrongId],input);
  assert.equal(JSON.parse(refused.err).error.code,'VERSION_MISMATCH');
  assert.equal((await call(root,['status',wrongId])).status,1);
  const changed=await call(root,['--json','run',normal,'format','--expect-version',m.version,'--request-id',id],input);
  assert.equal(JSON.parse(changed.err).error.code,'RUN_ID_CONFLICT');
  const next=await invoke(root,['run',normal,'format','--expect-version',m.version,'--wait','5'],input);
  assert.equal(next.status,'succeeded');
  assert.equal(next.plugin_versions[0].version,m.version);
  assert.deepEqual(fired,[normal,normal]);
});

test('copied POSIX first-run instructions profile the built-in sample and preserve the original receipt on reconnect',{skip:process.platform==='win32'},async t=>{
  const {auto,bridge,root,catalog,fired}=await fixture(t);
  const version=catalog.get(health).active,id=randomUUID();
  const opts={cliPath:join(repo,'cli','cap-tools.mjs'),dataDir:root,platform:'darwin',cliRuntimePath:process.execPath};
  const lines=agentQuickstart(opts,{sampleVersion:version}).split('\n');
  const posix=part=>lines.find(l=>l.includes(' '+part)).replaceAll('RUN_UUID',id);
  const execute=async s=>JSON.parse((await exec('sh',['-c',s],{encoding:'utf8'})).stdout);
  let offline;
  try{await execute(posix('doctor --json'));}catch(e){offline=JSON.parse(e.stdout);}
  assert.equal(offline?.error?.code,'BRIDGE_NOT_CONNECTED');
  await bridge.start();
  assert.equal((await execute(posix('doctor --json'))).ok,true);
  assert.ok((await execute(posix('list'))).some(c=>c.plugin===health&&c.command==='profile-json'));
  const discover=await execute(posix('discover '+health));
  assert.equal(discover.version,version);
  assert.ok(discover.commands.some(c=>c.id==='profile-json'&&c.cliRunnable));
  assert.equal((await execute(posix('describe '+health))).version,version);
  assert.deepEqual(await execute(posix('validate '+health)),{valid:true,plugin:health,command:'profile-json',version});
  const runCommand=posix('run '+health),run=await execute(runCommand);
  assert.equal(run.status,'succeeded');assert.equal(run.id,id);
  assert.equal(run.plugin_versions[0].version,version);assert.ok(run.result);
  await bridge.stop();await bridge.start();
  assert.equal((await execute(posix('status RUN_UUID'))).status,'succeeded');
  assert.equal((await execute(runCommand)).replayed,true);
  assert.deepEqual((await execute(posix('result RUN_UUID'))).result,run.result);
  auto.setPluginCliEnabled(health,false);
  const blocked=await execute(posix('discover '+health));
  assert.equal(blocked.commands.find(c=>c.id==='profile-json').availability,'plugin-cli-off');
  await assert.rejects(execute(runCommand.replaceAll(id,randomUUID())),/COMMAND_UNAVAILABLE/);
  assert.deepEqual(fired,[health]);
});

test('two-step schedules distinguish full queue from a revoked flow without changing pause policy',async t=>{
  const {auto,time}=await fixture(t);
  grant(auto);
  const flowId=flow(auto),plan=await auto.createSchedule(flowId,1,input);
  const find=()=>auto.recent().find(row=>row.schedule===plan);
  const ids=Array.from({length:12},()=>auto.startCommand(normal,'format',input));
  try{
    const first=auto.schedules().find(row=>row.id===plan);
    auto.tick(time(60000));
    assert.equal(find().scheduleReason,'queue-full');
    assert.equal(find().scheduledFor,new Date(first.next).toISOString());
    assert.equal(auto.schedules().find(row=>row.id===plan).enabled,1);
  }finally{
    for(const id of ids)auto.cancel(id);
    await Promise.all(ids.map(id=>done(auto,id)));
  }
  auto.revokePlugin(health);
  const second=auto.schedules().find(row=>row.id===plan);
  auto.tick(time(60000));
  assert.equal(find().scheduleReason,'flow-unavailable');
  assert.equal(find().scheduledFor,new Date(second.next).toISOString());
  assert.equal(auto.schedules().find(row=>row.id===plan).enabled,0);
});
