import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {link,lstat,mkdtemp,readFile,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {Catalog} from '../app/catalog.mjs';
import {prepareLiveCsv} from '../app/flow-csv-source.mjs';
import {Automation} from '../app/automation.mjs';
import {AutomationBridge} from '../app/automation-bridge.mjs';
import {RunQueue} from '../app/queue.mjs';
import {execute} from '../app/runner.mjs';
import {managedRunDir,readManagedFile,readTextArtifact,stageManagedInput} from '../app/managed-artifacts.mjs';
import {dataset,fromCsv,layout,summarize} from '../examples/commerce-dashboard/ui/model.mjs';
import {loadSnapshot,loadPortableSnapshot} from '../examples/commerce-dashboard/ui/snapshot.mjs';

const repo=resolve(import.meta.dirname,'..');
const first='local.table-compare/clean-managed', second='local.commerce-dashboard/snapshot-csv';
const csv=Buffer.from(`订单号,订单日期,店铺,渠道,商品,销售额,退款额,内部备注
0001,2026-11-26,A,SHEIN,A001,10.00,0,Private note
0001,2026-11-27,A,SHEIN,A002,15.00,5,Private note
0002,2026-11-26,A,SHEIN,A001,20.00,0,Private note
0001,2026-11-27,B,SHEIN,B001,60.00,0,Private note`);
const sha=b=>createHash('sha256').update(b).digest('hex');

test('CLI hands a selected CSV to an authorized command and binds retries to its contents',async t=>{
  const f=await fixture(t),path=join(f.root,'sample.csv'),id='7a41ac8d-56ad-4f65-bd48-37cc48a781ab';
  await writeFile(path,csv);
  const args=['local.commerce-dashboard','snapshot-csv','--csv-file',path];
  const valid=await f.cli(['validate',...args],{});
  assert.equal(valid.code,0,valid.err);assert.equal(valid.data.csvSha256,sha(csv));
  const run=await f.cli(['run',...args,'--request-id',id,'--wait','10'],{});
  assert.equal(run.code,0,run.err);assert.equal(run.data.status,'succeeded');
  assert.equal(run.data.result.salesMinor,10500);
  const replay=await f.cli(['run',...args,'--request-id',id],{});
  assert.equal(replay.data.replayed,true);assert.equal(f.invoked.length,1);
  await writeFile(path,Buffer.concat([csv,Buffer.from('\n')]));
  const conflict=await f.cli(['--json','run',...args,'--request-id',id],{});
  assert.equal(conflict.code,1);assert.match(conflict.err,/RUN_ID_CONFLICT/);
  const invalid=await f.cli(['validate',...args],{csvFile:'other.csv'});
  assert.equal(invalid.code,1);
  const clean=await f.cli(['run','local.table-compare','clean-managed','--csv-file',path,'--wait','10'],{dedupe:true});
  assert.equal(clean.code,0,clean.err);assert.equal(clean.data.status,'succeeded');assert.equal(clean.data.result.rows,4);
  await writeFile(path,Buffer.from([0xff]));
  const bad=await f.cli(['validate',...args],{});assert.equal(bad.code,1);
  const item=f.automation.commands().find(x=>x.plugin==='local.commerce-dashboard'&&x.command==='snapshot-csv');
  f.automation.grant(item.plugin,item.command,item.version,item.digest,false);
  const denied=await f.cli(['validate',...args],{});assert.equal(denied.code,1);assert.match(denied.err,/CLI 调用已关闭/);
});

test('one-time CSV CLI goes through both independent plugin switches and still uses previously granted versions',async t=>{
  const f=await fixture(t),path=join(f.root,'门店 验收.csv');
  await writeFile(path,csv);
  const cases=[
    ['local.table-compare','clean-managed',{dedupe:true},r=>assert.equal(r.rows,4)],
    ['local.commerce-dashboard','snapshot-csv',{},r=>assert.equal(r.salesMinor,10500)]
  ];
  for(const [plugin,command,input,verify] of cases){
    const args=[plugin,command,'--csv-file',path];
    assert.equal(f.automation.cliEnabledFor(plugin),true);
    f.automation.setPluginCliEnabled(plugin,false);
    assert.ok(!(await f.cli(['list'])).data.some(x=>x.plugin===plugin));
    for(const op of ['validate','run']){
      const r=await f.cli([op,...args],input);
      assert.equal(r.code,1);assert.match(r.err,/CLI 调用已关闭/);
    }
    f.automation.setPluginCliEnabled(plugin,true);
    const v=await f.cli(['validate',...args],input);
    assert.equal(v.code,0,v.err);assert.equal(v.data.csvSha256,sha(csv));
    const r=await f.cli(['run',...args,'--wait','10'],input);
    assert.equal(r.code,0,r.err);assert.equal(r.data.status,'succeeded');verify(r.data.result);
    const result=await f.cli(['result',r.data.id]);
    assert.equal(result.data.csv_digest,v.data.csvSha256);
  }
  assert.deepEqual(f.invoked.map(x=>x[0]),cases.map(x=>x[0]));
});

async function fixture(t,{corruptHandoff=false,clock=Date.now}={}){
  const root=await mkdtemp(join(tmpdir(),'cap-commerce-flow-')), catalog=await new Catalog(root).open();
  for(const name of ['table-compare','commerce-dashboard'])await catalog.import(join(repo,'examples',name));
  const invoked=[],workerFailures=[];
  const queue=new RunQueue({store:catalog,run:async({p,command,data,check,managed},job)=>{
    check();const workDir=await managedRunDir(root,job.id,{create:true});
    await stageManagedInput(command,data,managed,workDir);check();
    if(!job.running())return {status:'cancelled'};
    invoked.push([p.id,p.version,command.id]);
    const r=await execute({runtime:{type:'javascript'},entry:join(p.root,p.bundle.manifest.runtime.entry),
      wrapper:join(repo,'app','js-wrapper.cjs'),input:data,workDir,control:job.control,timeout:5000});
    if(r.status==='succeeded'){
      assert.ok(command.outputValidator(r.data));
      const {bytes}=await readManagedFile(workDir,r.data[command.automation.outputContract.field]);
      const artifactDigest=sha(bytes);
      if(corruptHandoff&&command.id==='clean-managed')await writeFile(join(workDir,r.data.csvFile),'tampered');
      return {...r,artifactDigest};
    }
    workerFailures.push(r.error);
    return r;
  }});
  const automation=new Automation(catalog,queue,{wait:()=>wait(15),clock});
  const bridge=new AutomationBridge(root,x=>automation.dispatch(x));await bridge.start();
  t.after(async()=>{
    await bridge.stop();
    for(let i=0;automation.size&&i<200;i++)await wait(20);
    catalog.db.close();await rm(root,{recursive:true,force:true});
  });
  for(const x of automation.commands())if([first,second].includes(x.plugin+'/'+x.command))automation.grant(x.plugin,x.command,x.version,x.digest,true);
  const cli=(args,input)=>new Promise((yes,no)=>{
    const child=spawn(process.execPath,[join(repo,'cli','cap-tools.mjs'),'--data-dir',root,...args],{stdio:'pipe'});
    let out='',err='';child.stdout.setEncoding('utf8').on('data',x=>out+=x);child.stderr.setEncoding('utf8').on('data',x=>err+=x);
    child.on('error',no);child.on('close',code=>yes({code,data:out?JSON.parse(out):null,err}));
    child.stdin.end(input===undefined?undefined:JSON.stringify(input));
  });
  async function done(id){
    for(let i=0;i<400;i++){const r=automation.status(id,null,{result:true});
      if(!['queued','running','stopping'].includes(r.status))return r;await wait(20);}
    throw Error('run timeout');
  }
  return {root,catalog,automation,bridge,cli,done,invoked,workerFailures,queue};
}
test('approved CSV: real CLI and desktop dispatcher share host staging, version pins and a reproducible dashboard artifact',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.automation.createVerifiedFlow('无来源',first,second),/可独立运行/);
  const approved=await f.automation.createCsvFlow('经营快照',first,second,csv);
  assert.equal(approved.digest,sha(csv));
  const cliList=await f.cli(['flows']);assert.equal(cliList.data[0].source.digest,approved.digest);
  const inject=await f.cli(['flow',approved.id],{csvFile:'/outside.csv'});
  assert.equal(inject.code,1);assert.match(inject.err,/只能由桌面/);
  const desktop=await f.done(f.automation.startFlow(approved.id,{},'desktop'));
  const agent=await f.cli(['flow',approved.id],{});assert.equal(agent.code,0,agent.err);
  const generated=await f.done(agent.data.id);
  assert.equal(generated.status,'succeeded',generated.note);
  assert.equal(desktop.status,'succeeded',desktop.note);
  assert.deepEqual(generated.result,desktop.result);
  assert.equal(generated.csv_digest,approved.digest);
  assert.deepEqual(generated.plugin_versions.map(x=>x.plugin),['local.table-compare','local.commerce-dashboard']);
  assert.ok(generated.plugin_versions.every(x=>/^[a-f0-9]{64}$/.test(x.digest)));
  assert.equal(generated.result.rows,4);assert.equal(generated.result.orders,3);
  assert.equal(generated.result.salesMinor,10500);
  assert.equal(generated.result.refundMinor,500);
  assert.equal(generated.result.netMinor,10000);
  const result=await f.cli(['result',agent.data.id]);assert.deepEqual(result.data.result,desktop.result);
  assert.equal(f.invoked.length,4);
  const child=f.catalog.records('local.commerce-dashboard').find(r=>r.command==='snapshot-csv');
  const {bytes}=await readManagedFile(await managedRunDir(f.root,child.id),f.catalog.managedOutputName(child));
  assert.equal(sha(bytes),child.result.snapshotSha256);
  const raw=await readTextArtifact(f.catalog,child.id,'local.commerce-dashboard','commerce.snapshot',1),dashboard=loadSnapshot(raw);
  assert.equal(raw,bytes.toString('utf8'));
  await assert.rejects(readTextArtifact(f.catalog,child.id,'local.table-compare','commerce.snapshot',1),/没有与此插件/);
  await assert.rejects(readTextArtifact(f.catalog,child.id,'local.commerce-dashboard','tabular.csv',1),/没有与此插件/);
  await writeFile(join(await managedRunDir(f.root,child.id),child.managedFile),'changed');
  await assert.rejects(readTextArtifact(f.catalog,child.id,'local.commerce-dashboard','commerce.snapshot',1),/内容已变化/);
  assert.equal(raw.includes('Private note'),false);
  assert.equal(dashboard.record.rows[0].id,'0001');assert.equal(dashboard.record.rows.length,4);
  const altered=JSON.parse(raw);altered.summary.orders=20;
  assert.throws(()=>loadSnapshot(JSON.stringify(altered)),/无法对上/);
});

