import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,realpath,rename,rm,symlink,link,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir,homedir} from 'node:os';
import {ProjectFiles,projectRelativePath} from '../app/project-files.mjs';
async function setup(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'cap-project-files-'))),folder=join(root,'project'),second=join(root,'outside');
  const scope={projectId:'p',projectName:'fixture',profileId:'model',contextKey:'ctx',folderPath:folder};
  await mkdir(join(folder,'docs'),{recursive:true});await mkdir(second);
  await writeFile(join(folder,'docs','sample.md'),'hello fixture-key');await writeFile(join(folder,'.env'),'hidden');
  await writeFile(join(folder,'credentials.json'),'hidden');await writeFile(join(second,'fixture.md'),'outside');
  const service=new ProjectFiles({lookup:()=>({...scope}),redact:v=>v.replaceAll('fixture-key','[已隐去凭据]')});
  t.after(()=>rm(root,{recursive:true,force:true}));
  return {service,scope,folder,second,root};
}
const approve=async()=>true;

test('binding authorizes nothing; read scope is explicit, limited and previews never grant writes',async t=>{
  const {service}=await setup(t);
  assert.equal(service.state('chat').mode,'off');
  await assert.rejects(service.list('chat'),/开启/);
  assert.equal((await service.setMode('chat','read',async()=>false)).mode,'off');
  await service.setMode('chat','read',approve);
  assert.deepEqual((await service.list('chat')).map(x=>x.name),['docs']);
  assert.equal((await service.list('chat','docs'))[0].path,'docs/sample.md');
  const preview=await service.preview('chat','docs/sample.md');
  assert.equal(preview.text,'hello [已隐去凭据]');
  await assert.rejects(service.use('other',preview.token),/重新预览/);
  const attached=await service.use('chat',preview.token);assert.equal(attached.kind,'project-file');
  await assert.rejects(service.use('chat',preview.token),/重新预览/);
  await assert.rejects(service.create('chat',{path:'out.md',text:'no'},approve),/开启/);
  await service.setMode('chat','off',approve);
  await assert.rejects(service.verifyAttachment(attached),/开启/);
});

test('blocks traversal, alternate streams, hidden/credential names, and cross-platform reserved names',()=>{
  for(const path of ['../x.md','dir/../x.md','/abs.md','C:/abc.md','dir\\x.md','file.txt:other','.git/data.txt','id_rsa.txt','secrets/config.yml','CON.txt','dir /x.txt','file.exe'])
    assert.throws(()=>projectRelativePath(path),path);
  assert.deepEqual(projectRelativePath('docs/正常.md'),['docs','正常.md']);
});

test('reads are single-link and stale previews expire after edits, moves, or revocation',async t=>{
  const {service,scope,folder,second}=await setup(t);
  await service.setMode('chat','read',approve);
  if(process.platform!=='win32'){
    await symlink(join(second,'fixture.md'),join(folder,'outside.md'));
    await symlink(second,join(folder,'other'), 'dir');
    await link(join(second,'fixture.md'),join(folder,'alias.md'));
    await assert.rejects(service.preview('chat','outside.md'),/普通单链接/);
    await assert.rejects(service.preview('chat','other/fixture.md'),/变化/);
    await assert.rejects(service.preview('chat','alias.md'),/普通单链接/);
  }
  const preview=await service.preview('chat','docs/sample.md');
  await writeFile(join(folder,'docs','sample.md'),'new data');
  await assert.rejects(service.use('chat',preview.token),/重新预览/);
  const attached=await service.use('chat',(await service.preview('chat','docs/sample.md')).token);
  scope.contextKey='another-model';
  await assert.rejects(service.verifyAttachment(attached),/重新预览/);
});
test('write requires exact approval, never overwrites, and rejects replaced directories and revoked permission',async t=>{
  const {service,folder}=await setup(t);
  await service.setMode('chat','read-create',approve);
  assert.equal(await service.create('chat',{path:'docs/new.md',text:'new'},async input=>{
    assert.equal(input.path,'docs/new.md');assert.equal(input.text,'new');return false;
  }),null);
  await assert.rejects(readFile(join(folder,'docs','new.md')),{code:'ENOENT'});
  assert.deepEqual(await service.create('chat',{path:'docs/new.md',text:'new'},approve),{created:true});
  assert.equal(await readFile(join(folder,'docs','new.md'),'utf8'),'new');
  await assert.rejects(service.create('chat',{path:'docs/new.md',text:'bad'},approve),/不会覆盖/);
  await assert.rejects(service.create('chat',{path:'docs/race.md',text:'bad'},async()=>{
    await rename(join(folder,'docs'),join(folder,'old'));
    await mkdir(join(folder,'docs'));return true;
  }),/变化/);
  await assert.rejects(readFile(join(folder,'docs','race.md')),{code:'ENOENT'});
  await assert.rejects(service.create('chat',{path:'no.md',text:'bad'},async()=>{
    await service.setMode('chat','off',approve);return true;
  }),/变化/);
  await assert.rejects(readFile(join(folder,'no.md')),{code:'ENOENT'});
});

test('a broad home binding is refused and an in-flight grant cannot undo revocation',async t=>{
  const {service,scope}=await setup(t);
  const original=scope.folderPath;scope.folderPath=await realpath(homedir());
  await assert.rejects(service.setMode('chat','read',approve),/专用项目/);
  scope.folderPath=original;
  await assert.rejects(service.setMode('chat','read',async()=>{
    await service.setMode('chat','off',approve);return true;
  }),/变化/);
  assert.equal(service.state('chat').mode,'off');
});
