import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Catalog} from '../app/catalog.mjs';
import {Workshop} from '../app/workshop.mjs';

const root=resolve(import.meta.dirname,'..'),template=join(root,'examples','json-formatter');
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'cap-workshop-')),catalog=await new Catalog(join(dir,'data')).open();
  let runs=0;
  const workshop=await new Workshop(catalog,template,{runner:async(s,_c,input)=>{
    runs++;
    const mod=await import(pathToFileURL(join(s.root,s.bundle.manifest.runtime.entry)).href);
    try{return {status:'succeeded',data:await mod.run(input)};}
    catch{return {status:'failed',reason:'script'};}
  }}).open();
  t.after(async()=>{catalog.db.close();await rm(dir,{recursive:true,force:true});});
  return {dir,catalog,workshop,runs:()=>runs};
}
const create=w=>w.create({plugin:'local.draft-example',name:'工具草稿'});
const plug=(path,...names)=>join(path,'plugin',...names);
test('create external-edit workspace, detect changes and refuse an outdated preview digest',async t=>{
  const {catalog,workshop:w}=await fixture(t),id=await create(w),a=await w.validate(id),dir=await w.folder(id);
  assert.equal(catalog.list().length,0);
  assert.match(await readFile(join(dir,'AGENTS.md'),'utf8'),/由用户在 Cap Tools 审阅确认/);
  assert.deepEqual(a.change,[]);
  await writeFile(plug(dir,'ui','caption.txt'),'local candidate');
  await assert.rejects(w.snapshot(id,a.digest),/重新校验/);
  const b=await w.validate(id);assert.deepEqual(b.change,[{path:'ui/caption.txt',status:'added'}]);
  const snap=await w.snapshot(id,b.digest);
  try{
    await writeFile(plug(dir,'ui','caption.txt'),'changed after snapshot');
    assert.equal(await readFile(join(snap.root,'ui','caption.txt'),'utf8'),'local candidate');
  }finally{await snap.release();}
});
test('draft trial requires consent, validates schema, and only reuses output with the same digest',async t=>{
  const {catalog,workshop:w,runs}=await fixture(t),id=await create(w),{digest}=await w.validate(id);
  assert.equal(await w.sample(id,digest,'format',{text:'{"k":1}'},async()=>false),null);
  assert.equal(runs(),0);
  await assert.rejects(w.sample(id,digest,'format',{bad:true},()=>true),/参数/);
  const r=await w.sample(id,digest,'format',{text:'{"k":1}'},()=>true);
  assert.match(r.result.formatted,/\n  "k": 1/);assert.equal(runs(),1);
  assert.equal(catalog.records().length,0);
  const s=await w.snapshot(id,digest);try{assert.equal(s.tested.status,'succeeded');}finally{await s.release();}
  const dir=await w.folder(id);await writeFile(plug(dir,'example.txt'),'modified');
  const changed=await w.validate(id);assert.equal(changed.tested,null);
});
test('candidate exports without install, then explicitly publishes without overwriting',async t=>{
  const {dir,catalog,workshop:w}=await fixture(t),id=await create(w),c=await w.validate(id),zip=join(dir,'候选.zip');
  assert.equal(await w.exportZip(id,c.digest,async name=>{assert.equal(name,'local.draft-example-1.0.0.zip');return zip;}),true);
  assert.equal(catalog.list().length,0);
  const other=await new Catalog(join(dir,'other')).open();
  try{
    const r=await other.import(zip);assert.equal(other.digest(r.id,r.active),c.digest);
    await assert.rejects(readFile(join(other.entry(r.id,r.active),'AGENTS.md')),e=>e.code==='ENOENT');
  }finally{other.db.close();}
  await assert.rejects(w.publish(id,c.digest,async()=>true),/验收/);
  assert.equal((await w.accept(id,c.digest,()=>true)).passed,true);
  assert.equal(await w.publish(id,c.digest,async()=>false),null);
  const installed=await w.publish(id,c.digest,async()=>true);
  assert.equal(installed.active,'1.0.0');
  assert.ok(w.list()[0].published);
  await assert.rejects(w.publish(id,c.digest,async()=>true),/已经安装/);
});
test('draft for an upgrade preserves active package and detects a changed installed baseline',async t=>{
  const {catalog,workshop:w}=await fixture(t),p=await catalog.import(template);
  const first=await w.create({plugin:p.id,name:p.manifest.name,base:p.active,version:'1.0.2'});
  const second=await w.create({plugin:p.id,name:p.manifest.name,base:p.active,version:'1.0.3'});
  await assert.rejects(w.create({plugin:p.id,name:p.manifest.name,base:p.active,version:p.active}),/高于/);
  assert.equal(catalog.get(p.id).active,p.active);
  const a=await w.validate(first);await w.publish(first,a.digest,()=>true);
  assert.equal(catalog.get(p.id).active,'1.0.2');
  const b=await w.validate(second);await assert.rejects(w.publish(second,b.digest,()=>true),/基线不一致/);
  assert.ok(catalog.digest(p.id,p.active));assert.equal(catalog.digest(p.id,'1.0.3'),null);
});
test('draft preview does not expose live plugin calls or host publication',async()=>{
  const src=await readFile(join(root,'app','draft-preload.cjs'),'utf8');
  assert.match(src,/start:forbidden/);assert.match(src,/choose:forbidden/);
  assert.doesNotMatch(src,/plugin:|draft-publish|host:/);
});
test('workshop rejects symlink-based draft edits outside the package',async t=>{
  if(process.platform==='win32')return t.skip('test symlink needs separate Windows privileges');
  const {dir,workshop:w}=await fixture(t),id=await create(w),folder=await w.folder(id);
  const outside=join(dir,'local.txt');await writeFile(outside,'leave untouched');
  await symlink(outside,plug(folder,'ui','link.txt'));
  await assert.rejects(w.validate(id),/不能包含链接/);
  assert.equal(await readFile(outside,'utf8'),'leave untouched');
});