test('commerce flow rejects conflicting source currencies without creating a successful snapshot',async t=>{
  const f=await fixture(t);
  const source=(a,b)=>Buffer.from(`order_id,order_date,store,channel,product,sales,refund,币种
X1,2026-11-26,A,SHEIN,SKU,100,5,${a}
X2,2026-11-27,A,SHEIN,SKU,100,0,${b}`);
  const rejectedChildren=new Set();
  for(const [a,b] of [['USD','EUR'],['CNY','']]){
    const flow=await f.automation.createCsvFlow('币种校验',first,second,source(a,b));
    const cli=await f.cli(['flow',flow.id],{}); assert.equal(cli.code,0,cli.err);
    const run=await f.done(cli.data.id);
    assert.equal(run.status,'failed');assert.ok(!run.result);
    const child=f.catalog.records('local.commerce-dashboard').find(r=>!rejectedChildren.has(r.id));
    assert.equal(child.status,'failed');
    assert.match(f.workerFailures.at(-1),a==='USD'?/币种.*不一致/:/币种为空/);
    rejectedChildren.add(child.id);
  }
  assert.ok(f.catalog.records('local.commerce-dashboard').every(r=>r.status!=='succeeded'));
  const flow=await f.automation.createCsvFlow('人民币对照',first,second,source('CNY','CNY'));
  const ok=await f.done(f.automation.startFlow(flow.id,{},'desktop'));
  assert.equal(ok.status,'succeeded',ok.note);
  assert.equal(ok.result.currency,'CNY');
  assert.equal(ok.result.netMinor,19500);
});

