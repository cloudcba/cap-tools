import {parseCron,nextCronTime} from './cron-expression.js';
// The only model output the scheduler consumes is a bounded, explicitly labelled plan.
const id=/^[a-z0-9][a-z0-9._-]{0,98}$/;
const days=[1,2,3,4,5,6,0];
export const taskPlanPurposes=Object.freeze({auto:'schedule',plugin:'schedule-plugin',script:'schedule-script'});
const recurringPurposes=Object.freeze({auto:'schedule-recurring',plugin:'schedule-recurring-plugin',script:'schedule-recurring-script'});
export const taskPlanIsRecurring=purpose=>Object.values(recurringPurposes).includes(purpose);
export const taskPlanPurpose=(mode,recurring=false)=>(recurring?recurringPurposes:taskPlanPurposes)[mode];
export const taskPlanModes=Object.freeze(Object.keys(taskPlanPurposes));
export function taskPlanMode(purpose){
  return taskPlanModes.find(mode=>taskPlanPurposes[mode]===purpose||recurringPurposes[mode]===purpose)??null;
}

export function readRequestedTaskProposal(message){
  const mode=taskPlanMode(message?.purpose);
  if(!mode||message.role!=='assistant'||message.status!=='complete'||message.content?.startsWith?.('[cap-task-clarify]'))return null;
  const plan=readTaskProposal(message.content,mode);
  return plan?.timing.mode==='manual'&&taskPlanIsRecurring(message.purpose)?null:plan;
}

const clarificationPrefix='[cap-task-clarify]';
export function readTaskClarification(text){
  if(typeof text!=='string'||text.length>525)return null;
  const tagged=/^\[cap-task-clarify\]\r?\n/.test(text);
  const question=(tagged?text.slice(clarificationPrefix.length):text).trim();
  if(!question||question.length>500||question.includes('cap-task')||question.includes('\x60\x60\x60'))return null;
  if(tagged)return question;
  // A dedicated planning turn may also clarify naturally if the model omitted the marker.
  return /[?？]$/.test(question)&&/(?:几点|哪天|星期几|什么时间|多久|哪(?:个|个插件|种)|哪些参数|(?:what|which) (?:time|days?|plugin|parameters))/.test(question)?question:null;
}

export function readTaskPlanRequest(raw,mode='auto'){
  if(typeof raw!=='string'||raw.length>3000||!raw.trim())throw Error('请输入 1 至 3000 字的任务要求。');
  if(!taskPlanModes.includes(mode))throw Error('请选择有效的任务类型。');
  return {request:raw.trim(),mode};
}
const ownKeys=(o,allowed)=>o&&Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).every(k=>allowed.includes(k));
export function readTaskProposal(text,mode='auto'){
  if(!taskPlanModes.includes(mode))return null;
  if(typeof text!=='string'||text.length>32000)return null;
  const blocks=[...text.matchAll(/^\x60{3}cap-task[ \t]*\r?\n([\s\S]*?)^\x60{3}[ \t]*\r?$/gm)];
  if(blocks.length!==1||(/^[ \t]{0,3}\x60{3}cap-task\b/gm.exec(text)?.index??-1)!==blocks[0].index)return null;
  try{
    const p=JSON.parse(blocks[0][1]);
    if(!ownKeys(p,['name','kind','timing','plugin','command','input','runtime','source','path'])||
      typeof p.name!=='string'||!p.name.trim()||p.name.length>80||/[\p{Cc}\p{Cf}]/u.test(p.name))return null;
    const t=p.timing;
    if(!ownKeys(t,['mode','minutes','time','weekdays','expression']))return null;
    let timing;
    if(t.mode==='cron'&&Object.keys(t).length===2){
      const {expression}=parseCron(t.expression);nextCronTime(expression,Date.now());timing={mode:'cron',expression};
    }
    if(t.mode==='manual'&&Object.keys(t).length===1)timing={mode:'manual'};
    if(t.mode==='interval'&&Object.keys(t).length===2&&Number.isInteger(t.minutes)&&t.minutes>=1&&t.minutes<=10080)
      timing={mode:'interval',minutes:t.minutes};
    if(['daily','weekly'].includes(t.mode)&&typeof t.time==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t.time)){
      if(t.mode==='daily'&&Object.keys(t).length===2)timing={mode:t.mode,time:t.time,weekdays:days};
      if(t.mode==='weekly'&&Object.keys(t).length===3&&Array.isArray(t.weekdays)&&t.weekdays.length&&t.weekdays.every(d=>days.includes(d))&&new Set(t.weekdays).size===t.weekdays.length)
        timing={mode:t.mode,time:t.time,weekdays:t.weekdays};
    }
    if(!timing)return null;
    if(mode!=='script'&&p.kind==='plugin'&&Object.keys(p).length===6&&typeof p.plugin==='string'&&typeof p.command==='string'&&id.test(p.plugin)&&id.test(p.command)&&
      p.input&&Object.getPrototypeOf(p.input)===Object.prototype&&JSON.stringify(p.input).length<=16000)
      return {name:p.name.trim(),kind:p.kind,timing,plugin:p.plugin,command:p.command,input:p.input};
    if(mode!=='plugin'&&p.kind==='script'&&Object.keys(p).length===5&&['python','javascript'].includes(p.runtime)&&typeof p.source==='string'&&p.source.trim()&&p.source.length<=20000&&!p.source.includes('\0'))
      return {name:p.name.trim(),kind:p.kind,timing,runtime:p.runtime,source:p.source};
    if(mode!=='plugin'&&p.kind==='script'&&Object.keys(p).length===4&&typeof p.path==='string'&&p.path.trim()===p.path&&p.path.length<=1024&&!/[\x00-\x1f]/.test(p.path)&&/\.(?:py|js|mjs|cjs)$/i.test(p.path))
      return {name:p.name.trim(),kind:p.kind,timing,path:p.path};
  }catch{}return null;
}

