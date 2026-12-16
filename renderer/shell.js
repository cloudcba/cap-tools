import {pluginCliLabel,pluginCliSupport} from './plugin-cli-support.js';
import {mountPluginDocs} from './plugin-docs.js';
import {connectorDirectory,renderConnectorDirectory} from './connector-directory.js';
import {paintGuide} from './guide.js';
import {icon} from './icons.js';
import {renderHelpPage} from './help-pages.js';
import {createNavRail} from './nav-rail.js';
import {createConversationNavigation} from './conversation-navigation.js';

const $=(s)=>document.querySelector(s);
const state={tab:'home',version:null,items:[],active:null,draftId:null,draftBase:null,workshopResume:null,display:{focus:false,fullscreen:false},preview:false,request:0,activityCleanup:null,opened:[],opening:null,pluginScope:'all'};
const captions={home:'工作台',history:'运行记录',manage:'插件管理',automation:'开放 CLI',workshop:'插件工坊',chat:'新对话',schedules:'任务',appearance:'外观',environment:'运行环境',guide:'开发指南',models:'模型连接',channels:'对话通道',memory:'记忆管理',shortcuts:'快捷键',troubleshoot:'故障排查',about:'关于 Cap Tools',utilities:'设置与帮助'};
const phases={queued:'排队',starting:'正在准备',running:'运行中',stopping:'停止中',succeeded:'成功',failed:'失败',cancelled:'已停止',timed_out:'超时',interrupted:'已中断'};
const node=(tag,className,text)=>{const e=document.createElement(tag);if(className)e.className=className;if(text!==undefined)e.textContent=text;return e;};
const btn=(text,action,cls)=>{const b=node('button',cls,text);b.type='button';b.onclick=()=>safe(action);return b;};
let noticeTimer;
function say(text){let m=$('#notice');m.hidden=false;m.textContent=text;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>m.hidden=true,5300);}
async function safe(fn){try{return await fn();}catch(e){say(String(e.message).replace(/^Error invoking remote method '[^']+': Error: /,''));}}
const categories={tool:'工具型',dashboard:'看板型',design:'设计型'};
const categoryOf=p=>p.manifest.category??'tool';
const toolType=p=>({'local.excel-cleaner':'spreadsheet','local.file-rename':'rename','local.json-formatter':'code'})[p.id]??'tool';
const label=(text)=>node('span','nav-text',text);
const railShort={chat:'对话',home:'工作台',manage:'插件',schedules:'任务',workshop:'工坊',automation:'CLI',history:'记录'};
const shortLabel=text=>{const n=node('span','rail-short',text);n.setAttribute('aria-hidden','true');return n;};
const glyph=(p,cls='')=>{
  const g=node('span','tool-icon '+toolType(p)+' '+cls);
  const fallback=()=>g.replaceChildren(icon(toolType(p)));
  const packageUrl=/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(p.iconData??'')?p.iconData:null;
  function draw(src,next){
    const img=node('img','custom-icon');img.alt='';img.onerror=next;img.src=src;g.replaceChildren(img);
  }
  const drawPackage=()=>packageUrl?draw(packageUrl,fallback):fallback();
  if(!p.iconCustomized&&p.iconBundled&&/^local\.[a-z0-9-]+$/.test(p.id))draw('./assets/plugin-logos/'+p.id+'.png',drawPackage);
  else drawPackage();
  return g;
};
const dateFormat=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
const formatTime=iso=>{const ms=Date.parse(iso);return Number.isFinite(ms)?dateFormat.format(ms):'';};
const commandName=(p,r)=>p?.manifest.commands?.find(c=>c.id===r.command)?.title??r.command;
const badge=r=>node('span','run-badge state-'+(phases[r.status]?r.status:'unknown'),phases[r.status]??r.status);
function heading(_k,title,desc){const div=node('div','section-title');div.append(node('h1','',title));if(desc)div.append(node('p','sub',desc));return div;}
function header(title){
  $('#location').textContent=title??'工作台';
  $('#return-workshop').hidden=!state.preview;
  renderDisplay(state.display);
  const nav=[...document.querySelectorAll('aside button[data-tab], aside button[data-plugin]')];
  nav.forEach(b=>b.removeAttribute('aria-current'));
  nav.find(b=>b.dataset.tab===state.tab||b.dataset.plugin===(state.active??state.opening?.id))?.setAttribute('aria-current','page');
}
let openedTicket=0,openedStamp='';
function paintOpened(){
  const plugins=new Map(state.items.map(p=>[p.id,p]));
  const entries=state.opened.map(tab=>plugins.get(tab.id)).filter(Boolean);
  const stamp=JSON.stringify(entries.map(p=>[p.id,p.active,p.manifest.name,p.iconData,p.iconBundled,p.iconCustomized]));
  if(stamp!==openedStamp){
    openedStamp=stamp;
    const box=$('#opened-plugins');
    box.replaceChildren(...entries.map(p=>{
      const row=node('div','opened-plugin-row');
      const b=btn('',()=>open(p),'opened-plugin');
      b.append(glyph(p,'nav-tool-icon'),label(p.manifest.name),shortLabel(p.manifest.name));b.dataset.plugin=p.id;
      b.title=p.manifest.name;b.setAttribute('aria-label',p.manifest.name);
      const close=btn('',()=>closePluginTab(p.id),'opened-plugin-close');close.append(icon('close'));
      close.title='关闭 '+p.manifest.name;close.setAttribute('aria-label',close.title);
      row.append(b,close);return row;
    }));
    $('#opened-plugins-nav').hidden=!entries.length;
  }
  header(state.tab==='manage'&&$('#panel > .plugin-docs-reader')?'插件管理 / 使用文档':
    state.opening?.manifest.name??(state.active?plugins.get(state.active)?.manifest.name:(captions[state.tab]??$('#location').textContent)));
}
async function refreshOpened(){
  const t=++openedTicket,data=await (host['plugin-tabs']?.()??[]);
  if(t===openedTicket){state.opened=data;paintOpened();}
}
async function closePluginTab(id){
  if(state.opening?.id===id)await go('home');
  const old=state.opened.findIndex(t=>t.id===id),request=state.request;
  if(!await host['plugin-tab-close'](id))return;
  await refreshOpened();
  if(request!==state.request||state.active!==id)return;
  const candidate=state.opened[Math.min(old,state.opened.length-1)];
  const plugin=state.items.find(p=>p.id===candidate?.id);
  if(plugin)await open(plugin);
  else await go('home');
}
host.onPluginTabsChanged?.(()=>void safe(refreshOpened));
async function refresh(request=state.request){
  const items=await host.list();if(request!==state.request)return;
  state.items=items;await refreshOpened();
}
async function paintSidebarChats(request){
  if(state.tab==='chat'||typeof host['chat-list']!=='function')return;
  const entries=await host['chat-list']();
  if(state.request===request&&state.tab!=='chat')conversationNav.update({entries});
}
function stopRefresh(){state.activityCleanup?.();state.activityCleanup=null;}
function renderDisplay(v){
  state.display=v;
  const visible=Boolean(state.active||state.preview);
  const a=$('#plugin-focus'),b=$('#plugin-fullscreen');
  a.hidden=b.hidden=!visible;
  a.textContent=v.focus?'退出专注':'专注';b.textContent=v.fullscreen?'退出全屏':'全屏';
  a.setAttribute('aria-pressed',String(v.focus));b.setAttribute('aria-pressed',String(v.fullscreen));
  document.body.classList.toggle('plugin-focus',visible&&v.focus);
  document.body.classList.toggle('is-fullscreen',v.fullscreen);
}
host.onPluginDisplay?.(renderDisplay);
$('#plugin-focus').onclick=()=>safe(async()=>renderDisplay(await host['plugin-display']('focus')));
$('#plugin-fullscreen').onclick=()=>safe(async()=>renderDisplay(await host['plugin-display']('fullscreen')));
async function go(tab,options={}){
  stopRefresh();closeUtilityMenu();conversationNav.leave();
  const n=++state.request,panel=$('#panel'),main=$('#main');
  state.tab=tab;state.active=null;state.preview=false;state.opening=null;
  if(options.dismissContext&&narrowContext())contextChoices.set(tab,false);
  paintContext();header(captions[tab]);main.scrollTop=0;
  const pending=node('div','page-progress','正在加载'+(captions[tab]??'页面')+'…');
  pending.setAttribute('role','status');panel.setAttribute('aria-busy','true');panel.replaceChildren(pending);
  try{
    await host.close();await refresh(n);
    if(state.request!==n)return;
    if(tab!=='chat')void paintSidebarChats(n).catch(()=>{});
    await render(tab,options);
    if(options.focusPage&&state.request===n){
      const title=panel.querySelector('h1');if(title){title.tabIndex=-1;title.focus({preventScroll:true});}
    }
  }catch(e){
    if(state.request!==n)return;
    const failure=node('section','page-failure'),error=node('p','sub',String(e?.message??e).replace(/^Error invoking remote method '[^']+': Error: /,''));
    failure.append(node('h1','',(captions[tab]??'页面')+'未能加载'),error,btn('重试',()=>go(tab,options),'primary'));
    panel.replaceChildren(failure);failure.querySelector('button').focus({preventScroll:true});
  }finally{if(state.request===n)panel.removeAttribute('aria-busy');}
}
async function open(p){
  if(state.opening?.id===p.id||(state.tab==='plugin'&&state.active===p.id))return;
  const n=++state.request,panel=$('#panel');
  stopRefresh();closeUtilityMenu();conversationNav.leave();
  state.active=null;state.preview=false;state.tab='plugin';state.opening=p;
  paintContext();header(p.manifest.name);$('#main').scrollTop=0;
  const pending=node('section','plugin-opening'), copy=node('div','plugin-opening-copy');
  copy.append(node('h1','',p.manifest.name),node('p','sub','正在打开插件…'));
  const status=node('div','plugin-opening-status');status.setAttribute('role','status');
  status.append(glyph(p),copy);
  const skeleton=node('div','plugin-opening-skeleton');
  skeleton.setAttribute('aria-hidden','true');skeleton.append(node('span'),node('span'),node('span'));
  pending.append(status,skeleton);panel.removeAttribute('aria-busy');panel.replaceChildren(pending);
  try{
    const result=await host.open(p.id);
    if(state.request!==n)return;
    if(!result)throw Error('插件打开已中断，请重试。');
    state.opening=null;state.active=p.id;
    header(p.manifest.name);panel.replaceChildren();void safe(refreshOpened);
    void paintSidebarChats(n).catch(()=>{});
  }catch(e){
    if(state.request!==n)return;
    state.opening=null;
    const failure=node('section','page-failure plugin-open-failure');
    failure.append(node('h1','',p.manifest.name+'未能打开'),
      node('p','sub',String(e?.message??e).replace(/^Error invoking remote method '[^']+': Error: /,'')),
      btn('重试',()=>open(p),'primary'),btn('返回工作台',()=>go('home')));
    panel.replaceChildren(failure);
    failure.querySelector('button').focus({preventScroll:true});
  }
}
async function imported(kind,expectedId){
  const p=await host.import(kind,expectedId);
  if(p){if(state.pluginScope!=='all')state.pluginScope='all';await go('manage',{plugin:p.id});say(p.stagedVersion?'已登记 '+p.manifest.name+' '+p.stagedVersion+'，当前版本不变；可在「维护与版本」切换。':'已导入 '+p.manifest.name+' '+p.active);}
}
document.querySelectorAll('[data-tab]').forEach(b=>{
  const name=b.textContent;b.replaceChildren(icon(b.dataset.tab==='chat'?'compose':b.dataset.tab),label(name));b.title=name;b.setAttribute('aria-label',name);
  if(b.closest('#workspace-rail')&&!b.closest('#rail-utility-menu'))b.append(shortLabel(railShort[b.dataset.tab]??name));
  b.onclick=()=>safe(()=>b.dataset.tab==='chat'&&state.tab==='chat'?showContext(true):go(b.dataset.tab,{focusPage:Boolean(b.closest('#rail-utility-menu'))}));
});
$('.emblem').append(icon('brand'));
const rail=$('#rail-toggle');rail.append(icon('rail'));
const navRail=createNavRail({root:document.body,handle:$('#rail-resize'),toggle:rail,
  api:{toggle:collapsed=>host.rail(collapsed),width:(...args)=>host['rail-width'](...args)},
  onError:e=>void safe(()=>{throw e;}),onCollapse:()=>closeUtilityMenu()});
const contextToggle=$('#context-toggle'),contextRail=$('#context-rail'),contextBackdrop=$('#context-backdrop'),contextChoices=new Map();
const narrowContext=()=>window.innerWidth<=900;
contextToggle.append(icon('sidebar-list'));
function contextMode(){return ['chat','schedules'].includes(state.tab)?state.tab:null;}
function paintContext(){
  const mode=contextMode();
  const visible=Boolean(mode&&(contextChoices.get(mode)??(window.innerWidth>=1100)));
  document.body.classList.toggle('context-visible',visible);
  contextRail.hidden=!visible;
  const overlay=visible&&narrowContext();contextBackdrop.hidden=!overlay;$('#main').inert=overlay;$('#chat-index').hidden=mode!=='chat';$('#schedule-index').hidden=mode!=='schedules';
  contextToggle.hidden=!mode;
  contextToggle.setAttribute('aria-expanded',String(visible));
  contextToggle.setAttribute('aria-label',(visible?'折叠':'展开')+(mode==='chat'?'会话':'任务')+'列表');
  contextToggle.title=contextToggle.getAttribute('aria-label');
}
function showContext(visible){
  const mode=contextMode();if(!mode)return;
  contextChoices.set(mode,visible);paintContext();
}
function dismissContext(){
  showContext(false);contextToggle.focus({preventScroll:true});
}
function openContextFromControl(){
  showContext(true);
  if(narrowContext()){
    const page=state.tab==='chat'?'#chat-index':'#schedule-index';
    contextRail.querySelector(page+' button:not([hidden]):not(:disabled)')?.focus({preventScroll:true});
  }
}
contextToggle.onclick=()=>contextRail.hidden?openContextFromControl():dismissContext();
contextBackdrop.onclick=dismissContext;
contextRail.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&narrowContext()&&!contextRail.hidden&&!document.querySelector('dialog[open]')){
    event.preventDefault();event.stopPropagation();dismissContext();
  }
});
window.addEventListener('resize',paintContext);
const conversationNav=createConversationNavigation({
  safe,
  host:typeof host['chat-project-list']==='function'?(op,...args)=>globalThis.host[op](...args):null,
  search:query=>host['chat-search'](query),
  open:(id,messageId)=>go('chat',{conversationId:id,messageId,dismissContext:true}),
  start:projectId=>go('chat',{beginNew:true,newProjectId:projectId,dismissContext:true}),
  expand:async()=>{showContext(true);return !contextRail.hidden;}
});
const newChatButton=$('#rail-new-chat');newChatButton.prepend(icon('compose'));
newChatButton.onclick=()=>safe(()=>conversationNav.start());
const utility=$('.rail-utility'),utilityButton=$('#rail-utility-toggle'),utilityMenu=$('#rail-utility-menu');
utilityButton.append(icon('environment'),label('设置与帮助'),shortLabel('设置'));
utilityButton.setAttribute('aria-label','设置与帮助');utilityButton.title='设置与帮助';
function closeUtilityMenu(restore=false){
  if(utilityMenu.hidden)return;
  utilityMenu.hidden=true;utilityButton.setAttribute('aria-expanded','false');
  if(restore)utilityButton.focus();
}
utilityButton.onclick=()=>safe(async()=>{
  if(!utilityMenu.hidden){closeUtilityMenu(true);return;}
  if(state.active||state.preview)await go('utilities');
  utilityMenu.hidden=false;utilityButton.setAttribute('aria-expanded','true');
  (utilityMenu.querySelector('[aria-current]')??utilityMenu.querySelector('button')).focus();
});
utility.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!utilityMenu.hidden){e.preventDefault();e.stopPropagation();closeUtilityMenu(true);}
});
utility.addEventListener('focusout',e=>{
  if(e.relatedTarget&&!utility.contains(e.relatedTarget))closeUtilityMenu();
});
document.addEventListener('pointerdown',e=>{
  if(!utility.contains(e.target))closeUtilityMenu();
});
$('#return-workshop').onclick=()=>safe(()=>go('workshop'));
host.onPageFailure(message=>{safe(()=>go(state.preview?'workshop':'home'));say(message);});
async function previewDraft(id,digest,name,resume){
  const n=++state.request;
  state.opening=null;
  if(!await host['draft-preview'](id,digest)||state.request!==n)return;
  state.preview=true;state.draftId=id;state.workshopResume={id,...resume};header(name+' · 草稿预览');
}
function toolRow(p,when){
  const row=btn('',()=>open(p),'tool-row');
  row.setAttribute('aria-label','打开 '+p.manifest.name);
  const text=node('span','tool-copy');
  text.append(node('strong','',p.manifest.name),node('span','muted',p.manifest.description||'本机插件'));
  row.append(glyph(p),text);
  if(when){const t=node('time','tool-time',formatTime(when));t.dateTime=when;row.append(t);}
  row.append(icon('chevron','tool-chevron'));return row;
}
function home(panel){
  const lead=node('section','workbench-lead');
  const leadHeading=node('div','workbench-heading');
  leadHeading.append(node('h1','','工作台'),node('p','','打开本机工具，继续上次的工作。'));
  const resume=node('div','lead-action');lead.append(leadHeading,resume);
  const tools=node('section','surface tools-surface'),runs=node('section','surface activity-surface');
  const h=node('div','surface-title'), search=node('label','search-box');
  const field=node('input','');field.placeholder='搜索工具';field.type='search';field.setAttribute('aria-label','搜索工具');
  search.append(icon('search'),field);h.append(node('h2','','我的工具'),search);tools.append(h);
  const quick=node('section','workbench-quick'),toolList=node('div','tool-list');tools.append(quick,toolList);
  const runHeader=node('div','surface-title');runHeader.append(node('h2','','运行动态'),btn('查看记录',()=>go('history'),'text-action'));runs.append(runHeader);
  const runList=node('div','activity-list'), count=node('p','activity-count');runs.append(count,runList);
  const split=node('div','workbench-grid');split.append(tools,runs);panel.append(lead,split);
  let data={used:[],active:[],recent:[],resume:null}, previous='', inFlight=false, pending=false, initialized=false, toolStamp='', runsPending=false;
  const enabled=()=>state.items.filter(p=>p.enabled);
  function filter(){
    const q=field.value.trim().toLowerCase(), all=enabled(),byId=new Map(all.map(p=>[p.id,p]));
    const times=new Map(data.used.map(r=>[r.plugin_id,r.started]));
    const recent=q?[]:data.used.map(r=>byId.get(r.plugin_id)).filter(p=>p&&p.id!==data.resume).slice(0,4);
    const quickCards=recent.map(p=>{
      const card=btn('',()=>open(p),'workbench-quick-card');
      const title=node('strong','',p.manifest.name);title.title=p.manifest.name;
      card.append(glyph(p),title,node('span','',categories[categoryOf(p)]||'本机插件'));
      card.setAttribute('aria-label','打开 '+p.manifest.name);return card;
    });
    const quickGrid=node('div','workbench-quick-grid');quickGrid.append(...quickCards);
    quick.replaceChildren(node('h3','tool-label','最近使用'),quickGrid);quick.hidden=!quickCards.length;
    const picked=new Set(), fragments=[];
    for(const type of ['dashboard','tool','design',null]){
      const rows=all.filter(p=>{
        if(picked.has(p.id)||(type===null?Boolean(categories[categoryOf(p)]):categoryOf(p)!==type))return false;
        if(![p.manifest.name,p.id,p.manifest.description??'',categories[categoryOf(p)]??''].some(t=>t.toLowerCase().includes(q)))return false;
        picked.add(p.id);return true;
      });
      if(rows.length){
        const group=node('div','tool-group');
        group.append(node('h4','tool-label',type===null?'其他':categories[type]),...rows.map(p=>toolRow(p,times.get(p.id))));fragments.push(group);
      }
    }
    if(fragments.length)toolList.replaceChildren(node('h3','workbench-list-title',q?'搜索结果':'全部工具'),...fragments);
    else{
      const empty=node('div','workbench-empty');empty.append(node('p','quiet-empty',q?'没有匹配的工具。':'还没有启用的工具。'));
      empty.append(q?btn('清除搜索',()=>{field.value='';filter();field.focus();},'text-action'):btn('打开插件管理',()=>go('manage'),'text-action'));
      toolList.replaceChildren(empty);
    }
  }
  function paintTools(){
    const last=enabled().find(p=>p.id===data.resume);
    resume.replaceChildren();
    if(last){
      const link=btn('',()=>open(last),'workbench-resume'), copy=node('span','workbench-resume-copy');
      copy.append(node('span','workbench-kicker','继续工作'),node('strong','',last.manifest.name));
      link.setAttribute('aria-label','继续使用 '+last.manifest.name);
      const when=data.used.find(r=>r.plugin_id===last.id)?.started;
      if(when&&formatTime(when)){
        const t=node('time','workbench-resume-time',formatTime(when));t.dateTime=when;t.title='最近活动';copy.append(t);
      }
      link.append(glyph(last),copy,icon('arrow','workbench-resume-arrow'));resume.append(link);
    }else resume.append(btn('浏览插件',()=>go('manage'),'text-action workbench-browse'));
    filter();
  }
  function paintRuns(){
    count.textContent=data.active.length?(data.active.length+' 项正在排队或执行'):'当前没有运行中的任务';
    // Keep the focused history button and its run ID stable while the live list changes.
    if(runList.contains(document.activeElement)){runsPending=true;return;}
    runsPending=false;
    const make=(r,repeated=1)=>{
      const p=state.items.find(x=>x.id===r.plugin_id),row=btn('',()=>go('history',{runId:r.id}),'activity-row activity-link'),text=node('span','activity-copy');
      const name=p?.manifest.name??r.plugin_id, status=phases[r.status]??r.status;
      row.dataset.activityRunId=r.id;
      row.setAttribute('aria-label','查看运行记录：'+name+'，'+status+(repeated>1?'，近期 '+repeated+' 次':''));
      text.append(node('strong','',name),node('span','muted',commandName(p,r)+' · '+formatTime(r.started)));
      const stateLabel=badge(r);
      if(repeated>1)stateLabel.textContent=status+' ×'+repeated;
      row.append(text,stateLabel,icon('chevron','activity-open-icon'));return row;
    };
    const activeIds=new Set(data.active.map(run=>run.id)), historical=new Map();
    for(const run of data.recent){
      if(activeIds.has(run.id))continue;
      const key=JSON.stringify([run.plugin_id,run.command,run.status]), entry=historical.get(key);
      if(entry)entry.count++;else historical.set(key,{run,count:1});
    }
    const noteworthy=new Set(['failed','timed_out','interrupted']);
    const recent=[...historical.values()].sort((a,b)=>Number(noteworthy.has(b.run.status))-Number(noteworthy.has(a.run.status))).slice(0,3);
    const rows=[...data.active.map(r=>make(r)),...recent.map(({run,count})=>make(run,count))];
    runList.replaceChildren(...(rows.length?rows:[node('p','quiet-empty','工具的执行结果会显示在这里。')]));
  }
  async function pull(){
    if(state.tab!=='home'||!panel.contains(lead))return;
    pending=true;
    if(inFlight||document.hidden)return;
    pending=false;inFlight=true;
    try{
      const snapshot=await host.activity(), stamp=JSON.stringify(snapshot);
      if(state.tab!=='home'||!panel.contains(lead))return;
      data=snapshot;
      const nextTools=JSON.stringify([snapshot.resume,snapshot.used]);
      if(!initialized||stamp!==previous){previous=stamp;paintRuns();}
      const focus=document.activeElement;
      if((!initialized||toolStamp!==nextTools)&&!(initialized&&(tools.contains(focus)||resume.contains(focus))&&focus.matches('button'))){
        toolStamp=nextTools;paintTools();
      }
      initialized=true;
    }finally{
      inFlight=false;
      if(pending&&!document.hidden&&state.tab==='home')queueMicrotask(()=>safe(pull));
    }
  }
  runList.addEventListener('focusout',()=>queueMicrotask(()=>{
    if(runsPending&&state.tab==='home'&&lead.isConnected&&!runList.contains(document.activeElement))paintRuns();
  }));
  field.oninput=filter;paintTools();paintRuns();
  const update=()=>void safe(pull);
  const visible=()=>{if(!document.hidden&&pending)update();};
  const unsubscribe=host.onActivityChanged(update);
  document.addEventListener('visibilitychange',visible);
  state.activityCleanup=()=>{unsubscribe();document.removeEventListener('visibilitychange',visible);};
  update();
}
async function manage(panel,{connector,plugin:initialPlugin,section:initialSection}={}){
  const request=state.request;
  const topbar=node('div','manage-top'), tools=node('div','library-tools');
  const menu=node('details','import-menu'), toggle=node('summary','');toggle.append(icon('plus'),node('span','','导入插件'));
  const choices=node('div','import-options');
  const choose=kind=>{menu.open=false;return imported(kind);};
  choices.append(btn('从 ZIP 导入',()=>choose('zip')),btn('从目录导入',()=>choose('directory')));
  menu.append(toggle,choices);
  const search=node('label','search-box'),field=node('input','');
  field.type='search';field.placeholder='搜索已安装插件';field.setAttribute('aria-label','搜索已安装插件');
  search.append(icon('search'),field);tools.append(search,menu);
  topbar.append(heading('PLUGIN LIBRARY','插件管理','安装、更新和管理本机工具。'),tools);
  panel.append(topbar);
  const libraryHead=node('div','library-head');libraryHead.append(node('h2','','已安装'),node('span','muted',state.items.length+' 个插件'));
  const grid=node('div','library-grid'),empty=node('div','workbench-empty'),emptyText=node('p','quiet-empty');
  const reset=btn('清除筛选',()=>{field.value='';type.value='';state.pluginScope='all';searchPlugins();field.focus();},'text-action');
  const install=btn('导入插件',()=>{menu.open=true;toggle.focus();},'text-action');
  empty.append(emptyText,reset,install);
  const filters=node('div','plugin-library-filters');filters.setAttribute('role','group');filters.setAttribute('aria-label','插件筛选');
  const switchScope=scope=>{state.pluginScope=scope;return go('manage');};
  const sectionTabs=node('nav','capability-tabs');
  sectionTabs.setAttribute('aria-label','能力分类');
  const connectorMode=state.pluginScope==='connectors',skillMode=state.pluginScope==='skills';
  for(const [name,symbol,scope,selected] of [
    ['Web 插件','tool','all',!connectorMode&&!skillMode],
    ['技能','guide','skills',skillMode],
    ['连接器','environment','connectors',connectorMode]
  ]){
    const part=btn('',()=>switchScope(scope));
    part.replaceChildren(icon(symbol),node('span','',name));
    if(selected)part.setAttribute('aria-current','page');sectionTabs.append(part);
  }
  panel.append(sectionTabs);
  const all=btn('全部插件',()=>{state.pluginScope='all';searchPlugins();});
  const favorites=btn('我的收藏',()=>{state.pluginScope='favorites';searchPlugins();});
  const type=node('select','field');type.setAttribute('aria-label','插件类型');
  for(const [value,name] of [['','全部类型'],...Object.entries(categories)]){
    const opt=node('option','',name);opt.value=value;type.append(opt);
  }
  type.onchange=()=>searchPlugins();
  filters.append(all,favorites,type);
  if(skillMode){
    tools.hidden=true;
    const slot=node('div','skills-layer');panel.append(slot);
    const {renderSkillsLibrary}=await import('./skills-library.js');
    if(slot.isConnected)return renderSkillsLibrary(slot,{safe,notify:say});
    return;
  }
  if(connectorMode){
    tools.hidden=true;
    const back=()=>go('manage');
    const extension=connectorDirectory.find(item=>item.id===connector);
    if(extension){
      topbar.hidden=sectionTabs.hidden=true;
      const target=node('div','connector-details');panel.append(target);
      const render=await extension.open();
      if(target.isConnected&&state.request===request)return render(target,{notify:say,back,openOther:extension.id==='feishu'?()=>go('channels',{notification:true}):undefined});
      return;
    }
    return renderConnectorDirectory(panel,{open:id=>safe(()=>go('manage',{connector:id}))});
  }
  const catalog=node('div','plugin-library-context');
  catalog.append(topbar,sectionTabs);panel.append(catalog);
  const visualKey='cap-tools:plugin-library-layout';
  let mode='list';
  try{if(localStorage.getItem(visualKey)==='cards')mode='cards';}catch{}
  const modes=node('div','plugin-library-modes');modes.setAttribute('role','group');modes.setAttribute('aria-label','插件布局');
  const listView=btn('列表',()=>setMode('list')),cardView=btn('卡片',()=>setMode('cards'));modes.append(listView,cardView);
  filters.append(modes);
  const layout=node('div','plugin-catalog-layout'), inventory=node('div','plugin-catalog-inventory');
  const detail=node('section','plugin-catalog-detail');detail.id='plugin-catalog-detail';detail.setAttribute('aria-labelledby','plugin-detail-title');detail.hidden=true;
  const columns=node('div','plugin-list-columns');columns.setAttribute('aria-hidden','true');
  columns.append(node('span','','插件'),node('span','','版本'),node('span','','状态'),node('span','','CLI 能力'));
  inventory.append(columns,grid,empty);layout.append(inventory,detail);
  catalog.append(libraryHead,filters,layout);
  let selected=null,activeSection='overview',generation=0;
  const entries=new Map();
  panel.addEventListener('click',event=>{for(const more of grid.querySelectorAll('.plugin-card-more[open]'))if(!more.contains(event.target))more.open=false;});
  const current=()=>state.request===request&&libraryHead.isConnected;
  function setMode(next){
    mode=next;grid.dataset.layout=mode;columns.hidden=mode!=='list'||empty.hidden===false;
    listView.setAttribute('aria-pressed',String(mode==='list'));cardView.setAttribute('aria-pressed',String(mode==='cards'));
    try{localStorage.setItem(visualKey,mode);}catch{}
  }
  function clearDetail({restore=false}={}){
    const old=selected;selected=null;generation++;
    detail.replaceChildren();detail.hidden=true;layout.classList.remove('has-detail');
    entries.get(old)?.button.setAttribute('aria-expanded','false');
    const opener=entries.get(old);
    if(restore&&opener&&!opener.article.hidden){
      opener.button.focus({preventScroll:true});opener.button.scrollIntoView?.({block:'nearest'});
    }
  }
  detail.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();clearDetail({restore:true});}
  });
  const reopen=(p,section=activeSection)=>go('manage',{plugin:p.id,section});
  function overview(p,body,ticket){
    const controls=node('div','plugin-detail-actions');
    if(p.enabled){
      const action=btn('打开工具',()=>open(p),'primary');action.disabled=Boolean(p.interruption);controls.append(action);
    }else controls.append(btn('启用工具',async()=>{await host.flags(p.id,'enabled',true);await reopen(p);},'primary'));
    controls.append(btn(p.favorite?'取消收藏':'收藏',async()=>{await host.flags(p.id,'favorite',!p.favorite);await reopen(p);}));
    body.append(node('p','plugin-detail-description',p.manifest.description||'本机插件'),controls);
    if(p.manifest.ui?.modelChat)body.append(node('p','meta','支持系统模型 · 每次发送确认'));
    if(p.interruption){
      body.append(node('p','error','运行已保护：上次任务的结果或进程未确认。'),
        btn('核对并解除保护…',async()=>{await host['interruption-acknowledge'](p.id,p.interruption.runId);await reopen(p);}));
    }
    const maintenance=node('details','plugin-detail-maintenance');
    maintenance.append(node('summary','','维护与版本'));
    const operations=node('div','plugin-detail-operations'), versions=node('div','plugin-detail-versions');
    maintenance.append(versions,operations);body.append(maintenance);
    operations.append(btn(p.enabled?'停用插件':'启用插件',async()=>{await host.flags(p.id,'enabled',!p.enabled);await reopen(p);}));
    if(typeof host['plugin-logo-update']==='function')operations.append(btn('更换 Logo…',async()=>{
      if(await host['plugin-logo-update'](p.id)){await reopen(p);say('插件 Logo 已更新。');}
    }));
    if(p.iconCustomized&&typeof host['plugin-logo-reset']==='function')operations.append(btn('恢复默认 Logo',async()=>{
      if(await host['plugin-logo-reset'](p.id)){await reopen(p);say('已恢复默认 Logo。');}
    }));
    if(p.manifest.runtime?.dependencyMode==='offline-wheels')operations.append(btn('准备独立 Python 环境…',async()=>{
      say('按提示确认后，正在准备独立环境。');
      if(await host['python-prepare'](p.id))say('这个版本的 Python 环境已就绪。');
    }));
    operations.append(btn('用 Codex 开发新版本',async()=>{state.draftId=await host['draft-from-release'](p.id);state.draftBase=null;await go('workshop');say('开发环境已就绪。正式版未改动。');}));
    operations.append(btn('从 ZIP 更新…',()=>imported('zip',p.id)),btn('从目录更新…',()=>imported('directory',p.id)));
    operations.append(btn('导出 ZIP…',async()=>{if(await host.export(p.id,p.active))say('已导出插件 ZIP，不含本机业务数据。');}));
    if(p.manifest.storage?.sqlite){
      operations.append(btn('备份业务数据…',async()=>{if(await host['db-backup'](p.id))say('业务数据已备份。备份未加密，请妥善保管。');}));
      operations.append(btn('从备份恢复…',async()=>{const result=await host['db-restore'](p.id);if(result)say(result.safety?'业务数据已恢复，恢复前副本留在本机。':'已从备份创建业务数据库。');}));
      operations.append(btn('查看恢复前副本',async()=>{if(!await host['db-recovery-folder'](p.id))say('暂时没有恢复前副本。');}));
    }
    operations.append(btn('卸载…',async()=>{if(await host.uninstall(p.id)){await go('manage');say('已卸载，业务数据和运行记录已保留。');}}));
    let loading=false,loaded=false;
    const loadVersions=async()=>{
      if(!maintenance.open||loading||loaded)return;
      loading=true;versions.textContent='正在读取已安装版本…';
      try{
        const vs=await host.versions(p.id);
        if(!current()||ticket!==generation)return;
        versions.replaceChildren();loaded=true;
        if(vs.length>1){
          const sel=node('select','field');sel.setAttribute('aria-label','目标插件版本');
          for(const v of vs){const opt=node('option','',v.version);opt.value=v.version;opt.selected=v.version===p.active;sel.append(opt);}
          versions.append(sel,btn('切换版本',async()=>{if(await host.activate(p.id,sel.value))await reopen(p);}));
        }else versions.append(node('p','meta','当前安装版本 v'+p.active));
      }catch{
        if(current()&&ticket===generation)versions.replaceChildren(node('p','meta','无法读取版本。'),btn('重试',loadVersions,'text-action'));
      }finally{loading=false;}
    };
    maintenance.addEventListener('toggle',()=>void loadVersions());
  }
  function inspectPlugin(p,{section='overview',focus=true}={}){
    clearDetail();selected=p.id;activeSection=['overview','docs','cli'].includes(section)?section:'overview';
    const ticket=generation;
    entries.get(p.id)?.button.setAttribute('aria-expanded','true');
    detail.hidden=false;layout.classList.add('has-detail');
    const head=node('div','plugin-detail-head'),name=node('h2','',p.manifest.name);
    name.id='plugin-detail-title';name.tabIndex=-1;
    const heading=node('div','');heading.append(name,node('p','meta',p.id+' · v'+p.active));
    const close=btn('关闭',()=>clearDetail({restore:true}),'text-action');close.setAttribute('aria-label','关闭插件详情');
    head.append(glyph(p,'library-icon'),heading,close);
    const tabs=node('nav','plugin-detail-sections');tabs.setAttribute('aria-label','插件详情分区');
    const body=node('div','plugin-detail-body');detail.append(head,tabs,body);
    for(const [key,label] of [['overview','概览'],['docs','使用文档'],['cli','CLI 与授权']]){
      const button=btn(label,()=>{inspectPlugin(p,{section:key,focus:false});detail.querySelector('[aria-current="true"]')?.focus({preventScroll:true});});
      if(key===activeSection)button.setAttribute('aria-current','true');
      tabs.append(button);
    }
    if(activeSection==='cli'){
      const commands=pluginCliSupport(p,{openAgent:(target={})=>safe(()=>go('automation',{...target,pluginId:p.id,pluginName:p.manifest.name,
        returnToPlugin:()=>go('manage',{plugin:p.id,section:'cli'})})),
        copyExample:command=>safe(async()=>{
          await host['plugin-cli-copy'](p.id,p.active,command);
          say('已复制 CLI 示例');
        }),
        setCliEnabled:enabled=>safe(async()=>{
          await host['plugin-cli-enabled'](p.id,enabled);
          await go('manage',{plugin:p.id,section:'cli'});
          say(enabled?'此插件的本机 CLI 已开启':'此插件的本机 CLI 已关闭');
        })});
      body.append(commands??node('p','meta','无法读取当前版本的 CLI 能力。'));
    }else if(activeSection==='docs'){
      const summary=node('section','plugin-docs-summary'),docsHeading=node('h3','','使用文档');
      const expand=btn('展开阅读',()=>openPluginDocs(p,expand),'plugin-docs-expand');
      summary.append(docsHeading,node('p','meta',p.manifest.description||'查看插件使用说明、配置示例和操作步骤。'),
        node('p','meta','当前安装版本 v'+p.active+' · 可在阅读页切换版本'),expand);
      body.append(summary);
    }else overview(p,body,ticket);
    if(focus){name.focus({preventScroll:true});detail.scrollIntoView?.({block:'nearest'});}
  }
  function openPluginDocs(p,opener){
    const page=node('section','plugin-docs-reader');
    page.setAttribute('aria-label',p.manifest.name+'使用文档');
    const scroller=panel.closest('main');
    const previousScroll=scroller?.scrollTop??0;
    const previousTitle=$('#location').textContent;
    catalog.hidden=true;panel.append(page);
    $('#location').textContent='插件管理 / 使用文档';
    let unmount;
    function back(){
      if(!page.isConnected)return;
      unmount?.();page.remove();catalog.hidden=false;
      $('#location').textContent=previousTitle;
      (opener?.isConnected?opener:entries.get(p.id)?.button)?.focus({preventScroll:true});
      if(scroller)scroller.scrollTop=previousScroll;
    }
    unmount=mountPluginDocs(page,{plugin:p,mark:glyph(p,'library-icon'),listVersions:host.versions,
      read:host['plugin-doc'],copy:source=>host['chat-copy-code'](source),onClose:back,
      toTop:()=>{if(scroller)scroller.scrollTop=0;}});
  }
  const count=await host['recovery-issues']();
  if(!current())return;
  if(count)catalog.insertBefore(node('p','error','有 '+count+' 项安装清理未完成。关闭占用程序后重启，或重新导入旧版中断的原包。'),libraryHead);
  for(const p of state.items){
    const article=node('article','plugin-catalog-item');
    article.dataset.favorite=String(p.favorite);article.dataset.category=categoryOf(p);
    article.dataset.search=[p.manifest.name,p.id,p.manifest.description??'',categories[categoryOf(p)]??'',pluginCliLabel(p)].join(' ').toLowerCase();
    const row=btn('',()=>inspectPlugin(p),'plugin-catalog-select');
    row.setAttribute('aria-controls',detail.id);row.setAttribute('aria-expanded','false');
    const identity=node('span','plugin-catalog-identity'),name=node('span','');
    name.append(node('strong','',p.manifest.name),node('small','meta',categories[categoryOf(p)]??'插件'));
    identity.append(glyph(p,'library-icon'),name);
    const capability=node('span','plugin-catalog-capability',pluginCliLabel(p));capability.dataset.level=p.cliSupport?.level??'unknown';
    row.append(identity,node('span','plugin-catalog-version','v'+p.active),node('span','plugin-catalog-state',p.interruption?'运行受保护':p.enabled?'已启用':'已停用'),capability,icon('chevron','plugin-catalog-arrow'));
    article.append(row);
    const description=node('p','plugin-catalog-card-copy',p.manifest.description||'本机插件');article.append(description);
    const actions=node('div','plugin-card-actions');
    const openCard=btn('',()=>open(p),'plugin-card-open');openCard.append(node('span','','打开工具'),icon('arrow','plugin-card-open-icon'));openCard.disabled=!p.enabled||Boolean(p.interruption);
    const docsCard=btn('使用文档',()=>openPluginDocs(p,docsCard),'plugin-card-docs');
    actions.append(openCard,docsCard);article.append(actions);
    const more=node('details','plugin-card-more'),summary=node('summary','','⋯');summary.setAttribute('aria-label',p.manifest.name+' 更多操作');summary.title='更多操作';
    const popup=node('div','plugin-card-menu');
    const item=(label,action)=>btn(label,()=>{more.open=false;return action();});
    popup.append(item('查看详情',()=>inspectPlugin(p)),item('使用文档',()=>openPluginDocs(p,summary)),item('从 ZIP 更新…',()=>imported('zip',p.id)),item('从目录更新…',()=>imported('directory',p.id)),
      item(p.favorite?'取消收藏':'收藏',async()=>{await host.flags(p.id,'favorite',!p.favorite);await go('manage');}),
      item(p.enabled?'停用插件':'启用插件',async()=>{await host.flags(p.id,'enabled',!p.enabled);await go('manage');}),
      item('导出 ZIP…',async()=>{if(await host.export(p.id,p.active))say('已导出插件 ZIP，不含本机业务数据。');}),
      item('卸载…',async()=>{if(await host.uninstall(p.id)){await go('manage');say('已卸载，业务数据和运行记录已保留。');}}));
    more.append(summary,popup);more.addEventListener('toggle',()=>{if(more.open)for(const other of grid.querySelectorAll('.plugin-card-more[open]'))if(other!==more)other.open=false;});
    more.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();more.open=false;summary.focus();}});
    article.append(more);
    entries.set(p.id,{article,button:row});
    grid.append(article);
  }
  function searchPlugins(){
    const q=field.value.trim().toLowerCase(),favoritesOnly=state.pluginScope==='favorites';
    all.setAttribute('aria-pressed',String(!favoritesOnly));favorites.setAttribute('aria-pressed',String(favoritesOnly));
    for(const card of grid.children)card.hidden=!card.dataset.search.includes(q)||(favoritesOnly&&card.dataset.favorite!=='true')||(type.value&&card.dataset.category!==type.value);
    if(entries.get(selected)?.article.hidden)clearDetail();
    const shown=[...grid.children].filter(card=>!card.hidden).length;
    libraryHead.lastChild.textContent='显示 '+shown+' / '+grid.children.length+' 个插件';
    empty.hidden=shown>0;columns.hidden=mode!=='list'||!shown;
    reset.hidden=!grid.children.length;install.hidden=!!grid.children.length;
    emptyText.textContent=!grid.children.length?'还没有安装插件。':favoritesOnly?'没有匹配的收藏。可从插件详情添加收藏。':'没有符合搜索或筛选条件的插件。';
  }
  field.oninput=searchPlugins;setMode(mode);searchPlugins();
  const preferred=state.items.find(p=>p.id===initialPlugin);
  if(preferred&&entries.get(preferred.id)&&!entries.get(preferred.id).article.hidden)inspectPlugin(preferred,{section:initialSection});
  const removed=await host.removed();
  if(!current())return;
  if(removed.length){
    const archive=node('div','list');catalog.append(node('h2','','已卸载'),archive);
    archive.append(node('p','meta','保留了本地数据、运行记录和原插件包。恢复时会校验包内容。'));
    for(const p of removed){
      const card=node('article','row'),top=node('div','row-top');
      top.append(node('strong','',p.manifest.name),btn('恢复安装',async()=>{
        if(await host.restore(p.id)){await go('manage');say('已恢复安装，原有数据仍可使用。');}
      }));
      card.append(top,node('p','meta',p.id+' · '+p.active));archive.append(card);
    }
  }
}
async function environment(panel){
  panel.append(heading('LOCAL RUNTIME','运行环境','JS 不需要额外安装 Node；Python 插件使用 Python 3.10+。'));
  const card=node('div','row'),summary=node('div','row-top'),actions=node('div','row-actions');
  summary.append(node('strong','','Python · 基础解释器'),node('span','pill','检查中'));card.append(summary);panel.append(card);
  const preference=node('section','row'), modes=node('select','field');
  modes.setAttribute('aria-label','关闭窗口时');
  for(const [mode,name] of [['ask','每次询问'],['minimize','最小化'],['quit','退出软件']]){
    const opt=node('option','',name);opt.value=mode;modes.append(opt);
  }
  const opts=node('div','row-actions');
  const preferenceValue=await host['close-preference']();
  if(!card.isConnected)return;
  modes.value=preferenceValue;
  let applied=preferenceValue;
  modes.onchange=()=>safe(async()=>{
    const requested=modes.value;modes.disabled=true;
    try{await host['set-close-preference'](requested);applied=requested;say('关闭窗口偏好已保存。');}
    catch(e){modes.value=applied;throw e;}finally{modes.disabled=false;}
  });
  opts.append(modes,btn('导出系统诊断',async()=>{if(await host.diagnostics('system'))say('诊断报告已保存。');}));
  preference.append(node('h2','','关闭窗口时'),node('p','meta','最小化后任务与调度继续运行。退出会停止后续调度。'),opts);panel.append(preference);
  const report=await host['python-status']();
  if(!card.isConnected)return;
  summary.lastChild.textContent=report.status.ok?'已就绪':'需要配置';
  card.append(node('p',report.status.ok?'meta':'error',report.status.ok?'Python '+report.status.version:report.status.error));
  if(report.status.path||report.configured)card.append(node('p','meta',report.status.path??report.configured));
  if(report.overridden)card.append(node('p','meta','当前由启动环境指定解释器；应用内选择不会覆盖该设置。'));
  else{
    actions.append(btn('选择解释器',async()=>{if(await host['python-select']())await go('environment');},'primary'));
    if(report.configured)actions.append(btn('恢复自动查找',async()=>{await host['python-reset']();await go('environment');}));
  }
  actions.append(btn('重新检查',()=>go('environment')));
  card.append(node('p','meta','独立环境在插件管理中按版本准备。早期插件仍可使用你手动配置的可信环境。工作台不会后台联网安装或修改全局 Python。'),actions);
  const inventory=node('section','row');panel.append(inventory);
  inventory.append(node('h2','','独立环境占用'));
  const detail=node('div','list');inventory.append(detail);
  const formatBytes=n=>Number.isFinite(n)?(n>=1048576?(n/1048576).toFixed(1)+' MiB':Math.ceil(n/1024)+' KiB'):'未知';
  const load=async()=>{
    const report=await host['python-inventory']();
    if(!inventory.isConnected)return;
    detail.replaceChildren(node('p','meta','已识别 '+formatBytes(report.totalBytes)+'，可清理 '+formatBytes(report.reclaimableBytes)+'。'+(report.truncated?'部分目录未完成统计，未列出的内容不清理。':'')));
    for(const entry of report.entries){
      const label=entry.removable?'可清理':'保留';
      detail.append(node('p','meta',entry.digest.slice(0,12)+' · '+entry.generation+' · '+formatBytes(entry.bytes)+' · '+label));
    }
    const clean=btn('清理未使用环境…',async()=>{
      const result=await host['python-clean-unused'](report.entries.filter(x=>x.removable).map(x=>x.id));
      if(result){say('已清理 '+result.removed.length+' 项，释放 '+formatBytes(result.removedBytes)+'。'+(result.failed.length?' '+result.failed.length+' 项未删除，请刷新检查。':''));await load();}
    });
    clean.disabled=!report.entries.some(x=>x.removable);
    detail.append(clean);
  };
  await load();
}
async function developerGuide(panel){
  panel.append(heading('PLUGIN DEVELOPMENT','开发指南','给开发 Agent 的现有插件契约、未完成任务和验收标准。内容随应用提供，离线可读。'));
  const toolbar=node('div','toolbar'), summary=node('div','meta','Markdown · 与页面内容同源');
  const download=btn('下载 Markdown',async()=>{if(await host['guide-save']())say('Markdown 已保存。');},'primary');
  const guide=node('article','guide-content');
  download.disabled=true;toolbar.append(summary,download);panel.append(toolbar,guide);
  guide.textContent='正在加载开发指南…';
  try{
    paintGuide(guide,await host['guide-read']());
    download.disabled=false;
  }catch(e){
    guide.textContent='开发指南未能加载。请检查应用包，或返回重试。';
    throw e;
  }
}
async function showAgentDiagnosis(list,id){
  const text=await host['agent-diagnosis'](id);
  if(!list.isConnected)return;
  const dialog=node('dialog','agent-triage'),head=node('h2','','交给 Agent 排查');
  head.id='agent-triage-title';dialog.setAttribute('aria-labelledby',head.id);
  const intro=node('p','meta','先检查下面的材料，然后复制到你选择的 Agent 或保存为 Markdown。系统不会上传或重新运行插件。');
  const preview=node('textarea','agent-triage-preview');preview.value=text;preview.readOnly=true;
  preview.setAttribute('aria-label','脱敏排查材料');
  const actions=node('div','row-actions');
  actions.append(btn('关闭',()=>dialog.close()),btn('保存 Markdown…',async()=>{
    if(await host['agent-diagnosis-save'](id))say('排查材料已保存，未上传。');
  }),btn('复制排查材料',async()=>{
    if(await host['agent-diagnosis-copy'](id))say('已复制，可粘贴到你选择的 Agent。');
  },'primary'));
  dialog.append(head,intro,preview,actions);list.append(dialog);
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();
}
function historyRows(list,rows,{load,focusId}={}){
  let open=new Set([...list.querySelectorAll('details[open]')].map(d=>d.dataset.id));
  list.replaceChildren(...(rows.length?rows.map(r=>{
    const row=node('article','row'),top=node('div','row-top'),actions=node('div','row-actions');
    row.dataset.runId=r.id;
    const item=state.items.find(p=>p.id===r.plugin_id),title=item?.manifest.name??r.plugin_id;
    top.append(node('strong','',title+' · '+commandName(item,r)),badge(r));row.append(top,node('time','meta',formatTime(r.started)+' · v'+r.version));
    if(r.status==='succeeded'&&r.plugin_id==='local.json-health'&&['profile','profile-structured'].includes(r.command)&&r.result){
      const counts=[r.result.count,r.result.fields,r.result.allFields,r.result.missing];
      if(counts.every(Number.isSafeInteger))row.append(node('p','meta','历史结果：'+counts[0]+' 个顶层项 · '+counts[1]+' 个字段 · '+counts[2]+' 个完整字段 · '+counts[3]+' 个缺失单元格'));
    }
    if(r.failure_code==='runtime-unavailable')actions.append(btn('检查运行环境',()=>go('environment',{focusPage:true})));
    if(r.failure_summary)row.append(node('div','error',r.failure_summary));
    if(r.error&&r.error!==r.failure_summary)row.append(node('div',r.failure_summary?'meta':'error',r.error));
    if(r.logs?.length){const d=node('details');d.dataset.id=r.id;d.open=open.has(r.id)||r.id===focusId;d.append(node('summary','','查看日志'),node('pre','',r.logs.join('\n')));row.append(d);}
    if(['queued','starting','running'].includes(r.status))actions.append(btn('停止任务',async()=>{await host.cancel(r.id);await load?.(r.id);}));
    if(['failed','timed_out','interrupted'].includes(r.status))actions.append(btn('交给 Agent 排查',()=>showAgentDiagnosis(list,r.id)));
    if(item?.interruption?.runId===r.id)actions.append(btn('核对并解除保护…',async()=>{
      if(await host['interruption-acknowledge'](r.plugin_id,r.id)){await load?.();say('已解除保护，未重跑或启用计划。');}
    }));
    actions.append(btn('导出诊断',async()=>{if(await host.diagnostics('run',r.id))say('诊断报告已保存。');}));
    if(r.status==='succeeded'&&(r.result?.outputFile||r.managedFile))actions.append(btn('定位结果文件',()=>host.reveal(r.id)));
    row.append(actions);return row;
  }):[]));
  if(focusId){
    const target=[...list.children].find(row=>row.dataset.runId===focusId);
    if(target){target.tabIndex=-1;target.focus({preventScroll:true});target.scrollIntoView?.({block:'nearest'});}
  }
}
async function render(tab,options={}){
  const panel=$('#panel');panel.replaceChildren();
  if(tab==='home')return home(panel);
  if(tab==='manage')return manage(panel,options);
  const request=state.request;
  if(tab==='workshop'){
    const {renderWorkshop}=await import('./workshop.js');
    if(state.request!==request)return;
    const source=state.draftBase,resume=state.workshopResume;state.draftBase=null;state.workshopResume=null;
    return renderWorkshop(panel,{safe,notify:say,items:state.items,initial:state.draftId,source,resume:resume?.id===state.draftId?resume:null,
      selectDraft:id=>{state.draftId=id;},preview:previewDraft,openChat:async id=>{
        const context=await host['draft-chat'](id);
        await go('chat',{conversationId:context.id,initialPrompt:context.prompt});
      },openGuide:()=>go('guide',{focusPage:true})});
  }
  if(tab==='automation'){
    const {renderAutomation}=await import('./automation.js');
    if(state.request!==request)return;
    return renderAutomation(panel,{safe,notify:say,pluginId:options.pluginId,pluginName:options.pluginName,commandId:options.commandId,version:options.version,returnToPlugin:options.returnToPlugin,openPlugin:async id=>{
    const p=(await host.list()).find(x=>x.id===id&&x.enabled);
    if(!p)throw Error('请先安装并启用「JSON 数据体检」');return open(p);
    }});
  }
  if(tab==='chat'){
    const {renderChat}=await import('./chat.js');
    if(state.request!==request)return;
    return renderChat(panel,{safe,notify:say,beginNew:options.beginNew,newProjectId:options.newProjectId,initialConversationId:options.conversationId,initialMessageId:options.messageId,initialPrompt:options.initialPrompt,
      updateNavigation:context=>{if(state.request===request)conversationNav.update(context);},saveScriptDraft:data=>host['chat-script-draft'](data),openSchedule:origin=>go('schedules',{origin}),openWorkshop:()=>go('workshop'),
      copyCode:source=>host['chat-copy-code'](source),openMemory:()=>go('memory',{focusPage:true})});
  }
  if(tab==='schedules'){
    const {renderSchedules}=await import('./schedules.js');
    if(state.request!==request)return;
    return renderSchedules(panel,{safe,notify:say,origin:options.origin,listContainer:$('#schedule-index'),openList:openContextFromControl,onChoose:()=>{if(narrowContext()&&!contextRail.hidden)dismissContext();},openChat:(conversationId,messageId)=>go('chat',{conversationId,messageId})});
  }
  if(tab==='utilities'){
    panel.append(heading('','设置与帮助','管理本机工作台，或查找操作指南。'));
    const groups=node('div','settings-overview');
    for(const [title,pages] of [['设置',['appearance','environment','models','channels','memory','automation']],['帮助',['guide','shortcuts','troubleshoot','about']]]){
      const group=node('section','');group.append(node('h2','',title));
      for(const page of pages){
        const button=btn(captions[page],()=>go(page,{focusPage:true}));button.append(icon('chevron'));group.append(button);
      }
      groups.append(group);
    }
    panel.append(groups);return;
  }
  if(tab==='appearance'){
    const {renderAppearance}=await import('./settings-appearance.js');
    if(state.request!==request)return;
    panel.append(heading('','外观','选择适合当前环境的界面主题。'));
    return renderAppearance(panel,{get:()=>host['appearance-get'](),set:value=>host['appearance-set'](value)},safe);
  }
  if(tab==='channels'){
    const {renderChannels}=await import('./channel-settings.js');
    if(request!==state.request)return;
    return renderChannels(panel,{safe,notify:say,notification:options.notification,
      openNotifications:()=>go('channels',{notification:true}),
      openDirectory:()=>go('channels'),
      openChat:()=>go('chat',{focusPage:true}),
      openConnector:()=>{state.pluginScope='connectors';return go('manage',{connector:'feishu'});}});
  }
  if(tab==='environment')return environment(panel);
  if(tab==='guide')return developerGuide(panel);
  if(tab==='memory'){
    const {renderSystemMemory}=await import('./system-memory.js');
    if(state.request===request)return renderSystemMemory(panel,{safe,notify:say,openSource:(conversationId,messageId)=>go('chat',{conversationId,messageId})});
    return;
  }
  if(tab==='models'){
    const {renderModelSettings}=await import('./settings-models.js');
    if(state.request===request)return renderModelSettings(panel,{safe,notify:say});
    return;
  }
  if(['shortcuts','troubleshoot','about'].includes(tab))
    return renderHelpPage(panel,{page:tab,open:page=>go(page,{focusPage:true}),button:btn,version:state.version,
      saveDiagnostics:async()=>{if(await host.diagnostics('system'))say('诊断报告已保存。');}});
  panel.append(heading('RUN HISTORY','运行记录','查看任务状态、日志和已生成的文件。'));
  const toolbar=node('div','toolbar history-toolbar'),list=node('div','list'),meta=node('p','meta history-count');
  const search=node('input','field');search.type='search';search.placeholder='搜索插件或指令';search.setAttribute('aria-label','搜索运行记录');
  const status=node('select','field');status.setAttribute('aria-label','按运行状态筛选');
  for(const [value,label] of [['','全部状态'],['active','进行中'],['issues','失败或中断'],['succeeded','成功'],['cancelled','已停止']]){
    const option=node('option','',label);option.value=value;status.append(option);
  }
  let rows=[],loadTicket=0;
  const failed=['failed','timed_out','interrupted'],active=['queued','starting','running','stopping'];
  const paint=focusId=>{
    const q=search.value.trim().toLowerCase();
    const filtered=rows.filter(r=>{
      const p=state.items.find(item=>item.id===r.plugin_id);
      const matches=status.value==='active'?active.includes(r.status):status.value==='issues'?failed.includes(r.status):!status.value||r.status===status.value;
      return matches&&[r.plugin_id,r.command,p?.manifest.name,commandName(p,r)].some(value=>String(value??'').toLowerCase().includes(q));
    });
    meta.textContent='显示 '+filtered.length+' / '+rows.length+' 条近期记录';
    historyRows(list,filtered,{load,focusId});
    if(!filtered.length){
      const empty=node('div','quiet-empty history-empty');
      empty.append(node('p','',rows.length?'没有匹配的运行记录。':'还没有运行记录。'));
      empty.append(rows.length?btn('清除筛选',()=>{search.value='';status.value='';paint();search.focus();},'text-action'):btn('返回工作台',()=>go('home'),'text-action'));
      list.append(empty);
    }
  };
  const load=async(focusId)=>{
    const ticket=++loadTicket;
    const next=await host.records();
    if(ticket!==loadTicket||state.request!==request||!list.isConnected)return;
    rows=next;paint(focusId);
    if(focusId&&!rows.some(row=>row.id===focusId))say('这条运行已不在近期记录内。');
  };
  search.oninput=()=>paint();status.onchange=()=>paint();
  toolbar.append(search,status,btn('刷新记录',()=>load(),'text-action'));panel.append(toolbar,meta,list);
  await load(options.runId);

}
safe(async()=>{const info=await host.chrome();state.version=info.version;navRail.initialize(info);document.body.classList.add('platform-'+info.platform);document.body.classList.toggle('native-glass',!!info.nativeGlass);await go('home');await conversationNav.refreshProjects?.();});