test('commerce flow refuses protective CSV changes instead of merging distinct textual order IDs',async t=>{
  const f=await fixture(t);
  const source=`order_id,order_date,store,channel,product,sales,refund
+A01,2026-11-26,A,SHEIN,SKU,10,0
'+A01,2026-11-26,A,SHEIN,SKU,15,0`;
  const table=fromCsv(source), direct=dataset(table,layout(table).mapping,'CNY');
  assert.deepEqual(summarize(direct.rows,true),{sales:2500,refund:0,net:2500,orders:2});
  const flow=await f.automation.createCsvFlow('订单原值',first,second,Buffer.from(source));
  const cli=await f.cli(['flow',flow.id],{}); assert.equal(cli.code,0,cli.err);
  const run=await f.done(cli.data.id);
  assert.equal(run.status,'failed');
  assert.match(f.workerFailures.at(-1),/托管 CSV.*第 2 条记录第 1 列.*改写/);
  assert.deepEqual(f.invoked.map(x=>x[2]),['clean-managed']);
  assert.ok(!run.result);
  assert.deepEqual(f.catalog.records('local.commerce-dashboard'),[]);
});

test('CSV flow refuses damaged source copies, renewed command grants and unapproved command destinations',async t=>{
  const f=await fixture(t);
  const approved=await f.automation.createCsvFlow('经营快照',first,second,csv);
  const schedule=await f.automation.createSchedule(approved.id,1,{});
  f.catalog.db.prepare('UPDATE auto_flow_csv_sources SET bytes=? WHERE flow=?').run(Buffer.from('altered'),approved.id);
  assert.throws(()=>f.automation.startFlow(approved.id,{}),/摘要不符/);
  const before=f.automation.schedules().find(s=>s.id===schedule);f.automation.tick(before.next);
  const after=f.automation.schedules().find(s=>s.id===schedule);assert.equal(after.enabled,0);assert.match(after.note,/已暂停/);
  const skipped=f.automation.recent()[0];
  assert.equal(skipped.scheduleReason,'source-unavailable');
  assert.equal(skipped.scheduledFor,new Date(before.next).toISOString());
  assert.equal(skipped.flowReceipt,undefined);
  f.automation.removeSchedule(schedule);
  assert.deepEqual(f.invoked,[]);
  const x=f.automation.commands().find(x=>x.plugin+'/'+x.command===first);
  f.automation.grant(x.plugin,x.command,x.version,x.digest,true);
  assert.throws(()=>f.automation.startFlow(approved.id,{}),/未授权/);
  await assert.rejects(f.automation.createCsvFlow('未授权',first,'local.commerce-dashboard/summarize-csv',csv),/未授权/);
  assert.equal(f.automation.removeFlow(approved.id),true);
  assert.equal(f.catalog.db.prepare('SELECT COUNT(*) AS n FROM auto_flow_csv_sources').get().n,0);
});

