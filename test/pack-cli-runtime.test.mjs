import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp,mkdir,mkdtemp,readFile,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runtimeAsset,stageCliRuntime,verifyAsset,nodeVersion } from '../build/pack-cli-runtime.mjs';
import { agentCliCommand } from '../renderer/agent-quickstart.js';

const release='node-v'+nodeVersion;
test('targets use a distinct pinned official runtime and fail closed on an unsupported architecture',async()=>{
  const targets=[['win32',1,'node.exe'],['darwin',1,'node'],['darwin',3,'node'],['linux',1,'node'],['linux',3,'node']];
  const hashes=targets.map(([os,arch,exec])=>{
    const asset=runtimeAsset(os,arch);
    assert.ok(asset.url.startsWith('https://nodejs.org/dist/v'+nodeVersion+'/'));
    assert.equal(asset.executable,exec);
    assert.match(asset.sha,/^[a-f0-9]{64}$/);
    return asset.sha;
  });
  assert.equal(new Set(hashes).size,targets.length);
  assert.throws(()=>runtimeAsset('win32',3),/不支持打包/);
  assert.throws(()=>runtimeAsset('darwin',4),/不支持打包/);
  const packageJson=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
  assert.equal(packageJson.build.afterPack,'./build/pack-cli-runtime.mjs');
});
test('runtime verification rejects corrupted, empty and oversized artifacts',()=>{
  const payload=Buffer.from('runtime fixture'), spec={name:'test',sha:createHash('sha256').update(payload).digest('hex')};
  assert.equal(verifyAsset(payload,spec),payload);
  for(const bytes of [Buffer.alloc(0),Buffer.from('wrong')]) assert.throws(()=>verifyAsset(bytes,spec),/校验失败/);
  assert.throws(()=>verifyAsset(payload,{...spec,limit:1}),/校验失败/);
});
async function packageFixture(t){
  const root=await mkdtemp(join(tmpdir(),'cap cli 验收 '));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const resources=join(root,'resources 资源');
  await cp(new URL('../cli/',import.meta.url),join(resources,'cli'),{recursive:true});
  return {root,resources};
}
test('offline cache rejects an invalid binary and never falls back to network',async t=>{
  const {root,resources}=await packageFixture(t),cache=join(root,'cache');
  await mkdir(cache);
  const asset=runtimeAsset('win32',1);
  await writeFile(join(cache,asset.name),'not the pinned runtime');
  await writeFile(join(cache,release+'-LICENSE'),'not the pinned license');
  await assert.rejects(stageCliRuntime({electronPlatformName:'win32',arch:1,appOutDir:root,
    packager:{getResourcesDir:()=>resources}}, {cache,fetchImpl:()=>assert.fail('must not fetch')}),/校验失败/);
});
test('official bundled runtime works on the build host without PATH Node', {
  skip:!process.env.CAP_TOOLS_CLI_RUNTIME_CACHE || process.platform==='win32' ||
    !['x64','arm64'].includes(process.arch)
},async t=>{
  const {root,resources}=await packageFixture(t);
  await stageCliRuntime({electronPlatformName:process.platform,arch:process.arch==='x64'?1:3,
    appOutDir:root,packager:{getResourcesDir:()=>resources}});
  const cli=join(resources,'cli'),cliRuntimePath=join(cli,'runtime','node');
  assert.match(await readFile(join(cli,'runtime','LICENSE'),'utf8'),/Node.js/);
  const options={cliPath:join(cli,'cap-tools.mjs'),cliRuntimePath,dataDir:join(root,'无连接 工作台'),platform:process.platform};
  const env={...process.env,PATH:'/no-global-programs-here',NODE_OPTIONS:''};
  const withShell=tail=>spawnSync('/bin/sh',['-c',agentCliCommand(options,tail)],{encoding:'utf8',env});
  const diagnosed=withShell('doctor --json');
  assert.equal(diagnosed.stderr,'');assert.equal(diagnosed.status,2);
  const report=JSON.parse(diagnosed.stdout);
  assert.equal(report.nodeVersion,nodeVersion);
  assert.equal(report.connected,false);
  assert.equal(report.error.code,'BRIDGE_NOT_CONNECTED');
  const version=withShell('--version');
  assert.equal(version.stderr,'');assert.equal(version.status,0);assert.match(version.stdout,/^\d+\.\d+\.\d+\s*$/);
  const bad=withShell('--json invalid-command');
  assert.equal(bad.stdout,'');assert.notEqual(bad.status,0);assert.match(bad.stderr,/USAGE/);
});
