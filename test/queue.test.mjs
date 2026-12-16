import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { Catalog } from '../app/catalog.mjs';
import { RunQueue } from '../app/queue.mjs';
import { findPython } from '../app/runner.mjs';

const plugin=(id,active='1.0.0')=>({id,active});
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'cap-queue-'));
  let store=await new Catalog(dir).open();
  t.after(async()=>{if(store.db.isOpen)store.db.close();await rm(dir,{recursive:true,force:true});});
  return {store,reopen:async()=>{store.db.close();store=await new Catalog(dir).open();return store;}};
}
async function until(fn){
  for(let i=0;i<100;i++){if(fn())return;await delay(10);}
  assert.fail('queue did not reach expected state');
}
test('two concurrent plugins, per-plugin FIFO, scoped queued cancellation, and no payload persisted',async t=>{
  const {store}=await fixture(t), gate=new Map(), began=[];
  const queue=new RunQueue({store,parallel:2,maxWaiting:2,run:async(payload,job)=>{
    assert.equal(job.running(),true);
    began.push(payload.value);
    await new Promise(r=>gate.set(payload.value,r));
    return {status:'succeeded',data:{ok:true}};
  }});
  const a=queue.enqueue(plugin('a'),'run',{value:'A1',privateText:'not-for-history'});
  const a2=queue.enqueue(plugin('a','1.1.0'),'run',{value:'A2'});
  const b=queue.enqueue(plugin('b'),'run',{value:'B1'});
  const c=queue.enqueue(plugin('c'),'run',{value:'C1'});
  assert.equal(store.record(a).status,'queued');assert.equal(store.record(a2).version,'1.1.0');
  assert.throws(()=>queue.enqueue(plugin('c'),'run',{}),/队列已满/);
  await until(()=>gate.size===2);
  assert.deepEqual(began,['A1','B1']);
  assert.equal(queue.cancel(c,'a'),false);
  assert.equal(queue.cancel(c,'c'),true);
  assert.equal(store.record(c).status,'cancelled');
  assert.equal(store.record(a2).status,'queued');
  gate.get('A1')();await until(()=>gate.has('A2'));
  gate.get('A2')();gate.get('B1')();
  await until(()=>queue.size===0);
  assert.equal(store.record(a).status,'succeeded');assert.equal(store.record(b).status,'succeeded');
  assert.ok(store.record(a).begun_at);
  assert.ok(!JSON.stringify(store.records()).includes('not-for-history'));
});
test('stop during preparation does not start the runner; runner-first timeout is retained',async t=>{
  const {store}=await fixture(t);let unblock,prepared=false;
  const queue=new RunQueue({store,run:async(_,job)=>{
    await new Promise(r=>{unblock=r;});
    prepared=job.running();
    return prepared?{status:'succeeded',data:{}}:{status:'cancelled'};
  }});
  const id=queue.enqueue(plugin('a'),'run',{});
  await until(()=>unblock);assert.equal(store.record(id).status,'starting');
  assert.equal(queue.cancel(id),true);assert.equal(store.record(id).status,'stopping');
  unblock();await until(()=>queue.size===0);assert.equal(prepared,false);assert.equal(store.record(id).status,'cancelled');
  const next=new RunQueue({store,run:async(_,job)=>{
    job.running();job.control.cancel=()=>false;
    await new Promise(r=>{unblock=r;});
    return {status:'timed_out',error:'first reason'};
  }});
  unblock=null;
  const two=next.enqueue(plugin('b'),'run',{});await until(()=>unblock);
  assert.equal(next.cancel(two),false);unblock();await until(()=>next.size===0);
  assert.equal(store.record(two).status,'timed_out');
});
test('restart distinguishes pending from unknown work and does not replay either',async t=>{
  const {store,reopen}=await fixture(t);
  const waiting=store.begin(plugin('a'),'queued-command');
  const starting=store.begin(plugin('a'),'starting-command');store.starting(starting);
  const running=store.begin(plugin('a'),'running-command');store.starting(running);store.running(running);
  const completed=store.begin(plugin('a'),'done-command');store.finish(completed,'succeeded',{ok:true},null,[]);
  const next=await reopen();
  assert.equal(next.record(waiting).status,'interrupted');assert.match(next.record(waiting).error,/脚本未启动/);
  assert.match(next.record(running).error,/尚未确认结果/);assert.equal(next.record(starting).status,'interrupted');
  assert.equal(next.record(completed).status,'succeeded');
  assert.ok(next.record(completed).result.ok);
  let invoked=0;new RunQueue({store:next,run:()=>{invoked++;}});
  const reopenedAgain=await reopen();assert.equal(invoked,0);assert.equal(reopenedAgain.records().length,4);
});
test('migrates actual v0.1.0 SQLite layout without overwriting history',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cap-legacy-'));
  const filename=join(dir,'workbench.sqlite');
  const db=new DatabaseSync(filename);
  db.exec(`CREATE TABLE runs(id TEXT PRIMARY KEY,plugin_id TEXT NOT NULL,version TEXT NOT NULL,command TEXT NOT NULL,status TEXT NOT NULL,started TEXT NOT NULL,ended TEXT,result TEXT,error TEXT,logs TEXT NOT NULL DEFAULT '[]');
  CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
  INSERT INTO settings VALUES('starterImported','1');
  INSERT INTO runs(id,plugin_id,version,command,status,started,result) VALUES ('old','a','1.0.0','run','succeeded','2026-11-01','{"count":1}');`);
  db.close();
  const next=await new Catalog(dir).open();t.after(async()=>{next.db.close();await rm(dir,{recursive:true,force:true});});
  assert.deepEqual(next.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(row=>row.version),[1,2,3,4]);
  assert.equal(next.record('old').result.count,1);
  assert.equal(next.getSetting('starterImported'),'1');
});
test('Python auto detection finds a later usable interpreter; explicit choice never falls back',async()=>{
  const one={version:[3,12,1],missing:['openpyxl']},two={version:[3,12,2],missing:[]};
  const options={candidates:['a','b'],required:['openpyxl'],probe:async path=>path==='a'?one:two};
  assert.equal((await findPython(options)).path,'b');
  const configured=await findPython({...options,configured:'a',candidates:['a']});
  assert.equal(configured.ok,false);
  assert.deepEqual(configured.missing,['openpyxl']);
});
