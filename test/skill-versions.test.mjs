import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ChatSkills} from '../app/chat-skills.mjs';
import {SkillImportReview} from '../app/skill-import-review.mjs';
import {pluginZip} from '../app/plugin-zip.mjs';
import {exportSkillPackage,readSkillPackage} from '../app/skill-package.mjs';

const body=(version,text,slug='local-review')=>'---\nname: '+slug+'\ndescription: 复核能力\nmetadata:\n  version: '+version+'\n---\n\n'+text+'\n';
const ref=(path,text)=>({path,bytes:Buffer.from(text)});
const oldAssets=[ref('references/rules.md','旧口径'),ref('assets/a.csv','A,1')];
const newAssets=[ref('references/rules.md','新口径'),ref('assets/b.csv','B,2')];
const snapshot=(rows)=>rows.find(row=>row.id==='local-review');
function setup(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  return {db,skills:new ChatSkills(db)};
}
const v1=body('1.0.0','方法一'),v2=body('1.1.0','方法二'),v3=body('1.2.0','方法三');

test('preview classifies files by content, cannot mutate the active digest, and retains only the previous release',t=>{
  const {skills}=setup(t);
  const first=snapshot(skills.install(v1,oldAssets));
  const preview=skills.previewInstall(v2,newAssets);
  assert.equal(preview.current.version,'1.0.0');assert.equal(preview.next.version,'1.1.0');
  assert.match(preview.current.text,/方法一/);assert.match(preview.next.text,/方法二/);
  assert.deepEqual(preview.changes,{added:['assets/b.csv'],removed:['assets/a.csv'],changed:['references/rules.md']});
  assert.doesNotMatch(JSON.stringify(preview),/旧口径|新口径|base64|bytes/);
  assert.equal(snapshot(skills.list()).digest,first.digest);
  const second=snapshot(skills.install(v2,newAssets,{expectedDigest:first.digest}));
  assert.equal(preview.next.digest,second.digest);
  assert.equal(skills.read(first.id,second.digest).previous.digest,first.digest);
  assert.equal(skills.previewInstall(v2,[...newAssets].reverse()).identical,true);
  assert.equal(snapshot(skills.install(v2,newAssets)).digest,second.digest);
  assert.equal(skills.read(first.id,second.digest).previous.digest,first.digest);
  const third=snapshot(skills.install(v3));
  assert.equal(skills.read(first.id,third.digest).previous.digest,second.digest);
  assert.throws(()=>skills.restore(first.id,third.digest,first.digest),/上一版已变化/);
});

test('restore swaps the full previous bundle, preserves opt-out, and is itself reversible across restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cap-skill-history-')),path=join(dir,'profile.sqlite');
  let db=new DatabaseSync(path);t.after(async()=>{if(db.isOpen)db.close();await rm(dir,{recursive:true,force:true});});
  const skills=new ChatSkills(db),first=snapshot(skills.install(v1,oldAssets));skills.enable(first.id,false);
  const second=snapshot(skills.install(v2,newAssets));
  assert.throws(()=>skills.selected(first.id,first.digest),/停用或更新/);
  db.close();db=new DatabaseSync(path);
  const service=new ChatSkills(db),prior=service.previewRestore(first.id,second.digest,first.digest);
  assert.equal(prior.next.version,'1.0.0');
  const restored=snapshot(service.restore(first.id,second.digest,first.digest));
  assert.equal(restored.enabled,false);assert.equal(restored.digest,first.digest);
  const zip=join(dir,'restored.zip');
  assert.equal(await exportSkillPackage(service,first.id,restored.digest,()=>zip),true);
  const {resources}=await readSkillPackage(zip);
  assert.deepEqual(resources.map(x=>[x.path,x.bytes.toString()]),oldAssets.map(x=>[x.path,x.bytes.toString()]).sort());
  assert.equal(service.read(first.id,restored.digest).previous.digest,second.digest);
  assert.throws(()=>service.restore(first.id,second.digest,first.digest),/当前版本已变化/);
  assert.equal(snapshot(service.restore(first.id,first.digest,second.digest)).digest,second.digest);
  service.remove(first.id);const installed=snapshot(service.install(v3));
  assert.equal(service.read(first.id,installed.digest).previous,null);
});

test('stale expected version, failed transaction, and tampered archive never replace the active bundle',t=>{
  const {skills,db}=setup(t);
  const first=snapshot(skills.install(v1,oldAssets));
  const second=snapshot(skills.install(v2,newAssets));
  assert.throws(()=>skills.install(v3,[],{expectedDigest:first.digest}),/已变化/);
  db.exec("CREATE TRIGGER refuse BEFORE INSERT ON cap_chat_skill_assets WHEN NEW.path='assets/blocked.csv' BEGIN SELECT RAISE(ABORT,'fixture'); END;");
  assert.throws(()=>skills.install(v3,[ref('assets/blocked.csv','a')]),/fixture/);
  assert.equal(snapshot(skills.list()).digest,second.digest);
  assert.equal(skills.read(first.id,second.digest).previous.digest,first.digest);
  db.prepare('UPDATE cap_chat_skill_previous SET source=?').run(v3);
  assert.throws(()=>skills.restore(first.id,second.digest,first.digest),/校验失败/);
  assert.equal(snapshot(skills.list()).digest,second.digest);
});

test('file picker freezes preview bytes; cancellation, expiry, and concurrent update cannot reapply them',async t=>{
  const {skills}=setup(t);
  const dir=await mkdtemp(join(tmpdir(),'cap-skill-review-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const zip=join(dir,'update.zip');
  const pack=(raw,assets)=>pluginZip([['local-review/SKILL.md',Buffer.from(raw)],...assets.map(a=>['local-review/'+a.path,a.bytes])]);
  await writeFile(zip,pack(v2,newAssets));
  let clock=0;
  const review=new SkillImportReview(skills,{choose:async()=>zip,clock:()=>clock});
  const first=await review.chooseFile();assert.equal(snapshot(skills.list()),undefined);
  review.cancel(first.token);
  assert.throws(()=>review.commit(first.token),/已变化/);
  const expiring=await review.chooseFile();clock+=10*60_000;
  assert.throws(()=>review.commit(expiring.token),/过期/);
  const approved=await review.chooseFile();
  await writeFile(zip,pack(v3,oldAssets));
  const active=snapshot(review.commit(approved.token));assert.equal(active.version,'1.1.0');
  const stale=await review.chooseFile();
  skills.install(v1);
  assert.throws(()=>review.commit(stale.token),/当前版本已变化/);
  assert.equal(snapshot(skills.list()).version,'1.0.0');
  assert.ok((await readFile(zip)).length>0);
});