test('a changed intermediate artifact blocks the consumer before the next step starts',async t=>{
  const f=await fixture(t,{corruptHandoff:true});
  const approved=await f.automation.createCsvFlow('经营快照',first,second,csv);
  const run=await f.done(f.automation.startFlow(approved.id,{}));
  assert.equal(run.status,'failed');
  assert.match(run.note,/文件产物不合法/);
  assert.deepEqual(f.invoked.map(x=>x[2]),['clean-managed']);
  assert.equal(f.catalog.records('local.commerce-dashboard').length,0);
});

test('a scheduled bound CSV flow runs at its due time and produces the pinned report without CLI or model',async t=>{
  const f=await fixture(t);
  await f.bridge.stop();
  const approved=await f.automation.createCsvFlow('经营快照',first,second,csv);
  const id=await f.automation.createSchedule(approved.id,2,{}, {enabled:false});
  const initial=f.automation.schedules().find(s=>s.id===id);
  f.automation.tick(initial.next);
  assert.equal(f.automation.recent().length,0);
  f.automation.setSchedule(id,true);
  const next=f.automation.schedules().find(s=>s.id===id).next;
  f.automation.tick(next-1);
  assert.equal(f.automation.recent().length,0);
  f.automation.tick(next);
  const started=f.automation.recent()[0];
  assert.equal(started.source,'schedule');assert.equal(started.schedule,id);
  const terminal=await f.done(started.id);
  assert.equal(terminal.status,'succeeded',terminal.note);
  assert.equal(terminal.result.netMinor,10000);
  assert.equal(terminal.csv_digest,approved.digest);
  assert.equal(f.automation.schedules().find(s=>s.id===id).next,next+120000);
  assert.deepEqual(f.invoked.map(x=>x[2]),['clean-managed','snapshot-csv']);
});

