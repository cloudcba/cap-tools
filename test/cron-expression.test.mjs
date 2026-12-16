import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCron,nextCronTime} from '../renderer/cron-expression.js';
import {calendarNeedsRebase,normalizeTiming,initialScheduleTime,advanceScheduleTime} from '../app/local-calendar.mjs';

const local=(y,m,d,h=0,min=0)=>+new Date(y,m-1,d,h,min);
test('cron parses list, range, step, named month/day; Sunday 0 and 7 are aliases',()=>{
  assert.equal(parseCron('*/15 9-18 * jan,mar mon-fri').expression,'*/15 9-18 * JAN,MAR MON-FRI');
  assert.equal(nextCronTime('*/15 9-18 * * MON-FRI',local(2026,1,2,18,46)),local(2026,1,5,9));
  assert.equal(nextCronTime('0 9 * * 7',local(2026,1,3,20)),nextCronTime('0 9 * * SUN',local(2026,1,3,20)));
  assert.equal(nextCronTime('0 9 20 * MON',local(2026,1,19,9)),local(2026,1,20,9)); // both restricted: OR
  assert.equal(nextCronTime('0 9 20 * MON',local(2026,1,20,9)),local(2026,1,26,9));
  assert.equal(nextCronTime('0 0 29 FEB *',local(2026,3,1)),local(2028,2,29));
});
test('invalid fields, shell syntax, no calendar match and conflicting modes are rejected',()=>{
  for(const expr of ['@reboot','* * * * * *','*/0 * * * *','0 24 * * *','0 0 * * FRI-MON','1, * * * *','0 0 * * MON#1','* * * * *\nls','* * * * * cat'])
    assert.throws(()=>parseCron(expr));
  assert.throws(()=>normalizeTiming(undefined,{cron:'0 0 31 FEB *'}),/未来 8 年/);
  assert.throws(()=>normalizeTiming(5,{cron:'0 0 * * *'}),/一种/);
  assert.throws(()=>normalizeTiming(undefined,{cron:'0 0 * * *',time:'08:00'}),/不能/);
});
test('calendar adapter calculates next, skips missed triggers and signals time zone changes',()=>{
  const calendar=normalizeTiming(undefined,{cron:'0 10 * * MON-FRI'}).calendar;
  const due=initialScheduleTime(1,calendar,local(2026,1,5,9));
  assert.equal(due,local(2026,1,5,10));
  assert.equal(advanceScheduleTime(1,calendar,due,local(2026,1,7,15)),local(2026,1,8,10));
  assert.equal(calendarNeedsRebase(calendar,due,'A','B'),true);
  assert.equal(calendarNeedsRebase(calendar,due,'A','A'),false);
});
test('Cron skips DST gaps and does not run twice for the repeated minute',()=>{
  const previous=process.env.TZ;process.env.TZ='America/New_York';
  try{
    assert.equal(nextCronTime('30 2 * * *',local(2026,3,7,3)),local(2026,3,9,2,30));
    const early=local(2026,11,1,1,30);
    assert.equal(nextCronTime('30 1 * * *',early-1),early);
    assert.equal(nextCronTime('30 1 * * *',early),local(2026,11,2,1,30));
  }finally{if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});
