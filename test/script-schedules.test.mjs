import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,symlink,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createScriptSchedules} from '../app/script-schedules.mjs';
import {runScheduledScript} from '../app/script-schedule-runner.mjs';
import {pythonStatus} from '../app/runner.mjs';

const minute=60_000;
async function setup(t,{runScript,resolvePython}={}){
  const root=await mkdtemp(join(tmpdir(),'cap-tool-script-'));
  let now=Date.UTC(2026,0,1);
  let service;
  const databasePath=join(root,'schedule.sqlite');
  const dataRoot=join(root,'scripts');
  const options={databasePath,dataRoot,clock:()=>now,runScript,resolvePython};
  t.after(async()=>{await service?.stop();service?.close();await rm(root,{recursive:true,force:true});});
  function reopen(){service?.close();service=createScriptSchedules(options);return service;}
  async function stage(name='local.js',content='console.log("original script");'){
    const file=join(root,name);await writeFile(file,content);return [await service.stageFile(file),file];
  }
  async function add(name='Example',intervalMinutes=1,nameWithExt='local.js',content){
    const [source]=await stage(nameWithExt,content);
    return service.create({name,sourceId:source.id,intervalMinutes,originConversationId:'160908c6-a22e-4cc1-9f96-cc0adf836160'});
  }
  reopen();
  return {get service(){return service;},stage,add,root,databasePath,reopen,advance:milliseconds=>{now+=milliseconds;}};
}

test('imports exact approved JS bytes, starts disabled and persists metadata and output',async t=>{
  const x=await setup(t);
  const [source,path]=await x.stage();
  await writeFile(path,'throw Error("changed file");');
  assert.throws(()=>x.service.create({name:'Bad',sourceId:source.id,intervalMinutes:0}),/运行间隔/);
  const schedule=x.service.create({name:'Daily',sourceId:source.id,intervalMinutes:10});
  assert.equal(schedule.enabled,false);assert.equal(schedule.nextRunAt,null);assert.equal(schedule.sha256,source.sha256);
  assert.throws(()=>x.service.create({name:'Second',sourceId:source.id,intervalMinutes:1}),/重新选择/);
  const run=await x.service.runNow(schedule.id);
  assert.equal(run.status,'succeeded',run.error);assert.match(run.output,/original script/);
  assert.equal(x.reopen().recent(schedule.id)[0].id,run.id);
  x.service.remove(schedule.id);
  assert.equal(x.service.recent(schedule.id).length,1);
});

test('rejects source links, invalid UTF-8, unsupported and oversized sources',async t=>{
  const x=await setup(t);
  const [,path]=await x.stage();
  if(process.platform!=='win32'){
    const link=join(x.root,'alias.js');
    await symlink(path,link);
    await assert.rejects(x.service.stageFile(link),/不支持链接/);
  }
  await assert.rejects(x.stage('wrong.txt','x'),/仅支持/);
  await assert.rejects(x.stage('invalid.py',Buffer.from([0xff])),/UTF-8/);
  await assert.rejects(x.stage('large.js',Buffer.alloc(256*1024+1,65)),/256 KB/);
  const [source]=await x.stage();
  x.advance(21*minute);
  assert.throws(()=>x.service.create({name:'Expired',sourceId:source.id,intervalMinutes:1}),/重新选择/);
});

test('scheduled operation is serialized, conflicts are skipped, missed restart intervals do not replay',async t=>{
  let release;let starts=0;
  const x=await setup(t,{runScript:async()=>{starts++;return new Promise(r=>{release=r;});}});
  const first=await x.add('First'), second=await x.add('Second');
  x.service.setEnabled(first.id,true);x.service.setEnabled(second.id,true);
  assert.throws(()=>x.service.setInterval(first.id,2),/暂停/);
  x.advance(minute);x.service.tick();assert.equal(x.service.busy,true);
  const overlap=x.service.recent(second.id)[0];
  assert.equal(overlap.status,'skipped');assert.equal(overlap.scheduleReason,'overlap');
  assert.equal(overlap.scheduledFor,new Date(Date.UTC(2026,0,1)+minute).toISOString());
  assert.throws(()=>x.service.runNow(second.id),/已有脚本/);
  while(!release)await new Promise(r=>setTimeout(r,5));
  release({status:'failed',error:'test failure'});
  while(x.service.busy)await new Promise(r=>setTimeout(r,5));
  x.service.tick();assert.equal(starts,1);
  assert.equal(x.service.recent(first.id)[0].status,'failed');
  x.advance(10*minute);
  x.reopen();
  const missed=x.service.recent(first.id)[0];
  assert.equal(missed.status,'skipped');assert.equal(missed.scheduleReason,'offline-window');
  assert.equal(missed.scheduledFor,new Date(Date.UTC(2026,0,1)+2*minute).toISOString());
  assert.equal(x.service.recent(second.id)[0].status,'skipped');
  assert.equal(starts,1);
  x.service.setEnabled(first.id,false);assert.equal(x.service.setInterval(first.id,3).intervalMinutes,3);
});

