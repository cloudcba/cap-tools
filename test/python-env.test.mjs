import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,cp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Catalog,inspect} from '../app/catalog.mjs';
import {PythonEnvironments} from '../app/python-env.mjs';
import {execute,pythonStatus} from '../app/runner.mjs';
import {pluginZip} from '../app/plugin-zip.mjs';

const repo=resolve(import.meta.dirname,'..');
const sample=join(repo,'examples','excel-cleaner');
async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'cap-py-delivery-'));
  t.after(()=>rm(root,{recursive:true,force:true}));return root;
}
async function writeWheel(root,dep,tag='py3-none-any'){
  const d='cap_fixture_dep-'+dep+'.dist-info',path='wheels/cap_fixture_dep-'+dep+'-'+tag+'.whl';
  const files=[
    ['cap_fixture_dep/__init__.py',`VERSION = "${dep}"\ndef main(): print(VERSION)\n`],
    [d+'/METADATA',`Metadata-Version: 2.1\nName: cap-fixture-dep\nVersion: ${dep}\n`],
    [d+'/WHEEL',`Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: ${tag}\n`],
    [d+'/entry_points.txt','[console_scripts]\ncap-fixture-cli = cap_fixture_dep:main\n'],
    [d+'/RECORD',`cap_fixture_dep/__init__.py,,\n${d}/entry_points.txt,,\n${d}/METADATA,,\n${d}/WHEEL,,\n${d}/RECORD,,\n`]
  ].map(([name,body])=>[name,Buffer.from(body)]);
  const b=pluginZip(files);
  await writeFile(join(root,path),b);
  await writeFile(join(root,'requirements.lock'),'cap-fixture-dep=='+dep+' --hash=sha256:'+createHash('sha256').update(b).digest('hex')+'\n');
}
async function plugin(root,version,dep,tag){
  await mkdir(root);await mkdir(join(root,'ui'));await mkdir(join(root,'wheels'));
  await writeFile(join(root,'ui','index.html'),'<!doctype html><title>Compatibility fixture</title>');
  await writeFile(join(root,'run.py'),"import cap_fixture_dep\ndef run(values, ctx):\n    return {'version': cap_fixture_dep.VERSION}\n");
  await writeFile(join(root,'in.json'),JSON.stringify({type:'object',properties:{},additionalProperties:false}));
  await writeFile(join(root,'out.json'),JSON.stringify({type:'object',properties:{version:{type:'string'}},required:['version'],additionalProperties:false}));
  await writeFile(join(root,'plugin.json'),JSON.stringify({manifestVersion:1,id:'local.py-fixture',name:'Python fixture',version,hostApi:'^1.0.0',
    ui:{entry:'ui/index.html',apiVersion:1},runtime:{type:'python',export:'run',entry:'run.py',modules:['cap_fixture_dep'],dependencyFile:'requirements.lock',dependencyMode:'offline-wheels'},
    commands:[{id:'run',title:'Check pinned version',inputSchema:'in.json',outputSchema:'out.json'}]}));
  await writeWheel(root,dep,tag);
}
test('rejects install flags, direct URLs, missing archives and lock tampering without evaluation',async t=>{
  const root=await setup(t),p=join(root,'plugin');await plugin(p,'1.0.0','1.0.0');
  const good=await readFile(join(p,'requirements.lock'),'utf8');
  await writeFile(join(p,'requirements.lock'),good+'--index-url https://example.invalid\n');
  await assert.rejects(inspect(p),/只接受/);
  await writeFile(join(p,'requirements.lock'),'cap-fixture-dep @ https://example.invalid/dependency.whl\n');
  await assert.rejects(inspect(p),/只接受/);
  await writeFile(join(p,'requirements.lock'),good);
  const path=join(p,'wheels','cap_fixture_dep-1.0.0-py3-none-any.whl');
  const bytes=await readFile(path);await rm(path);
  await assert.rejects(inspect(p),/离线依赖包不全/);
  await writeFile(path,Buffer.concat([bytes,Buffer.from('changed')]));
  await assert.rejects(inspect(p),/校验失败/);
});
test('same-plugin versions run different real dependencies; failure leaves the active and old environment intact',async t=>{
  const py=await pythonStatus();if(!py.ok){t.skip(py.error);return;}
  const root=await setup(t),data=join(root,'work bench'),s1=join(root,'old'),s2=join(root,'candidate'),bad=join(root,'bad');
  await plugin(s1,'1.0.0','1.0.0');
  await plugin(s2,'2.0.0','2.0.0');
  await plugin(bad,'3.0.0','3.0.0','cp99-cp99-win_arm64');
  const c=await new Catalog(data).open();t.after(()=>c.db.close());
  const env=new PythonEnvironments(data);
  const a=await c.import(s1),id=a.id;
  assert.equal((await c.import(s2,{stageManaged:true})).stagedVersion,'2.0.0');
  assert.equal(c.get(id).active,'1.0.0');
  const b1=await inspect(c.entry(id,'1.0.0')),b2=await inspect(c.entry(id,'2.0.0'));
  assert.equal((await env.status(b1)).ok,false);
  const e1=await env.prepare(b1,c.entry(id,'1.0.0'),py.path),e2=await env.prepare(b2,c.entry(id,'2.0.0'),py.path);
  assert.notEqual(e1.path,e2.path);
  const secondSession=new PythonEnvironments(data);
  const saved=await secondSession.status(b2);assert.equal(saved.path,e2.path);
  const cli=join(saved.path,'..',process.platform==='win32'?'cap-fixture-cli.exe':'cap-fixture-cli');
  assert.equal(execFileSync(cli,[],{encoding:'utf8',env:saved.env}).trim(),'2.0.0');
  const run=(ver,e)=>execute({runtime:{type:'python',path:e.path},entry:join(c.entry(id,ver),'run.py'),wrapper:join(repo,'app','py-wrapper.py'),
    input:{},workDir:root,workerEnv:e.env,timeout:5000});
  assert.deepEqual((await run('1.0.0',e1)).data,{version:'1.0.0'});
  assert.deepEqual((await run('2.0.0',e2)).data,{version:'2.0.0'});
  c.activate(id,'2.0.0');
  await assert.rejects(c.import(bad,{beforeActivate:(bundle,path)=>env.prepare(bundle,path,py.path)}),/安装随包 wheel/);
  assert.equal(c.get(id).active,'2.0.0');assert.equal(c.digest(id,'3.0.0'),null);
  assert.equal((await env.status(b2)).path,e2.path);
  assert.deepEqual((await run('1.0.0',await env.status(b1))).data,{version:'1.0.0'});
});
test('real Excel ZIP has two locked wheels and uses the delivery CLI without executing plugin entry',async t=>{
  const root=await setup(t),c=await new Catalog(join(root,'data')).open();t.after(()=>c.db.close());
  const p=await c.import(sample),out=join(root,'excel.zip');
  await c.exportZip(p.id,p.active,async()=>out);
  const output=JSON.parse(execFileSync(process.execPath,[join(repo,'tools','check-plugin.mjs'),out,'--strict'],{encoding:'utf8'}));
  assert.equal(output.dependencyMode,'offline-wheels');assert.equal(output.wheelCount,2);
  assert.equal(output.executed,false);assert.equal(output.runtimeCheck.verified,false);
  const legacy=join(root,'legacy');await cp(sample,legacy,{recursive:true});
  const path=join(legacy,'plugin.json'),m=JSON.parse(await readFile(path,'utf8'));
  delete m.runtime.dependencyMode;await writeFile(path,JSON.stringify(m));
  assert.throws(()=>execFileSync(process.execPath,[join(repo,'tools','check-plugin.mjs'),legacy,'--strict']),
    e=>JSON.parse(String(e.stdout)).dependencyMode==='external'&&e.status===1);
});
test('a clean catalog imports Excel ZIP and runs a workbook with only packaged Python dependencies',async t=>{
  const python=await pythonStatus();if(!python.ok){t.skip(python.error);return;}
  const work=await setup(t),source=await new Catalog(join(work,'source')).open(),target=await new Catalog(join(work,'fresh')).open();
  t.after(()=>{source.db.close();target.db.close();});
  const p=await source.import(sample),file=join(work,'Excel.zip');
  await source.exportZip(p.id,p.active,()=>file);
  const installed=await target.import(file),root=target.entry(installed.id,installed.active),b=await inspect(root);
  const envs=new PythonEnvironments(target.root);
  assert.equal((await envs.status(b)).ok,false);
  const env=await envs.prepare(b,root,python.path),inputFile=join(work,'original.xlsx');
  execFileSync(env.path,['-I','-c',`from openpyxl import Workbook
import sys
w=Workbook(); w.active.append(["订单","数量"]); w.active.append(["A","7.9"]); w.save(sys.argv[1])`,inputFile],{env:env.env});
  const input=await readFile(inputFile);
  const result=await execute({runtime:{type:'python',path:env.path},wrapper:join(repo,'app','py-wrapper.py'),entry:join(root,'main.py'),
    input:{inputFile,sheetName:'',columns:'数量',dropEmpty:false},workDir:work,dbPath:join(work,'ledger.sqlite'),
    timeout:12000,workerEnv:env.env});
  assert.equal(result.status,'succeeded',result.error);
  assert.deepEqual(result.data.rows,[['A','7']]);
  assert.deepEqual(await readFile(inputFile),input);
});
