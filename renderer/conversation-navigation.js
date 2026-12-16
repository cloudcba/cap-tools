import {icon} from './icons.js';
import {createChatProjects} from './chat-projects.js';

export function createConversationNavigation({safe,open,start,expand,host,search}){
  const toggle=document.querySelector('#chat-search-toggle');
  const field=document.querySelector('#chat-search-field');
  const input=document.querySelector('#chat-search-input');
  const list=document.querySelector('#chat-navigation-slot');
  const status=document.querySelector('#chat-search-status');
  let entries=[],selected=null,active=null,stopping=false,actions=null,stamp='';
  let term='',result=null,failure=false,request=0,timer,revision=null,entryScope='';
  function updateSearch(immediate=false){
    term=input.value.trim();
    result=null;failure=false;
    const id=++request;
    clearTimeout(timer);paint();
    if(!term)return;
    timer=setTimeout(async()=>{
      try{
        const found=await search(term);
        if(request===id)result=found;
      }catch{
        if(request===id)failure=true;
      }
      if(request===id)paint();
    },immediate?0:150);
  }
  function appendMatch(el,parts){
    const mark=document.createElement('mark');mark.textContent=parts.match;
    el.append(parts.before,mark,parts.after);
  }
  const projects=host?createChatProjects({safe,host,open:id=>actions?actions.open(id):open(id),changed:async reload=>{
    if(reload){entries=await host('chat-list');if(term)updateSearch(true);}
    paint();
  }}):null;
  const label=document.createElement('span');
  label.className='nav-text';label.textContent='搜索对话';
  toggle.append(icon('search'),label);
  toggle.title='搜索对话';toggle.setAttribute('aria-label','搜索对话');

  function paint(){
    const scroll=list.scrollTop;
    const visible=term?(result?.entries??[]):entries;
    list.setAttribute('aria-busy',String(Boolean(term&&!result&&!failure)));
    const signature=JSON.stringify([visible,selected,active,stopping,term,projects?.signature()]);
    if(signature!==stamp){
      stamp=signature;
      const focused=document.activeElement?.dataset.conversation;
      const focusedProject=document.activeElement?.dataset.chatProject;
      function makeRow(entry){
        const row=document.createElement('button');row.className='chat-recent';row.type='button';
        row.dataset.conversation=entry.id;
        const name=document.createElement('span');name.className='chat-recent-name';
        if(entry.titleMatch)appendMatch(name,entry.titleMatch);else name.textContent=entry.title;
        const working=entry.id===active;
        const tooltip=entry.title+(working?(stopping?' · 正在停止':' · 正在生成'):'');
        const copy=document.createElement('span');copy.className='chat-search-copy';copy.append(name);
        let description=tooltip;
        if(entry.hit){
          const preview=document.createElement('span');preview.className='chat-search-preview';
          preview.append(entry.hit.role==='user'?'你 · ':'回复 · ');
          appendMatch(preview,entry.hit);copy.append(preview);description+=' · '+preview.textContent;
        }
        row.title=description;row.setAttribute('aria-label',description);row.append(copy);
        if(working){const dot=document.createElement('span');dot.className='chat-recent-live';dot.setAttribute('aria-hidden','true');row.append(dot);}
        if(entry.id===selected)row.setAttribute('aria-current','true');
        row.onclick=()=>safe(()=>actions?actions.open(entry.id,entry.hit?.id):open(entry.id,entry.hit?.id));
        return row;
      }
      list.replaceChildren(...(projects?projects.render(visible,makeRow,term):visible.map(makeRow)));
      if(focused)[...list.querySelectorAll('[data-conversation]')].find(row=>row.dataset.conversation===focused)?.focus({preventScroll:true});
      if(focusedProject)[...list.querySelectorAll('[data-chat-project]')].find(row=>row.dataset.chatProject===focusedProject)?.focus({preventScroll:true});
      list.scrollTop=scroll;
    }
    const message=term?(failure?'暂时无法搜索对话，请重试。':!result?'正在搜索…':
      result.truncated?'仅显示最近 50 个匹配对话，请缩小关键词范围。':!visible.length?'没有匹配的对话或消息':''):(visible.length?'':'还没有对话');
    status.hidden=!message;if(status.textContent!==message)status.textContent=message;
  }
  function hideSearch(restore=false){
    field.hidden=true;toggle.setAttribute('aria-expanded','false');input.value='';updateSearch();
    if(restore)toggle.focus();
  }
  toggle.onclick=()=>safe(async()=>{
    if(!field.hidden){hideSearch(true);return;}
    if(!await expand())return;
    field.hidden=false;toggle.setAttribute('aria-expanded','true');input.focus();
  });
  input.addEventListener('input',event=>{if(!event.isComposing)updateSearch();});
  input.addEventListener('compositionend',()=>updateSearch());
  input.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!event.isComposing&&event.keyCode!==229){
      event.preventDefault();hideSearch(true);
    }else if(event.key==='Enter'&&!event.isComposing&&event.keyCode!==229){
      event.preventDefault();
      if(failure)updateSearch(true);
      else if(term)list.querySelector('[data-conversation]')?.click();
    }
  });
  return {
    update(context){
      ({entries,selected=null,active=null,stopping=false}=context);
      actions=context.open?context:null;
      const scope=JSON.stringify(entries.map(({id,title,projectId,updatedAt})=>[id,title,projectId,updatedAt]));
      const changed=scope!==entryScope||(context.searchRevision!=null&&context.searchRevision!==revision);
      entryScope=scope;revision=context.searchRevision??revision;
      if(term&&changed)updateSearch(true);else paint();
    },
    leave(){selected=null;active=null;stopping=false;actions=null;paint();},
    start:()=>actions?actions.newChat():start(),
    hideSearch,
    async refreshProjects(){await projects?.refresh();paint();}
  };
}