test('detects modified stored bytes and quarantines prior unconfirmed execution on restart',async t=>{
  let executed=0;
  const x=await setup(t,{runScript:async()=>{executed++;return {status:'succeeded'};}});
  const first=await x.add('Tampered');
  let db=new DatabaseSync(x.databasePath);
  db.prepare('UPDATE script_schedules SET source=? WHERE id=?').run(Buffer.from('changed'),first.id);
  db.close();
  assert.equal((await x.service.runNow(first.id)).status,'failed');
  assert.equal(x.service.list()[0].reviewRequired,true);
  assert.throws(()=>x.service.runNow(first.id),/核对/);
  const second=await x.add('Interrupted');
  x.service.setEnabled(second.id,true);
  db=new DatabaseSync(x.databasePath);
  db.prepare("INSERT INTO script_runs(id,schedule_id,trigger,status,started_at) VALUES ('lost',?,'manual','running',?)")
    .run(second.id,Date.UTC(2026,0,1));
  db.close();
  x.reopen();
  assert.equal(x.service.recent(second.id)[0].status,'interrupted');
  const recovered=x.service.list().find(s=>s.id===second.id);
  assert.equal(recovered.enabled,false);assert.equal(recovered.reviewRequired,true);assert.equal(executed,0);
  x.service.setEnabled(second.id,true);
  assert.equal((await x.service.runNow(second.id)).status,'succeeded');
});

test('explicit cancel and app stop settle tracked runs without relaunch',async t=>{
  const x=await setup(t);
  const plan=await x.add('Long task',1,'long.js','setInterval(()=>{}, 1000);');
  const job=x.service.runNow(plan.id);
  const run=x.service.recent(plan.id)[0];
  assert.equal(run.status,'running');assert.equal(x.service.cancel('wrong'),false);
  assert.equal(x.service.cancel(run.id),true);assert.equal(x.service.cancel(run.id),false);
  assert.equal((await job).status,'cancelled');
  const next=x.service.runNow(plan.id);
  await x.service.stop();
  assert.equal((await next).status,'interrupted');
  assert.equal(x.service.list()[0].reviewRequired,true);
});

test('runs ESM and available Python, captures exceptions and enforces output/timeout bounds',async t=>{
  const x=await setup(t);
  const es=await x.add('Module',1,'main.mjs','import assert from "node:assert"; assert(true);console.log("module")');
  assert.match((await x.service.runNow(es.id)).output,/module/);
  const output=await runScheduledScript({source:Buffer.from('console.log("x".repeat(45000))'),
    extension:'.cjs',workDir:x.root,signal:new AbortController().signal});
  assert.equal(output.status,'succeeded');assert.match(output.output,/输出已截断/);assert(output.output.length<33_000);
  const timed=await runScheduledScript({source:Buffer.from('setInterval(()=>{},1000)'),
    extension:'.js',workDir:x.root,signal:new AbortController().signal,timeoutMs:500});
  assert.equal(timed.status,'timed_out',timed.error);
  const pyStatus=await pythonStatus();
  if(!pyStatus.ok){t.diagnostic('未找到 Python，本机跳过 Python 实跑');return;}
  const python=await x.add('Python',1,'main.py','print("python script 中文")');
  const run=await x.service.runNow(python.id);
  assert.equal(run.status,'succeeded',run.error);assert.match(run.output,/python script 中文/);
});

