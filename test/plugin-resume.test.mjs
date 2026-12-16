import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Catalog } from '../app/catalog.mjs';
import { recordPluginOpen,workbenchActivity } from '../app/activity.mjs';

const examples=fileURLToPath(new URL('../examples/',import.meta.url));
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'cap-plugin-resume-'));
  const state={catalog:await new Catalog(dir).open()};
  t.after(async()=>{state.catalog.db.close();await rm(dir,{force:true,recursive:true});});
  return {state,dir};
}
const at=iso=>()=>Date.parse(iso);

test('continue uses last successfully opened plugin, not background run history or arbitrary first install',async t=>{
  const {state}=await fixture(t),c=state.catalog;
  const runOnly=await c.import(join(examples,'json-health'));
  const uiOnly=await c.import(join(examples,'json-formatter'));
  assert.equal(workbenchActivity(c.db).resume,null);
  const job=c.begin(runOnly,'profile');
  c.finish(job,'succeeded',{secret:'must stay out of workbench payload'},null,['private log']);
  assert.equal(workbenchActivity(c.db).resume,null);
  assert.equal(recordPluginOpen(c.db,uiOnly.id,'9.9.9'),false);
  assert.equal(recordPluginOpen(c.db,'local.not-installed','1.0.0'),false);
  assert.equal(recordPluginOpen(c.db,uiOnly.id,uiOnly.active,at('2020-01-01T00:00:00.000Z')),true);
  const result=workbenchActivity(c.db);
  assert.equal(result.resume,uiOnly.id);
  assert.equal(result.used[0].plugin_id,runOnly.id); // newer task is listed but must not take over resume
  assert.ok(result.used.some(x=>x.plugin_id===uiOnly.id));
  assert.ok(!JSON.stringify(result).includes('must stay')&&!JSON.stringify(result).includes('private log'));
});

test('last-open identity persists across launch, resolves tie by order, and skips disabled or removed plugins',async t=>{
  const {state,dir}=await fixture(t),c=state.catalog;
  const a=await c.import(join(examples,'json-formatter'));
  const b=await c.import(join(examples,'json-health'));
  const stamp=at('2026-04-02T08:00:00.000Z');
  assert.equal(recordPluginOpen(c.db,a.id,a.active,stamp),true);
  assert.equal(recordPluginOpen(c.db,b.id,b.active,stamp),true);
  assert.equal(workbenchActivity(c.db).resume,b.id);
  assert.equal(recordPluginOpen(c.db,a.id,a.active,stamp),true);
  c.db.close();
  const reopened=state.catalog=await new Catalog(dir).open();
  assert.equal(workbenchActivity(reopened.db).resume,a.id);
  reopened.setFlag(a.id,'enabled',false);
  assert.equal(recordPluginOpen(reopened.db,a.id,a.active,stamp),false);
  assert.equal(workbenchActivity(reopened.db).resume,b.id);
  assert.equal(reopened.uninstall(b.id),true);
  assert.equal(workbenchActivity(reopened.db).resume,null);
  assert.deepEqual(workbenchActivity(reopened.db).used,[]);
});

test('desktop only records foreground installed page opens; fallback does not masquerade as plugin use',async()=>{
  const main=await readFile(new URL('../app/main.mjs',import.meta.url),'utf8');
  const load=main.slice(main.indexOf('async function loadPage(id)'),main.indexOf('async function loadDraft(id,digest)'));
  assert.match(load,/if\(current!==existing\)showPage\(existing\);\s*rememberOpen\(\)/);
  assert.match(load,/const result=await mountPage\(/);
  assert.match(load,/if\(result&&ticket===navigation&&current\?\.id===id&&!current\.draft\)rememberOpen\(\)/);
  const renderer=await readFile(new URL('../renderer/shell.js',import.meta.url),'utf8');
  assert.match(renderer,/find\(p=>p\.id===data\.resume\)/);
  assert.match(renderer,/浏览插件/);
  assert.doesNotMatch(renderer,/const focus=last\?\?enabled\(\)\[0\]/);
});
