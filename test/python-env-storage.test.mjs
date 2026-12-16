import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,stat,symlink,utimes,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PythonEnvironments,explainPythonFailure} from '../app/python-env.mjs';
import {generationOwner,inspectPythonStorage} from '../app/python-env-storage.mjs';

const d=n=>n.repeat(64);
async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'cap-env-inventory-'));
  t.after(()=>rm(root,{recursive:true,force:true}));return root;
}
async function add(root,digest,name,{marked=true,ready=false,recent=false}={}){
  const release=join(root,'pyenv',digest.slice(0,28)), p=join(release,name);
  await mkdir(p,{recursive:true});
  await writeFile(join(release,'owner'),digest);
  await writeFile(join(p,'sample'),Buffer.alloc(7));
  if(marked)await writeFile(generationOwner(p),digest);
  if(ready)await writeFile(join(release,'ready.json'),JSON.stringify({digest,env:name}));
  if(!recent){const time=new Date(Date.now()-3600000);await utimes(p,time,time);}
  return {path:p,id:digest+'/'+name};
}

test('managed inventory and preview-only cleanup retain active, rollback, omitted, and unknown directories',async t=>{
  const root=await setup(t), env=new PythonEnvironments(root);
  const active=await add(root,d('a'),'env-AAAAAA');
  const rollback=await add(root,d('a'),'env-BBBBBB');
  const orphan=await add(root,d('b'),'stage-CCCCC3');
  const legacy=await add(root,d('b'),'env-CCCCCC',{marked:false,ready:true});
  const unknown=await add(root,d('b'),'env-DDDDDD',{marked:false});
  const unfinished=await add(root,d('c'),'stage-EEEEEE',{recent:true});
  const retained=[d('a')];
  const preview=await env.environmentsInventory(retained);
  assert.equal(preview.totalBytes,291);
  assert.equal(preview.reclaimableBytes,78);
  assert.equal(preview.skipped,1);
  assert.equal(preview.entries.find(x=>x.id===unfinished.id)?.state,'retained');
  assert.deepEqual(preview.entries.filter(x=>x.removable).map(x=>x.id).sort(),[orphan.id,legacy.id].sort());
  assert(!JSON.stringify(preview).includes(root));
  await assert.rejects(env.cleanupUnusedEnvironments(retained,{candidateIds:[orphan.id]}),/确认/);
  const added=await add(root,d('c'),'env-FFFFFF');
  const result=await env.cleanupUnusedEnvironments(retained,{confirmed:true,candidateIds:[orphan.id]});
  assert.deepEqual(result,{removed:[{id:orphan.id,bytes:71}],failed:[],removedBytes:71});
  await assert.rejects(stat(orphan.path),{code:'ENOENT'});
  for(const row of [active,rollback,legacy,unknown,added,unfinished])await stat(join(row.path,'sample'));
  // Re-evaluation of protected catalog digests wins over the earlier preview.
  assert.deepEqual((await env.cleanupUnusedEnvironments([d('b')],{confirmed:true,candidateIds:[legacy.id]})).removed,[]);
});

test('caps incomplete scanning and never follows a symlink or guesses corrupt ownership',async t=>{
  const root=await setup(t), env=new PythonEnvironments(root);
  const current=await add(root,d('a'),'env-AAAAAA',{ready:true});
  const protectedFile=join(root,'other'), corrupt=await add(root,d('b'),'env-BBBBBB');
  await writeFile(protectedFile,'not managed');
  if(process.platform!=='win32'){
    await symlink(protectedFile,join(current.path,'stdlib-link'));
    await symlink(current.path,join(root,'pyenv',d('b').slice(0,28),'env-CCCCCC'));
  }
  await writeFile(join(corrupt.path,'..','ready.json'),'broken');
  const truncated=await inspectPythonStorage(root,[],{limit:2});
  assert.equal(truncated.truncated,true);
  assert.deepEqual(truncated.candidates,[]);
  const preview=await env.environmentsInventory([]);
  assert.equal(preview.reclaimableBytes,71);
  assert.equal(preview.entries.find(x=>x.id===corrupt.id)?.state,'unverified');
  const result=await env.cleanupUnusedEnvironments([],{confirmed:true,candidateIds:[current.id,corrupt.id]});
  assert.deepEqual(result.removed.map(x=>x.id),[current.id]);
  assert.equal(await readFile(protectedFile,'utf8'),'not managed');
  await stat(corrupt.path);
});

test('explains platform and failure phase without exposing subprocess output',()=>{
  const b={manifest:{runtime:{pythonMinor:12}}};
  const incompatible=explainPythonFailure('安装随包 wheel',{stderr:'No matching distribution /secret/user/folder'},b);
  assert.equal(incompatible.code,'WHEEL_INCOMPATIBLE');
  assert.match(incompatible.message,/Python 3\.12/);
  assert.match(incompatible.message,new RegExp(process.arch));
  assert(!incompatible.message.includes('/secret'));
  assert.equal(explainPythonFailure('建立虚拟环境',{code:'EACCES'},b).code,'ACCESS_DENIED');
  assert.equal(explainPythonFailure('检查解释器',{},b).code,'BASE_PYTHON_UNAVAILABLE');
  assert.equal(explainPythonFailure('验证随包依赖',{},b).code,'BUNDLE_INTEGRITY');
  assert.equal(explainPythonFailure('检查依赖和解释器',{code:'PIN_MISMATCH'},b).code,'PIN_MISMATCH');
});