test('published and installed states survive a real abrupt process exit at the same boundary',async t=>{
  const { spawnSync }=await import('node:child_process');
  for(const point of ['before','after']){
    const dir=await mkdtemp(join(tmpdir(),'cap-release-exit-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const c=await new Catalog(dir).open(),w=await new Workshop(c,template).open();
    const p=await c.import(template),id=await w.openFromRelease(p.id);
    const {digest}=await w.validate(id);c.db.close();
    const {signal,status,stderr}=spawnSync(process.execPath,['--input-type=module','-e',`
      import {Catalog} from ${JSON.stringify(new URL('../app/catalog.mjs',import.meta.url).href)};
      import {Workshop} from ${JSON.stringify(new URL('../app/workshop.mjs',import.meta.url).href)};
      const [dir,template,id,digest,point]=process.argv.slice(1);
      const c=await new Catalog(dir).open(),w=await new Workshop(c,template).open();
      c.db.function('exit_fixture',()=>process.kill(process.pid,'SIGKILL'));
      const target=point==='before'?'UPDATE OF published ON plugin_drafts':'DELETE ON install_journal';
      c.db.exec('CREATE TEMP TRIGGER crash BEFORE '+target+' BEGIN SELECT exit_fixture(); END');
      await w.publish(id,digest,()=>true);
    `,dir,template,id,digest,point],{encoding:'utf8',timeout:12000});
    assert.ok(signal==='SIGKILL'||process.platform==='win32'&&status===1&&!stderr,stderr||String(status));
    const recovered=await new Catalog(dir).open(),rw=await new Workshop(recovered,template).open();
    try{
      assert.equal(recovered.get(p.id).active,point==='before'?p.active:'1.0.2');
      assert.equal(!!rw.list().find(x=>x.id===id).published,point==='after');
      if(point==='before')assert.equal((await rw.publish(id,digest,()=>true)).active,'1.0.2');
      await writeFile(plug(await rw.folder(id),'continued.txt'),'latest edits');
      const next=await rw.nextDraft(id);
      assert.equal(await readFile(plug(await rw.folder(next),'continued.txt'),'utf8'),'latest edits');
    }finally{recovered.db.close();}
  }
});

test('publication permission revoked before final registry write does not install',async t=>{
  const {catalog,workshop:w}=await fixture(t),id=await create(w),{digest}=await w.validate(id);
  let permitted=true;
  const verified=await w.validate(id);
  if(verified.acceptance.cases.some(x=>x.mode==='automatic'))await w.accept(id,digest,()=>true);
  await assert.rejects(w.publish(id,digest,()=>{permitted=false;return true;},undefined,()=>permitted),/会话已关闭/);
  assert.equal(catalog.list().length,0);
});
