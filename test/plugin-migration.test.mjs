import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readFile,readdir,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {Catalog,inspect} from '../app/catalog.mjs';
import {PluginBackups} from '../app/plugin-backup.mjs';
import {Workshop} from '../app/workshop.mjs';

const sample=new URL('../examples/json-formatter/',import.meta.url);
const id='local.migration-test';
const step=(table='business')=>({from:1,to:2,operations:[{op:'addColumn',table,column:{name:'note',type:'TEXT'}}]});
const yes=async()=>true;
async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'cap-migrate-')),app=join(root,'app');
  let c=await new Catalog(app).open();
  t.after(async()=>{if(c.db.isOpen)c.db.close();await rm(root,{recursive:true,force:true});});
  const candidate=async(ver,schema,migrations,plugin=id)=>{
    const dir=join(root,ver);await cp(sample,dir,{recursive:true});
    const m=JSON.parse(await readFile(join(dir,'plugin.json'),'utf8'));
    await writeFile(join(dir,'plugin.json'),JSON.stringify({...m,id:plugin,version:ver,commands:m.commands.map(({automation,...command})=>command),storage:{sqlite:true,schemaVersion:schema,migrations}}));
    return dir;
  };
  const first=await candidate('1.0.0',1);
  await c.import(first);
  const path=await c.databasePath(id,{create:true});
  return {root,app,first,path,candidate,get c(){return c;},reopen:async()=>{c.db.close();return c=await new Catalog(app).open();}};
}
function db(path,fn){const s=new DatabaseSync(path,{enableDoubleQuotedStringLiterals:false});try{return fn(s);}finally{s.close();}}
test('approved migration copies WAL data and keeps independent writable rollback/resume generations',async t=>{
  const f=await fixture(t);
  const legacy=new DatabaseSync(f.path);
  t.after(()=>{if(legacy.isOpen)legacy.close();});
  legacy.exec("PRAGMA journal_mode=WAL; CREATE TABLE business(id INTEGER PRIMARY KEY, qty INTEGER); INSERT INTO business VALUES(1,8);");
  const dir=await f.candidate('2.0.0',2,[step()]);
  assert.equal((await f.c.import(dir)).stagedVersion,'2.0.0');
  assert.equal(f.c.get(id).active,'1.0.0');
  assert.throws(()=>f.c.activate(id,'2.0.0'),/业务库版本不同/);
  assert.equal(await f.c.activateDatabase(id,'2.0.0',{confirm:async()=>false}),null);
  assert.equal(await f.c.databasePath(id),f.path);
  assert.equal((await f.c.activationPlan(id,'2.0.0')).kind,'migrate');
  assert.equal((await f.c.activateDatabase(id,'2.0.0',{confirm:yes})).active,'2.0.0');
  legacy.close();
  const before=await f.c.databasePath(id);
  assert.notEqual(before,f.path);
  db(before,s=>{
    assert.equal(s.prepare('SELECT qty FROM business WHERE id=1').get().qty,8);
    assert.equal(s.prepare('PRAGMA user_version').get().user_version,2);
    s.exec("UPDATE business SET note='newer' WHERE id=1");
  });
  const backups=new PluginBackups(f.app),target={id,schema:2,generation:f.c.databaseGeneration(id)};
  const backup=join(f.root,'v2.capdb');
  assert.equal((await backups.export(target,backup)).userVersion,2);
  db(before,s=>s.exec("UPDATE business SET note='changed-after-backup' WHERE id=1"));
  await backups.restore(target,backup,yes);
  assert.equal(db(before,s=>s.prepare('SELECT note FROM business').get().note),'newer');
  await f.reopen();
  assert.equal(await f.c.databasePath(id),before);
  assert.equal((await f.c.activationPlan(id,'1.0.0')).kind,'rollback');
  await f.c.activateDatabase(id,'1.0.0',{confirm:yes});
  assert.equal(await f.c.databasePath(id),f.path);
  db(f.path,s=>s.exec('UPDATE business SET qty=99 WHERE id=1'));
  assert.equal((await f.c.activationPlan(id,'2.0.0')).kind,'resume');
  await f.c.activateDatabase(id,'2.0.0',{confirm:yes});
  assert.equal(db(await f.c.databasePath(id),s=>s.prepare('SELECT note,qty FROM business').get()).note,'newer');
  assert.equal(db(f.path,s=>s.prepare('SELECT qty FROM business').get().qty),99);
});
test('migration failure or active jobs leave old DB and release unchanged',async t=>{
  const f=await fixture(t);
  db(f.path,s=>s.exec('CREATE TABLE business(id INTEGER); INSERT INTO business VALUES(7);'));
  await f.c.import(await f.candidate('2.0.0',2,[step('missing')]));
  const run=f.c.begin(f.c.get(id),'format');
  await assert.rejects(f.c.activateDatabase(id,'2.0.0',{confirm:yes}),/排队或运行/);
  f.c.finish(run,'cancelled',null,null,[]);
  await assert.rejects(f.c.activateDatabase(id,'2.0.0',{confirm:yes}),/不是普通 SQLite 表/);
  assert.equal(f.c.get(id).active,'1.0.0');
  assert.equal(f.c.databaseGeneration(id),null);
  assert.deepEqual((await readdir(join(f.app,'plugin-data',id))).filter(x=>x.endsWith('.sqlite')),['plugin.sqlite']);
  assert.equal(db(f.path,s=>s.prepare('SELECT * FROM business').get().id),7);
});
test('platform rejects invalid commands, incompatible skips and missing rollback DB',async t=>{
  const f=await fixture(t);
  const bad=await f.candidate('2.0.0',2,[{...step(),operations:[{op:'dropTable',table:'business'}]}]);
  await assert.rejects(inspect(bad),/迁移声明/);
  await assert.rejects(f.c.import(await f.candidate('3.0.0',3,[step()])),/不兼容/);
  db(f.path,s=>s.exec('CREATE TABLE business(id INTEGER);'));
  await f.c.import(await f.candidate('2.1.0',2,[step()]));
  await f.c.activateDatabase(id,'2.1.0',{confirm:yes});
  await rename(f.path,f.path+'.missing');
  await assert.rejects(f.c.activateDatabase(id,'1.0.0',{confirm:yes}),/数据代缺失/);
  assert.equal(f.c.get(id).active,'2.1.0');
});
test('draft release with a valid upgrade path is registered without touching active data',async t=>{
  const f=await fixture(t);
  const w=await new Workshop(f.c,sample.pathname).open();
  const draftId=await w.openFromRelease(id),p=join(await w.folder(draftId),'plugin','plugin.json');
  const m=JSON.parse(await readFile(p,'utf8'));
  m.storage={sqlite:true,schemaVersion:2,migrations:[step()]};
  await writeFile(p,JSON.stringify(m));
  const review=await w.validate(draftId);
  assert.equal(review.impact.blocking,false);
  const placed=await w.publish(draftId,review.digest,yes);
  assert.equal(placed.stagedVersion,m.version);
  assert.equal(f.c.get(id).active,'1.0.0');
  assert.equal(f.c.databaseGeneration(id),null);
});
test('a forced exit after staging but before the catalog pointer commit cannot activate orphan data',async t=>{
  const f=await fixture(t);
  db(f.path,s=>s.exec('CREATE TABLE business(id INTEGER); INSERT INTO business VALUES(42);'));
  await f.c.import(await f.candidate('2.0.0',2,[step()]));
  const child=spawnSync(process.execPath,['--input-type=module','-e',
    `import {installGeneration} from ${JSON.stringify(new URL('../app/plugin-migration.mjs',import.meta.url).href)};
     const [root,id,plan]=process.argv.slice(1);
     await installGeneration(root,id,null,JSON.parse(plan),()=>process.exit(73));`,
    f.app,id,JSON.stringify([step()])],{encoding:'utf8'});
  assert.equal(child.status,73,child.stderr);
  const orphan=(await readdir(join(f.app,'plugin-data',id))).find(x=>x.startsWith('plugin-'));
  assert.ok(orphan);
  await f.reopen();
  assert.equal(f.c.get(id).active,'1.0.0');
  assert.equal(await f.c.databasePath(id),f.path);
  assert.equal(db(f.path,s=>s.prepare('SELECT id FROM business').get().id),42);
  await f.c.activateDatabase(id,'2.0.0',{confirm:yes});
  assert.notEqual(await f.c.databasePath(id),join(f.app,'plugin-data',id,orphan));
});
test('ordered migrations do not switch while an external process holds a write reservation',async t=>{
  const f=await fixture(t);
  const external=new DatabaseSync(f.path);
  try{
    external.exec("CREATE TABLE business(id INTEGER); INSERT INTO business VALUES(9); BEGIN IMMEDIATE;");
    const last={from:2,to:3,operations:[
      {op:'createTable',table:'flags',columns:[{name:'key',type:'TEXT',primaryKey:true}]},
      {op:'createIndex',table:'business',name:'ix_note',columns:['note']}
    ]};
    await f.c.import(await f.candidate('3.0.0',3,[last,step()]));
    assert.equal((await f.c.activationPlan(id,'3.0.0')).steps,2);
    await assert.rejects(f.c.activateDatabase(id,'3.0.0',{confirm:yes}),/正在使用/);
    assert.equal(f.c.get(id).active,'1.0.0');
    external.exec('ROLLBACK');
    await f.c.activateDatabase(id,'3.0.0',{confirm:yes});
    const next=await f.c.databasePath(id);
    db(next,s=>{
      assert.equal(s.prepare('PRAGMA user_version').get().user_version,3);
      assert.equal(s.prepare("SELECT name FROM sqlite_schema WHERE name='ix_note'").get().name,'ix_note');
      assert.equal(s.prepare("SELECT name FROM sqlite_schema WHERE name='flags'").get().name,'flags');
    });
    external.exec('BEGIN IMMEDIATE');
    await assert.rejects(f.c.activateDatabase(id,'1.0.0',{confirm:yes}),/正在使用/);
    assert.equal(f.c.get(id).active,'3.0.0');
  }finally{external.close();}
});