test('an approved live CSV revalidates consent, reads in-place revisions on scheduled ticks and records the actual input hash',async t=>{
  const f=await fixture(t);
  const path=join(await realpath(f.root),'source.csv');
  await writeFile(path,csv);
  const initial=await prepareLiveCsv(path);
  const updated=Buffer.from(csv.toString().replace('60.00','80.00'));
  await writeFile(path,updated);
  await assert.rejects(f.automation.createLiveCsvFlow('审批已过期',first,second,initial),/确认期间/);
  assert.deepEqual(f.automation.flows(),[]);
  const approved=await f.automation.createLiveCsvFlow('持续更新',first,second,await prepareLiveCsv(path));
  assert.equal(approved.digest,sha(updated));
  const list=f.automation.flows();
  assert.equal(list[0].source.mode,'live');
  assert.doesNotMatch(JSON.stringify(list),/source\.csv/);

  const cliList=await f.cli(['flows']);
  assert.equal(cliList.code,0,cliList.err);
  assert.deepEqual(cliList.data,[]);
  const direct=await f.cli(['flow',approved.id],{});
  assert.equal(direct.code,1);assert.match(direct.err,/只允许工作台/);
  assert.throws(()=>f.automation.startFlow(approved.id,{csvFile:'/outside.csv'}),/只能由桌面/);
  assert.deepEqual(f.automation.recent(),[]);

  const desktop=await f.done(f.automation.startFlow(approved.id,{}));
  assert.equal(desktop.status,'succeeded',desktop.note);
  assert.equal(desktop.result.netMinor,12000);
  assert.equal(desktop.csv_digest,sha(updated));
  const schedule=await f.automation.createSchedule(approved.id,1,{});
  const restored=Buffer.from(csv.toString().replace('60.00','90.00'));
  await writeFile(path,restored);
  let due=f.automation.schedules().find(x=>x.id===schedule).next;
  f.automation.tick(due);
  const run=f.automation.recent()[0];
  assert.equal(run.source,'schedule');
  const terminal=await f.done(run.id);
  assert.equal(terminal.status,'succeeded',terminal.note);
  assert.equal(terminal.result.netMinor,13000);
  assert.equal(terminal.csv_digest,sha(restored));
  assert.equal(terminal.plugin_versions.length,2);

  const replacement=join(f.root,'replacement.csv');
  await writeFile(replacement,csv);
  await rename(replacement,path);
  due=f.automation.schedules().find(x=>x.id===schedule).next;
  f.automation.tick(due);
  const failed=await f.done(f.automation.recent()[0].id);
  assert.equal(failed.status,'failed');
  assert.equal(failed.failure_code,'preflight');
  assert.equal(failed.csv_digest,undefined);
  assert.doesNotMatch(failed.note,/source\.csv/);
  assert.match(failed.note,/重新绑定/);
  const paused=f.automation.schedules().find(x=>x.id===schedule);
  assert.equal(paused.enabled,0);assert.match(paused.note,/已暂停/);
  assert.equal(f.invoked.length,4);
  assert.equal(paused.sourceRejected,1);
  assert.equal(f.automation.flows().find(x=>x.id===approved.id).available,true);
  assert.throws(()=>f.automation.setSchedule(schedule,true),/重新绑定/);
  const rebound=await f.automation.createLiveCsvFlow('重新绑定订单',first,second,await prepareLiveCsv(path));
  await assert.rejects(f.automation.copySchedule(schedule,approved.id),/新建/);
  const copy=await f.automation.copySchedule(schedule,rebound.id);
  const copyState=f.automation.schedules().find(p=>p.id===copy);
  assert.equal(copyState.flow,rebound.id);assert.equal(copyState.minutes,paused.minutes);
  assert.equal(copyState.enabled,0);assert.equal(copyState.sourceRejected,0);
  const check=await f.done(f.automation.startFlow(rebound.id,{}));
  assert.equal(check.status,'succeeded',check.note);assert.equal(check.csv_digest,sha(csv));
  f.automation.setSchedule(copy,true);
  f.automation.tick(f.automation.schedules().find(p=>p.id===copy).next);
  const resumed=await f.done(f.automation.recent().find(r=>r.schedule===copy).id);
  assert.equal(resumed.status,'succeeded',resumed.note);assert.equal(resumed.csv_digest,sha(csv));
  assert.equal(f.automation.schedules().find(p=>p.id===schedule).enabled,0);
  f.automation.removeSchedule(copy);
  f.automation.removeFlow(rebound.id);
  f.automation.removeSchedule(schedule);
  assert.equal(f.automation.removeFlow(approved.id),true);
  assert.equal(f.catalog.db.prepare('SELECT COUNT(*) AS n FROM auto_flow_live_csv').get().n,0);
});

