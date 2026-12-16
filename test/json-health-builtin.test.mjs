import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Catalog,inspect} from '../app/catalog.mjs';
import {seedBundled} from '../app/bundled.mjs';
import {Automation} from '../app/automation.mjs';
import {execute} from '../app/runner.mjs';

const repo=resolve(import.meta.dirname,'..'),examples=join(repo,'examples'),id='local.json-health';
async function workspace(t){
  const root=await mkdtemp(join(tmpdir(),'cap-builtin-health-'));
  const catalog=await new Catalog(join(root,'profile')).open();
  t.after(async()=>{catalog.db.close();await rm(root,{recursive:true,force:true});});
  return {root,catalog};
}

test('JSON health is seeded once on an existing profile, and respects explicit removal',async t=>{
  const {catalog}=await workspace(t);
  catalog.setSetting('starterImported','1');
  assert.equal(catalog.get(id),undefined);
  await seedBundled(catalog,examples);
  assert.equal(catalog.get(id).active,'1.1.2');
  assert.equal(catalog.versions(id).length,1);
  assert.equal(catalog.getSetting('bundled-managed:'+id),'1.1.2');
  const auto=new Automation(catalog,{});
  assert.equal(auto.cliSupport(catalog.get(id),{connected:true}).commands.find(c=>c.id==='profile-json').availability,'local-default');
  auto.setPluginCliEnabled(id,false);
  await seedBundled(catalog,examples);
  assert.equal(auto.cliEnabledFor(id),false);
  assert.equal(catalog.versions(id).length,1);
  await catalog.uninstall(id);
  await seedBundled(catalog,examples);
  assert.equal(catalog.get(id),undefined);
  assert.ok(catalog.removed().some(p=>p.id===id));
});

test('startup never replaces a manually installed JSON health release',async t=>{
  const {root,catalog}=await workspace(t),copy=join(root,'manual');
  await cp(join(examples,'json-health'),copy,{recursive:true});
  const path=join(copy,'plugin.json'),m=JSON.parse(await readFile(path,'utf8'));
  m.version='1.1.1';await writeFile(path,JSON.stringify(m));
  await writeFile(join(copy,'README.md'),'Custom source');
  const before=await catalog.import(copy);
  const auto=new Automation(catalog,{});auto.setPluginCliEnabled(id,false);
  await seedBundled(catalog,examples);
  assert.equal(catalog.get(id).active,before.active);
  assert.equal(catalog.versions(id).length,1);
  assert.equal(auto.cliEnabledFor(id),false);
});

test('built-in sample numbers match direct, desktop and workflow descriptors',async t=>{
  const {root,catalog}=await workspace(t);
  await seedBundled(catalog,examples);
  const bundle=await inspect(catalog.entry(id,'1.1.2'));
  const sample=JSON.parse(await readFile(join(examples,'json-health','sample.json'),'utf8'));
  const text=JSON.stringify(sample), expected={count:11,records:8,fields:5,allFields:3,missing:5};
  for(const [command,input] of [['profile',{text}],['profile-json',{text}],['profile-structured',{documents:sample.filter(x=>x&&typeof x==='object'&&!Array.isArray(x))}]]){
    const c=bundle.commands.get(command);assert.ok(c.inputValidator(input));
    const report=await execute({runtime:{type:'javascript'},wrapper:join(repo,'app','js-wrapper.cjs'),
      entry:join(catalog.entry(id,'1.1.2'),bundle.manifest.runtime.entry),input,workDir:root,timeout:5000});
    assert.equal(report.status,'succeeded',report.error);
    assert.ok(c.outputValidator(report.data));
    assert.deepEqual(Object.fromEntries(Object.keys(expected).map(k=>[k,report.data[k]])),
      {...expected,count:command==='profile-structured'?8:11});
  }
});
