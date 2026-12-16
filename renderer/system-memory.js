import {field,fmtError,h,makeOption} from './chat-dom.js';
import {icon} from './icons.js';

const fold=value=>String(value??'').normalize('NFKC').trim().toLowerCase();
const globalScope='global',allScopes='all';

export async function renderSystemMemory(panel,{safe,notify=()=>{},openSource}){
  const api=(name,...args)=>globalThis.host['memory-manage-'+name](...args);
  const wrap=h('section','system-memory'),head=h('header','system-memory-head'),heading=h('div');
  heading.append(h('div','auto-index','MEMORY'),h('h1','','记忆管理'),h('p','sub','在一处管理全局和项目记忆。记忆只保存在本机，不会自动发给模型。'));
  const action=(label,fn,cls)=>{
    const button=h('button',cls,label);button.type='button';button.onclick=()=>safe(fn);return button;
  };
  const create=action('新建记忆',()=>edit(null,create),'primary');create.prepend(icon('plus'));create.disabled=true;
  head.append(heading,create);
  const toolbar=h('div','system-memory-toolbar'),filter=h('select','field'),search=h('input','field');
  filter.disabled=search.disabled=true;search.type='search';search.maxLength=100;search.placeholder='搜索标题、正文或项目名';
  toolbar.append(field('记忆范围',filter),field('搜索记忆',search));
  const notice=h('p','meta system-memory-status','正在读取本机记忆…');notice.setAttribute('role','status');
  const suggestionPanel=h('section','system-memory-suggestions');suggestionPanel.hidden=true;
  const list=h('div','system-memory-list'),dialog=h('dialog','chat-dialog system-memory-dialog');
  dialog.setAttribute('aria-labelledby','cap-system-memory-dialog-title');
  wrap.append(head,suggestionPanel,toolbar,notice,list,dialog);panel.append(wrap);
  let state=null,busy=false;
  let restore=null,restoreMemory=null;
  const project=id=>state?.projects.find(p=>p.id===id)?.name??'项目';
  const scopeName=id=>id==null?'全局':'项目 · '+project(id);
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>{
    dialog.replaceChildren();
    if(restore?.isConnected)restore.focus();
    else if(restoreMemory!=null){([...list.querySelectorAll('[data-memory-id]')].find(el=>el.dataset.memoryId===restoreMemory)??create).focus();}
    else if(create.isConnected)create.focus();
    restore=null;restoreMemory=null;
  });
  let suggestionBusy=false;
  function paintSuggestions(){
    const suggestions=state?.suggestions;
    if(!suggestions||typeof globalThis.host['memory-suggestions-mode']!=='function')return;
    suggestionPanel.hidden=false;
    const head=h('div','memory-suggestions-head'),copy=h('div');
    const description=h('p','meta','仅检查开启后发出的普通对话，识别明确的长期偏好或项目约定。不额外调用模型，也不自动保存或引用。');
    copy.append(h('h2','','对话记忆建议'),description);
    const mode=action(suggestions.enabled?'关闭建议':'开启建议',async()=>{
      if(suggestionBusy)return;suggestionBusy=true;mode.disabled=true;
      try{
        const next=await globalThis.host['memory-suggestions-mode'](!suggestions.enabled);
        if(!wrap.isConnected)return;state=next;paint();suggestionPanel.querySelector('.memory-suggestion-mode')?.focus();
        notify(next.suggestions.enabled?'已开启对话记忆建议。':'已关闭；以前的待审建议仍可处理。');
      }finally{suggestionBusy=false;mode.disabled=false;}
    },'memory-suggestion-mode');mode.setAttribute('aria-pressed',String(suggestions.enabled));
    head.append(copy,mode);
    const rows=h('div','memory-suggestions-rows');
    for(const item of suggestions.pending){
      const row=h('article','memory-suggestion-row'),content=h('div'),actions=h('div','system-memory-actions');
      const title=h('h3','',item.title+' · '+scopeName(item.projectId));
      content.append(title,h('p','memory-suggestion-body',item.body));
      const source=openSource?action('来源：'+item.conversationTitle,()=>openSource(item.conversationId,item.turnId),'text-action'):h('span','meta','来源：'+item.conversationTitle);
      const evidence=h('details','memory-suggestion-source');
      evidence.append(h('summary','','查看原话'),h('p','meta',item.evidence));
      content.append(source,evidence);
      function choose(choice){
        return async()=>{
          if(suggestionBusy)return;suggestionBusy=true;
          const locked=[...suggestionPanel.querySelectorAll('button')];for(const b of locked)b.disabled=true;
          try{
            const next=await globalThis.host['memory-suggestions-resolve'](item.id,choice);
            if(!wrap.isConnected)return;state=next;paint();
            (suggestionPanel.querySelector('.memory-suggestion-save')??suggestionPanel.querySelector('.memory-suggestion-mode'))?.focus();
            notify(choice==='save'?'已将建议保存到'+scopeName(item.projectId)+'记忆。':'已忽略这条建议。');
          }finally{suggestionBusy=false;for(const b of locked)b.disabled=false;}
        };
      }
      actions.append(action('忽略',choose('dismiss')),action('保存记忆',choose('save'),'primary memory-suggestion-save'));
      row.append(content,actions);rows.append(row);
    }
    if(!suggestions.pending.length)rows.append(h('p','meta',suggestions.enabled?'没有待确认的建议。':'当前未开启，已有的记忆不受影响。'));
    suggestionPanel.replaceChildren(head,rows);
  }
  function paint(){
    paintSuggestions();
    const previous=filter.value||allScopes,query=fold(search.value);
    filter.replaceChildren(makeOption(allScopes,'全部范围'),makeOption(globalScope,'全局'),
      ...state.projects.map(p=>makeOption(p.id,'项目 · '+p.name)));
    if([...filter.options].some(option=>option.value===previous))filter.value=previous;
    const scope=filter.value;
    const rows=state.entries.filter(row=>(scope===allScopes||(scope===globalScope?row.projectId==null:row.projectId===scope))&&
      [row.title,row.body,scopeName(row.projectId)].some(value=>fold(value).includes(query)));
    list.replaceChildren();
    if(!rows.length){
      notice.textContent='未找到可显示的记忆。';
      list.append(h('p','system-memory-empty',query||scope!==allScopes?'没有符合筛选条件的记忆。':'还没有记忆。可以先添加常用偏好、术语或项目说明。'));
      return;
    }
    notice.textContent='显示 '+rows.length+' 条记忆';
    for(const row of rows){
      const card=h('article','system-memory-row'),copy=h('div','system-memory-copy'),top=h('div','system-memory-meta');
      const title=h('h2','',row.title);top.append(title,h('span','pill',scopeName(row.projectId)));
      const sample=row.body.replace(/\s+/gu,' ').trim();
      copy.append(top,h('p','meta',sample.length>150?Array.from(sample).slice(0,150).join('')+'…':sample));
      const buttons=h('div','system-memory-actions');
      const change=action('查看与编辑',()=>edit(row,change));change.setAttribute('aria-label','编辑记忆：'+row.title);change.dataset.memoryId=row.id;
      const remove=action('删除',()=>confirmRemove(row,remove));remove.setAttribute('aria-label','删除记忆：'+row.title);
      buttons.append(change,remove);card.append(copy,buttons);list.append(card);
    }
  }
  filter.onchange=search.oninput=()=>{if(state)paint();};
  function show(title,description,origin,row){
    restore=origin;restoreMemory=row?.id??null;
    const header=h('header','chat-dialog-head'),caption=h('div'),name=h('h2','',title);
    name.id='cap-system-memory-dialog-title';caption.append(name,h('p','meta',description));header.append(caption);
    const body=h('div','chat-dialog-body'),footer=h('footer','chat-dialog-foot'),message=h('p','meta system-memory-form-status','');
    message.setAttribute('role','status');body.append(message);
    dialog.replaceChildren(header,body,footer);dialog.showModal();
    return {body,footer,message};
  }
  async function mutate(callback,message){
    if(busy||!dialog.open||!wrap.isConnected)return;
    busy=true;
    const lock=[...dialog.querySelectorAll('button,input,select,textarea')];
    for(const node of lock)node.disabled=true;
    try{await callback();}
    catch(e){if(dialog.open&&wrap.isConnected)message.textContent=fmtError(e);}
    finally{busy=false;for(const node of lock)node.disabled=false;}
  }
  function edit(row,origin){
    if(!state||dialog.open)return;
    const {body,footer,message}=show(row?'查看与编辑记忆':'新建记忆','全局记忆可供所有本机对话主动引用；项目记忆只对该项目开放。',origin,row);
    const title=h('input'),text=h('textarea'),scope=h('select');
    title.maxLength=80;title.required=true;title.value=row?.title??'';
    text.rows=8;text.maxLength=2000;text.required=true;text.value=row?.body??'';text.placeholder='输入 Markdown 文本';
    scope.append(makeOption('','全局'),...state.projects.map(p=>makeOption(p.id,'项目 · '+p.name)));
    scope.value=row?row.projectId??'':filter.value===allScopes||filter.value===globalScope?'':filter.value;
    body.prepend(field('标题',title),field('可见范围',scope),field('记忆正文',text),h('p','meta','正文最多 2,000 字。请勿保存密钥、密码或不宜交给模型的业务数据。'));
    const cancel=action('取消',()=>dialog.close());
    const save=action('保存',()=>mutate(async()=>{
      if(!title.value.trim()||!text.value.trim()){message.textContent='请填写标题和记忆正文。';return;}
      const saved=await api('save',{...(row?{id:row.id,revision:row.revision}:{}),title:title.value,body:text.value,projectId:scope.value||null});
      if(!wrap.isConnected||!dialog.open)return;
      state=saved;paint();dialog.close();notify('记忆已保存到本机。');
    },message),'primary');
    footer.append(cancel,save);title.focus();
  }
  function confirmRemove(row,origin){
    if(dialog.open)return;
    const {body,footer,message}=show('删除记忆','此操作不会删除历史对话。',origin,row);
    body.prepend(h('p','', '确定删除「'+row.title+'」？'),h('p','meta','范围：'+scopeName(row.projectId)));
    const cancel=action('取消',()=>dialog.close());
    const remove=action('确认删除',()=>mutate(async()=>{
      const updated=await api('delete',row.id,row.revision);
      if(!wrap.isConnected||!dialog.open)return;
      state=updated;paint();dialog.close();notify('记忆已删除。');
    },message),'chat-remove-confirm');
    footer.append(cancel,remove);cancel.focus();
  }
  try{
    state=await api('state');
    if(wrap.isConnected){filter.disabled=search.disabled=create.disabled=false;paint();}
  }catch(e){if(wrap.isConnected)notice.textContent=fmtError(e);}
}