test('live CSV source refuses linked files and invalid UTF-8 before dispatch', {skip:process.platform==='win32'},async t=>{
  const f=await fixture(t);
  const root=await realpath(f.root),path=join(root,'orders.csv'),alias=join(root,'alias.csv');
  await writeFile(path,csv);
  await symlink(path,alias);
  await assert.rejects(prepareLiveCsv(alias),/文件链接/);
  await rm(alias);
  await link(path,alias);
  await assert.rejects(prepareLiveCsv(path),/不可读取/);
  await rm(alias);
  const approved=await f.automation.createLiveCsvFlow('持续更新',first,second,await prepareLiveCsv(path));
  await writeFile(path,Buffer.from([0xff,0x61]));
  const failed=await f.done(f.automation.startFlow(approved.id,{}));
  assert.equal(failed.status,'failed');assert.match(failed.note,/UTF-8/);
  assert.deepEqual(f.invoked,[]);
});

test('a previously interrupted live plan remains paused on process restart',async t=>{
  const f=await fixture(t);
  const path=join(await realpath(f.root),'orders.csv');
  await writeFile(path,csv);
  const flow=await f.automation.createLiveCsvFlow('持续更新',first,second,await prepareLiveCsv(path));
  const id=await f.automation.createSchedule(flow.id,1,{});
  f.catalog.db.prepare("INSERT INTO auto_runs(id,source,status,target,flow,schedule,started) VALUES('interrupted','schedule','running',?,?,?,?)")
    .run('持续更新',flow.id,id,new Date().toISOString());
  const restarted=new Automation(f.catalog,{});
  assert.equal(restarted.status('interrupted').status,'interrupted');
  const plan=restarted.schedules().find(p=>p.id===id);
  assert.equal(plan.enabled,0);assert.match(plan.note,/上次运行中断/);
  restarted.tick(plan.next);
  assert.equal(restarted.recent().length,1);
});


test('real CLI exports only its verified file receipt and never overwrites an output',async t=>{
  const f=await fixture(t),source=join(f.root,'source.csv'),out=join(f.root,'verified.json');
  await writeFile(source,csv);
  const about=await f.cli(['describe','local.commerce-dashboard','snapshot-csv']);
  assert.equal(about.code,0,about.err);
  const run=await f.cli(['run','local.commerce-dashboard','snapshot-csv','--expect-version',about.data.version,'--csv-file',source,'--wait','8'],{});
  assert.equal(run.code,0,run.err);
  assert.equal(run.data.status,'succeeded');
  assert.equal(run.data.plugin_versions[0].version,about.data.version);
  assert.ok(run.data.fileArtifact.name.endsWith('.json'));
  assert.equal(run.data.fileArtifact.type,'commerce.snapshot');
  assert.equal(Object.hasOwn(run.data.fileArtifact,'runDirectory'),false);
  const outArgs=['artifact',run.data.id,'--out',out];
  const result=await f.cli(outArgs);
  assert.equal(result.code,0,result.err);
  const bytes=await readFile(out);
  assert.equal(sha(bytes),run.data.fileArtifact.sha256);
  assert.equal(result.data.bytes,bytes.length);
  const portable=await loadPortableSnapshot(bytes,JSON.stringify(run.data));
  assert.equal(portable.receiptMatched,true);
  assert.equal(portable.record.rows.length,4);
  assert.equal(portable.sha256,result.data.sha256);
  assert.deepEqual((await loadPortableSnapshot(bytes,JSON.stringify(result.data))).record,portable.record);
  const collision=await f.cli(['--json',...outArgs]);
  assert.match(collision.err,/OUTPUT_EXISTS/);
  assert.deepEqual(await readFile(out),bytes);
  const desktopFlow=await f.automation.createCsvFlow('桌面源',first,second,csv);
  const desktopRun=await f.done(f.automation.startFlow(desktopFlow.id,{},'desktop'));
  const hidden=await f.cli(['--json','artifact',desktopRun.id,'--out',out]);
  assert.match(hidden.err,/ARTIFACT_UNAVAILABLE/);
  f.automation.setPluginCliEnabled('local.commerce-dashboard',false);
  assert.match((await f.cli(outArgs)).err,/CLI 调用已关闭/);
  f.automation.setPluginCliEnabled('local.commerce-dashboard',true);
  const child=f.catalog.records('local.commerce-dashboard').find(r=>r.artifact_digest===run.data.fileArtifact.sha256&&r.status==='succeeded');
  const cliChild=f.catalog.db.prepare('SELECT child FROM auto_runs WHERE id=?').get(run.data.id).child;
  const original=join(await managedRunDir(f.root,cliChild),run.data.fileArtifact.name);
  assert.ok(child);
  await writeFile(original,'tampered payload');
  const target=join(f.root,'must-not-write.json');
  const bad=await f.cli(['--json','artifact',run.data.id,'--out',target]);
  assert.match(bad.err,/ARTIFACT_CHANGED/);
  await assert.rejects(lstat(target),{code:'ENOENT'});
});

