import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Catalog } from '../app/catalog.mjs';
import { pluginBounds, workbenchActivity } from '../app/activity.mjs';
import { seedBundled } from '../app/bundled.mjs';
import { desktopMenu } from '../app/desktop-menu.mjs';
import { RunQueue } from '../app/queue.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const examples=fileURLToPath(new URL('../examples',import.meta.url));
const excel=join(examples,'excel-cleaner'), json=join(examples,'json-formatter');

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'cap-workbench-'));
  const c=await new Catalog(join(dir,'data')).open();
  t.after(async()=>{c.db.close();await rm(dir,{force:true,recursive:true});});
  return {dir,c};
}
test('workbench reads run state and last used from SQLite without outputs, logs or filesystem paths',async t=>{
  const {c}=await fixture(t);
  const a=await c.import(excel),b=await c.import(json);
  const active=c.begin(a,'clean'), old=c.begin(b,'format');
  c.db.prepare('UPDATE runs SET started=? WHERE id=?').run('2026-04-01T00:00:00.000Z',old);
  c.finish(old,'succeeded',{outputFile:'/not-for-summary/file'},null,['private log']);
  c.starting(active);c.running(active);
  for(let i=0;i<110;i++){const id=c.begin(b,'format');c.finish(id,'succeeded',{private:'fixture'},null,[]);}
  const read=workbenchActivity(c.db);
  assert.deepEqual(read.active.map(r=>r.id),[active]);
  assert.equal(read.recent.length,8);
  assert.deepEqual([...new Set(read.used.map(x=>x.plugin_id))].sort(),[a.id,b.id].sort());
  for(const r of [...read.active,...read.recent])assert.deepEqual(Object.keys(r).sort(),['command','id','plugin_id','started','status','version']);
  c.setFlag(b.id,'enabled',false);
  assert.deepEqual(workbenchActivity(c.db).used.map(r=>r.plugin_id),[a.id]);
  c.finish(active,'failed',null,'private error',[]);
  assert.equal(workbenchActivity(c.db).active.length,0);
  assert.equal(c.uninstall(a.id),true);
  assert.equal(workbenchActivity(c.db).used.length,0);
});
test('plugin content bounds line up with the top bar and both side rail widths',async()=>{
  const css=await readFile(new URL('../renderer/base.css',import.meta.url),'utf8');
  const layout=await readFile(new URL('../renderer/sidebar.css',import.meta.url),'utf8');
  for(const [collapsed,preferred,viewport,w] of [[false,72,1000,72],[false,52,1000,52],[false,178,1000,178],[false,178,850,150],[true,200,1000,52]]){
    assert.deepEqual(pluginBounds(viewport,650,collapsed,false,preferred),{x:w,y:54,width:viewport-w,height:596});
  }
  assert.ok(layout.includes('--global-w:52px'));
  assert.ok(layout.includes('--global-w:var(--rail-preferred-w,72px)'));
  assert.ok(css.includes('--top-h:54px'));assert.ok(css.includes('backdrop-filter:blur('));
});
test('a third-party plugin can provide its own PNG and independent page without host registration',async t=>{
  const {dir,c}=await fixture(t),bundle=join(dir,'plugin');
  await cp(json,bundle,{recursive:true});
  await cp(join(excel,'ui','icon.png'),join(bundle,'ui','custom.png'));
  const path=join(bundle,'plugin.json'), manifest=JSON.parse(await readFile(path,'utf8'));
  const custom={...manifest,id:'local.third-party',icon:'ui/custom.png',ui:{...manifest.ui,entry:'ui/alternate.html'}};
  await cp(join(bundle,'ui','index.html'),join(bundle,'ui','alternate.html'));await writeFile(path,JSON.stringify(custom));
  const installed=await c.import(bundle);assert.equal(installed.manifest.ui.entry,'ui/alternate.html');
  assert.match((await c.withIcons())[0].iconData,/^data:image\/png;base64,/);
  await writeFile(path,JSON.stringify({...custom,id:'local.bad-traversal',icon:'../logo.png'}));
  await assert.rejects(c.import(bundle),/图标/);
  await writeFile(path,JSON.stringify({...custom,id:'local.bad-content'}));
  await writeFile(join(bundle,'ui','custom.png'),Buffer.alloc(70));
  await assert.rejects(c.import(bundle),/有效的 PNG/);
  const old=await c.import(json);
  const items=await c.withIcons();
  assert.equal(items.find(x=>x.id===old.id).iconData,undefined);
  assert.ok(items.find(x=>x.id===custom.id).iconData);
});
test('new bundled Excel upgrades a managed release without replacing a custom or selected old version',async t=>{
  const {dir,c}=await fixture(t);
  const path=join(dir,'older');await cp(excel,path,{recursive:true});
  const at=join(path,'plugin.json'),manifest=JSON.parse(await readFile(at,'utf8'));
  await writeFile(at,JSON.stringify({...manifest,version:'1.0.1'}));const old=await c.import(path);
  c.setSetting('starterImported','1');
  await seedBundled(c,examples);assert.equal(c.get(old.id).active,'1.0.1');
  c.setSetting('bundled-managed:'+old.id,old.active);c.setSetting('bundled-managed:'+old.id+':digest',c.digest(old.id,old.active));
  c.setSetting('plugin-prefs:'+old.id,'{"columns":"数量"}');
  await seedBundled(c,examples);assert.equal(c.get(old.id).active,'1.0.1');
  assert.equal(c.versions(old.id).some(v=>v.version==='1.0.4'),true);
  assert.equal(c.getSetting('plugin-prefs:'+old.id),'{"columns":"数量"}');
  c.activate(old.id,'1.0.1');
  await seedBundled(c,examples);assert.equal(c.get(old.id).active,'1.0.1');
});
test('exported ZIP round trips through the normal installer and has no local data or overwrite behavior',async t=>{
  const {dir,c}=await fixture(t),source=join(dir,'source');
  await cp(excel,source,{recursive:true});
  await writeFile(join(source,'ui','使用说明.txt'),'中文文件名');
  const p=await c.import(source),path=join(dir,'out.zip');
  c.setSetting('plugin-prefs:'+p.id,'keep only on this machine');
  const rec=c.begin(p,'clean');
  c.finish(rec,'succeeded',{outputFile:'/private/only-local.xlsx'},null,[]);
  assert.equal(await c.exportZip(p.id,p.active,async name=>{assert.equal(name,p.id+'-'+p.active+'.zip');return null;}),false);
  assert.equal(await c.exportZip(p.id,p.active,async()=>path),true);
  const imported=await new Catalog(join(dir,'other')).open();
  try{
    const mirror=await imported.import(path);
    assert.equal(mirror.active,p.active);
    assert.equal(imported.digest(mirror.id,mirror.active),c.digest(p.id,p.active));
    assert.equal(await readFile(join(imported.entry(mirror.id,mirror.active),'ui','使用说明.txt'),'utf8'),'中文文件名');
    assert.equal(imported.getSetting('plugin-prefs:'+p.id),undefined);
    assert.equal(imported.records().length,0);
  }finally{imported.db.close();}
  const before=await readFile(path);
  await assert.rejects(c.exportZip(p.id,p.active,async()=>path),/未覆盖/);
  assert.deepEqual(await readFile(path),before);
  await assert.rejects(c.exportZip(p.id,p.active,async()=>join(c.root,'local.zip')),/工作台数据目录之外/);
  await writeFile(join(c.entry(p.id,p.active),'ui','使用说明.txt'),'unexpected change');
  await assert.rejects(c.exportZip(p.id,p.active,async()=>join(dir,'tampered.zip')),/插件文件已改变/);
});


