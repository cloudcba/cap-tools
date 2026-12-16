import {starterModes} from './plugin-starter.mjs';
// CLI submits immutable candidates. Desktop remains the approval and publication boundary.
const operations=['draft-list','draft-new','draft-open','draft-check','draft-submit'];
const publications=['draft-publish','draft-publish-status'];
const idFormat=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const pluginFormat=/^[a-z][a-z0-9.-]{0,62}$/;
const versionFormat=/^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/;
const expected={
  'draft-list':['op'], 'draft-new':['op','input'], 'draft-open':['op','plugin'],
  'draft-check':['op','id'], 'draft-submit':['op','id','digest'],
  'draft-publish':['op','id','digest'], 'draft-publish-status':['op','id','digest']
};
const record=value=>value&&typeof value==='object'&&!Array.isArray(value);
const boundedMessage=e=>{
  const message=String(e?.message??'无法校验');
  return /^(?:ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|EBUSY)\b/.test(message)?'草稿文件不可读取，请检查工作目录。':message.slice(0,300);
};
const summary=r=>({id:r.id,plugin:r.plugin,name:r.name,version:r.version,baseVersion:r.base_version,submitted:Boolean(r.submitted_at)});
export function createWorkshopCli(workshop,dispatch,allowed=()=>false,{publish,session=()=>null}={}){
  const supported=publish?[...operations,...publications]:operations;
  const receipts=new Map();
  let running=false;
  const receiptKey=(id,digest)=>id+':'+digest;
  const publicReceipt=({session:_session,...entry})=>entry;
  return async request=>{
    const op=request?.op;
    if(op==='capabilities'){
      const base=await dispatch(request), enabled=allowed();
      return {...base,workshop:{enabled,review:'desktop',validation:'static-only',templates:starterModes,defaultTemplate:'cli',...(publish?{publication:{version:1,target:'local-desktop',confirmation:'desktop',receipt:'current-session'}}:{})},
        operations:[...base.operations,...(enabled?supported:[])]};
    }
    if(!supported.includes(op))return dispatch(request);
    if(!allowed())throw Error('请在「开放 CLI」单独启用本次会话的插件开发权限');
    if(!record(request)||Object.keys(request).some(k=>!expected[op].includes(k)))throw Error('无效的插件草稿请求');
    const drafts=()=>workshop.list().filter(r=>!r.published);
    const need=id=>{
      const row=typeof id==='string'&&idFormat.test(id)&&drafts().find(r=>r.id===id);
      if(!row)throw Error('未找到可编辑草稿');
      return row;
    };
    const opened=async id=>({...summary(need(id)),folder:await workshop.folder(id),handoff:workshop.handoff(id)});
    if(op==='draft-list')return drafts().map(summary);
    if(op==='draft-open'){
      if(typeof request.plugin!=='string'||!pluginFormat.test(request.plugin))throw Error('无效的插件 ID');
      return opened(await workshop.openFromRelease(request.plugin));
    }
    if(op==='draft-new'){
      const a=request.input;
      if(!record(a)||Object.keys(a).some(k=>!['plugin','name','version','template'].includes(k))||
        typeof a.plugin!=='string'||!pluginFormat.test(a.plugin)||typeof a.name!=='string'||!a.name.trim()||a.name.length>72||
        (a.version!==undefined&&(typeof a.version!=='string'||!versionFormat.test(a.version)))||
        (a.template!==undefined&&!starterModes.includes(a.template)))throw Error('需要插件 ID、名称和可选的数字版本号；模板仅支持 ui 或 cli');
      return opened(await workshop.create({plugin:a.plugin,name:a.name,version:a.version,template:a.template}));
    }
    if(publications.includes(op)){
      const {id,digest}=request;
      if(typeof id!=='string'||!idFormat.test(id)||typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))throw Error('需要草稿 ID 和静态自检返回的完整摘要');
      const activeSession=session(),key=receiptKey(id,digest),previous=receipts.get(key);
      const same=previous?.session===activeSession?previous:null;
      if(op==='draft-publish-status')return same?publicReceipt(same):{id,digest,status:'not-found'};
      if(same&&['pending-desktop-review','published','staged'].includes(same.status))return publicReceipt(same);
      if(running)throw Error('已有 CLI 发布请求待处理，请先查询其状态');
      need(id);
      if(receipts.size>=32&&!receipts.has(key))receipts.delete(receipts.keys().next().value);
      const entry={id,digest,session:activeSession,status:'pending-desktop-review'};
      receipts.set(key,entry);running=true;
      const stillAllowed=()=>allowed()&&session()===activeSession;
      void (async()=>{
        try{
          await workshop.submitForReview(id,digest);
          if(!stillAllowed()){entry.status='cancelled';return;}
          const result=await publish(id,digest,stillAllowed);
          if(!result){entry.status='cancelled';return;}
          Object.assign(entry,{status:result.stagedVersion?'staged':'published',plugin:result.id,version:result.stagedVersion??result.active});
        }catch(e){entry.status='failed';entry.message=boundedMessage(e);}
        finally{running=false;}
      })();
      return publicReceipt(entry);
    }
    const {id}=need(request.id);
    if(op==='draft-submit')return workshop.submitForReview(id,request.digest);
    try{
      const c=await workshop.validate(id);
      const blocking=Boolean(c.impact?.blocking)||c.acceptance.cases.some(x=>x.mode==='missing');
      return {id,valid:true,blocking,digest:c.digest,entry:c.entry,runtime:c.runtime,changeCount:c.changeCount,changes:c.change,
        issues:c.impact?.issues??[],acceptance:c.acceptance.cases.map(({command,mode,key})=>({command,mode,key})),executed:false};
    }catch(e){return {id,valid:false,diagnostics:[{code:'draft-invalid',message:boundedMessage(e),...(e.pluginPath?{path:e.pluginPath}:{})}],executed:false};}
  };
}
