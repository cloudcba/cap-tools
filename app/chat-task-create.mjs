import {isAbsolute} from 'node:path';
import {readRequestedTaskProposal} from '../renderer/task-proposal.js';

const trigger=(timing,kind)=>{
  if(timing.mode==='manual')return {manualOnly:true};
  if(timing.mode==='interval')return kind==='script'?{intervalMinutes:timing.minutes}:{minutes:timing.minutes};
  if(timing.mode==='cron')return {calendar:{cron:timing.expression}};
  return {calendar:{time:timing.time,weekdays:timing.weekdays}};
};

export function createChatTaskCreator({messagesFor,linkedTasks,scripts,automation}){
  const pending=new Map();
  return async function create(conversationId,messageId){
    const key=conversationId+'\0'+messageId;
    if(pending.has(key))return pending.get(key);
    const work=(async()=>{
      const messages=messagesFor(conversationId),index=messages.findIndex(m=>m.id===messageId&&m.role==='assistant');
      const plan=index<0?null:readRequestedTaskProposal(messages[index]);
      if(!plan)throw Error('没有找到有效的任务计划，请补充要求后重新生成。');
      const existing=linkedTasks(conversationId).find(t=>t.originMessageId===messageId);
      if(existing)return existing;
      const association={originConversationId:conversationId,originMessageId:messageId};
      if(plan.kind==='script'){
        let staged;
        if(plan.path){
          if(!isAbsolute(plan.path)||!messages.slice(0,index).some(m=>m.role==='user'&&m.content?.includes(plan.path)))
            throw Error('脚本路径必须是用户在对话中明确提供的完整绝对路径。');
          staged=await scripts.stageFile(plan.path);
        }else staged=scripts.stageProposal(plan.runtime,plan.source);
        const saved=scripts.create({name:plan.name,sourceId:staged.id,...trigger(plan.timing,'script'),...association});
        try{return plan.timing.mode==='manual'?saved:scripts.setEnabled(saved.id,true);}
        catch(error){scripts.remove(saved.id);throw error;}
      }
      const id=await automation.createCommandPlan({name:plan.name,plugin:plan.plugin,command:plan.command,input:plan.input,...trigger(plan.timing,'plugin'),...association});
      try{
        if(plan.timing.mode!=='manual')automation.enableCommandPlan(id,true,{allowWithoutTrial:true});
        return {...automation.commandPlan(id),kind:'plugin'};
      }catch(error){automation.removeCommandPlan(id);throw error;}
    })();
    pending.set(key,work);
    try{return await work;}finally{pending.delete(key);}
  };
}
