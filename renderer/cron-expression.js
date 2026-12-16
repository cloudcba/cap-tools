const ranges=[[0,59],[0,23],[1,31],[1,12],[0,7]];
const months='JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
const weekdays='SUN MON TUE WED THU FRI SAT'.split(' ');
const cache=new Map();
function cronField(field,min,max,index){
  const labels=index===3?months:index===4?weekdays:[];
  const value=token=>{
    const label=labels.indexOf(token.toUpperCase());
    const number=label>=0?label+(index===3?1:0):/^\d{1,2}$/.test(token)?Number(token):NaN;
    if(!Number.isInteger(number)||number<min||number>max)throw Error('Cron 第 '+(index+1)+' 字段超出范围 '+min+'–'+max+'。');
    return number;
  };
  const items=new Set();
  for(const part of field.split(',')){
    const [raw,stepValue,...extra]=part.split('/');
    if(!raw||extra.length||stepValue!==undefined&&!/^\d{1,2}$/.test(stepValue))throw Error('Cron 字段格式无效。');
    const step=stepValue===undefined?1:Number(stepValue);
    if(step<1||step>max-min+1)throw Error('Cron 步长超出字段范围。');
    let from=min,to=max;
    if(raw!=='*'){
      const bounds=raw.split('-');
      if(bounds.length>2||bounds.some(x=>!x))throw Error('Cron 范围格式无效。');
      from=value(bounds[0]);to=bounds.length===2?value(bounds[1]):stepValue===undefined?from:max;
      if(to<from)throw Error('Cron 范围起点不能大于终点。');
    }
    for(let n=from;n<=to;n+=step)items.add(index===4&&n===7?0:n);
  }
  return {items,unrestricted:field.startsWith('*')};
}
export function parseCron(raw){
  if(typeof raw!=='string'||raw.length>160||/[\p{Cc}\p{Cf}]/u.test(raw))throw Error('请输入不超过 160 字的单行 Cron 表达式。');
  const expression=raw.trim().toUpperCase().replace(/ +/g,' '),fields=expression.split(' ');
  if(fields.length!==5)throw Error('Cron 需要五个字段：分 时 日 月 星期。');
  if(cache.has(expression))return cache.get(expression);
  const [m,h,dom,month,dow]=fields.map((field,index)=>cronField(field,...ranges[index],index));
  const result=Object.freeze({
    expression,minutes:Object.freeze([...m.items].sort((a,b)=>a-b)),hours:Object.freeze([...h.items].sort((a,b)=>a-b)),
    matchesDate:day=>{
      if(!month.items.has(day.getMonth()+1))return false;
      const date=dom.items.has(day.getDate()),weekday=dow.items.has(day.getDay());
      return dom.unrestricted||dow.unrestricted?date&&weekday:date||weekday;
    }
  });
  if(cache.size>=64)cache.delete(cache.keys().next().value);
  cache.set(expression,result);return result;
}
export function nextCronTime(raw,after){
  const cron=parseCron(raw),base=new Date(after);
  if(!Number.isFinite(+base))throw Error('无法计算 Cron 计划时间。');
  for(let offset=0;offset<=8*366+2;offset++){
    const day=new Date(base.getFullYear(),base.getMonth(),base.getDate()+offset,12);
    if(!cron.matchesDate(day))continue;
    for(const hour of cron.hours){
      if(offset===0&&hour<base.getHours())continue;
      for(const minute of cron.minutes){
        if(offset===0&&hour===base.getHours()&&minute<base.getMinutes())continue;
        const occurrence=new Date(day.getFullYear(),day.getMonth(),day.getDate(),hour,minute);
        // Native local-time construction picks the first occurrence of an overlap.
        if(occurrence.getDate()===day.getDate()&&occurrence.getHours()===hour&&occurrence.getMinutes()===minute&&+occurrence>after)
          return +occurrence;
      }
    }
  }
  throw Error('此 Cron 在未来 8 年没有可运行的本地时刻，请检查日期和月份。');
}