test('cancels an already running process and reports the output it produced',async t=>{
  const x=await setup(t);
  const plan=await x.add('Ready',1,'example.js',
    'require("node:fs").writeFileSync("started","yes"); console.log("started"); setInterval(()=>{},1000);');
  const done=x.service.runNow(plan.id);
  const {id}=x.service.recent(plan.id)[0];
  const marker=join(x.root,'scripts','runs',id,'started');
  const {access}=await import('node:fs/promises');
  const until=Date.now()+(process.platform==='win32'?12_000:2_000);
  let started=false;
  while(Date.now()<until){
    if(await access(marker).then(()=>true,()=>false)){started=true;break;}
    if(!x.service.busy)break;
    await new Promise(r=>setTimeout(r,20));
  }
  if(!started){x.service.cancel(id);await done;}
  assert.equal(started,true,'verified process had reached its script body');
  await new Promise(r=>setTimeout(r,30));
  assert.equal(x.service.cancel(id),true);
  const result=await done;
  assert.equal(result.status,'cancelled');assert.match(result.output,/started/);
});

test('calendar scripts fire on selected weekdays and do not replay missed ticks',async t=>{
  let ran=0;
  const x=await setup(t,{runScript:async()=>{ran++;return {status:'succeeded'};}});
  const [source]=await x.stage();
  const calendar={time:'09:00',weekdays:[1,3,5]};
  const planned=x.service.create({name:'Local time',sourceId:source.id,calendar});
  assert.equal(planned.intervalMinutes,null);
  assert.deepEqual(planned.calendar,calendar);
  const first=Date.parse(x.service.setEnabled(planned.id,true).nextRunAt);
  assert.equal(new Date(first).getHours(),9);
  assert.ok(calendar.weekdays.includes(new Date(first).getDay()));
  x.advance(first-Date.UTC(2026,0,1));x.service.tick();
  for(let i=0;x.service.busy&&i<100;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(x.service.recent(planned.id)[0].status,'succeeded');
  assert.equal(x.service.recent(planned.id)[0].trigger,'schedule');assert.equal(ran,1);
  const next=Date.parse(x.service.list()[0].nextRunAt);
  x.advance(next-first+minute);x.service.tick();
  assert.equal(x.service.recent(planned.id)[0].status,'skipped');
  assert.equal(x.service.recent(planned.id)[0].scheduleReason,'late-wake');
  assert.equal(x.service.recent(planned.id)[0].scheduledFor,new Date(next).toISOString());
  assert.equal(ran,1);
  x.advance(8*24*60*minute);x.reopen();
  assert.equal(x.service.recent(planned.id)[0].status,'skipped');
  assert.equal(ran,1);
  x.service.setEnabled(planned.id,false);
  const edited=x.service.setTiming(planned.id,{intervalMinutes:17});
  assert.equal(edited.calendar,null);assert.equal(edited.intervalMinutes,17);
});

test('calendar time zone changes recompute future wall time without firing the old instant',async t=>{
  const saved=process.env.TZ;
  try{
    process.env.TZ='Etc/UTC';
    const x=await setup(t,{runScript:async()=>{throw Error('old time zone must not run');}});
    const [source]=await x.stage();
    const task=x.service.create({name:'Zone',sourceId:source.id,calendar:{time:'09:00',weekdays:[0,1,2,3,4,5,6]}});
    const previous=x.service.setEnabled(task.id,true).nextRunAt;
    assert.equal(previous,'2026-01-01T09:00:00.000Z');
    process.env.TZ='Asia/Shanghai';
    x.advance(9*60*minute);
    x.service.tick();
    assert.equal(x.service.list()[0].nextRunAt,'2026-01-02T01:00:00.000Z');
    assert.equal(x.service.recent(task.id).length,0);
  }finally{
    if(saved===undefined)delete process.env.TZ;
    else process.env.TZ=saved;
  }
});

test('opening the previous schema preserves legacy interval tasks',async t=>{
  const x=await setup(t);
  const task=await x.add('Legacy',13);
  const legacy=await x.service.runNow(task.id);
  const next=x.service.setEnabled(task.id,true).nextRunAt;
  x.service.close();
  const oldDb=new DatabaseSync(x.databasePath);
  oldDb.exec('ALTER TABLE script_schedules DROP COLUMN calendar; ALTER TABLE script_runs DROP COLUMN stdout; ALTER TABLE script_runs DROP COLUMN stderr; ALTER TABLE script_runs DROP COLUMN scheduled_for; ALTER TABLE script_runs DROP COLUMN schedule_reason');
  oldDb.close();
  x.reopen();
  const restored=x.service.list()[0];
  assert.equal(restored.id,task.id);
  assert.equal(restored.calendar,null);
  assert.equal(restored.intervalMinutes,13);
  assert.equal(restored.nextRunAt,next);
  assert.equal(restored.enabled,true);
  const prior=x.service.recent(task.id)[0];
  assert.equal(prior.output,legacy.output);assert.equal(prior.stdout,null);assert.equal(prior.stderr,null);assert.equal(prior.scheduledFor,null);assert.equal(prior.scheduleReason,null);
});

test('manual tasks need no schedule, survive restart and record only explicit runs',async t=>{
  const x=await setup(t);
  const [source]=await x.stage('manual.mjs','console.log("manual fixture");');
  assert.throws(()=>x.service.create({name:'Bad',sourceId:source.id,manualOnly:true,intervalMinutes:2}),/不能指定/);
  const row=x.service.create({name:'On demand',sourceId:source.id,manualOnly:true});
  assert.equal(row.manualOnly,true);assert.equal(row.enabled,false);
  assert.equal(row.intervalMinutes,null);assert.equal(row.nextRunAt,null);
  assert.throws(()=>x.service.setEnabled(row.id,true),/仅手动/);
  x.advance(10*minute);x.reopen().tick();assert.deepEqual(x.service.recent(row.id),[]);
  for(let i=0;i<2;i++){
    const result=await x.service.runNow(row.id);
    assert.equal(result.status,'succeeded',result.error);assert.equal(result.trigger,'manual');assert.match(result.output,/manual fixture/);
  }
  assert.equal(x.service.recent(row.id).length,2);
  x.service.setTiming(row.id,{intervalMinutes:5});
  assert.equal(x.service.list()[0].manualOnly,false);assert.equal(x.service.list()[0].enabled,false);
  x.service.setTiming(row.id,{manualOnly:true});
  assert.equal(x.service.list()[0].nextRunAt,null);
});

test('interrupted manual script requires a review acknowledgment without enabling a schedule',async t=>{
  const x=await setup(t,{runScript:async()=>({status:'succeeded'})});
  const [source]=await x.stage();
  const row=x.service.create({name:'Manual',sourceId:source.id,manualOnly:true});
  const db=new DatabaseSync(x.databasePath);
  db.prepare("INSERT INTO script_runs(id,schedule_id,trigger,status,started_at) VALUES ('lost-manual',?,'manual','running',?)").run(row.id,Date.UTC(2026,0,1));
  db.close();x.reopen();
  assert.throws(()=>x.service.runNow(row.id),/核对/);
  const result=await x.service.runNow(row.id,{acknowledgeReview:true});
  assert.equal(result.trigger,'manual');assert.equal(x.service.list()[0].reviewRequired,false);
  assert.equal(x.service.list()[0].enabled,false);
});

test('a five-field Cron script persists and runs once at its local due minute',async t=>{
  const x=await setup(t);
  const p=x.service.create({name:'Cron',sourceId:(await x.stage())[0].id,calendar:{cron:'*/2 * * * *'}});
  assert.deepEqual(p.calendar,{cron:'*/2 * * * *'});
  const armed=x.service.setEnabled(p.id,true);
  assert.equal(new Date(armed.nextRunAt).getMinutes()%2,0);
  const service=x.reopen();
  assert.deepEqual(service.list()[0].calendar,p.calendar);
  const clock=Date.UTC(2026,0,1);
  x.advance(Date.parse(armed.nextRunAt)-clock-1);service.tick();
  assert.equal(service.recent(p.id).length,0);
  x.advance(1);service.tick();
  while(service.busy)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(service.recent(p.id)[0].status,'succeeded');
  assert.equal(service.recent(p.id)[0].trigger,'schedule');
  assert.equal(Date.parse(service.list()[0].nextRunAt),Date.parse(armed.nextRunAt)+2*60_000);
});
