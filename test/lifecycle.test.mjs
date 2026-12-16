import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, cp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Catalog, inspect } from '../app/catalog.mjs';

const id='local.json-formatter';
const source=fileURLToPath(new URL('../examples/json-formatter',import.meta.url));

async function fixture(t){
  const temp=await mkdtemp(join(tmpdir(),'cap-lifecycle-')), root=join(temp,'data');
  let catalog=await new Catalog(root).open();
  t.after(async()=>{catalog?.db.close();await rm(temp,{recursive:true,force:true});});
  return {root, temp, get catalog(){return catalog;}, close(){catalog.db.close();catalog=null;},
    async reopen(){if(catalog)this.close();return catalog=await new Catalog(root).open();}};
}
async function variant(temp,version,change={}){
  const folder=join(temp,'variant-'+version);
  await cp(source,folder,{recursive:true});
  const path=join(folder,'plugin.json');
  const m=JSON.parse(await readFile(path,'utf8'));
  if(change.storage?.sqlite)m.commands=m.commands.map(({automation,...command})=>command);
  await writeFile(path,JSON.stringify({...m,version,...change}));
  return folder;
}
test('reversible uninstall protects queued/running work and preserves SQLite, settings, history, results and package after restart',async t=>{
  const fx=await fixture(t), c=fx.catalog;
  const plugin=await c.import(source);
  const run=c.begin(plugin,'format');
  for(const move of [()=>{},()=>c.starting(run),()=>c.running(run),()=>c.stopping(run)]){
    move();assert.throws(()=>c.uninstall(id),/排队或运行/);
  }
  const data=join(fx.root,'plugin-data',id), outputs=join(fx.root,'runs',run);
  await mkdir(data,{recursive:true});await mkdir(outputs,{recursive:true});
  const dbPath=join(data,'plugin.sqlite'), output=join(outputs,'result.json');
  const business=new DatabaseSync(dbPath);
  business.exec("CREATE TABLE existing(value TEXT); INSERT INTO existing VALUES ('keep')");
  business.close();
  await writeFile(output,'{}');
  c.finish(run,'succeeded',{outputFile:output},null,[]);
  c.setSetting('plugin-prefs:'+id,'{"spaces":4}');c.setFlag(id,'favorite',true);
  assert.equal(c.uninstall(id),true);
  assert.equal(c.uninstall(id),false);
  assert.equal(c.get(id),undefined);assert.equal(c.list().length,0);
  assert.throws(()=>c.activate(id,plugin.active),/未找到/);
  const restart=await fx.reopen();
  assert.equal(restart.list().length,0);
  assert.equal(restart.removed()[0].active,plugin.active);
  assert.equal(restart.record(run).status,'succeeded');
  assert.equal(await readFile(output,'utf8'),'{}');
  assert.equal(restart.setFlag(id,'favorite',false),undefined);
  const restored=await restart.restore(id);
  assert.equal(restored.favorite,true);
  assert.equal(restart.removed().length,0);
  assert.equal(restart.getSetting('plugin-prefs:'+id),'{"spaces":4}');
  const check=new DatabaseSync(dbPath,{readOnly:true});
  try{assert.equal(check.prepare('SELECT value FROM existing').get().value,'keep');}finally{check.close();}
});
test('reimport requires confirmation for archived same version and rejects incompatible or changed bundles',async t=>{
  const {temp,catalog:c}=await fixture(t);
  const plugin=await c.import(source);
  c.uninstall(id);
  assert.equal(await c.import(source,{confirm:async()=>false}),null);
  assert.equal(c.get(id),undefined);
  await assert.rejects(c.import(await variant(temp,'1.0.1',{storage:{sqlite:true,schemaVersion:99}})),/不兼容/);
  await assert.rejects(c.import(await variant(temp,plugin.active,{description:'changed'})),/不同内容/);
  assert.equal((await c.import(source)).active,plugin.active);
  c.uninstall(id);
  await writeFile(join(c.entry(id,plugin.active),'unregistered.txt'),'modified');
  await assert.rejects(c.restore(id),/内容已变化/);
  await assert.rejects(c.import(source),/内容已变化/);
  const compatible=await variant(temp,'1.0.2');
  assert.equal((await c.import(compatible)).active,'1.0.2');
  assert.equal(c.removed().length,0);
});
async function interrupted(root,input,point){
  const catalogUrl=new URL('../app/catalog.mjs',import.meta.url).href;
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import {Catalog} from ${JSON.stringify(catalogUrl)};
    const c=await new Catalog(process.argv[1]).open();
    const kill=()=>process.kill(process.pid,'SIGKILL');
    const point=process.argv[3];
    if(point==='rename'||point==='committed'){
      c.db.function('crash_fixture',kill);
      const target=point==='rename'?'INSERT ON versions':'DELETE ON install_journal';
      c.db.exec('CREATE TEMP TRIGGER crash BEFORE '+target+' BEGIN SELECT crash_fixture(); END');
    }
    await c.import(process.argv[2],{confirm:async()=>{if(point==='staged')kill();return true;}});
  `,root,input,point],{encoding:'utf8',timeout:10000});
  assert.ok(child.signal==='SIGKILL'||(process.platform==='win32'&&child.status===1),child.stderr||String(child.error));
}
for(const point of ['staged','rename','committed']){
  test('startup reconciles abrupt install interruption: '+point,async t=>{
    const fx=await fixture(t),c=fx.catalog;
    const before=await c.import(source);
    const unknown=join(c.plugins,'.stage-unrelated');
    await mkdir(unknown);await writeFile(join(unknown,'keep'),'leave untouched');
    const update=await variant(fx.temp,'1.1.0');
    fx.close();
    await interrupted(fx.root,update,point);
    const restart=await fx.reopen();
    assert.equal(await readFile(join(unknown,'keep'),'utf8'),'leave untouched');
    assert.equal(restart.get(id).active,point==='committed'?'1.1.0':before.active);
    assert.equal((await inspect(restart.entry(id,before.active))).manifest.version,before.active);
    assert.equal(restart.recoveryIssues.length,0);
    assert.equal(restart.db.prepare('SELECT count(*) AS n FROM install_journal').get().n,0);
    const quarantined=(await readdir(restart.plugins)).filter(x=>x.startsWith('.recovered-'));
    assert.equal(quarantined.length,point==='rename'?1:0);
    if(quarantined.length)assert.equal((await inspect(join(restart.plugins,quarantined[0]))).digest,(await inspect(update)).digest);
    assert.equal((await restart.import(update)).active,'1.1.0');
  });
}
test('recovery does not traverse unknown links or replace unrelated code',async t=>{
  const fx=await fixture(t),c=fx.catalog;
  const stage='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', other='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const outside=join(fx.temp,'elsewhere');await mkdir(outside);await writeFile(join(outside,'keep'),'important');
  await symlink(outside,join(c.plugins,'.stage-'+stage),'junction');
  const version='1.1.0', dest=c.entry(id,version), bundle=await variant(fx.temp,version);
  await mkdir(join(c.plugins,id));await cp(bundle,dest,{recursive:true});
  await writeFile(join(dest,'unknown'),'not the recorded bundle');
  c.db.prepare('INSERT INTO install_journal(stage_id) VALUES(?)').run(stage);
  c.db.prepare('INSERT INTO install_journal VALUES(?,?,?,?)').run(other,id,version,(await inspect(bundle)).digest);
  const restart=await fx.reopen();
  assert.equal(restart.recoveryIssues.length,2);
  assert.equal(await readFile(join(outside,'keep'),'utf8'),'important');
  assert.equal(await readFile(join(dest,'unknown'),'utf8'),'not the recorded bundle');
  assert.equal(restart.get(id),undefined);
});
test('legacy installer markers: committed version stays; orphan is adopted only on a confirmed identical reimport',async t=>{
  const fx=await fixture(t),c=fx.catalog;
  const current=await c.import(source), next=await variant(fx.temp,'1.1.0');
  const originalMarker=join(c.plugins,id,'.installing-'+current.active);
  const orphanMarker=join(c.plugins,id,'.installing-1.1.0');
  await mkdir(originalMarker);await mkdir(orphanMarker);await cp(next,c.entry(id,'1.1.0'),{recursive:true});
  const restart=await fx.reopen();
  assert.ok(!(await readdir(join(c.plugins,id))).includes('.installing-'+current.active));
  assert.equal(restart.get(id).active,current.active);
  assert.equal(restart.recoveryIssues.length,1);
  assert.equal(await restart.import(next,{confirm:async()=>false}),null);
  await writeFile(join(next,'extra'),'different digest');
  await assert.rejects(restart.import(next),/未覆盖/);
  await rm(join(next,'extra'));
  assert.equal((await restart.import(next)).active,'1.1.0');
  assert.ok(!(await readdir(join(c.plugins,id))).includes('.installing-1.1.0'));
  assert.equal(restart.recoveryIssues.length,0);
});
test('startup seed does not reinstall a removed bundled plugin even without the starter flag',async t=>{
  const {seedBundled}=await import('../app/bundled.mjs');
  const fx=await fixture(t), c=fx.catalog;
  const examples=fileURLToPath(new URL('../examples',import.meta.url));
  await seedBundled(c,examples);
  assert.equal(c.uninstall('local.file-rename'),true);
  c.db.prepare("DELETE FROM settings WHERE key='starterImported'").run();
  const restart=await fx.reopen();
  await seedBundled(restart,examples);
  assert.equal(restart.get('local.file-rename'),undefined);
  assert.equal(restart.removed()[0].id,'local.file-rename');
  assert.ok(restart.get('local.excel-cleaner'));
});
