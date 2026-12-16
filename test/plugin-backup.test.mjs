import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as sqlite from 'node:sqlite';
import {mkdtemp,mkdir,rm,readFile,writeFile,readdir,symlink,link,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PluginBackups} from '../app/plugin-backup.mjs';
import {RunQueue} from '../app/queue.mjs';

const target={id:'local.ledger',schema:1};
const supported=typeof sqlite.backup==='function';
const check=(name,fn)=>test(name,{skip:!supported&&'Node 22.16+ backup API required'},fn);

async function fixture(t){
  const temp=await mkdtemp(join(tmpdir(),'cap-business-db-')), root=join(temp,'workbench'), dir=join(root,'plugin-data',target.id);
  await mkdir(dir,{recursive:true});
  t.after(()=>rm(temp,{force:true,recursive:true}));
  return {root,dir,db:join(dir,'plugin.sqlite'),file:join(temp,'export.capdb'),backup:new PluginBackups(root)};
}
function create(file,{wal=false}={}){
  const db=new sqlite.DatabaseSync(file);
  if(wal)db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
  db.exec('PRAGMA user_version=7; CREATE TABLE ledger(id text primary key, amount integer);');
  db.prepare('INSERT INTO ledger VALUES(?,?)').run('sample',40);
  return db;
}
function amount(file){const db=new sqlite.DatabaseSync(file,{readOnly:true});try{return db.prepare('SELECT amount FROM ledger').get().amount;}finally{db.close();}}
check('snapshot includes committed uncheckpointed WAL; restore creates a separately reusable safety copy',async t=>{
  const f=await fixture(t), writer=create(f.db,{wal:true});
  let closed=false;t.after(()=>{if(!closed)writer.close();});
  const wal=await readFile(f.db+'-wal');
  assert.ok(wal.length>32);
  // Prove copying the main file alone would have lost this schema/data.
  const rawFile=join(f.dir,'main-only.sqlite');await writeFile(rawFile,await readFile(f.db));
  const wrong=new sqlite.DatabaseSync(rawFile,{readOnly:true});
  try{assert.throws(()=>wrong.prepare('SELECT amount FROM ledger').get(),/no such table/);}finally{wrong.close();}
  const info=await f.backup.export(target,f.file);assert.equal(info.userVersion,7);
  assert.equal(info.plugin,target.id);
  await assert.rejects(f.backup.export(target,f.file),/已存在/);
  writer.prepare('UPDATE ledger SET amount=90').run();writer.close();closed=true;
  assert.equal(await f.backup.restore(target,f.file,()=>false),null);
  assert.equal(amount(f.db),90);
  assert.equal(await f.backup.recoveryFolder(target),null);
  const out=await f.backup.restore(target,f.file,x=>{assert.equal(x.exists,true);return true;});
  assert.equal(out.safety,true);assert.equal(amount(f.db),40);
  const dir=await f.backup.recoveryFolder(target),[copy]=await readdir(dir);
  assert.equal((await f.backup.restore(target,join(dir,copy),()=>true)).safety,true);
  assert.equal(amount(f.db),90);
});
check('wrong plugin, declared schema, SQLite internal version, and tampered bytes never reach approval',async t=>{
  const f=await fixture(t);create(f.db).close();await f.backup.export(target,f.file);
  let calls=0;const confirm=()=>{calls++;return true;};
  await assert.rejects(f.backup.restore({id:'local.other',schema:1},f.file,confirm),/另一个插件/);
  await assert.rejects(f.backup.restore({...target,schema:2},f.file,confirm),/业务库版本/);
  const bad=join(f.dir,'bad.capdb'), content=await readFile(f.file);
  const forged=Buffer.from(content),idOffset=forged.indexOf(target.id,'ascii');
  assert.ok(idOffset>0);
  forged.write('local.shadow',idOffset,'ascii');await writeFile(bad,forged);
  await assert.rejects(f.backup.restore({id:'local.shadow',schema:1},bad,confirm),/内容校验失败/);
  content[content.length-1]^=1;await writeFile(bad,content);
  await assert.rejects(f.backup.restore(target,bad,confirm),/内容校验失败/);
  const db=new sqlite.DatabaseSync(f.db);
  db.exec('PRAGMA user_version=8; UPDATE ledger SET amount=91;');db.close();
  await assert.rejects(f.backup.restore(target,f.file,confirm),/内部版本/);
  assert.equal(amount(f.db),91);assert.equal(calls,0);
});
check('can restore to same installed plugin on a fresh device without an overwrite',async t=>{
  const f=await fixture(t);create(f.db).close();await f.backup.export(target,f.file);
  const root=join(f.root,'fresh');await mkdir(root);const b=new PluginBackups(root);
  const dest=join(root,'plugin-data',target.id,'plugin.sqlite');
  assert.equal((await b.restore(target,f.file,x=>{assert.equal(x.exists,false);return true;})).safety,false);
  assert.equal(amount(dest),40);
  const path=join(f.root,'newer');await mkdir(path);const c=new PluginBackups(path),fresh=join(path,'plugin-data',target.id,'plugin.sqlite');
  await assert.rejects(c.restore(target,f.file,()=>{
    const newer=create(fresh);newer.exec('UPDATE ledger SET amount=100;');newer.close();return true;
  }),/已出现/);
  assert.equal(amount(fresh),100);
});
check('locked restore cannot overwrite pending work; refused restore leaves original and safety copy',async t=>{
  const f=await fixture(t);create(f.db).close();await f.backup.export(target,f.file);
  const writer=new sqlite.DatabaseSync(f.db);
  try{
    writer.exec('PRAGMA journal_mode=WAL; UPDATE ledger SET amount=99; BEGIN IMMEDIATE; UPDATE ledger SET amount=600;');
    await assert.rejects(f.backup.restore(target,f.file,()=>true),/正在使用.*已保留/);
    writer.exec('ROLLBACK');
    assert.equal(amount(f.db),99);
    assert.equal((await readdir(await f.backup.recoveryFolder(target))).length,1);
  }finally{writer.close();}
});
check('paths outside managed and regular files only; backups cannot be exported into workbench',async t=>{
  const f=await fixture(t);create(f.db).close();
  await assert.rejects(f.backup.export(target,join(f.dir,'private.capdb')),/之外/);
  if(process.platform!=='win32'){
    await symlink(f.db,join(f.dir,'plugin.sqlite-wal'));
    await assert.rejects(f.backup.export(target,f.file),/辅助文件路径异常/);
  }
});
check('a partial fresh restore link is reconciled without deleting the live database',async t=>{
  const f=await fixture(t);create(f.db).close();
  const stage=join(f.dir,'.cap-restore-test01');await mkdir(stage);
  const leftover=join(stage,'publish.sqlite');await link(f.db,leftover);
  assert.equal((await stat(f.db)).nlink,2);
  await f.backup.export(target,f.file);
  assert.equal((await stat(f.db)).nlink,1);
  await assert.rejects(stat(leftover),{code:'ENOENT'});
  assert.equal(amount(f.db),40);
});
test('queue reports pending runs by exact plugin scope',()=>{
  const queue=new RunQueue({store:{begin:()=> 'id',finish(){}},run(){}});
  const id=queue.enqueue({id:'local.ledger'},'clean',{});
  assert.equal(queue.hasScope('local.ledger'),true);assert.equal(queue.hasScope('local.other'),false);
  assert.equal(queue.cancel(id,'local.ledger'),true);assert.equal(queue.hasScope('local.ledger'),false);
});
