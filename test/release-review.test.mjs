import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Catalog} from '../app/catalog.mjs';
import {Workshop} from '../app/workshop.mjs';
import {Automation} from '../app/automation.mjs';
import {execute} from '../app/runner.mjs';
import {lineDiff} from '../app/plugin-review.mjs';
import {decideClose,getClosePreference,setClosePreference} from '../app/close-policy.mjs';
import {diagnosticReport,saveDiagnostic} from '../app/diagnostics.mjs';
const repo=resolve(import.meta.dirname,'..');
const examples=join(repo,'examples'),health='local.json-health',normal='local.json-normalizer';
async function work(t){
  const root=await mkdtemp(join(tmpdir(),'cap-release-')),catalog=await new Catalog(join(root,'db')).open();
  t.after(async()=>{catalog.db.close();await rm(root,{recursive:true,force:true});});
  const auto=new Automation(catalog,{});
  let invoked=0;
  const w=await new Workshop(catalog,join(examples,'json-formatter'),{
    related:(p,v)=>auto.impactFor(p,v),
    runner:async(s,c,input)=>{
      invoked++;
      const cwd=await mkdtemp(join(s.work,'case-'));
      return execute({runtime:{type:'javascript'},entry:join(s.root,s.bundle.manifest.runtime.entry),wrapper:join(repo,'app','js-wrapper.cjs'),
        workDir:cwd,input,timeout:4000,control:{},onProgress:()=>{},onLog:()=>{}});
    }
  }).open();
  return {root,catalog,w,auto,invoked:()=>invoked};
}
const yes=async()=>true;
const file=(root,...path)=>join(root,'plugin',...path);
test('upgrade gets isolated reusable development, previews impact and leaves existing scheduled pins until release',async t=>{
  const {catalog,w,auto}=await work(t);
  for(const n of ['json-normalizer','json-health'])await catalog.import(join(examples,n));
  for(const x of auto.commands())auto.grant(x.plugin,x.command,x.version,x.digest,true);
  const flow=auto.createFlow('旧版计划',normal+'/format',health+'/profile');
  await auto.createSchedule(flow,5,{text:'[1,2]'});
  const id=await w.openFromRelease(health);assert.equal(await w.openFromRelease(health),id);
  const folder=await w.folder(id),path=file(folder,'main.mjs');
  await writeFile(path,(await readFile(path,'utf8'))+'\n// reviewed change\n');
  assert.equal((await w.devStatus(id)).state,'changed');
  const checked=await w.validate(id);
  assert.equal(checked.impact.flows[0].name,'旧版计划');assert.equal(checked.impact.schedules[0].enabled,true);
  assert.equal(checked.impact.grants,3);
  assert.equal(auto.flows()[0].available,true);
  const diff=await w.review(id,checked.digest,'main.mjs');
  assert.ok(diff.rows.some(x=>x.t==='add'&&x.text.includes('reviewed change')));
  assert.equal(catalog.get(health).active,'1.1.2');
  await assert.rejects(w.publish(id,checked.digest,yes),/先通过/);
  const report=await w.accept(id,checked.digest,yes);assert.equal(report.passed,true);
  assert.equal(report.rows.length,4);
  assert.equal((await w.publish(id,checked.digest,yes)).active,'1.1.3');
  assert.equal(auto.flows()[0].available,false);
  assert.equal((await w.devStatus(id)).state,'clean');
  await writeFile(file(folder,'ui','extra.txt'),'second change');
  assert.equal((await w.devStatus(id)).state,'changed');
  const modified=await w.validate(id);
  await assert.rejects(w.exportZip(id,modified.digest,async()=>null),/生成下一版本/);
  const next=await w.nextDraft(id), nextDir=await w.folder(next);
  assert.equal(await readFile(file(nextDir,'ui','extra.txt'),'utf8'),'second change');
  assert.equal(w.list().find(x=>x.id===next).version,'1.1.4');
  assert.equal(catalog.get(health).active,'1.1.3');
});
test('changed behaviors fail fixed sample, changed bytes invalidate previous result',async t=>{
  const {catalog,w,invoked}=await work(t);
  await catalog.import(join(examples,'json-health'));
  const id=await w.openFromRelease(health),folder=await w.folder(id),p=file(folder,'main.mjs');
  const original=await readFile(p,'utf8');
  const first=await w.validate(id);
  assert.equal(await w.accept(id,first.digest,async()=>false),null);assert.equal(invoked(),0);
  assert.equal((await w.accept(id,first.digest,yes)).passed,true);
  await writeFile(p,original.replace('if(v===null||','if(v===0||v===false||v===null||'));
  await assert.rejects(w.publish(id,first.digest,yes),/重新校验/);
  const review=await w.validate(id);
  assert.equal(review.acceptance.report.stale,true);
  const r=await w.accept(id,review.digest,yes);
  assert.equal(r.passed,false);assert.equal(r.rows[0].code,'assertion');
  assert.ok(r.rows[0].comparisons.some(x=>!x.passed&&x.field==='missing'));
  await assert.rejects(w.publish(id,review.digest,yes),/先通过/);
});
test('schema/input changes and incompatible business storage are shown and blocked',async t=>{
  const {catalog,w}=await work(t);
  await catalog.import(join(examples,'json-formatter'));
  const id=await w.openFromRelease('local.json-formatter'),folder=await w.folder(id);
  const m=JSON.parse(await readFile(file(folder,'plugin.json'),'utf8'));
  m.storage={sqlite:true,schemaVersion:2};delete m.commands[0].automation;await writeFile(file(folder,'plugin.json'),JSON.stringify(m));
  const input=JSON.parse(await readFile(file(folder,'input.json'),'utf8'));
  input.properties.extra={type:'string'};input.required.push('extra');await writeFile(file(folder,'input.json'),JSON.stringify(input));
  const result=await w.validate(id);
  assert.equal(result.impact.blocking,true);
  assert.ok(result.impact.issues.some(x=>x.label.includes('新增必填 extra')));
  await assert.rejects(w.publish(id,result.digest,yes),/不支持自动迁移/);
});
test('bounded line diff preserves original/new line numbers and flags line ending-only changes',()=>{
  const result=lineDiff('a\nb\nc','a\nx\nc');
  assert.deepEqual(result.rows[1],{t:'delete',old:2,text:'b'});
  assert.deepEqual(result.rows[2],{t:'add',next:2,text:'x'});
  assert.equal(lineDiff('a\r\nb','a\nb').lineEndingsChanged,true);
  assert.equal(lineDiff('x\n'.repeat(700),'x').kind,'summary');
});
test('diagnostics are allowlisted and non-overwriting, close preferences persist and can reset',async t=>{
  const {catalog,root,w}=await work(t),id=await w.create({plugin:'local.report-demo',name:'Report'});
  w.note(id,'acceptance','failed','acceptance-failed');
  const report=diagnosticReport({host:'0.1.9',platform:'darwin',architecture:'arm64',draft:w.diagnostic(id),
    run:{plugin_id:'local.test',version:'1.0.0',command:'run',status:'failed',started:'2026-11-28T15:01:00.000Z',begun_at:'2026-11-28T15:01:00.001Z',
      result:{outputFile:'/private/example'},error:'API_TOKEN=SECRET',logs:['private'],invalid:'sensitive'}});
  const dest=join(root,'diag.json');
  assert.equal(await saveDiagnostic(report,async()=>dest),true);
  await assert.rejects(saveDiagnostic(report,async()=>dest),/未覆盖/);
  const asText=await readFile(dest,'utf8');
  assert.doesNotMatch(asText,/private|SECRET|logs|outputFile|sensitive/);
  assert.equal(JSON.parse(asText).run.phase,'execution');
  assert.equal(JSON.parse(asText).draft.latest.code,'acceptance-failed');
  assert.equal(getClosePreference(catalog),'ask');
  assert.equal(await decideClose(catalog,async()=>({response:2,checkboxChecked:true})),'cancel');
  assert.equal(getClosePreference(catalog),'ask');
  assert.equal(await decideClose(catalog,async()=>({response:1,checkboxChecked:true})),'minimize');
  assert.equal(await decideClose(catalog,async()=>{throw Error('no prompt');}),'minimize');
  setClosePreference(catalog,'ask');
  assert.equal(await decideClose(catalog,async()=>({response:0,checkboxChecked:false})),'quit');
  assert.equal(getClosePreference(catalog),'ask');
});
test('removing a candidate acceptance file cannot remove the installed baseline cases',async t=>{
  const {catalog,w}=await work(t);
  const id=await w.create({plugin:'local.acceptance-baseline',name:'验收脚手架'}),folder=await w.folder(id);
  const cases={cases:[{id:'format-basic',command:'format',input:{text:'[]'},expect:{formatted:'[]'}}]};
  await writeFile(file(folder,'acceptance.json'),JSON.stringify(cases));
  const c=await w.validate(id);assert.equal(c.acceptance.cases.length,1);
  await w.accept(id,c.digest,yes);await w.publish(id,c.digest,yes);
  const next=await w.openFromRelease('local.acceptance-baseline');
  await rm(file(await w.folder(next),'acceptance.json'));
  const d=await w.validate(next);
  assert.deepEqual(d.acceptance.cases.map(x=>x.key),['原版本 / format-basic']);
  assert.equal(d.impact.blocking,true);
  assert.equal((await w.accept(next,d.digest,yes)).passed,true);
  await assert.rejects(w.publish(next,d.digest,yes),/保留原版本/);
  await writeFile(file(await w.folder(next),'acceptance.json'),JSON.stringify(cases));
  const fixed=await w.validate(next);assert.equal(fixed.impact.blocking,false);
  assert.equal(fixed.acceptance.cases.length,1,'identical old and draft fixtures run once');
});

