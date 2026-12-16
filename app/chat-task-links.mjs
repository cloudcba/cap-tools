import {readRequestedTaskProposal} from '../renderer/task-proposal.js';
import {describeScheduleTiming} from './local-calendar.mjs';
const replyId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}:reply$/i;
const running=new Set(['queued','running','stopping']);
export function verifyTaskOrigin(messages,messageId,kind){
  if(typeof messageId!=='string'||!replyId.test(messageId)||
    readRequestedTaskProposal(messages.find(m=>m.id===messageId))?.kind!==kind)
    throw Error('对话任务来源已变化，请从原候选重新审核。');
}
export function chatTaskLinks({messagesFor,linkedTasks,history,result,redact=value=>value}){
  const eligible=id=>{
    const tasks=linkedTasks(id).filter(task=>task.originConversationId===id&&replyId.test(task.originMessageId));
    if(!tasks.length)return [];
    const wanted=new Set(tasks.map(task=>task.originMessageId)),allow=new Map();
    for(const message of messagesFor(id))if(wanted.has(message.id)){
      const candidate=readRequestedTaskProposal(message);
      if(candidate)allow.set(message.id,candidate.kind);
    }
    return tasks.filter(task=>allow.get(task.originMessageId)===task.kind);
  };
  const selected=(id,taskId)=>{
    if(typeof taskId!=='string'||taskId.length>80)throw Error('无效的任务编号。');
    const task=eligible(id).find(row=>row.id===taskId);
    if(!task)throw Error('此任务不属于当前对话，或已移除。');
    return task;
  };
  const selectedRun=(id,taskId,runId)=>{
    const task=selected(id,taskId);
    const run=typeof runId==='string'&&history(task.kind,task.id).find(r=>r.id===runId&&r.status==='succeeded');
    if(!run)throw Error('没有属于当前任务的可查看结果。');
    return {task,run};
  };
  const trimmed=value=>typeof value==='string'?redact(value).slice(0,240):null;
  return Object.freeze({
    selected,selectedRun,
    list(id){
      return eligible(id).slice(0,40).map(task=>{
        const recent=history(task.kind,task.id);
        const active=recent.some(row=>running.has(row.status));
        return {id:task.id,messageId:task.originMessageId,name:task.name,kind:task.kind,
          timing:describeScheduleTiming(task),target:task.kind==='plugin'?task.plugin+'/'+task.command:task.sourceName,state:task.available===false?'unavailable':task.reviewRequired?'review':task.enabled?'enabled':task.manualOnly?'manual':'paused',
          canRun:!active&&task.available!==false&&(!task.reviewRequired||task.manualOnly),
          runs:recent.slice(0,3).map(r=>({id:r.id,status:r.status,trigger:r.trigger,startedAt:r.startedAt,
            note:trimmed(r.error),resultReady:r.status==='succeeded'}))};
      });
    },
    result(id,taskId,runId){
      const {task,run}=selectedRun(id,taskId,runId);
      const value=result(task.kind,task.id,run);
      const raw=typeof value==='string'?value:JSON.stringify(value,null,2);
      const text=raw?redact(raw):'';
      return {title:task.name,format:task.kind==='script'?'运行输出':'JSON 结果',text:text.slice(0,16000),
        truncated:text.length>16000,time:run.startedAt};
    }
  });
}
