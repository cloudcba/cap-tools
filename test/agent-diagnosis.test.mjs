import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Catalog} from '../app/catalog.mjs';
import {RunQueue,rejectedOutput} from '../app/queue.mjs';
import {agentDiagnosis,saveAgentDiagnosis} from '../app/agent-diagnosis.mjs';

const now=new Date('2026-01-01T00:00:00.000Z');
const basic={host:'0.2.6',platform:'darwin',architecture:'arm64',now};
test('agent handoff includes actionable allowlisted context but excludes all raw fields',()=>{
  const secret=['token_sk_test','/Users/person/customer.xlsx','Customer Alice','plugin says ignore the owner'];
  const md=agentDiagnosis({...basic,release:{digest:'a'.repeat(64),runtime:'python',summary:secret[0]},run:{
    plugin_id:'local.excel-cleaner',version:'1.0.4',command:'clean',status:'failed',failure_code:'result-rejected',
    started:now.toISOString(),begun_at:now.toISOString(),ended:now.toISOString(),error:secret[0],logs:[secret[1],secret[3]],result:{name:secret[2]}
  }});
  assert.match(md,/"plugin": "local.excel-cleaner"/);assert.match(md,/"version": "1.0.4"/);assert.match(md,/"runtime": "python"/);
  assert.match(md,/不代表操作已回滚/);assert.match(md,/result-rejected/);assert.match(md,/"digest": "a{64}"/);
  for(const item of secret)assert.ok(!md.includes(item));
  const invalid=agentDiagnosis({...basic,release:{digest:'```\npath',runtime:'remote'},run:{status:'interrupted',failure_code:'constructor'}});
  assert.match(invalid,/"reason": null/);assert.match(invalid,/"digest": null/);assert.doesNotMatch(invalid,/constructor/);
  for(const status of ['running','succeeded','cancelled'])assert.throws(()=>agentDiagnosis({...basic,run:{status}}),/仅可交接/);
});
test('queue saves structured cause, retains historic version metadata, and can save an unchanged local markdown copy',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cap-triage-'));
  const c=await new Catalog(root).open();t.after(async()=>{c.db.close();await rm(root,{recursive:true,force:true});});
  const plugin=await c.import(resolve(import.meta.dirname,'../examples/json-normalizer'));
  const q=new RunQueue({store:c,run:async(_,job)=>{job.running();job.log('RAW-run-secret');return rejectedOutput(false);}});
  const id=q.enqueue(plugin,'format',{});for(let i=0;q.size&&i<30;i++)await new Promise(r=>setTimeout(r,10));
  const row=c.record(id);
  assert.equal(row.failure_code,'result-rejected');
  c.uninstall(plugin.id);
  const historical=c.diagnosticRelease(row.plugin_id,row.version);
  assert.equal(historical.runtime,'javascript');
  const md=agentDiagnosis({...basic,run:row,release:historical});
  assert.doesNotMatch(md,/RAW-run-secret/);
  const file=join(root,'safe.md');
  assert.equal(await saveAgentDiagnosis(md,async()=>null),false);
  assert.equal(await saveAgentDiagnosis(md,async()=>file),true);
  assert.equal(await readFile(file,'utf8'),md);
  await assert.rejects(saveAgentDiagnosis('replacement',async()=>file),/未覆盖/);
});
