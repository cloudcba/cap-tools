import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {decodeScriptOutput,scriptOutputCapture} from '../app/script-output.mjs';
import {runScheduledScript} from '../app/script-schedule-runner.mjs';
import {pythonStatus} from '../app/runner.mjs';
import {displayScheduleLog,scriptRunLogSections} from '../renderer/schedule-logs.js';

test('scheduled Windows bytes use strict UTF-8, recognize UTF-16 and can fall back to legacy Chinese per line',()=>{
  const gbk=Buffer.from('c4e3bac30d0a','hex'); // 你好 CRLF
  assert.equal(decodeScriptOutput(gbk,{windows:true}),'你好\n');
  assert.equal(decodeScriptOutput(Buffer.concat([Buffer.from('UTF-8 编码\r\n'),gbk]),{windows:true}),'UTF-8 编码\n你好\n');
  assert.equal(decodeScriptOutput(Buffer.concat([Buffer.from([255,254]),Buffer.from('日志\r\n','utf16le')]),{windows:true}),'日志\n');
  assert.equal(decodeScriptOutput(Buffer.from('\x1b[31m中文\x1b[0m\r\n')),'中文\n');
});
test('capturing split multibyte output preserves characters and truncates without adding mojibake',()=>{
  const value=Buffer.from('中文');
  const split=scriptOutputCapture(100,true),truncated=scriptOutputCapture(4,true);
  split.append(value.subarray(0,2));split.append(value.subarray(2));assert.equal(split.finish(),'中文');
  truncated.append(value.subarray(0,2));truncated.append(value.subarray(2));
  assert.equal(truncated.finish(),'中\n[输出已截断]');
});
test('real Python output keeps stdout and stderr separate and handles bytes from a legacy subprocess fixture',async t=>{
  const runtime=await pythonStatus();
  if(!runtime.ok){t.skip('Python 3.10+ unavailable');return;}
  const dir=await mkdtemp(join(tmpdir(),'cap-python-output-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source='import sys\nprint("标准输出")\nsys.stdout.buffer.write("你好".encode("gbk") + b"\\r\\n")\nprint("错误明细", file=sys.stderr)\nraise RuntimeError("测试异常")\n';
  const result=await runScheduledScript({source:Buffer.from(source),extension:'.py',workDir:dir,signal:new AbortController().signal,
    resolvePython:async()=>runtime,platform:'win32',
    launch:(file,args,opts)=>spawn(file,args,{cwd:opts.cwd,env:opts.env,stdio:['pipe','pipe','pipe']})});
  assert.equal(result.status,'failed');assert.equal(result.stdout,'标准输出\n你好\n');
  assert.match(result.stderr,/错误明细/);assert.match(result.stderr,/RuntimeError: 测试异常/);
  assert.match(result.output,/标准输出/);assert.match(result.output,/测试异常/);
});
test('log formatting prettifies JSON without changing raw persisted content and preserves old records',()=>{
  const plain='{"结果":[1,2]}';
  assert.equal(displayScheduleLog(plain).format,'JSON');
  assert.match(displayScheduleLog(plain).text,/\n  "结果": \[/);
  assert.deepEqual(displayScheduleLog('{"bad":}'),{text:'{"bad":}',format:null});
  const result=scriptRunLogSections({stdout:plain,stderr:'warning',error:'exit 1',output:'do not duplicate'});
  assert.deepEqual(result.map(x=>x.label),['执行错误','标准输出 · stdout','错误流 · stderr']);
  assert.equal(scriptRunLogSections({stdout:null,stderr:null,output:'v0.3.0 output'})[0].label,'历史输出');
});
