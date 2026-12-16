import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const repo=resolve(import.meta.dirname,'..');
const node=(...args)=>promisify(execFile)(process.execPath,args,{cwd:repo});

test('the delivered JSON example ZIP imports into a clean catalog and passes success and failure cases',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cap-sdk-package-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const zip=join(dir,'json-normalizer.zip');
  await node('tools/pack-plugin.mjs','examples/json-normalizer',zip);
  const {stdout}=await node('tools/check-plugin.mjs',zip,'--strict','--run-fixtures');
  const report=JSON.parse(stdout);
  assert.equal(report.importCheck.status,'passed');
  assert.equal(report.hostApi,'^1.0.0');
  assert.equal(report.uiApiVersion,1);
  assert.equal(report.fixtureCheck.status,'passed');
  assert.equal(report.fixtureCheck.rows.length,4);
  assert.equal(report.fixtureCheck.rows.filter(x=>x.command==='format'&&x.passed).length,2);
  assert.equal(report.nativeAppVerified,false);
});
