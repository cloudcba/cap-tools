import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import yauzl from 'yauzl';
import {ChatSkills} from '../app/chat-skills.mjs';
import {exportSkillPackage,readSkillPackage,readSkillZip} from '../app/skill-package.mjs';

import {pluginZip} from '../app/plugin-zip.mjs';

async function setup(t){
  const db=new DatabaseSync(':memory:'),root=await mkdtemp(join(tmpdir(),'cap-skill-zip-'));
  t.after(async()=>{db.close();await rm(root,{recursive:true,force:true});});
  return {skills:new ChatSkills(db),root};
}
function files(bytes){
  return new Promise((resolve,reject)=>yauzl.fromBuffer(bytes,{lazyEntries:true},(err,zip)=>{
    if(err){reject(err);return;}
    const result=[];
    zip.on('error',reject);zip.on('end',()=>resolve(result));
    zip.on('entry',entry=>zip.openReadStream(entry,(error,stream)=>{
      if(error){reject(error);return;}
      const chunks=[];stream.on('error',reject);stream.on('data',chunk=>chunks.push(chunk));
      stream.on('end',()=>{result.push([entry.fileName,Buffer.concat(chunks).toString('utf8')]);zip.readEntry();});
    }));
    zip.readEntry();
  }));
}
const custom='---\nname: customs\ndescription: 本地说明\n---\n\n# 流程\n按证据整理。\n';
test('exports builtin and disabled imported skills as exactly one portable UTF-8 Markdown member',async t=>{
  const {skills,root}=await setup(t);
  skills.install(custom);skills.enable('customs',false);
  for(const skill of [skills.list()[0],skills.list().find(x=>x.id==='customs')]){
    const dest=join(root,skill.id+'.zip');
    assert.equal(await exportSkillPackage(skills,skill.id,skill.digest,async name=>{assert.equal(name,skill.id+'.zip');return dest;}),true);
    assert.deepEqual(await files(await readFile(dest)),[[skill.id+'/SKILL.md',skills.read(skill.id,skill.digest).text]]);
  }
});
test('cancel, existing target, bad extension and skill replacement during picker do not write an export',async t=>{
  const {skills,root}=await setup(t);
  const row=skills.install(custom).find(x=>x.id==='customs');
  assert.equal(await exportSkillPackage(skills,row.id,row.digest,async()=>null),false);
  const existing=join(root,'preserve.zip');await writeFile(existing,'preserve');
  await assert.rejects(exportSkillPackage(skills,row.id,row.digest,async()=>existing),/未覆盖/);
  assert.equal(await readFile(existing,'utf8'),'preserve');
  await assert.rejects(exportSkillPackage(skills,row.id,row.digest,async()=>join(root,'bad.txt')),/扩展名/);
  const switched=join(root,'changed.zip');
  await assert.rejects(exportSkillPackage(skills,row.id,row.digest,async()=>{skills.install(custom.replace('流程','改动'));return switched;}),/更新/);
  await assert.rejects(readFile(switched),{code:'ENOENT'});
});

const ref='references/订单口径.md', extra='assets/example.csv';
const archive=(paths,prefix='customs/')=>pluginZip([[prefix+'SKILL.md',Buffer.from(custom)],
  ...paths.map(([path,text])=>[prefix+path,Buffer.isBuffer(text)?text:Buffer.from(text)])]);

test('a real local ZIP imports as a complete skill, with resources loaded only on request and re-exported',async t=>{
  const {skills,root}=await setup(t),source=join(root,'sample.zip'),target=join(root,'copied.zip');
  const filesIn=[[ref,'请核对订单口径。'],[extra,'columns,count\norders,2']];
  await writeFile(source,archive(filesIn));
  const parsed=await readSkillPackage(source);
  assert.equal(parsed.parsed.id,'customs');
  const record=skills.install(parsed.raw,parsed.resources).find(x=>x.id==='customs');
  assert.equal(record.resources.length,2);
  assert.doesNotMatch(JSON.stringify(record),/请核对订单口径/);
  assert.equal(skills.selected(record.id,record.digest).reference,undefined);
  assert.equal(skills.selected(record.id,record.digest,ref).reference.text,filesIn[0][1]);
  assert.equal(await exportSkillPackage(skills,record.id,record.digest,async()=>target),true);
  assert.deepEqual((await files(await readFile(target))).slice(1),filesIn.slice().sort().map(([p,s])=>['customs/'+p,s]));
  skills.enable(record.id,false);
  const change=await readSkillZip(archive([[ref,'内容已改变']], ''));
  const v2=skills.install(change.raw,change.resources).find(x=>x.id===record.id);
  assert.notEqual(v2.digest,record.digest);assert.equal(v2.enabled,false);
  assert.throws(()=>skills.readResource(record.id,record.digest,ref),/更新/);
  assert.throws(()=>skills.selected(v2.id,v2.digest,ref),/停用/);
  skills.remove(v2.id);
  skills.install(custom);
  assert.equal(skills.list().find(x=>x.id===v2.id).resources.length,0);
});

test('ZIP format rejects script files, unsafe names, oversized data and mixed roots before import',async()=>{
  for(const entries of [
    [['scripts/task.py','print(1)']], [['../read.md','outside']], [['references/a.md','first'],['references/A.md','other']],
    [['references/large.md',Buffer.alloc(257*1024,65)]],[['assets/not-really.png','fake PNG']],
    [['references/bad.txt',Buffer.from([0xff])]], [['assets/CON.txt','reserved']]
  ])await assert.rejects(readSkillZip(archive(entries)));
  await assert.rejects(readSkillZip(archive([], 'different/')),/name/);
  const mixed=pluginZip([['customs/SKILL.md',Buffer.from(custom)],['other/references/a.md',Buffer.from('second directory')]]);
  await assert.rejects(readSkillZip(mixed),/混入/);
  const bad=archive([[ref,'will not match checksum']]);bad[bad.indexOf('will not')]=0x78;
  await assert.rejects(readSkillZip(bad),/校验/);
  const linked=archive([[ref,'link-shaped archive entry']]);const signature=Buffer.from([0x50,0x4b,0x01,0x02]);
  const first=linked.indexOf(signature),next=linked.indexOf(signature,first+46);
  linked.writeUInt32LE((0o120777<<16)>>>0,next+38);
  await assert.rejects(readSkillZip(linked),/链接/);
});

test('large supported resources stay previewable but cannot be attached to a model turn',async t=>{
  const {skills}=await setup(t);
  const row=skills.install(custom,[{path:ref,bytes:Buffer.from('A'.repeat(8193))}]).find(x=>x.origin==='local');
  assert.equal(row.resources[0].usableInChat,false);
  assert.equal(skills.readResource(row.id,row.digest,ref).text.length,8193);
  assert.throws(()=>skills.selected(row.id,row.digest,ref),/8 KiB/);
  assert.throws(()=>skills.selected(row.id,row.digest,'../secret'),/本轮仅可/);
});