test('unsupported baseline sample needs digest-bound manual confirmation, without weakening automatic cases',async t=>{
  const {catalog,w,root,invoked}=await work(t);
  const {cp}=await import('node:fs/promises');
  const baseline=join(root,'inherited');await cp(join(examples,'file-rename'),baseline,{recursive:true});
  const fixture=JSON.stringify({cases:[{id:'preview-files',command:'preview',input:{directory:'fixture'},expect:{example:true}}]});
  await writeFile(join(baseline,'acceptance.json'),fixture);
  const old=await catalog.import(baseline),id=await w.openFromRelease(old.id);
  let x=await w.validate(id);
  assert.equal(x.acceptance.cases[0].mode,'manual');
  assert.equal(x.acceptance.cases[0].reason,'需要文件或目录');
  await assert.rejects(w.accept(id,x.digest,yes),/没有配置/);assert.equal(invoked(),0);
  await assert.rejects(w.publish(id,x.digest,yes),/人工验收/);
  assert.equal(await w.manualAcceptance(id,x.digest,'测试目录两条示例文件均通过',()=>false),null);
  assert.ok((await w.manualAcceptance(id,x.digest,'测试目录两条示例文件均通过',yes)).at);
  const dir=await w.folder(id);await writeFile(file(dir,'readme-qa.md'),'new reviewed candidate');
  x=await w.validate(id);assert.equal(x.acceptance.manual,null);
  await assert.rejects(w.publish(id,x.digest,yes),/人工验收/);
  await rm(file(dir,'acceptance.json'));x=await w.validate(id);
  await assert.rejects(w.publish(id,x.digest,yes),/保留原版本/);
  await writeFile(file(dir,'acceptance.json'),fixture);x=await w.validate(id);
  await w.manualAcceptance(id,x.digest,'测试目录两条示例文件均通过',yes);
  assert.equal((await w.publish(id,x.digest,yes)).active,'1.0.3');

  await catalog.import(join(examples,'json-health'));const bid=await w.openFromRelease(health), b=await w.folder(bid);
  const mf=file(b,'plugin.json'),m=JSON.parse(await readFile(mf,'utf8'));
  m.commands[0].confirm=true;delete m.commands[0].automation;await writeFile(mf,JSON.stringify(m));
  const changed=await w.validate(bid);
  assert.ok(changed.acceptance.cases.filter(c=>c.command==='profile').every(c=>c.mode==='missing'));
  await assert.rejects(w.manualAcceptance(bid,changed.digest,'测试目录两条示例文件均通过',yes),/没有可确认/);
  await assert.rejects(w.publish(bid,changed.digest,yes),/不可运行/);
});

