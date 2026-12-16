import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import { Catalog } from '../app/catalog.mjs';
import { RunQueue } from '../app/queue.mjs';
import { Automation } from '../app/automation.mjs';

const plugin=(id,active='1.0.0')=>({id,active});
const schedule=(db,id,first,second)=> {
  db.prepare('INSERT INTO auto_flows VALUES(?,?,?,?)')
    .run(id,id,JSON.stringify({plugin:first}),JSON.stringify({plugin:second}));
  const next=Date.now()+120_000;
  db.prepare('INSERT INTO auto_schedules(id,flow,minutes,params,enabled,next,note) VALUES(?,?,?,?,?,?,?)').run(id,id,1,'{}',1,next,null);
};
const schedules=db=>Object.fromEntries(db.prepare('SELECT id,enabled FROM auto_schedules').all().map(r=>[r.id,r.enabled]));
async function setup(t) {
  const root=await mkdtemp(join(tmpdir(),'cap-run-interruptions-'));
  let db;
  t.after(async()=>{if(db?.isOpen)db.close();await rm(root,{recursive:true,force:true});});
  return async run=>{
    if(db?.isOpen)db.close();
    const catalog=await new Catalog(root).open();
    db=catalog.db;
    const queue=new RunQueue({store:catalog,run});
    const automation=new Automation(catalog,queue);
    return {catalog,db,queue,automation};
  };
}
async function drained(q){
  for(let i=0;i<100&&q.size;i++)await delay(10);
  assert.equal(q.size,0);
}

test('unconfirmed cleanup survives restart, blocks sibling but not unrelated jobs, and never resumes schedules',async t=>{
  const open=await setup(t), called=[];
  let {catalog,db,queue}=await open(async (input,job)=>{
    called.push(input);
    job.running();
    return input==='unsafe'?{status:'interrupted',reason:'cleanup-unconfirmed'}:{status:'succeeded'};
  });
  schedule(db,'first-step','guarded','safe');
  schedule(db,'second-step','safe','guarded');
  schedule(db,'unrelated','safe','safe');
  const first=queue.enqueue(plugin('guarded'),'work','unsafe');
  const waiting=queue.enqueue(plugin('guarded'),'work','queued');
  queue.enqueue(plugin('safe'),'work','unaffected');
  await drained(queue);
  assert.deepEqual(called,['unsafe','unaffected']);
  assert.equal(catalog.record(first).failure_code,'cleanup-unconfirmed');
  assert.equal(catalog.record(waiting).failure_code,'blocked-by-interruption');
  assert.deepEqual(schedules(db),{'first-step':0,'second-step':0,unrelated:1});
  ({catalog,db,queue}=await open(async (input,job)=>{called.push(input);job.running();return {status:'succeeded'};}));
  const q=queue.interruption('guarded');
  assert.deepEqual(q,{pluginId:'guarded',runId:first,reason:'cleanup-unconfirmed',recordedAt:catalog.record(first).ended});
  assert.throws(()=>queue.enqueue(plugin('guarded','2.0.0'),'work','still blocked'),/隔离/);
  assert.throws(()=>queue.acknowledgeInterruption('guarded',first,false),/核对/);
  assert.throws(()=>queue.acknowledgeInterruption('guarded','stale',true),/变更/);
  assert.equal(queue.acknowledgeInterruption('guarded',first,true),true);
  assert.equal(queue.isBlocked('guarded'),false);
  assert.deepEqual(called,['unsafe','unaffected']);
  assert.deepEqual(schedules(db),{'first-step':0,'second-step':0,unrelated:1});
  ({db,queue}=await open(async (input,job)=>{called.push(input);job.running();return {status:'succeeded'};}));
  assert.equal(queue.interruption('guarded'),null);
  assert.throws(()=>queue.acknowledgeInterruption('guarded',first,true),/变更/);
  queue.enqueue(plugin('guarded'),'work','intentionally resubmitted');
  await drained(queue);
  assert.deepEqual(called,['unsafe','unaffected','intentionally resubmitted']);
  assert.deepEqual(schedules(db),{'first-step':0,'second-step':0,unrelated:1});
});

test('restart quarantines launched jobs (including stopping), not queued or prelaunch jobs',async t=>{
  const open=await setup(t);
  let {catalog,db,queue}=await open(()=>assert.fail('must not replay'));
  const ids={};
  for(const name of ['queued','starting','early-stopping','running','late-stopping']){
    const id=ids[name]=catalog.begin(plugin(name),'run');
    if(name!=='queued')catalog.starting(id);
    if(name==='running'||name==='late-stopping')catalog.running(id);
    if(name.endsWith('stopping'))catalog.stopping(id);
    schedule(db,name,'unrelated',name);
  }
  ({catalog,db,queue}=await open(()=>assert.fail('must not replay')));
  for(const name of ['queued','starting','early-stopping']){
    assert.equal(queue.interruption(name),null);
    assert.match(catalog.record(ids[name]).error,/脚本未启动/);
  }
  for(const name of ['running','late-stopping']){
    assert.equal(queue.interruption(name).runId,ids[name]);
    assert.equal(queue.interruption(name).reason,'previous-session-interrupted');
    assert.match(catalog.record(ids[name]).error,/尚未确认结果/);
    assert.throws(()=>queue.enqueue(plugin(name),'run',{}),/隔离/);
  }
  assert.deepEqual(schedules(db),{queued:1,starting:1,'early-stopping':1,running:0,'late-stopping':0});
  assert.equal(queue.size,0);
});

test('opening a database left behind by a terminated real host process quarantines its active queue job',{skip:process.platform==='win32'},async t=>{
  const root=await mkdtemp(join(tmpdir(),'cap-run-interruptions-crash-'));
  let store;
  t.after(async()=>{if(store?.db.isOpen)store.db.close();await rm(root,{recursive:true,force:true});});
  const bootstrap=`
    import {Catalog} from ${JSON.stringify(new URL('../app/catalog.mjs',import.meta.url).href)};
    import {RunQueue} from ${JSON.stringify(new URL('../app/queue.mjs',import.meta.url).href)};
    const store=await new Catalog(process.argv[1]).open();
    const queue=new RunQueue({store,run:async(_,{running})=>{
      running();
      process.kill(process.pid,'SIGKILL');
    }});
    queue.enqueue({id:'crashed',active:'1.0.0'},'work',{});
  `;
  const child=spawnSync(process.execPath,['--input-type=module','-e',bootstrap,root],{timeout:10_000,encoding:'utf8'});
  assert.equal(child.signal,'SIGKILL',child.stderr);
  store=await new Catalog(root).open();
  const queue=new RunQueue({store,run:()=>assert.fail('must not replay')});
  const [old]=store.records('crashed');
  assert.ok(old.begun_at);
  assert.equal(old.status,'interrupted');
  assert.equal(queue.interruption('crashed').runId,old.id);
});