test('scheduled CSV flow traces due time, overlap, late wake and offline startup, and copies a receipt for the final artifact',async t=>{
  let now=Date.parse('2026-12-02T08:00:00.000Z');
  const f=await fixture(t,{clock:()=>now});
  const flow=await f.automation.createCsvFlow('经营快照',first,second,csv);
  const id=await f.automation.createSchedule(flow.id,1,{});
  const next=()=>f.automation.schedules().find(s=>s.id===id).next;
  const stamp=x=>new Date(x).toISOString();
  let due=next();
  now=due+1200;
  f.automation.tick(now);
  const launched=f.automation.recent()[0];
  assert.equal(launched.scheduledFor,stamp(due));
  assert.equal(launched.started,stamp(now));
  assert.equal(launched.flowReceipt,undefined);
  await f.done(launched.id);
  const {flowReceipt:receipt}=f.automation.recent().find(r=>r.id===launched.id);
  assert.equal(receipt.id,launched.id);
  assert.equal(receipt.schedule,id);
  assert.equal(receipt.scheduledFor,stamp(due));
  assert.equal(receipt.csv_digest,sha(csv));
  assert.equal(receipt.plugin_versions.length,2);
  assert.equal(receipt.fileArtifact.type,'commerce.snapshot');
  const final=f.catalog.records('local.commerce-dashboard').find(r=>r.artifact_digest===receipt.fileArtifact.sha256);
  const {bytes}=await readManagedFile(await managedRunDir(f.root,final.id),receipt.fileArtifact.name);
  assert.equal((await loadPortableSnapshot(bytes,JSON.stringify(receipt))).receiptMatched,true);
  assert.equal((await f.cli(['result',launched.id])).code,1);
  assert.equal(f.automation.status(launched.id,null,{result:true}).fileArtifact,undefined);
  assert.doesNotMatch(JSON.stringify(receipt),/Private note|runDirectory|[\\/]tmp[\\/]/);

  due=next();
  now=due-100;
  const manual=f.automation.startFlow(flow.id,{});
  assert.equal(f.automation.status(manual).scheduledFor,undefined);
  now=due+100;
  f.automation.tick(now);
  const skip=(a,reason,planned,observed)=>{
    const run=a.recent().find(r=>r.schedule===id);
    assert.equal(run.status,'skipped');
    assert.equal(run.scheduleReason,reason);
    assert.equal(run.scheduledFor,stamp(planned));
    assert.equal(run.started,stamp(observed));
    assert.equal(run.flowReceipt,undefined);
    return run;
  };
  skip(f.automation,'overlap',due,now);
  await f.done(manual);
  assert.equal(f.invoked.length,4);

  due=next();
  now=due+6000;
  f.automation.tick(now);
  const late=skip(f.automation,'late-wake',due,now);
  // Rows created before the new trace fields must not claim inferred timestamps or reasons.
  f.catalog.db.prepare('UPDATE auto_runs SET scheduled_for=NULL,schedule_reason=NULL WHERE id=?').run(late.id);

  due=next();
  now=due+15000;
  const restarted=new Automation(f.catalog,f.queue,{clock:()=>now});
  skip(restarted,'offline-window',due,now);
  const legacy=restarted.recent().find(r=>r.id===late.id);
  assert.equal(legacy.scheduledFor,undefined);
  assert.equal(legacy.scheduleReason,undefined);
  assert.equal(legacy.note,late.note);
  assert.equal(f.invoked.length,4);
});
