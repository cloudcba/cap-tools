import {parseCron,nextCronTime} from '../renderer/cron-expression.js';
export const MINUTE=60_000;
export const calendarTimeZone=()=>new Intl.DateTimeFormat().resolvedOptions().timeZone;

export function describeScheduleTiming({intervalMinutes,calendar,manualOnly}){
  if(manualOnly)return '仅手动';
  if(!calendar)return `每 ${intervalMinutes} 分钟`;
  if(calendar.cron)return 'Cron '+calendar.cron+'（本机时间）';
  const days=[1,2,3,4,5,6,0].filter(day=>calendar.weekdays.includes(day)).map(day=>'日一二三四五六'[day]);
  return (days.length===7?'每天':'每周'+days.join('、'))+' '+calendar.time+'（本机时间）';
}

export function normalizeCalendar(value){
  if(value&&typeof value==='object'&&!Array.isArray(value)&&Object.hasOwn(value,'cron')){
    if(Object.keys(value).some(key=>!['cron','zone'].includes(key)))throw Error('Cron 不能与其他日历规则同时使用。');
    return {cron:parseCron(value.cron).expression};
  }
  if(!value||typeof value!=='object'||Array.isArray(value)||
    typeof value.time!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.time)||
    !Array.isArray(value.weekdays)||value.weekdays.length<1||value.weekdays.length>7||
    [...value.weekdays].some(day=>!Number.isInteger(day)||day<0||day>6)||
    new Set(value.weekdays).size!==value.weekdays.length)throw Error('请选择有效的时刻和至少一个星期。');
  return {time:value.time,weekdays:[...value.weekdays].sort((a,b)=>a-b)};
}

export function normalizeTiming(minutes,calendar,manualOnly=false){
  if(typeof manualOnly!=='boolean')throw Error('触发方式无效');
  if(manualOnly){
    if(minutes!=null||calendar!=null)throw Error('仅手动任务不能指定定时规则');
    return {minutes:1,calendar:null,manualOnly:true};
  }
  if(calendar!=null){
    if(minutes!=null)throw Error('请选择一种触发方式。');
    const normalized=normalizeCalendar(calendar);
    if(normalized.cron)nextCronTime(normalized.cron,Date.now());
    return {minutes:1440,calendar:normalized};
  }
  if(!Number.isSafeInteger(minutes)||minutes<1||minutes>10080)throw Error('运行间隔需为 1–10080 分钟的整数。');
  return {minutes,calendar:null};
}

const localOccurrence=(day,offset,hour,minute)=>{
  const target=new Date(day.getFullYear(),day.getMonth(),day.getDate()+offset,12);
  const occurrence=new Date(target.getFullYear(),target.getMonth(),target.getDate(),hour,minute);
  if(occurrence.getDate()!==target.getDate()||occurrence.getHours()!==hour||occurrence.getMinutes()!==minute)return null;
  return occurrence;
};

// Local Date construction chooses the first occurrence of a repeated time.
// A time moved forward during a spring gap is not the specified time.
export function nextCalendarTime(calendar,after){
  if(calendar.cron)return nextCronTime(calendar.cron,after);
  const base=new Date(after);
  const [hour,minute]=calendar.time.split(':').map(Number);
  for(let offset=0;offset<=21;offset++){
    const occurrence=localOccurrence(base,offset,hour,minute);
    if(occurrence&&calendar.weekdays.includes(occurrence.getDay())&&+occurrence>after)return +occurrence;
  }
  throw Error('不能计算下一次本地计划时间。');
}

export function initialScheduleTime(minutes,calendar,now){
  return calendar?nextCalendarTime(calendar,now):now+minutes*MINUTE;
}

export function advanceScheduleTime(minutes,calendar,due,now){
  return calendar?nextCalendarTime(calendar,Math.max(due,now)):due+(Math.floor(Math.max(0,now-due)/(minutes*MINUTE))+1)*minutes*MINUTE;
}

// Old calendar definitions without a time zone marker are verified first.
export function calendarNeedsRebase(calendar,due,zone,deviceZone){
  return !Number.isFinite(due)||(zone!=null&&zone!==deviceZone)||nextCalendarTime(calendar,due-1)!==due;
}
