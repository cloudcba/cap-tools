import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {Catalog} from '../app/catalog.mjs';
import {Workshop} from '../app/workshop.mjs';
import {AutomationBridge} from '../app/automation-bridge.mjs';
import {createWorkshopCli} from '../app/workshop-cli.mjs';

const repo=resolve(import.meta.dirname,'..');
async function fixture(t,{confirm}={}){
  const root=await mkdtemp(join(tmpdir(),'cap-cli-workshop-'));
  const catalog=await new Catalog(root).open();
  const template=join(repo,'examples','json-formatter');
  const installed=await catalog.import(template);let ran=0,enabled=false,epoch=0;
  const workshop=await new Workshop(catalog,template,{runner:async(s,_c,input)=>{
    ran++;
    if(!confirm)throw Error('unexpected runner');
    const mod=await import(pathToFileURL(join(s.root,s.bundle.manifest.runtime.entry)).href);
    try{return {status:'succeeded',data:await mod.run(input)};}
    catch{return {status:'failed',reason:'script'};}
  }}).open();
  const dispatch=createWorkshopCli(workshop,x=>{
    if(x.op==='capabilities')return {protocol:2,operations:['list','run']};
    if(x.op==='list')return [];
    throw Error('未知的 CLI 操作');
  },()=>enabled,confirm?{session:()=>epoch,publish:async(id,digest,allowed)=>{
    const verified=await workshop.validate(id);
    if(verified.digest!==digest)throw Error('草稿已修改');
    if(verified.acceptance.cases.some(x=>x.mode==='automatic')&&!verified.acceptance.report?.passed){
      const r=await workshop.accept(id,digest,()=>allowed());
      if(!r?.passed)return null;
    }
    return workshop.publish(id,digest,async()=>await confirm()&&allowed(),undefined,allowed);
  }}:undefined);
  const bridge=new AutomationBridge(root,dispatch);await bridge.start();
  t.after(async()=>{await bridge.stop();catalog.db.close();await rm(root,{recursive:true,force:true});});
  const cli=(args,input)=>new Promise((res,rej)=>{
    const p=spawn(process.execPath,[join(repo,'cli','cap-tools.mjs'),'--data-dir',root,...args],{stdio:'pipe'});
    let out='',err='';
    p.stdout.setEncoding('utf8').on('data',x=>out+=x);p.stderr.setEncoding('utf8').on('data',x=>err+=x);
    p.on('error',rej);p.on('close',code=>res({code,data:out?JSON.parse(out):null,err}));
    p.stdin.end(input===undefined?undefined:JSON.stringify(input));
  });
  return {catalog,workshop,installed,dispatch,cli,ran:()=>ran,enable:value=>{epoch++;return enabled=value;},bridge};
}
test('real CLI shares an isolated workshop draft and submits an exact candidate without executing or publishing',async t=>{
  const f=await fixture(t);
  assert.equal((await f.cli(['capabilities'])).data.workshop.enabled,false);
  assert.match((await f.cli(['draft-open',f.installed.id])).err,/单独启用/);
  f.enable(true);
  assert.ok((await f.cli(['capabilities'])).data.operations.includes('draft-submit'));
  assert.deepEqual((await f.cli(['capabilities'])).data.workshop.templates,['ui','cli']);
  const opened=await f.cli(['draft-open',f.installed.id]);
  assert.equal(opened.code,0,opened.err);
  const {id,folder,version,baseVersion,handoff}=opened.data;
  assert.equal(baseVersion,f.installed.active);assert.notEqual(version,baseVersion);
  assert.match(handoff,/只编辑本目录内的 plugin/);
  assert.equal((await f.cli(['draft-open',f.installed.id])).data.id,id);
  const pkg=join(folder,'plugin'), path=join(pkg,'README.md');
  const installedRoot=f.catalog.entry(f.installed.id,f.installed.active);
  const before=await f.catalog.get(f.installed.id).active;
  const change=await readFile(join(pkg,'plugin.json'),'utf8');
  await writeFile(join(pkg,'plugin.json'),'{broken');
  const bad=await f.cli(['draft-check',id]);
  assert.equal(bad.code,2);assert.equal(bad.data.diagnostics[0].path,'plugin.json');assert.equal(bad.data.executed,false);
  await writeFile(join(pkg,'plugin.json'),change);await writeFile(path,'candidate 1');
  const ok=await f.cli(['draft-check',id]);
  assert.equal(ok.code,0,ok.err);assert.equal(ok.data.valid,true);
  assert.ok(ok.data.changes.some(x=>x.path==='README.md'));
  const accepted=await f.cli(['draft-submit',id,ok.data.digest]);
  assert.equal(accepted.code,0,accepted.err);
  assert.deepEqual(accepted.data,{id,digest:ok.data.digest,status:'pending-desktop-review'});
  assert.equal(f.workshop.list().find(x=>x.id===id).submitted_digest,ok.data.digest);
  assert.equal((await f.cli(['draft-list'])).data[0].submitted,true);
  await writeFile(path,'candidate 2');
  assert.match((await f.cli(['draft-submit',id,ok.data.digest])).err,/重新自检/);
  assert.notEqual((await f.workshop.devStatus(id)).digest,ok.data.digest);
  assert.equal(f.workshop.list().find(x=>x.id===id).submitted_digest,ok.data.digest);
  assert.equal(f.ran(),0);assert.equal(f.catalog.get(f.installed.id).active,before);
  assert.equal(f.catalog.digest(f.installed.id,version),null);
  assert.notEqual(await readFile(join(installedRoot,'plugin.json'),'utf8'),await readFile(join(pkg,'plugin.json'),'utf8'));
  f.enable(false);
  assert.match((await f.cli(['draft-list'])).err,/单独启用/);
  assert.deepEqual((await f.cli(['list'])).data,[]);
});