export function taskProposalPrompt(raw,commands,mode='auto',{recurring=false}={}){
  const {request}=readTaskPlanRequest(raw,mode);
  const kind=mode==='script'?'本次只生成本地脚本候选。':mode==='plugin'?'本次只生成已授权的插件命令候选；没有符合要求的命令时请说明，不要改成脚本。':'优先选择符合要求的已授权插件；否则可提议本地脚本。';
  return request+'\n\n请根据上面的要求及当前对话生成一个候选的本机任务。信息齐全时只输出一个 Markdown cap-task 代码块，块内是严格 JSON：'+
    '{"name":"任务名","kind":"plugin","timing":{"mode":"daily","time":"09:00"},"plugin":"插件ID","command":"指令ID","input":{}}，或 '+
    '{"name":"任务名","kind":"script","timing":{"mode":"interval","minutes":60},"runtime":"python 或 javascript","source":"完整单文件代码"}。'+
    '用户明确提供已有脚本的绝对路径并要求执行该脚本时，也可以输出 {"name":"任务名","kind":"script","timing":{"mode":"daily","time":"09:00"},"path":"用户明确提供的完整绝对路径"}；路径必须逐字来自用户消息，绝不猜测或编造。用户明确要求手动触发时用 {"mode":"manual"}，不附带时间。高级 Cron 格式为 {"mode":"cron","expression":"*/15 9-18 * * MON-FRI"}，只使用五字段。每周格式为 {"mode":"weekly","time":"09:00","weekdays":[1,3,5]}，0 表示周日。时间是本机时间。禁止添加未声明键和凭据。'+
    '这是 Cap Tools 的任务计划，应用收到有效计划后会直接创建并启用定时任务；你不需要调用工具或声称已执行。此前对话如误称无法创建任务，以本次格式为准。不是在对话里执行脚本，也不是通过系统 crontab。只选以下已授权的插件命令，不猜参数。若缺少任务内容、精确的执行时间、插件参数，或暂不支持要求的触发方式，不要编造计划。输出 [cap-task-clarify] 单独一行，下一行用中文简短说明缺少什么并提问，不输出代码块。若有上轮追问，将本轮补充和前文已经明确的要求合并。脚本不依赖模型，不默认写文件或联网。'+
    (recurring?'本次明确请求定时触发，不得用仅手动冒充定时任务。':'')+
    '\n'+kind+'\n可选命令：'+JSON.stringify(mode==='script'?[]:commands);
}
