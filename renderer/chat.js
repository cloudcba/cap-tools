import {openChatConnectorPicker} from './chat-connector-picker.js';
import {createChatTaskCard} from './chat-task-cards.js';
import {createProjectFiles} from './project-files.js';
import {createChatSkillPicker} from './skills-library.js';
import { getScriptDraft,getSqlDraft } from './chat-code.js';
import { renderChatMarkdown } from './chat-markdown.js';
import { createChatMemory } from './chat-memory.js';
import { createChatActivity } from './chat-activity.js';
import { bindChatSend } from './chat-input.js';
import {pastedFiles,readPastedTextFile} from './chat-file-paste.js';
import { icon } from './icons.js';
import { mentionAnchor,findReferences } from './chat-composer.js';
import {h,makeOption,effortName,field,set,fmtError} from './chat-dom.js';
import {readRequestedTaskProposal,readTaskClarification,readTaskPlanRequest,taskPlanMode} from './task-proposal.js';
import {createModelConnections} from './model-connections.js';
let remembered=null;
export async function renderChat(panel,{safe,notify,openSchedule,saveScriptDraft,openWorkshop,copyCode,openMemory,updateNavigation,initialConversationId,initialMessageId,initialPrompt,beginNew,newProjectId}){
  const api=(name,...args)=>globalThis.host['chat-'+name](...args);
  let selected=initialConversationId??remembered,data,attachment=null,ticket=0,poll,testing=false,submitting=false,creating=false,pasting=false;
  let transcriptSource,paneOrigin=null,selectedSkill=null,pasteGeneration=0;
  const nodes=new Map(),drafts=new Map();
  const frame=h('div','chat-workspace');
  const focus=h('div','chat-stage'),transcript=h('div','chat-transcript'),compose=h('div','chat-compose');
  const center=h('div','chat-center'),welcome=h('div','chat-welcome'),suggestions=h('div','chat-suggestions');
  const pane=h('section','chat-sidepane');pane.id='cap-chat-context-pane';pane.hidden=true;pane.setAttribute('aria-label','对话上下文与结果');
  const veil=h('button','chat-pane-veil');veil.type='button';veil.hidden=true;veil.tabIndex=-1;veil.setAttribute('aria-label','关闭右栏');
  veil.onclick=()=>closePane();
  frame.append(focus,veil,pane);panel.append(frame);
  const control=(label,action,style)=>{
    const b=h('button',style,label);b.type='button';b.onclick=()=>safe(action);return b;
  };
  async function newChat(projectId=null){
    if(!data||creating||submitting)return;
    if(data.conversation?.title==='新对话'&&!data.messages.length&&!input.value.trim()&&!attachment&&(!projectId||data.conversation.projectId===projectId)){input.focus();return;}
    creating=true;try{const id=await api('create','新对话',projectId);await show(id);}finally{creating=false;}
  }
  const heading=h('div','chat-stage-head'), caption=h('div','chat-caption'), title=h('h1','','新对话'), sourceLine=h('p','meta');
  caption.append(title,sourceLine);
  const toolbar=h('div','chat-thread-actions');
  const rename=control('重命名',()=>manageThread(false));
  const remove=control('删除',()=>manageThread(true),'chat-delete');
  const schedule=control('手动创建任务',()=>openSchedule?.({conversationId:selected,title:data.conversation.title}));
  const canShowTasks=typeof globalThis.host['chat-task-list']==='function';
  let taskTicket=0;
  async function refreshTaskCards(){
    const id=selected;
    if(!canShowTasks||!id||!frame.isConnected||![...nodes.values()].some(n=>n.taskCard))return;
    const token=++taskTicket,links=await api('task-list',id);
    if(token!==taskTicket||id!==selected||!frame.isConnected)return;
    const byMessage=new Map(links.map(task=>[task.messageId,task]));
    for(const [message,n] of nodes)n.taskCard?.update(byMessage.get(message)??null);
  }
  const canPlan=!!openSchedule&&typeof globalThis.host['chat-plan-generate']==='function'&&typeof globalThis.host['chat-plan-create']==='function';
  const plan=control('生成任务',()=>planFromChat({origin:more}));
  plan.hidden=!canPlan;
  const menu=h('details','chat-thread-menu'),more=h('summary','', '⋯');
  more.setAttribute('aria-label','对话操作');more.title='对话操作';
  const hasMemory=typeof globalThis.host['chat-memory-list']==='function';
  const menuItems=h('div','chat-thread-pop');
  const manageMemory=control('管理记忆',()=>memory.manage(more));
  manageMemory.hidden=!hasMemory;
  const memorySuggestions=control('查看记忆建议',()=>openMemory?.());memorySuggestions.hidden=true;
  menuItems.append(plan,schedule,manageMemory,memorySuggestions,rename,remove);menu.append(more,menuItems);
  menuItems.addEventListener('click',()=>{menu.open=false;});
  menu.addEventListener('keydown',e=>{if(e.key==='Escape'&&menu.open){e.stopPropagation();menu.open=false;more.focus();}});
  toolbar.append(menu);heading.append(caption,toolbar);
  transcript.setAttribute('role','log');transcript.setAttribute('aria-live','off');
  transcript.setAttribute('aria-label','对话消息');transcript.tabIndex=0;
  const input=h('textarea');input.rows=3;input.maxLength=12000;input.placeholder='输入消息，或用 @ 引用草稿或插件';
  input.setAttribute('aria-label','输入消息');
  const status=h('p','chat-hint meta');status.setAttribute('role','status');
  const file=h('div','chat-context');
  const fileIcon=h('span','chat-context-icon'),fileLabel=h('span','chat-context-name');
  const detach=control('移除',async()=>{await dropAttachment();paintControls();});
  detach.setAttribute('aria-label','移除本轮附件或引用');
  file.append(fileIcon,fileLabel,detach);
  const contextActions=h('div','chat-context-actions'),contextMenu=h('div','chat-context-menu');
  contextMenu.id='cap-chat-context-menu';contextMenu.hidden=true;
  const addContext=control('',()=>showContextMenu(contextMenu.hidden),'chat-add-context');
  addContext.disabled=true;addContext.append(icon('plus'));addContext.title='添加文件或引用';
  addContext.setAttribute('aria-label',addContext.title);addContext.setAttribute('aria-expanded','false');
  addContext.setAttribute('aria-controls',contextMenu.id);
  function showContextMenu(open,restore=false){
    if(open&&addContext.disabled)return;
    contextMenu.hidden=!open;addContext.setAttribute('aria-expanded',String(open));
    if(open){models.open=false;contextMenu.querySelector('button')?.focus();}
    if(restore)addContext.focus();
  }
  function addOption(symbol,text,action){
    const option=control('',()=>{showContextMenu(false,true);return action();});
    option.append(icon(symbol),h('span','',text));contextMenu.append(option);return option;
  }
  const add=addOption('file','添加文件',async()=>{
    const id=selected,a=await api('attach',id);
    if(!a)return;
    if(selected!==id||!frame.isConnected){await api('detach',id,a.token);return;}
    await dropAttachment();attachment={...a,id};paintControls();input.focus();
  });
  add.title='添加 UTF-8 文本文件，也可在输入框粘贴（含文件的问答不保存）';
  const hasReferences=typeof globalThis.host['chat-reference-list']==='function';
  if(hasReferences){
    addOption('workshop','引用插件草稿',()=>pickReference({kind:'draft'}));
    addOption('tool','引用已安装插件',()=>pickReference({kind:'plugin'}));
  }
  if(hasMemory)addOption('history','引用记忆',()=>memory.pick(addContext));
  const hasSkills=typeof globalThis.host['skill-list']==='function'&&typeof globalThis.host['skill-read']==='function';
  if(hasSkills)addOption('tool','引用技能',()=>pickSkill(addContext));
  if(typeof globalThis.host['chat-connector-prepare']==='function')addOption('database','引用连接器',()=>{
    const id=selected;
    if(!data||!activeProfile()||data.active||submitting||dialog.open)return;
    openChatConnectorPicker({id,api:(name,...args)=>globalThis.host[name](...args),modal,dialog,control,origin:addContext,
      stillCurrent:()=>frame.isConnected&&selected===id,
      onAttach:result=>{attachment={...result,id};paintControls();queueMicrotask(()=>input.focus());}});
  });
  const hasProjectFiles=typeof globalThis.host['project-files-state']==='function';
  if(hasProjectFiles)addOption('file','项目文件',()=>projectFiles.open(addContext));
  contextActions.append(addContext,contextMenu);
  contextActions.addEventListener('keydown',event=>{
    if(contextMenu.hidden)return;
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();showContextMenu(false,true);return;}
    const items=[...contextMenu.querySelectorAll('button')],index=items.indexOf(document.activeElement);
    if(index===-1||!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    event.preventDefault();
    const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;
    items[next].focus();
  });
  contextActions.addEventListener('focusout',event=>{
    if(event.relatedTarget&&!contextActions.contains(event.relatedTarget))showContextMenu(false);
  });
  frame.addEventListener('pointerdown',event=>{
    if(!contextActions.contains(event.target))showContextMenu(false);
  });
  const send=control('↑',sendTurn,'primary chat-send'),stop=control('停止',async()=>{stop.disabled=true;set(stop,'正在停止…');try{await api('stop',selected);}finally{await refresh();}});
  send.setAttribute('aria-label','发送消息');send.title='Enter 发送 · Shift + Enter 换行';send.setAttribute('aria-keyshortcuts','Enter');
  const models=h('details','chat-model-picker');
  const modelToggle=h('summary','chat-model-toggle');modelToggle.setAttribute('aria-label','选择对话模型');
  const options=h('div','chat-model-pop');options.setAttribute('aria-label','对话模型');
  models.append(modelToggle,options);
  const planButton=control('',()=>planFromChat({origin:planButton}),'chat-plan-launch');
  planButton.title='用自然语言生成手动或定时任务';planButton.setAttribute('aria-label','生成任务');
  planButton.append(icon('schedules'),h('span','','任务'));planButton.hidden=!canPlan;
  const skillPill=control('',()=>{selectedSkill=null;paintControls();input.focus();},'chat-skill-pill');skillPill.hidden=true;
  const projectAccess=control('',()=>projectFiles.open(projectAccess),'chat-project-access');
  projectAccess.append(icon('file'),h('span','','项目文件'));projectAccess.hidden=true;
  projectAccess.title='查看和管理项目目录的本会话读写权限';
  const hasAgentMode=typeof globalThis.host['chat-project-agent-mode']==='function';
  const permission=h('details','chat-permission');
  const permissionTrigger=h('summary','chat-permission-trigger'),permissionLabel=h('span','','仅对话');
  permissionTrigger.setAttribute('aria-label','对话执行权限');
  permissionTrigger.append(icon('shield'),permissionLabel,icon('chevron','chat-permission-chevron'));
  const permissionPop=h('div','chat-permission-pop');
  const permissionNote=h('p','chat-permission-note');
  function permissionChoice(symbol,label,description,enabled){
    const button=control('',async()=>{
      const id=selected;
      if(!id||submitting)return;
      permission.open=false;
      submitting=true;paintControls();
      try{await api('project-agent-mode',id,enabled);}
      finally{
        submitting=false;await refresh();
        if(frame.isConnected&&id===selected)permissionTrigger.focus();
      }
    },'chat-permission-choice');
    const copy=h('span','chat-permission-copy');
    copy.append(h('strong','',label),h('small','',description));
    button.append(icon(symbol),copy,h('span','chat-permission-check','✓'));
    return button;
  }
  const conversationOnly=permissionChoice('chat','仅对话','可以写代码建议，不会自行执行。',false);
  const projectAutonomy=permissionChoice('automation','项目内自主','一次授权后自行读取项目文本、运行 JavaScript 和新建文件。',true);
  permissionPop.append(h('p','chat-permission-heading','Agent 如何执行操作？'),conversationOnly,projectAutonomy,permissionNote);
  permission.append(permissionTrigger,permissionPop);
  permission.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&permission.open){permission.open=false;permissionTrigger.focus();event.stopPropagation();}
  });
  permission.addEventListener('toggle',()=>{if(permission.open){models.open=false;showContextMenu(false);}});
  frame.addEventListener('pointerdown',event=>{if(!permission.contains(event.target))permission.open=false;});
  const composeTools=h('div','chat-composer-tools');composeTools.append(contextActions,permission,projectAccess,skillPill,planButton);
  const actions=h('div','chat-toolbar');actions.append(composeTools,models,stop,send);
  let dialogOrigin=null;
  const dialog=h('dialog','chat-dialog');dialog.setAttribute('aria-labelledby','cap-chat-dialog-title');
  dialog.addEventListener('cancel',e=>{if(testing||submitting)e.preventDefault();});
  dialog.addEventListener('close',()=>{if(dialog.open)return;const origin=dialogOrigin;dialog.replaceChildren();if(frame.isConnected&&document.activeElement===document.body)(origin?.isConnected?origin:modelToggle).focus();});
  compose.append(file,input,actions);
  const mark=h('div','chat-welcome-icon','✦');mark.setAttribute('aria-hidden','true');
  welcome.append(mark,h('div','chat-welcome-copy'));
  welcome.lastElementChild.append(h('p','chat-eyebrow','你的本地工具工作台'),h('h2','','今天从哪里开始？'));
  const starters=[
    ['开发插件','帮我设计一个 Cap Tools 插件。先和我确认它要解决的问题和输入输出。'],
    ['编写脚本','帮我写一段本地脚本。先确认运行环境、输入文件和预期输出。']
  ];
  const starterList=h('div','chat-starter-list');
  starters.forEach(([label,prompt])=>{
    const b=control(label,()=>{input.value=prompt;paintControls();input.focus();},'chat-starter');
    b.append(icon('arrow','chat-starter-arrow'));starterList.append(b);
  });
  if(canPlan){
    const scheduleStarter=control('生成任务',()=>planFromChat({origin:scheduleStarter}),'chat-starter');
    scheduleStarter.append(icon('arrow','chat-starter-arrow'));starterList.append(scheduleStarter);
  }
  suggestions.append(h('p','chat-rail-label','快速开始'),starterList);
  if(openWorkshop)suggestions.append(control('打开插件工坊',()=>openWorkshop(),'chat-workshop-link'));
  center.append(welcome,transcript,compose,status,suggestions);
  focus.append(heading,center,dialog);
  frame.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!pane.hidden&&!e.defaultPrevented&&!dialog.open&&pane.contains(e.target)){
      e.preventDefault();closePane();
    }
  });

  function closePane({restore=true}={}){
    const parent=paneOrigin;
    paneOrigin=null;pane.hidden=true;veil.hidden=true;frame.classList.remove('has-chat-pane');
    pane.replaceChildren();
    if(restore&&parent?.isConnected)parent.focus();
  }
  function openPane(titleText,origin){
    closePane({restore:false});paneOrigin=origin??document.activeElement;
    pane.hidden=veil.hidden=false;frame.classList.add('has-chat-pane');
    const title=h('h2','',titleText),top=h('div','chat-pane-top'),inner=h('div','chat-pane-main');
    const x=control('×',()=>closePane(),'chat-pane-close');x.title='关闭右栏';x.setAttribute('aria-label','关闭右栏');
    top.append(title,x);pane.append(top,inner);x.focus();
    return inner;
  }
  async function copy(source){
    if(!copyCode)return;
    await copyCode(source);notify('已复制代码。');
  }
  function previewCode({titleText,source,kind,runtime,origin}){
    const inner=openPane(titleText,origin);
    const wrap=h('div','chat-artifact-preview'),footer=h('div','chat-artifact-actions');
    const pre=h('pre','chat-script-preview',source);
    pre.tabIndex=0;
    wrap.append(h('p','meta',kind==='script'?'只保存为新文件，不会执行。请检查代码后再保存。':'这是一份未执行的 SQL 草稿，可以预览、复制或保存到项目。'),pre,footer);
    if(copyCode)footer.append(control('复制代码',()=>copy(source)));
    if(hasProjectFiles&&data.conversation?.projectId&&source.length<=6000){
      const name=kind==='sql'?'query.sql':runtime==='python'?'draft.py':'draft.mjs';
      const saveToProject=control('保存到项目…',()=>projectFiles.open(saveToProject,{name,text:source}));
      footer.append(saveToProject);
    }
    if(kind==='script'&&saveScriptDraft){
      const save=control('选择保存位置…',async()=>{
        save.disabled=true;
        try{const result=await saveScriptDraft({kind:runtime,source});
          if(result)notify('脚本草稿已保存，未执行。');
        }finally{save.disabled=false;}
      },'primary');footer.append(save);
    }
    inner.append(wrap);
  }
  function addArtifact(extras,{kind,label,format,action}){
    const card=h('section','chat-artifact-card'),words=h('div','chat-artifact-copy');
    const mark=h('div','chat-artifact-icon');mark.append(icon(kind==='sql'?'database':'file'));
    words.append(h('strong','chat-artifact-title',label),h('span','meta',format+' · 未执行'));
    const button=control('查看草稿',()=>action(button),'chat-artifact-button');
    button.setAttribute('aria-label','查看'+label);button.append(icon('chevron'));
    card.append(mark,words,button);extras.append(card);
  }
  const lifecycle=new MutationObserver(()=>{
    if(frame.isConnected)return;
    lifecycle.disconnect();unlistenTasks?.();clearTimeout(poll);closePane({restore:false});
    void dropAttachment().catch(()=>{});
  });
  const unlistenTasks=globalThis.host.onScriptScheduleChange?.(()=>{void safe(refreshTaskCards);});
  lifecycle.observe(panel,{childList:true});
  models.addEventListener('keydown',e=>{if(e.key==='Escape'&&models.open){e.preventDefault();models.open=false;modelToggle.focus();}});
  models.addEventListener('focusout',e=>{if(e.relatedTarget&&!models.contains(e.relatedTarget))models.open=false;});
  async function dropAttachment(){
    const a=attachment;attachment=null;
    if(a)await api('detach',a.id,a.token);
  }
  let searchTarget=null;
  function focusResult(messageId){
    searchTarget?.classList.remove('chat-message-located');
    searchTarget=null;
    if(!messageId)return;
    const hit=nodes.get(messageId)?.block;
    if(!hit){notify('该消息已不存在。');return;}
    searchTarget=hit;hit.tabIndex=-1;hit.classList.add('chat-message-located');
    hit.scrollIntoView({block:'center',inline:'nearest'});hit.focus({preventScroll:true});
  }
  async function show(id,messageId){
    if(submitting)return;
    if(id===selected){if(messageId)focusResult(messageId);else{focusResult();input.focus();}return;}
    drafts.set(selected,input.value);pasteGeneration++;selectedSkill=null;selected=id;remembered=id;models.open=false;menu.open=false;closePane({restore:false});
    input.value=drafts.get(id)??'';
    focusResult();
    await dropAttachment();await refresh(true);
    if(!frame.isConnected||id!==selected)return;
    if(messageId)focusResult(messageId);else input.focus();
  }
  function manageThread(deleting){
    const conversation=data.conversation;if(!conversation)return;
    const {body,footer}=modal(deleting?'删除对话':'重命名对话',
      deleting?'这会删除本机对话与消息，无法从应用恢复。':'名称仅保存在本机。');
    footer.append(control('取消',()=>dialog.close()));
    if(deleting){
      body.append(h('p','','将删除「'+conversation.title+'」。'));
      footer.append(control('确认删除',async()=>{
        await api('delete',conversation.id);await dropAttachment();drafts.delete(conversation.id);
        selected=null;selectedSkill=null;remembered=null;input.value='';closePane({restore:false});dialog.close();await refresh(true);
      },'chat-remove-confirm'));
    }else{
      const name=h('input');name.maxLength=80;name.value=conversation.title;
      body.append(field('对话名称',name));name.select();name.focus();
      const commit=async()=>{await api('rename',conversation.id,name.value);dialog.close();await refresh(true);};
      name.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();void safe(commit);}};
      footer.append(control('保存名称',commit,'primary'));
    }
  }
  function confirmTurnDeletion(turnId,origin){
    if(!selected||data.active===selected||submitting)return;
    const conversationId=selected;
    const {body,footer}=modal('删除此轮消息','本轮提问、回复和附带记录将从本机对话删除，无法在应用内恢复。',origin);
    body.append(h('p','','该轮不会再用作后续回复的上下文。其他消息和对话名称保留。'));
    const cancel=control('取消',()=>{dialog.close();if(origin.isConnected)origin.focus();});
    const commit=control('确认删除此轮',async()=>{
      commit.disabled=true;
      try{
        await api('delete-turn',conversationId,turnId);
        if(frame.isConnected&&conversationId===selected){
          if(paneOrigin&&nodes.get(turnId+':reply')?.block.contains(paneOrigin))closePane({restore:false});
          dialog.close();await refresh();
          if(frame.isConnected){input.focus();notify('已删除此轮消息。');}
        }
      }finally{commit.disabled=false;}
    },'chat-remove-confirm');
    footer.append(cancel,commit);cancel.focus();
  }
  const kindFor=id=>data.kinds.find(k=>k.id===id);
  const providerFor=id=>data.providers.find(p=>p.id===id);
  const sourceTitle=kind=>{
    const source=kindFor(kind);return providerFor(source.provider).label+' · '+source.label;
  };
  const memory=hasMemory?createChatMemory({api,modal,dialog,control,getConversation:()=>data?.conversation,
    alive:()=>frame.isConnected,notify,onAttach:a=>{
      if(selected!==a.id||!frame.isConnected)throw Error('当前对话已切换，请重新选择记忆。');
      // The host atomically replaced the previous attachment; there is no second token to clear.
      attachment=a;paintControls();input.focus();
    }}):null;
  const projectFiles=hasProjectFiles?createProjectFiles({
    api:(verb,...args)=>verb==='detach'?api('detach',...args):globalThis.host[verb](...args),
    modal,dialog,control,alive:()=>frame.isConnected,getConversation:()=>data?.conversation,notify,onAttach:a=>{
      if(selected!==a.id||!frame.isConnected)throw Error('当前对话已切换，请重新选择项目文件。');
      attachment=a;paintControls();input.focus();
    }
  }):null;
  const pickSkill=hasSkills?createChatSkillPicker({
    api:(name,...params)=>globalThis.host[name](...params),modal,dialog,control,alive:()=>frame.isConnected,
    getDraft:()=>input.value,onSelect:skill=>{selectedSkill=skill;paintControls();input.focus();}
  }):null;
  const activeProfile=()=>data.profiles.find(x=>x.id===data.conversation?.profileId);
  function planFromChat({origin=planButton,previous,preferred='auto'}={}){
    if(!canPlan||!data?.conversation)return;
    if(data.active||submitting){notify('请先等待当前请求完成，或停止回复后再生成任务。');return;}
    if(!activeProfile()){
      const {body,footer}=modal('生成任务','选一个模型，把自然语言需求转成可审阅的任务候选。',origin);
      body.append(h('p','meta','当前对话尚未选择模型。选择模型后即可生成并创建任务。'));
      const choose=control('选择模型',()=>{
        dialog.close();models.open=true;modelToggle.focus();
      },'primary');
      footer.append(control('取消',()=>dialog.close()),choose);choose.focus();return;
    }
    const profile=activeProfile();
    if(profile.kind==='qwen'&&!profile.hasSessionKey){edit(profile);return;}
    const id=selected,skillAtOpen=selectedSkill;
    const {body,footer,dismiss}=modal('生成任务','告诉我做什么、手动运行还是定时触发。不附带待发送的文件、记忆或插件引用。',origin);
    const request=h('textarea','chat-plan-request');request.rows=4;request.maxLength=3000;
    request.value=(previous??input.value).slice(0,3000);
    request.placeholder='例如：每周一 09:00，在本机整理上周的报表。';
    const type=h('select');
    type.append(makeOption('auto','自动选择'),makeOption('plugin','已授权的插件命令'),makeOption('script','本地脚本'));
    type.value=preferred;
    const examples=h('div','chat-plan-examples');
    examples.append(h('span','meta','试试这些写法'));
    for(const [name,example] of [
      ['仅手动','做一个只能手动触发的任务，用已授权的插件整理订单。不设置运行时间。'],
      ['每天固定时间','每天 09:00，用已授权的插件分析订单 CSV 并生成日报；如果缺少输入，请向我确认。'],
      ['每周指定日期','每周一、三、五 17:30，用本地脚本整理下载目录中的 CSV；先向我确认输入和输出位置。'],
      ['固定间隔','每 120 分钟运行检查脚本，将检查结果打印到日志，不修改业务文件。']
    ]){
      const action=control(name,()=>{request.value=example;request.focus();paint();},'chat-plan-example');examples.append(action);
    }
    const error=h('p','chat-plan-feedback');error.setAttribute('role','alert');error.hidden=true;
    const consent=h('p','meta','要求明确时自动创建任务并启用定时计划。执行内容和运行记录可在任务中查看。');
    body.append(field('任务要求',request),examples,field('执行方式',type));
    const useSkill=h('input');useSkill.type='checkbox';useSkill.checked=!!skillAtOpen;
    if(skillAtOpen)body.append(field('使用本轮技能：'+skillAtOpen.name,useSkill));
    body.append(consent,error);
    let sending=false;
    const cancel=control('取消',()=>dialog.close());
    const button=control('创建任务',async()=>{
      if(sending||submitting||data.active||id!==selected||!request.value.trim())return;
      error.hidden=true;sending=true;submitting=true;paint();paintControls();
      try{
        const value=readTaskPlanRequest(request.value,type.value);
        if(skillAtOpen&&useSkill.checked){
          await api('plan-generate',id,value.request,value.mode,{id:skillAtOpen.id,digest:skillAtOpen.digest,referencePath:skillAtOpen.referencePath});
          if(selectedSkill===skillAtOpen)selectedSkill=null;
        }else await api('plan-generate',id,value.request,value.mode);
        if(dialog.open)dialog.close();
        notify('正在根据当前对话创建任务。');
      }catch(e){
        set(error,fmtError(e));error.hidden=false;
      }finally{
        sending=false;submitting=false;paint();await refresh();
      }
    },'primary');
    function paint(){
      button.disabled=sending||!request.value.trim();request.readOnly=sending;
      type.disabled=useSkill.disabled=cancel.disabled=dismiss.disabled=sending;
      for(const example of examples.querySelectorAll('button'))example.disabled=sending;
      set(button,sending?'正在提交…':'创建任务');
    }
    request.addEventListener('input',()=>{error.hidden=true;paint();});
    footer.append(cancel,button);paint();request.focus();
  }
  async function sendTurn(){
    const p=activeProfile();if(!p||data.active||submitting||pasting||!input.value.trim())return;
    if(p.kind==='qwen'&&!p.hasSessionKey){edit(p);return;}
    submitting=true;paintControls();
    try{
      if(selectedSkill)await api('send',selected,input.value,attachment?.token,{id:selectedSkill.id,digest:selectedSkill.digest,referencePath:selectedSkill.referencePath});
      else await api('send',selected,input.value,attachment?.token);
      input.value='';drafts.delete(selected);attachment=null;selectedSkill=null;
    }finally{
      submitting=false;await refresh();
      if(frame.isConnected&&!input.disabled&&(document.activeElement===document.body||document.activeElement===send))input.focus();
    }
  }
  bindChatSend(input,()=>{if(!send.disabled)void safe(sendTurn);});
  if(typeof globalThis.host['chat-attach-paste']==='function'){
    input.addEventListener('paste',event=>{
      const files=pastedFiles(event.clipboardData);
      if(!files.length)return;
      event.preventDefault();
      if(!data||!selected||!activeProfile()||addContext.disabled||pasting||dialog.open){
        notify('当前不能添加附件，请切回可用的「仅对话」后再粘贴。');return;
      }
      const id=selected,profileId=activeProfile().id,generation=pasteGeneration;
      const stillCurrent=()=>frame.isConnected&&pasteGeneration===generation&&selected===id&&activeProfile()?.id===profileId&&!data.projectAgent?.enabled&&!data.active;
      pasting=true;paintControls();
      void safe(async()=>{
        try{
          const {name,bytes}=await readPastedTextFile(files);
          if(!stillCurrent())return;
          const next=await api('attach-paste',id,profileId,name,bytes);
          if(!stillCurrent()){await api('detach',id,next.token);return;}
          // The desktop has atomically staged the replacement token; never detach it here.
          const replaced=!!attachment;
          attachment={...next,id};
          notify(replaced?'已替换本轮附件，发送前可移除。':'已添加文件，发送前可移除。');
        }finally{
          pasting=false;
          if(frame.isConnected&&data)paintControls();
        }
      });
    });
  }
  input.addEventListener('input',event=>{
    if(!data)return;
    paintControls();
    if(!hasReferences||addContext.disabled||dialog.open)return;
    const marker=mentionAnchor(input.value,input.selectionStart,input.selectionEnd,event);
    if(marker!==null)void safe(()=>pickReference({marker}));
  });
  function paintControls(){
    const p=activeProfile(),k=p&&kindFor(p.kind),busy=!!data.active||submitting;
    const hasConversation=!!data.conversation;
    set(title,data.conversation?.title??'新对话');
    const autonomous=!!data.projectAgent?.enabled;
    permission.hidden=!hasAgentMode||!hasConversation;
    permission.dataset.mode=autonomous?'agent':'chat';
    set(permissionLabel,autonomous?'项目内自主':'仅对话');
    permissionTrigger.setAttribute('aria-label','对话执行权限：'+(autonomous?'项目内自主':'仅对话'));
    conversationOnly.setAttribute('aria-pressed',String(!autonomous));
    projectAutonomy.setAttribute('aria-pressed',String(autonomous));
    conversationOnly.disabled=(!autonomous||submitting);
    projectAutonomy.disabled=autonomous||busy||pasting||!p||!data.projectAgent?.bound||!!attachment||!!selectedSkill;
    set(permissionNote,!data.projectAgent?.bound?'先创建项目并绑定专用文件夹。':!p?'请先选择模型。':attachment||selectedSkill?'先移除待发送的附件或技能。':'仅对此对话有效。脚本不能访问项目目录外的文件，也不能联网。');
    projectAccess.hidden=!hasProjectFiles||!data.conversation?.projectId;
    projectAccess.disabled=busy||autonomous;
    skillPill.hidden=!selectedSkill;
    skillPill.disabled=busy;
    if(selectedSkill){
      set(skillPill,'技能 · '+selectedSkill.name+' ×');
      skillPill.setAttribute('aria-label','移除本轮技能：'+selectedSkill.name);
      skillPill.title='快照 '+selectedSkill.digest.slice(0,8)+(selectedSkill.referencePath?' · '+selectedSkill.referencePath:'')+' · 只用于本轮';
    }
    set(modelToggle,p?.label??'选择模型');
    modelToggle.title=p?.model||k?.label||'配置模型';
    set(sourceLine,p?sourceTitle(p.kind)+' / '+(p.model||'CLI 默认模型')+(p.effort?' / 推理 '+effortName(p.effort):''):'本地会话 · 未选择模型');
    set(status,pasting?'正在从剪贴板读取文件…':busy?(data.active===selected?(data.stopping?'正在停止回复…':autonomous?'Agent 正在处理项目…':'正在生成回复…'):'另一对话或模型连接正在处理请求。'):
      !p?'选择或添加模型后开始对话。':p.kind==='qwen'&&!p.hasSessionKey?'该千问连接需要本次会话的 API Key。':
      attachment?(attachment.kind==='project-file'?'点击发送后才会附带已预览的项目文件，本轮不保存。':attachment.kind==='memory'?'点击发送后会附带所选记忆，本轮问答不保存。':attachment.kind==='connector'?'只读连接器摘要将在发送时交给当前模型，本轮问答不保存。':attachment.kind==='reference'?'仅预览中的引用信息会发给当前模型，本轮问答不保存。':'文件内容会发给当前模型，本轮问答不保存。'):autonomous?'Agent 可在已授权项目内自主执行。切回「仅对话」可撤销。':'对话保存在本机，发送内容由所选模型处理。');
    file.hidden=!attachment;
    if(attachment){
      const symbol=attachment.kind==='memory'?'history':attachment.kind==='connector'?'database':attachment.kind==='reference'?'tool':'file';
      if(fileIcon.dataset.symbol!==symbol){fileIcon.dataset.symbol=symbol;fileIcon.replaceChildren(icon(symbol));}
      set(fileLabel,attachment.name);fileLabel.title=attachment.name;
    }
    detach.disabled=busy||pasting;
    addContext.disabled=!p||busy||autonomous||pasting;
    if(addContext.disabled&&!contextMenu.hidden)showContextMenu(false);input.disabled=!hasConversation;input.readOnly=submitting||data.active===selected;
    rename.hidden=!hasConversation;remove.hidden=!hasConversation;remove.disabled=data.active===selected&&!!selected||submitting;
    menu.hidden=!hasConversation;
    const suggestionCount=Number.isSafeInteger(data.memorySuggestionCount)?data.memorySuggestionCount:0;
    memorySuggestions.hidden=!openMemory||suggestionCount<1;
    if(!memorySuggestions.hidden)set(memorySuggestions,'查看记忆建议（'+suggestionCount+'）');
    planButton.disabled=plan.disabled=!hasConversation||busy||autonomous;
    schedule.hidden=!openSchedule||!hasConversation||!data.messages.length;
    send.disabled=!p||busy||pasting||!input.value.trim();stop.hidden=data.active!==selected||!busy||testing||!selected;stop.disabled=!!data.stopping;set(stop,data.stopping?'正在停止…':'停止');
  }
  function paintMessages(){
    if(transcriptSource!==selected){searchTarget=null;transcript.replaceChildren();nodes.clear();transcriptSource=selected;}
    const idle=!data.messages.length;
    focus.classList.toggle('chat-idle',idle);welcome.hidden=!idle;suggestions.hidden=!idle;transcript.hidden=idle;
    if(idle){transcript.replaceChildren();nodes.clear();return;}
    const nearEnd=transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<75;
    const current=new Set(data.messages.map(m=>m.id));
    for(const [id,n] of nodes)if(!current.has(id)){n.block.remove();nodes.delete(id);}
    for(const m of data.messages){
      let n=nodes.get(m.id);
      if(!n){
        const block=h('article','chat-message '+m.role),
          text=h('div','chat-text'),error=h('p','chat-message-error'),meta=h('p','chat-message-state'),
          extras=h('div','chat-message-extras');
        const author=h('strong','',m.role==='user'?'你':m.label??'模型');
        let deleteTurn;
        if(m.role==='user'){
          const head=h('div','chat-message-head');
          deleteTurn=control('删除此轮',()=>confirmTurnDeletion(m.id,deleteTurn),'chat-delete-turn');
          deleteTurn.setAttribute('aria-label','删除此轮提问和回复');
          head.append(author,deleteTurn);block.append(head);
        }else block.append(author);
        if(m.attachment)block.append(h('small','meta',(m.attachmentKind==='project-file'?'项目文件 · ':m.attachmentKind==='memory'?'本轮记忆 · ':m.attachmentKind==='connector'?'连接器 · ':m.attachmentKind==='reference'?'本轮引用 · ':'本轮文件 · ')+m.attachment));
        const activity=m.role==='assistant'?createChatActivity():null;
        if(activity)block.append(activity.element);
        block.append(text,error,meta,extras);transcript.append(block);n={block,text,error,meta,extras,activity,deleteTurn};nodes.set(m.id,n);
      }
      if(n.deleteTurn)n.deleteTurn.disabled=data.active===selected||submitting;
      n.activity?.update(m);
      const mode=canPlan?taskPlanMode(m.purpose):null;
      const rich=m.role==='assistant'&&m.status==='complete';
      const streaming=m.role==='assistant'&&m.status==='loading';
      const question=rich&&mode?readTaskClarification(m.content):null;
      const display=question||m.content||(streaming?(mode?'正在生成 Cap Tools 任务候选…':'正在等待回复…'):'');
      if(n.rich!==display||n.richStreaming!==streaming){
        renderChatMarkdown(n.text,display,{streaming,onCopy:copyCode});
        n.rich=display;n.richStreaming=streaming;
      }
      n.error.hidden=!m.error;set(n.error,m.error??'');
      n.meta.hidden=m.role==='user'||!['incomplete','stopped','failed'].includes(m.status);
      if(!n.meta.hidden)set(n.meta,m.status==='incomplete'?'回复未完成 · 不带入下一轮':m.status==='stopped'?'已停止 · 不带入下一轮':'请求失败 · 不带入下一轮');
      const finishedPlan=mode&&m.role==='assistant'&&['complete','incomplete','stopped','failed'].includes(m.status);
      if((rich||finishedPlan)&&!n.checked){
        n.checked=true;
        const script=rich&&!mode&&getScriptDraft(m.content);
        const sql=rich&&!mode&&getSqlDraft(m.content);
        const proposal=readRequestedTaskProposal(m);
        if(canPlan&&proposal){
          const timing=proposal.timing;
          const when=timing.mode==='cron'?'Cron '+timing.expression:timing.mode==='manual'?'仅手动':timing.mode==='daily'?'每天 '+timing.time:timing.mode==='weekly'?'周'+timing.weekdays.map(day=>'日一二三四五六'[day]).join('、')+' '+timing.time:'每 '+timing.minutes+' 分钟';
          const target=proposal.kind==='plugin'?proposal.plugin+' / '+proposal.command:proposal.path??(proposal.runtime==='python'?'Python':'JavaScript')+' 脚本内容';
          const id=selected;
          n.taskCard=createChatTaskCard({proposal,timing:when,target,control,
            openReview:async()=>{
              await api('plan-create',id,m.id);
              if(frame.isConnected&&id===selected){await refresh();await refreshTaskCards();}
            },
            openTask:task=>openSchedule({taskId:task.id}),
            run:async task=>{
              await api('task-run',id,task.id);
              if(id===selected)await refreshTaskCards();
            },
            openResult:async(task,record)=>{
              const origin=document.activeElement,result=await api('task-result',id,task.id,record.id);
              if(id!==selected||!frame.isConnected)return;
              const inner=openPane(result.title,origin);
              inner.append(h('p','meta',result.format+(result.truncated?' · 仅显示前 16,000 字符':'')),
                h('pre','chat-script-preview',result.text||'无输出。'));
              if(result.fileName)inner.append(h('p','meta',result.fileName),control('在文件夹中定位',()=>api('task-file',id,task.id,record.id)));
            }
          });
          n.extras.append(n.taskCard.element);
        }else if(finishedPlan){
          const card=h('section','chat-artifact-card chat-plan-followup'),copy=h('div','chat-artifact-copy'),mark=h('div','chat-artifact-icon');
          mark.append(icon('schedules'));
          copy.append(h('strong','chat-artifact-title','尚未生成可审核的计划'),
            h('span','meta',question?'直接在对话里补充上面的问题即可。尚未保存任务。':rich?'补充任务、执行方式或时间后再试。未保存任何任务。':'可重新提交要求。未保存任何任务。'));
          const prev=data.messages.find(message=>message.id+':reply'===m.id&&message.role==='user');
          const retry=control(rich?'补充要求':'重试生成',()=>question?input.focus():planFromChat({origin:retry,previous:prev?.content,preferred:mode}),'chat-artifact-button');
          card.append(mark,copy,retry);n.extras.append(card);
        }else if(script&&saveScriptDraft){
          const heading=(script.kind==='python'?'Python':'JavaScript')+' 脚本草稿';
          addArtifact(n.extras,{kind:'script',label:heading,format:script.kind==='python'?'.py':'.mjs',
            action:origin=>previewCode({titleText:heading,source:script.source,kind:'script',runtime:script.kind,origin})});
        }else if(sql){
          addArtifact(n.extras,{kind:'sql',label:'SQL 草稿',format:'.sql',
            action:origin=>previewCode({titleText:'SQL 草稿',source:sql,kind:'sql',origin})});
        }
      }
    }
    if(nearEnd)transcript.scrollTop=transcript.scrollHeight;
  }
  function list(){
    const list=h('div','chat-model-list');
    for(const p of data.profiles){
      const use=control('',async()=>{
        models.open=false;
        if(data.conversation?.profileId===p.id){input.focus();return;}
        if(submitting){notify('请稍候，正在发送。');return;}
        if(data.active){notify('请先等待当前请求完成。');return;}
        pasteGeneration++;selectedSkill=null;await dropAttachment();await api('select-model',selected,p.id);await refresh(true);input.focus();
        if(data.messages.length)notify('已切换模型，之前的内容保留在本机，不会发送给新模型。');
      },'chat-model-choice');
      use.setAttribute('aria-pressed',String(p.id===data.conversation?.profileId));
      const label=h('span','chat-choice-label');label.append(h('strong','',p.label),h('small','meta',sourceTitle(p.kind)+' · '+(p.model||'默认模型')+(p.effort?' · 推理 '+effortName(p.effort):'')));
      use.append(label,h('span','chat-choice-marker',p.id===data.conversation?.profileId?'✓':''));
      list.append(use);
    }
    if(!data.profiles.length)list.append(h('p','meta','尚无可选模型'));
    options.replaceChildren(h('p','chat-model-pop-heading','模型连接'),list,control('配置自定义模型',()=>{models.open=false;showConnections();},'chat-model-config'));
  }
  function modal(headingText,subtitle,origin=modelToggle){
    if(!dialog.open)dialogOrigin=origin;
    const header=h('div','chat-dialog-head'),text=h('div'),name=h('h2','',headingText);
    name.id='cap-chat-dialog-title';
    text.append(name,h('p','meta',subtitle));
    const dismiss=control('×',()=>dialog.close(),'chat-dialog-close');dismiss.setAttribute('aria-label','关闭弹窗');
    header.append(text,dismiss);
    const body=h('div','chat-dialog-body'),footer=h('div','chat-dialog-foot');
    dialog.replaceChildren(header,body,footer);
    if(!dialog.open)dialog.showModal();
    return {body,footer,dismiss};
  }
  async function pickReference({kind,marker=null}={}){
    if(!data||!activeProfile()||data.active||submitting||dialog.open)return;
    const id=selected;
    const before=input.value;
    const {body,footer,dismiss}=modal(kind==='draft'?'引用插件草稿':kind==='plugin'?'引用已安装插件':'引用插件或草稿','只发送预览中的摘要，不发送源码、业务数据或凭据。',marker===null?addContext:input);
    const target=h('select'),placeholder=makeOption('','选择要引用的对象…');
    target.append(placeholder);target.disabled=true;
    const tip=h('p','meta','正在读取本机列表…');tip.setAttribute('role','status');
    const preview=h('pre','chat-reference-preview');preview.hidden=true;preview.tabIndex=0;
    preview.setAttribute('aria-label','将发送给模型的元数据');
    const search=h('input');search.type='search';search.placeholder='搜索名称或版本';search.maxLength=100;search.disabled=true;
    body.append(field('搜索引用',search),field('草稿或插件',target),tip,preview);
    let prepared=null,generation=0,using=false;
    const alive=()=>frame.isConnected&&dialog.open&&body.isConnected&&selected===id;
    const cancel=control('取消',()=>dialog.close());
    const use=control('添加引用',async()=>{
      if(!prepared||using||!alive())return;
      using=true;use.disabled=true;target.disabled=true;search.disabled=true;cancel.disabled=dismiss.disabled=true;
      try{
        const a=await api('reference-use',id,prepared.token);
        if(!alive()){await api('detach',id,a.token);return;}
        attachment={...a,id};
        if(marker!==null&&input.value===before){
          input.value=before.slice(0,marker)+before.slice(marker+1);input.setSelectionRange(marker,marker);
        }
        dialog.close();paintControls();input.focus();
      }finally{using=false;if(alive()){use.disabled=false;target.disabled=false;search.disabled=false;cancel.disabled=dismiss.disabled=false;}}
    },'primary');use.disabled=true;
    footer.append(cancel,use);
    const preventWhileAdding=event=>{if(using)event.preventDefault();};
    dialog.addEventListener('cancel',preventWhileAdding);
    dialog.addEventListener('close',()=>{
      dialog.removeEventListener('cancel',preventWhileAdding);
      if(prepared&&(!body.isConnected||!dialog.open))void api('reference-cancel',id,prepared.token).catch(()=>{});
    },{once:true});
    let entries;
    try{entries=await api('reference-list');}
    catch(e){if(alive())set(tip,fmtError(e));return;}
    if(!alive())return;
    const indexes=new Map(entries.map((entry,i)=>[entry,i]));
    function paintChoices(){
      const hits=findReferences(entries,search.value,kind);
      if(prepared)void api('reference-cancel',id,prepared.token).catch(()=>{});
      ++generation;prepared=null;use.disabled=true;preview.hidden=true;
      target.replaceChildren(placeholder);
      for(const [type,name] of [['draft','插件草稿'],['plugin','已安装插件']]){
        const group=h('optgroup');group.label=name;
        hits.forEach(entry=>{if(entry.kind===type)group.append(makeOption(String(indexes.get(entry)),entry.name+' · v'+entry.version));});
        if(group.children.length)target.append(group);
      }
      target.value='';target.disabled=!hits.length;
      set(tip,hits.length?'选择后先预览。添加会替换当前文件或引用。':search.value.trim()?'没有匹配的引用。':'没有可引用的'+(kind==='draft'?'草稿':kind==='plugin'?'已安装插件':'草稿或插件')+'。');
    }
    paintChoices();search.disabled=false;search.focus();
    search.oninput=paintChoices;
    search.onkeydown=event=>{if((event.key==='ArrowDown'||event.key==='Enter')&&!event.isComposing&&event.keyCode!==229&&!target.disabled){event.preventDefault();target.focus();}};
    target.onchange=async()=>{
      const entry=target.value===''?null:entries[Number(target.value)],g=++generation;
      if(prepared)void api('reference-cancel',id,prepared.token).catch(()=>{});
      prepared=null;use.disabled=true;preview.hidden=true;
      if(!entry){set(tip,'请选择要引用的对象。');return;}
      set(tip,'正在准备预览…');
      try{
        const result=await api('reference-prepare',id,{kind:entry.kind,id:entry.id,version:entry.version});
        if(!alive()||g!==generation){void api('reference-cancel',id,result.token).catch(()=>{});return;}
        prepared=result;set(preview,result.text);preview.hidden=false;use.disabled=false;
        set(tip,'下方是本轮将附带的信息。仍需按发送才会发给当前模型。');
      }catch(e){if(alive()&&g===generation)set(tip,fmtError(e));}
    };
  }
  const {showConnections,edit}=createModelConnections({
    api,modal,dialog,control,notify,getData:()=>data,isBusy:()=>data.active||submitting,refresh,
    onTesting:value=>{testing=value;},onSaved:async id=>{
      pasteGeneration++;await dropAttachment();if(selected)await api('select-model',selected,id);
    },onRemoved:async id=>{if(data.conversation?.profileId===id)await dropAttachment();}
  });
  async function refresh(rebuild=false){
    const token=++ticket;
    clearTimeout(poll);
    const available=selected?null:await api('state',null);
    if(token!==ticket||!frame.isConnected)return;
    if(!selected){
      selected=available.conversations[0]?.id??await api('create');
      remembered=selected;rebuild=true;
    }
    const current=await api('state',selected);
    if(token!==ticket||!frame.isConnected)return;
    data=current;remembered=selected;if(rebuild)list();
    updateNavigation?.({entries:data.conversations,selected,active:data.active,stopping:data.stopping,searchRevision:data.searchRevision,open:show,newChat});
    paintControls();paintMessages();
    if(canShowTasks)void refreshTaskCards().catch(e=>{if(frame.isConnected&&current.conversation?.id===selected)notify(fmtError(e));});
    if(data.active&&!testing)poll=setTimeout(()=>{
      if(frame.isConnected)void refresh().catch(e=>notify(fmtError(e)));
    },250);
  }
  const initial=await api('state',null);
  if(!frame.isConnected)return;
  if(!initial.conversations.some(c=>c.id===selected)){
    if(initialConversationId)notify('该对话已不存在。');
    selected=null;
  }
  if(newProjectId){selected=await api('create','新对话',newProjectId);remembered=selected;}
  else if(beginNew&&!initialConversationId&&initial.conversations.length){
    const latest=await api('state',initial.conversations[0].id);
    if(!frame.isConnected)return;
    selected=latest.conversation.title==='新对话'&&!latest.messages.length?latest.conversation.id:await api('create');
    remembered=selected;
  }
  await refresh(true);
  if(frame.isConnected){
    if(typeof initialPrompt==='string'&&initialConversationId&&selected===initialConversationId){
      input.value=initialPrompt;input.setSelectionRange(input.value.length,input.value.length);
      input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();
    }else if(initialMessageId&&selected===initialConversationId)focusResult(initialMessageId);
    else if(beginNew)input.focus();
  }
}
