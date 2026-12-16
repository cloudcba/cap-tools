import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {normalizeTiming,normalizeCalendar,nextCalendarTime,advanceScheduleTime} from '../app/local-calendar.mjs';

const daily={time:'09:00',weekdays:[0,1,2,3,4,5,6]};
const local=(y,m,d,h,min)=>+new Date(y,m-1,d,h,min);

test('daily and weekday schedules use local wall time and advance strictly after a run',()=>{
  const weekday={time:'15:20',weekdays:[1,5]};
  assert.equal(nextCalendarTime(daily,local(2026,11,30,8,59)),local(2026,11,30,9,0));
  assert.equal(nextCalendarTime(daily,local(2026,11,30,9,0)),local(2026,12,1,9,0));
  assert.equal(nextCalendarTime(weekday,local(2026,11,30,15,20)),local(2026,12,4,15,20));
  assert.equal(advanceScheduleTime(null,weekday,local(2026,11,30,15,20),local(2026,12,9,10,0)),local(2026,12,11,15,20));
  assert.equal(advanceScheduleTime(2,null,120_000,700_000),720_000);
  assert.deepEqual(normalizeCalendar({time:'00:00',weekdays:[6,1]}),{time:'00:00',weekdays:[1,6]});
  for(const invalid of [{time:'24:00',weekdays:[1]},{time:'9:00',weekdays:[1]},{time:'09:60',weekdays:[1]},
    {time:'09:00',weekdays:[]},{time:'09:00',weekdays:[1,1]},{time:'09:00',weekdays:[7]},{time:'09:00',weekdays:Array(1)}])
    assert.throws(()=>normalizeCalendar(invalid),/有效的时刻/);
  assert.throws(()=>normalizeTiming(60,daily),/一种/);
});

test('DST spring gap is skipped, and fall duplicate occurs only at its first occurrence',()=>{
  const module=new URL('../app/local-calendar.mjs',import.meta.url).href;
  const script=`import {nextCalendarTime} from ${JSON.stringify(module)};
    const sunday=time=>({time,weekdays:[0]});
    const times=[
      nextCalendarTime(sunday('02:30'),Date.parse('2026-03-08T05:00Z')),
      nextCalendarTime(sunday('01:30'),Date.parse('2026-11-01T04:00Z')),
      nextCalendarTime(sunday('01:30'),Date.parse('2026-11-01T05:30Z')),
      nextCalendarTime(sunday('01:30'),Date.parse('2026-11-01T06:00Z'))
    ];
    console.log(JSON.stringify(times.map(n=>new Date(n).toISOString())));`;
  const result=spawnSync(process.execPath,['--input-type=module','-e',script],{env:{...process.env,TZ:'America/New_York'},encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),['2026-03-15T06:30:00.000Z','2026-11-01T05:30:00.000Z',
    '2026-11-08T06:30:00.000Z','2026-11-08T06:30:00.000Z']);
});
