export function displayScheduleLog(raw,{allowJSON=true}={}){
  const text=typeof raw==='string'?raw:'';
  if(allowJSON&&/^\s*[\[{]/.test(text)&&text.length<=32768){
    try{
      const parsed=JSON.parse(text),pretty=JSON.stringify(parsed,null,2);
      if(pretty.length<=65536)return {text:pretty,format:'JSON'};
    }catch{}
  }
  return {text,format:null};
}

export function scriptRunLogSections(run){
  const sections=[];
  const add=(key,label,tone,raw,allowJSON=true)=>sections.push({key,label,tone,raw,...displayScheduleLog(raw,{allowJSON})});
  if(run.error)add('diagnostic',run.status==='skipped'?'跳过说明':run.status==='cancelled'||run.status==='interrupted'?'状态说明':'执行错误',run.status==='skipped'||run.status==='cancelled'?'normal':'error',run.error,false);
  if(run.stdout)add('stdout','标准输出 · stdout','normal',run.stdout);
  if(run.stderr)add('stderr','错误流 · stderr','stderr',run.stderr,false);
  if(run.stdout==null&&run.stderr==null&&run.output){
    add('legacy','历史输出','normal',run.output);
  }
  return sections;
}

const timestamp=t=>typeof t==='number'||typeof t==='string'?+new Date(t):NaN;

export function scheduleRunDuration(start,end){
  const elapsed=timestamp(end)-timestamp(start);
  if(!Number.isFinite(elapsed)||elapsed<0)return null;
  if(elapsed<1000)return elapsed+' 毫秒';
  if(elapsed<60000)return (elapsed/1000).toFixed(1).replace(/\.0$/,'')+' 秒';
  const seconds=Math.floor(elapsed/1000);
  return Math.floor(seconds/60)+' 分 '+seconds%60+' 秒';
}

const element=(document,tag,cls,text)=>{
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!==undefined)node.textContent=text;
  return node;
};

export const scheduleRunKey=run=>JSON.stringify([run.kind??'script',run.id]);

const skipLabels=Object.freeze({
  'offline-window':'应用关闭期间错过触发',
  'late-wake':'接管触发时已超过容许延迟',
  overlap:'其他运行尚未结束',
  'queue-full':'自动化队列已满',
  'flow-unavailable':'流程指令或授权已失效',
  'source-unavailable':'已保存的 CSV 缺失或内容已变化'
});
export function scheduleRunTimeline(run){
  const scheduled=run.trigger==='schedule', skipped=run.status==='skipped';
  const entries=[['触发方式',scheduled?'定时触发':['manual','user'].includes(run.trigger)?'手动触发':'未记录']];
  const stamp=(title,value)=>{if(Number.isFinite(timestamp(value)))entries.push([title,value,'time']);};
  if(scheduled)stamp('计划触发',run.scheduledFor);
  stamp(skipped?'判定时间':['plugin','flow'].includes(run.kind)?'入队时间':'开始记录',run.startedAt);
  if(!skipped)stamp('结束记录',run.finishedAt);
  if(skipped)entries.push(['执行情况',Object.hasOwn(skipLabels,run.scheduleReason)?skipLabels[run.scheduleReason]:'本轮未执行']);
  else if(['plugin','flow'].includes(run.kind)&&Number.isInteger(run.step)&&run.step>0)entries.push(['最后记录进度','第 '+run.step+' 步']);
  if(!skipped&&typeof run.failureCode==='string'&&/^[a-z][a-z0-9-]{0,60}$/.test(run.failureCode))
    entries.push(['诊断代码',run.failureCode]);
  return entries;
}

export function buildScheduleRunDetails(document,run,{initiallyOpen=false,loadResult,receipt,copy,notify}){
  const logs=scriptRunLogSections(run);
  const hasResult=run.kind==='plugin'&&run.status==='succeeded'&&typeof loadResult==='function';
  const timeline=scheduleRunTimeline(run);
  if(timeline.length<=1&&!logs.length&&!hasResult)return null;
  const e=(...args)=>element(document,...args);
  const details=e('details','schedule-run-log');
  details.dataset.id=scheduleRunKey(run);
  details.open=initiallyOpen;
  const summary=e('summary','',hasResult||receipt?'查看运行详情':'查看运行日志');
  summary.dataset.logFocus='summary';
  const sections=e('div','schedule-log-sections');
  details.append(summary,sections);
  const trace=e('section','schedule-log-section schedule-trace-section'), times=e('dl','schedule-trace-grid');
  trace.append(e('strong','', '调度轨迹'),times);sections.append(trace);
  for(const [label,value,kind] of timeline){
    const item=e('div','schedule-trace-item'),desc=e('dd','',kind==='time'?new Date(value).toLocaleString('zh-CN',{hour12:false}):value);
    item.append(e('dt','',label),desc);times.append(item);
  }
  function panel({key,label,tone,text,format,raw}){
    const block=e('section','schedule-log-section');block.dataset.tone=tone;
    const title=e('div','schedule-log-title'),tools=e('div','schedule-log-actions');
    title.append(e('strong','',label),tools);
    if(format)tools.append(e('span','schedule-pill',format));
    if(typeof raw==='string'&&copy){
      const button=e('button','schedule-log-copy','复制原文');button.type='button';
      button.dataset.logFocus=key+'-copy';
      button.setAttribute('aria-label','复制'+label+'原文');
      button.onclick=async()=>{
        try{await copy(raw);notify?.('已复制原文。');}
        catch{notify?.('无法访问剪贴板，请选择文本后手动复制。');}
      };
      tools.append(button);
    }
    const pre=e('pre','',text);pre.tabIndex=0;pre.setAttribute('aria-label',label);
    pre.dataset.logFocus=key+'-text';
    block.append(title,pre);return block;
  }
  if(hasResult){
    const result=e('section','schedule-log-section'),heading=e('div','schedule-log-title','插件返回结果');
    const content=e('div','schedule-log-result','展开后读取结果。');
    content.setAttribute('role','status');
    result.dataset.tone='normal';result.append(heading,content);sections.append(result);
    let state='idle';
    const refresh=async()=>{
      if(!details.open||!details.isConnected||state!=='idle')return;
      state='loading';content.textContent='正在读取结果…';
      try{
        const result=await loadResult(run.id);
        if(!details.isConnected)return;
        state='ready';
        const json=JSON.stringify(result,null,2);
        if(json===undefined){content.textContent='没有返回内容。';return;}
        const truncated=json.length>8000;
        content.removeAttribute('role');
        content.replaceChildren(panel({key:'result',label:'返回内容',tone:'normal',
          text:truncated?json.slice(0,8000)+'\n…（仅展示前 8000 个字符）':json,format:truncated?'JSON 预览':'JSON'}));
      }catch{
        if(!details.isConnected)return;
        state='error';
        const retry=e('button','schedule-log-copy','重试读取');retry.type='button';
        retry.onclick=()=>{state='idle';void refresh();};
        content.replaceChildren(e('p','','无法读取本次结果。重试只读取结果，不会再次运行任务。'),retry);
      }
    };
    details.ontoggle=()=>void refresh();
    if(initiallyOpen)queueMicrotask(()=>void refresh());
  }
  if(receipt){
    const raw=JSON.stringify(receipt,null,2);
    sections.append(panel({key:'receipt',label:'最终运行回执',tone:'normal',text:raw,format:'JSON',raw}));
  }
  for(const log of logs)sections.append(panel(log));
  return details;
}
