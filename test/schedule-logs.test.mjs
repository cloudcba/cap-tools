import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleRunDuration,scheduleRunKey,scheduleRunTimeline,scriptRunLogSections} from '../renderer/schedule-logs.js';

test('run duration is only shown for a valid start and finish',()=>{
  assert.equal(scheduleRunDuration('2026-12-02T08:00:00Z','2026-12-02T08:00:00.518Z'),'518 毫秒');
  assert.equal(scheduleRunDuration(0,1000),'1 秒');
  assert.equal(scheduleRunDuration(0,3200),'3.2 秒');
  assert.equal(scheduleRunDuration(0,124000),'2 分 4 秒');
  for(const finish of [null,undefined,'invalid',-1])assert.equal(scheduleRunDuration(0,finish),null);
});
test('disclosure keys isolate plugin and script runs with the same ID',()=>{
  assert.notEqual(scheduleRunKey({id:'same',kind:'plugin'}),scheduleRunKey({id:'same',kind:'script'}));
  assert.equal(scheduleRunKey({id:'same'}),scheduleRunKey({id:'same',kind:'script'}));
});
test('diagnostics and streams stay separate; formatting never changes copied text',()=>{
  const raw=' {"数量":12}\r\n';
  const [diagnostic,stdout,stderr]=scriptRunLogSections({error:'exit 1',stdout:raw,stderr:'{"warning":1}',output:'duplicate'});
  assert.deepEqual([diagnostic.key,stdout.key,stderr.key],['diagnostic','stdout','stderr']);
  assert.equal(stdout.raw,raw);
  assert.equal(stdout.text,'{\n  "数量": 12\n}');
  assert.equal(stderr.text,'{"warning":1}');
  assert.equal(stderr.format,null);
  assert.deepEqual(scriptRunLogSections({stdout:'',stderr:'',output:'ignore mixed output'}),[]);
  const [legacy]=scriptRunLogSections({stdout:null,stderr:null,output:'旧日志'});
  assert.equal(legacy.raw,'旧日志');
});

test('scheduled and skipped trajectories distinguish due time, scheduler decision and worker dispatch',()=>{
  const due='2026-12-02T08:00:00Z', observed='2026-12-02T08:00:05Z', end='2026-12-02T08:00:09Z';
  assert.deepEqual(scheduleRunTimeline({kind:'plugin',trigger:'schedule',status:'skipped',scheduledFor:due,
    startedAt:observed,finishedAt:observed,scheduleReason:'overlap'}),[
    ['触发方式','定时触发'],['计划触发',due,'time'],['判定时间',observed,'time'],['执行情况','其他运行尚未结束']
  ]);
  assert.equal(scriptRunLogSections({status:'skipped',error:'本轮未执行'})[0].label,'跳过说明');
  assert.deepEqual(scheduleRunTimeline({kind:'plugin',trigger:'manual',status:'failed',startedAt:observed,
    finishedAt:end,failureCode:'preflight',step:1}),[
    ['触发方式','手动触发'],['入队时间',observed,'time'],['结束记录',end,'time'],['最后记录进度','第 1 步'],['诊断代码','preflight']
  ]);
  assert.deepEqual(scheduleRunTimeline({status:'succeeded'}),[['触发方式','未记录']]);
});

test('scheduled two-step traces use distinct skip labels and leave legacy due time blank',()=>{
  const startedAt='2026-12-02T08:00:05Z';
  const flow={kind:'flow',trigger:'schedule',status:'skipped',startedAt};
  assert.deepEqual(scheduleRunTimeline(flow),[
    ['触发方式','定时触发'],['判定时间',startedAt,'time'],['执行情况','本轮未执行']
  ]);
  for(const [scheduleReason,label] of Object.entries({
    'queue-full':'自动化队列已满','flow-unavailable':'流程指令或授权已失效',
    'source-unavailable':'已保存的 CSV 缺失或内容已变化'
  }))assert.deepEqual(scheduleRunTimeline({...flow,scheduleReason}).at(-1),['执行情况',label]);
});