test('workbench activity can subscribe to persisted queue changes without polling',async t=>{
  const {c}=await fixture(t), snapshots=[];let complete;
  const queue=new RunQueue({store:c,onChange:()=>snapshots.push(workbenchActivity(c.db)),run:async(_payload,job)=>{
    job.running();await new Promise(r=>{complete=r;});return {status:'succeeded',data:{ok:true}};
  }});
  const id=queue.enqueue({id:'sample.test',active:'1.0.0'},'test',{});
  await delay(0);
  assert.ok(snapshots.some(x=>x.active.some(r=>r.id===id&&r.status==='running')));
  const count=snapshots.length;await delay(15);assert.equal(snapshots.length,count);
  complete();await delay(0);
  assert.equal(snapshots.at(-1).active.length,0);
  assert.equal(snapshots.at(-1).recent[0].status,'succeeded');
});

test('native macOS menu keeps text and window roles without stock file or developer actions',async()=>{
  const roles=desktopMenu.flatMap(menu=>menu.submenu.map(x=>x.role)).filter(Boolean);
  for(const role of ['undo','redo','cut','copy','paste','selectAll','quit','close','minimize','togglefullscreen'])assert.ok(roles.includes(role));
  for(const role of ['reload','forceReload','toggleDevTools','toggleSpellChecker'])assert.ok(!roles.includes(role));
  const html=await readFile(new URL('../renderer/index.html',import.meta.url),'utf8');
  const chrome=await readFile(new URL('../renderer/chrome.css',import.meta.url),'utf8');
  assert.match(html,/chrome\.css/);assert.match(chrome,/-webkit-app-region:drag/);
  assert.match(chrome,/header button\{-webkit-app-region:no-drag\}/);
  assert.match(chrome,/titlebar-area-width/);
});

test('existing workspaces get each new built-in once, categorized and without overriding a user-selected version',async t=>{
  const {dir,c}=await fixture(t);
  c.setSetting('starterImported','1');
  const custom=join(dir,'custom-dashboard');
  await cp(join(examples,'commerce-dashboard'),custom,{recursive:true});
  const at=join(custom,'plugin.json');
  const original=JSON.parse(await readFile(at,'utf8'));
  await writeFile(at,JSON.stringify({...original,version:'1.4.0'}));
  await c.import(custom);
  for(let i=0;i<2;i++)await seedBundled(c,examples);
  assert.equal(c.get(original.id).active,'1.4.0');
  assert.deepEqual(c.versions(original.id).map(v=>v.version),['1.4.0']);
  assert.equal(c.get('local.table-compare').manifest.category,'tool');
  assert.equal(c.get('local.product-art-studio').manifest.category,'design');
  assert.equal(c.uninstall('local.table-compare'),true);
  await seedBundled(c,examples);
  assert.equal(c.get('local.table-compare'),undefined);
  assert.equal(c.get('local.excel-cleaner'),undefined);
});


test('bundled starters do not pin themselves, and reseeding preserves explicitly saved favorites',async t=>{
  const {c}=await fixture(t);
  await seedBundled(c,examples);
  for(const id of ['local.excel-cleaner','local.file-rename'])assert.equal(c.get(id).favorite,false);
  c.setFlag('local.excel-cleaner','favorite',true);
  c.db.prepare("DELETE FROM settings WHERE key='starterImported'").run();
  await seedBundled(c,examples);
  assert.equal(c.get('local.excel-cleaner').favorite,true);
  assert.equal(c.get('local.file-rename').favorite,false);
});