test('old scheduled occurrence is visible when skipped and a verified copy stays disabled',async t=>{
  const {catalog,w,auto}=await work(t);
  let time=Date.now();auto.clock=()=>time;
  for(const n of ['json-normalizer','json-health'])await catalog.import(join(examples,n));
  const grant=x=>auto.grant(x.plugin,x.command,x.version,x.digest,true);
  auto.commands().forEach(grant);
  const addFlow=()=>auto.createFlow('示例流程',normal+'/format',health+'/profile');
  const prior=addFlow(),id=await auto.createSchedule(prior,3,{text:'[1,2]'});
  const draft=await w.openFromRelease(normal),r=await w.validate(draft);
  assert.equal((await w.accept(draft,r.digest,yes)).passed,true);
  assert.equal((await w.publish(draft,r.digest,yes)).active,'1.1.2');
  auto.revokePlugin(normal);
  time+=180001;auto.tick();auto.tick();
  assert.equal(auto.schedules().find(s=>s.id===id).enabled,0);
  assert.equal(auto.recent().length,1);assert.equal(auto.recent()[0].status,'skipped');
  assert.match(auto.recent()[0].note,/已暂停/);
  assert.throws(()=>auto.setSchedule(id,true),/授权/);
  grant(auto.commands().find(x=>x.plugin===normal));
  const next=addFlow(),nextId=await auto.copySchedule(id,next);
  assert.equal(auto.schedules().find(s=>s.id===nextId).enabled,0);
  const saved=catalog.db.prepare('SELECT params,minutes FROM auto_schedules WHERE id=?').get(nextId);
  assert.deepEqual(JSON.parse(saved.params),{text:'[1,2]'});assert.equal(saved.minutes,3);
  auto.setSchedule(nextId,true);assert.equal(auto.schedules().find(s=>s.id===nextId).enabled,1);
});
