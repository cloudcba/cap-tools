import {detectChatTaskIntent} from './chat-task-intent.mjs';
import {runProjectAgent} from './chat-project-agent.mjs';
import {composeChatContext} from './chat-context.mjs';
import {taskPlanPurpose,readTaskPlanRequest,taskProposalPrompt,readRequestedTaskProposal} from '../renderer/task-proposal.js';
import { randomUUID } from 'node:crypto';
import { ChatStore, conversationTitle } from './chat-store.mjs';
import { connectionSettings, IncompleteReply, modelProviders, sourceKinds } from './chat-sources.mjs';

import { noteChatActivity, readChatActivity } from './chat-activity.mjs';

const MAX_MSG=12000,MAX_CONTEXT=24000,MAX_REPLY=32000,MAX_HISTORY=12,MAX_PROFILES=12;
const setting='chat-model-sources-v1';
function apiKey(raw){
  if(raw!==undefined&&(typeof raw!=='string'||raw.length>4096||/[^\x21-\x7e]/.test(raw)))throw Error('API Key 格式不合法');
  return raw||undefined;
}
class ChatTimeout extends Error {}
function name(raw){
  const value=typeof raw==='string'?raw.trim():'';
  if(!value||value.length>60||/[\x00-\x1f\x7f]/.test(value))throw Error('请填写不超过 60 字的连接名称');
  return value;
}
export class Chat {
  #keys=new Map();#volatile=new Map();#active=null;#profiles=null;#closing=false;#ordinal=0;#memorySuggestions=null;#taskPlanHandler=null;
  constructor(store,adapters,{timeout=120000}={}){
    this.store=store;this.adapters=adapters;this.timeout=timeout;this.conversations=new ChatStore(store.db);
  }
  setMemorySuggestions(service){this.#memorySuggestions=service;}
  setTaskPlanHandler(handler){this.#taskPlanHandler=handler;}
  clearTaskPlanError(id,messageId){
    const row=(this.#volatile.get(id)??[]).find(x=>x.id+':reply'===messageId);
    if(row?.status==='complete'&&row.error?.startsWith('任务创建失败：'))delete row.error;
  }
  profiles(){
    if(this.#profiles)return this.#profiles;
    try{
      const entries=JSON.parse(this.store.getSetting(setting)||'[]');
      this.#profiles=entries.slice(0,MAX_PROFILES).flatMap(x=>{
        try{if(typeof x.id!=='string'||!x.id||x.id.length>80)return [];return [{id:x.id,kind:x.kind,label:name(x.label),...connectionSettings(x.kind,x)}];}catch{return [];}
      });
      return this.#profiles;
    }catch{return [];}
  }
  #saveProfiles(profiles,updateThreads){
    this.conversations.transaction(()=>{
      this.store.setSetting(setting,JSON.stringify(profiles));
      updateThreads?.();
    });
    this.#profiles=profiles;
  }
  #profile(id){
    const p=this.profiles().find(x=>x.id===id);
    if(!p)throw Error('未找到模型连接');
    return p;
  }
  #editable(){if(this.#active)throw Error('请先等待回复或停止当前对话');}
  save({id,kind,provider,label,model,base,effort,key,clearKey=false}={}){
    this.#editable();
    const profiles=this.profiles(),previous=id?this.#profile(id):null;
    if(previous&&previous.kind!==kind)throw Error('更换接入类型请新建连接');
    if(!previous&&profiles.length>=MAX_PROFILES)throw Error('模型连接数量已达上限');
    const settings=connectionSettings(kind,{provider,model,base,effort});
    key=apiKey(key);
    if(kind==='codex'&&key)throw Error('该接入源使用本机 Codex 登录');
    if(key&&clearKey)throw Error('请选择填写新的 Key 或清除旧 Key');
    const p={id:previous?.id??randomUUID(),kind,label:name(label),...settings};
    this.#saveProfiles(previous?profiles.map(x=>x.id===p.id?p:x):[...profiles,p],()=>{
      if(previous&&(previous.base!==p.base||previous.model!==p.model||previous.effort!==p.effort))this.conversations.resetProfile(p.id);
    });
    if(clearKey||previous?.base!==p.base&&!key)this.#keys.delete(p.id);
    if(kind!=='codex'&&key)this.#keys.set(p.id,key);
    return p.id;
  }
  remove(id){
    this.#editable();this.#profile(id);
    this.#saveProfiles(this.profiles().filter(p=>p.id!==id),()=>this.conversations.removeProfile(id));
    this.#keys.delete(id);
  }
  list(){return this.conversations.list();}
  search(query){return this.conversations.search(query);}
  create(title='新对话',projectId=null){
    return this.conversations.create(conversationTitle(this.#redact(title)),this.profiles()[0]?.id??null,projectId);
  }
  #conversation(id){
    const row=typeof id==='string'&&id.length<=80?this.conversations.get(id):null;
    if(!row)throw Error('未找到对话');
    return row;
  }
  contextForConversation(id){const {projectId,profileId,contextKey}=this.#conversation(id);return {projectId,profileId,contextKey};}
  profileForConversation(id){return this.#conversation(id).profileId;}
  redactForPreview(value){return this.#redact(value);}
  rename(id,title){
    this.#conversation(id);this.conversations.rename(id,conversationTitle(this.#redact(title)));
  }
  delete(id){
    if(this.#active?.id===id)throw Error('请先等待回复或停止当前对话');
    this.#conversation(id);this.conversations.delete(id);this.#volatile.delete(id);return true;
  }
  deleteTurn(id,turnId){
    this.#conversation(id);
    if(this.#active?.id===id)throw Error('请先等待回复或停止当前对话');
    if(typeof turnId!=='string'||!turnId||turnId.length>80)throw Error('未找到该轮消息');
    const live=this.#volatile.get(id)??[];
    const row=live.find(x=>x.id===turnId);
    const deleted=this.conversations.deleteTurn(id,turnId);
    if(!deleted&&!row)throw Error('未找到该轮消息');
    if(row){
      const keep=live.filter(x=>x!==row);
      if(keep.length)this.#volatile.set(id,keep);else this.#volatile.delete(id);
    }
    return true;
  }
  selectModel(id,profileId){
    this.#editable();this.#conversation(id);this.#profile(profileId);
    this.conversations.select(id,profileId);
  }
  state(id){
    const {contextKey,...conversation}=id==null?{}:this.#conversation(id);
    const live=this.#volatile.get(id)??[];
    const copies=new Map(live.map(row=>[row.id,row]));
    const rows=conversation.id?this.conversations.turns(id).map(row=>copies.get(row.id)??row):[];
    rows.push(...live.filter(row=>!row.persist));
    rows.sort((a,b)=>a.ordinal-b.ordinal||a.id.localeCompare(b.id));
    return {providers:modelProviders,kinds:sourceKinds,profiles:this.profiles().map(x=>({...x,hasSessionKey:this.#keys.has(x.id)})),
      active:this.#active?.id??null,stopping:Boolean(this.#active?.controller.signal.aborted),conversation:conversation.id?conversation:null,conversations:this.list(),searchRevision:this.conversations.searchRevision,
      messages:rows.flatMap(row=>{
        const interrupted=row.status==='sending'&&!copies.has(row.id);
        const status=interrupted?'incomplete':row.status;
        return [{id:row.id,role:'user',content:row.prompt,status,purpose:row.purpose,attachment:row.attachment??null,attachmentKind:row.attachmentKind??null},
          {id:row.id+':reply',role:'assistant',label:row.label,content:row.reply,purpose:row.purpose,
            status:status==='sending'?'loading':status,error:interrupted?'应用退出前未完成回复':row.error??null,
            activity:copies.has(row.id)?row.activity.map(event=>({...event})):readChatActivity(row.activity)}];
      })};
  }
  #redact(value){
    if(typeof value!=='string')return value;
    for(const key of this.#keys.values())value=value.split(key).join('[已隐去凭据]');
    return value;
  }
  #job(id,fn,timeout=this.timeout){
    this.#editable();
    const controller=new AbortController();
    this.#active={id,controller};
    const timer=setTimeout(()=>controller.abort(new ChatTimeout('连接超时，未完成回复；请检查网络和代理设置')),timeout);
    return Promise.resolve().then(()=>fn(controller.signal)).finally(()=>{
      clearTimeout(timer);if(this.#active?.controller===controller)this.#active=null;
    });
  }
  async probe(id){
    return this.#probe(this.#profile(id),this.#keys.get(id));
  }
  async probeDraft({id,kind,provider,model,base,effort,key,clearKey=false,check='connection'}={}){
    const previous=id?this.#profile(id):null;
    if(previous&&previous.kind!==kind)throw Error('更换接入类型请新建连接');
    const settings=connectionSettings(kind,{provider,model,base,effort});
    const provided=apiKey(key);
    if(kind==='codex'&&provided)throw Error('该接入源使用本机 Codex 登录');
    if(clearKey&&provided)throw Error('请选择填写新的 Key 或清除旧 Key');
    if(!['connection','reply','catalog'].includes(check)||(check!=='connection'&&kind!=='codex'))throw Error('未知的连接测试方式');
    const available=provided??(!clearKey&&previous?.base===settings.base?this.#keys.get(id):undefined);
    return this.#probe({id:previous?.id??'draft-probe',kind,...settings},available,check);
  }
  #probe(p,key,check='connection'){
    const adapter=this.adapters[p.kind];
    return this.#job(p.id,async signal=>{
      if(check==='catalog'){
        if(!adapter.catalog)throw Error('当前 Codex 连接不支持读取模型目录');
        return adapter.catalog(signal);
      }
      if(adapter.probe){
        const result=await adapter.probe(signal);
        if(check==='connection')return result;
        if(result.requiresAuth&&!result.signedIn)throw Error('Codex 尚未登录，请先在本机运行 codex login 再测试模型回复');
      }
      let content='';
      const value=await adapter.send({profile:p,key,signal,emit:s=>{
        if(content.length+s.length>4096)throw Error('测试回复过长');
        content+=s;
      },messages:[{role:'user',content:'Reply with OK.'}]});
      if(!content.trim()&&!(typeof value==='string'&&value.trim()&&value.length<=4096))throw Error('连接成功，但未得到有效测试回复');
      return check==='reply'?{reachable:true,replyVerified:true}:{reachable:true};
    },Math.min(this.timeout,check==='reply'?45000:20000));
  }
  async askFromPlugin(p,messages,pluginSignal){
    if(this.#profile(p.id)!==p)throw Error('模型配置已变化，请重新确认。');
    pluginSignal.throwIfAborted();
    const key=this.#keys.get(p.id);
    return this.#job('plugin-model',async jobSignal=>{
      const signal=AbortSignal.any([jobSignal,pluginSignal]);
      let text='';
      try{
        signal.throwIfAborted();
        const emitted=await this.adapters[p.kind].send({profile:p,key,messages,signal,emit:value=>{
          signal.throwIfAborted();
          if(typeof value!=='string'||text.length+value.length>MAX_REPLY)throw Error('回复超限');
          text+=value;
        }});
        signal.throwIfAborted();
        if(!text&&typeof emitted==='string'&&emitted.length<=MAX_REPLY)text=emitted;
        if(!text.trim())throw Error('无回复');
        return this.#redact(text);
      }catch{
        if(signal.aborted)throw Error('插件模型请求已取消或超时。');
        // Provider failures may contain URLs, inputs, or credentials.
        throw Error('插件模型未返回可用回复，请在「模型连接」检查。');
      }
    },Math.min(this.timeout,60000));
  }
  #taskIntent(id,raw){
    const {contextKey}=this.#conversation(id);
    const persisted=this.conversations.latestTurn(id,contextKey);
    const last=this.#volatile.get(id)?.at(-1);
    // Attachment and failed turns are not persisted as plan context. A newer
    // volatile turn still prevents reviving an old clarification.
    const previous=last?.contextKey===contextKey&&last.ordinal>(persisted?.ordinal??-1)
      ?last.persist?last:null:persisted;
    return detectChatTaskIntent(raw,previous);
  }
  async startFromComposer(id,raw,{attachment=null,skill=null,commands=()=>[],projectTools=null}={}){
    const intent=this.#taskIntent(id,raw);
    if(intent){
      if(attachment)throw Error('任务候选会保存在对话中，不能带入临时附件或引用。请先移除引用，并在消息中写明必要的非敏感任务要求。');
      return this.startPlan(id,raw,intent.mode,commands().slice(0,16),skill,{recurring:intent.recurring});
    }
    if(projectTools)return this.startProjectAgent(id,raw,await projectTools());
    return this.start(id,raw,attachment,skill);
  }
  startPlan(id,raw,mode,commands,skill=null,{recurring=false}={}){
    const {request}=readTaskPlanRequest(raw,mode);
    recurring=recurring||detectChatTaskIntent(request)?.recurring===true;
    return this.#start(id,request,undefined,taskProposalPrompt(request,commands,mode,{recurring}),taskPlanPurpose(mode,recurring),skill);
  }
  start(id,raw,attachment,skill=null){return this.#start(id,raw,attachment,undefined,'chat',skill);}
  startProjectAgent(id,raw,projectTools){return this.#start(id,raw,null,undefined,'chat',null,projectTools);}
  #start(id,raw,attachment,modelPrompt,purpose,skill=null,projectTools=null){
    const conversation=this.#conversation(id);
    const p=this.#profile(conversation.profileId);
    const content=typeof raw==='string'?raw.trim():'';
    if(!content||content.length>MAX_MSG)throw Error('请输入 1 至 '+MAX_MSG+' 字的消息');
    if(attachment&&(typeof attachment.text!=='string'||attachment.text.length>MAX_CONTEXT||typeof attachment.name!=='string'||attachment.name.length>255))
      throw Error('本地上下文文件超过限制');
    this.#editable();
    const safeContent=this.#redact(content);
    const outbound=typeof modelPrompt==='string'?this.#redact(modelPrompt.slice(0,MAX_MSG)):safeContent;
    const messages=composeChatContext({history:this.conversations.context(id,conversation.contextKey,MAX_HISTORY/2),
      outbound,attachment,skill,redact:value=>this.#redact(value)});
    this.#ordinal=Math.max(Date.now()*1024,this.#ordinal+1);
    const row={id:randomUUID(),conversationId:id,contextKey:conversation.contextKey,label:this.#redact(p.label),
      prompt:safeContent,purpose,reply:'',status:'sending',ordinal:this.#ordinal,persist:!attachment,attachment:attachment?.name,attachmentKind:attachment?.kind,activity:[],activityStart:performance.now()};
    const memoryCapture=purpose==='chat'&&!attachment&&!skill&&!projectTools?this.#memorySuggestions?.captureStamp():null;
    const activity=step=>noteChatActivity(row,step);
    activity('request');
    this.conversations.start(row,{persist:row.persist});
    this.#volatile.set(id,[...(this.#volatile.get(id)??[]).slice(-MAX_HISTORY),row]);
    void this.#job(id,async signal=>{
      let rawReply='';
      const emit=s=>{
        if(signal.aborted)throw signal.reason??Error('已停止');
        if(typeof s!=='string'||rawReply.length+s.length>MAX_REPLY)throw Error('回复超过长度限制，已停止');
        if(s.length&&!rawReply)activity('first_text');
        rawReply+=s;
        // Don't render possible split credential prefixes while streaming.
        const scanTail=Math.max(0,...[...this.#keys.values()].map(key=>key.length-1));
        const preview=this.#redact(rawReply);row.reply=preview.slice(0,Math.max(0,preview.length-scanTail));
      };
      try{
        const send=(messages,emit)=>this.adapters[p.kind].send({profile:p,key:this.#keys.get(p.id),messages,emit,signal,activity,projectAgent:!!projectTools});
        const finish=projectTools?await runProjectAgent({messages,send,signal,activity,tools:projectTools,redact:value=>this.#redact(value)}):await send(messages,emit);
        if(signal.aborted)throw signal.reason;
        if(typeof finish==='string'&&finish&&!rawReply)emit(finish);
        if(!rawReply)throw Error('模型没有返回文本');
        row.reply=this.#redact(rawReply);row.status='complete';activity('completed');
      }catch(e){
        if(signal.aborted)e=signal.reason??e;
        row.reply=e instanceof IncompleteReply&&e.discard?'':this.#redact(rawReply);
        row.status=signal.aborted?(e instanceof ChatTimeout?'incomplete':'stopped'):(e instanceof IncompleteReply?'incomplete':'failed');
        activity(e instanceof ChatTimeout?'timed_out':row.status);
        row.error=this.#redact(expose(e));
      }
      if(this.#closing||!row.persist)return;
      try{
        this.conversations.finish(row.id,row.status,row.status==='complete'?row.reply:'',row.activity);
        if(row.status==='complete'){
          let taskFailed=false;
          if(this.#taskPlanHandler&&readRequestedTaskProposal({role:'assistant',purpose:row.purpose,status:'complete',content:row.reply})){
            try{await this.#taskPlanHandler(id,row.id+':reply');}
            catch(error){taskFailed=true;row.error='任务创建失败：'+this.#redact(expose(error));}
          }
          if(memoryCapture!=null){
            try{this.#memorySuggestions.collect({conversationId:id,turnId:row.id,contextKey:row.contextKey,projectId:conversation.projectId,stamp:memoryCapture});}
            catch{} // Optional local capture must not change an already saved reply.
          }
          if(!taskFailed){const keep=(this.#volatile.get(id)??[]).filter(x=>x!==row);
            if(keep.length)this.#volatile.set(id,keep);else this.#volatile.delete(id);}
        }
      }catch{
        row.status='failed';activity('storage_failed');row.error='对话未保存到本机，请检查存储后重试';
      }
    });
  }
  stop(id){
    if(this.#active?.id!==id||this.#active.controller.signal.aborted)return;
    const row=this.#volatile.get(id)?.at(-1);
    if(row?.status==='sending')noteChatActivity(row,'stop_requested');
    this.#active.controller.abort(Error('已停止回复'));
  }
  shutdown(){this.#closing=true;this.#active?.controller.abort(Error('应用已退出'));this.#keys.clear();this.#volatile.clear();}
}
function expose(e){
  if(e instanceof SyntaxError)return '模型端点的响应格式无效';
  return String(e?.message??'模型连接失败').slice(0,220);
}