test('CLI template creation rejects arbitrary paths and does not expose runtime, trial, or publication operations',async t=>{
  const f=await fixture(t);f.enable(true);
  const created=await f.cli(['draft-new'],{plugin:'local.my-cli-draft',name:'测试工具'});
  assert.equal(created.code,0,created.err);
  assert.equal(created.data.version,'1.0.0');
  const manifest=JSON.parse(await readFile(join(created.data.folder,'plugin','plugin.json'),'utf8'));
  assert.deepEqual(manifest.commands[0].automation,{});
  assert.equal((await f.cli(['capabilities'])).data.workshop.defaultTemplate,'cli');
  const desktop=await f.cli(['draft-new'],{plugin:'local.ui-draft',name:'桌面工具',template:'ui'});
  const ui=JSON.parse(await readFile(join(desktop.data.folder,'plugin','plugin.json'),'utf8'));
  assert.equal(ui.commands[0].automation,undefined);
  assert.equal((await f.cli(['draft-check',created.data.id])).data.acceptance.length,2);
  assert.match((await f.cli(['draft-new'],{plugin:'local.other',name:'测试',template:'../other'})).err,/模板仅支持/);

  assert.match(await readFile(join(created.data.folder,'AGENTS.md'),'utf8'),/local\.my-cli-draft/);
  assert.equal(f.catalog.get('local.my-cli-draft'),undefined);
  await assert.rejects(f.dispatch({op:'draft-new',input:{plugin:'local.out',name:'x',path:'/tmp'}}),/需要插件 ID/);
  await assert.rejects(f.dispatch({op:'draft-check',id:created.data.id,path:'/tmp'}),/无效的/);
  await assert.rejects(f.dispatch({op:'draft-publish',id:created.data.id}),/未知的/);
  await assert.rejects(f.dispatch({op:'draft-accept',id:created.data.id}),/未知的/);
  await f.bridge.stop();
  assert.match((await f.cli(['draft-list'])).err,/未连接/);
  assert.equal(f.ran(),0);
});

async function publicationStatus(f,id,digest,status){
  for(let i=0;i<40;i++){
    const r=await f.cli(['draft-publish-status',id,digest]);
    if(r.data?.status===status)return r.data;
    if(r.data?.status!=='pending-desktop-review')assert.fail(JSON.stringify(r));
  }
  assert.fail('publication did not settle');
}
test('real external CLI publishes new and updated candidates, with desktop consent and idempotent receipts',async t=>{
  let approve,consents=0;
  const f=await fixture(t,{confirm:()=>{consents++;return new Promise(r=>{approve=r;});}});
  f.enable(true);
  const caps=(await f.cli(['capabilities'])).data;
  assert.equal(caps.workshop.publication.confirmation,'desktop');
  let draft=(await f.cli(['draft-new'],{plugin:'local.externally-developed',name:'示例工具',template:'cli'})).data;
  for(const update of [false,true]){
    if(update){
      draft=(await f.cli(['draft-open',draft.plugin])).data;
      assert.equal(draft.baseVersion,'1.0.0');
    }
    await writeFile(join(draft.folder,'plugin','README.md'),update?'Updated sample':'New sample');
    const {digest}=(await f.cli(['draft-check',draft.id])).data;
    const args=['draft-publish',draft.id,digest];
    const previous=f.catalog.get(draft.plugin)?.active;
    assert.equal((await f.cli(args)).data.status,'pending-desktop-review');
    assert.equal((await f.cli(args)).data.status,'pending-desktop-review');
    for(let i=0;i<80&&!approve;i++)await new Promise(r=>setTimeout(r,20));
    assert.ok(approve);
    assert.equal(f.catalog.get(draft.plugin)?.active,previous);
    approve(true);approve=null;
    const result=await publicationStatus(f,draft.id,digest,'published');
    assert.equal(result.version,draft.version);
    assert.equal(f.catalog.get(draft.plugin).active,draft.version);
    assert.equal((await f.cli(args)).data.status,'published');
  }
  assert.equal(consents,2);
});
test('real external CLI rejects a changed draft and a declined publication without installing',async t=>{
  let consents=0;
  const f=await fixture(t,{confirm:()=>{consents++;return false;}});
  f.enable(true);
  const {id,folder,plugin}=(await f.cli(['draft-new'],{plugin:'local.no-publication',name:'示例工具',template:'cli'})).data;
  const {digest}=(await f.cli(['draft-check',id])).data;
  await writeFile(join(folder,'plugin','README.md'),'Candidate changed');
  assert.equal((await f.cli(['draft-publish',id,digest])).data.status,'pending-desktop-review');
  await publicationStatus(f,id,digest,'failed');
  assert.equal(consents,0);
  const checked=(await f.cli(['draft-check',id])).data;
  await f.cli(['draft-publish',id,checked.digest]);
  await publicationStatus(f,id,checked.digest,'cancelled');
  assert.equal(consents,1);
  assert.equal(f.catalog.get(plugin),undefined);
});
