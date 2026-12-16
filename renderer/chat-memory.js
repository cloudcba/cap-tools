import {field,fmtError,h,makeOption} from './chat-dom.js';

const searchable=value=>String(value??'').normalize('NFKC').trim().toLowerCase();
const scopeName=(row,projectName)=>row.projectId?'项目 · '+(projectName??'当前项目'):'全局';

export function createChatMemory({api,modal,dialog,control,getConversation,alive,onAttach,notify=()=>{}}){
  const conversationId=()=>{const conversation=getConversation();return conversation?.id??conversation;};
  function status(text){const el=h('p','meta chat-memory-status',text);el.setAttribute('role','status');return el;}
  function ready(id,body){return alive()&&dialog.open&&body.isConnected&&conversationId()===id;}
  function previewArea(label){
    const el=h('pre','chat-reference-preview chat-memory-preview');el.tabIndex=0;el.hidden=true;el.setAttribute('aria-label',label);
    return el;
  }

  async function pick(origin){
    const id=conversationId();
    if(!id||dialog.open||!alive())return;
    const {body,footer,dismiss}=modal('引用记忆','选择一条本机记忆并预览。只在你发送消息时，本轮模型才会收到所见内容。',origin);
    const search=h('input');search.type='search';search.maxLength=100;search.placeholder='搜索标题或正文';
    const select=h('select'),option=makeOption('','选择一条记忆…');
    const tip=status('正在读取记忆…'),preview=previewArea('本轮将发送的记忆文本');
    const cancel=control('取消',()=>dialog.close());
    let generation=0,prepared=null,using=false,entries=[],projectName=null;
    const use=control('添加记忆',async()=>{
      if(!prepared||using||!ready(id,body))return;
      const {row,value}=prepared;using=true;
      use.disabled=select.disabled=search.disabled=cancel.disabled=dismiss.disabled=true;
      try{
        const attachment=await api('memory-use',id,row.id,row.revision);
        if(!ready(id,body)||attachment.name!==value.name||attachment.text!==value.text){
          await api('detach',id,attachment.token).catch(()=>{});
          if(ready(id,body)){
            clearPreview();tip.textContent='这条记忆已变化，请重新选择和预览。';
          }
          return;
        }
        dialog.close();
        try{await onAttach({...attachment,id});}
        catch(e){await api('detach',id,attachment.token).catch(()=>{});throw e;}
      }catch(e){
        if(ready(id,body)){clearPreview();tip.textContent=fmtError(e);}
        else if(alive())notify(fmtError(e));
      }finally{
        using=false;
        if(ready(id,body)){use.disabled=!prepared;select.disabled=select.options.length<=1;search.disabled=cancel.disabled=dismiss.disabled=false;}
      }
    },'primary');
    const guard=event=>{if(using)event.preventDefault();};
    dialog.addEventListener('cancel',guard);
    dialog.addEventListener('close',()=>dialog.removeEventListener('cancel',guard),{once:true});
    search.disabled=select.disabled=use.disabled=true;
    select.append(option);footer.append(cancel,use);
    body.append(field('搜索记忆',search),field('可引用的记忆',select),tip,preview);
    function clearPreview(){
      generation++;prepared=null;preview.hidden=true;preview.textContent='';use.disabled=true;
    }
    function paint(){
      clearPreview();select.replaceChildren(option);
      const term=searchable(search.value);
      for(const [kind,label] of [['project','当前项目'],['global','全局']]){
        const group=h('optgroup');group.label=kind==='project'?(projectName??label):label;
        for(const row of entries){
          if(Boolean(row.projectId)!==(kind==='project'))continue;
          if(term&&!searchable(row.title).includes(term)&&!searchable(row.body).includes(term))continue;
          group.append(makeOption(row.id,row.title));
        }
        if(group.children.length)select.append(group);
      }
      select.value='';select.disabled=select.options.length<=1;
      tip.textContent=select.disabled?(term?'没有匹配的记忆。':'没有可引用的记忆。可从对话右上角菜单管理记忆。'):'添加后会替换当前附件或引用，不会立即发送。';
    }
    search.oninput=paint;search.onkeydown=event=>{
      if((event.key==='Enter'||event.key==='ArrowDown')&&!event.isComposing&&event.keyCode!==229&&!select.disabled){
        event.preventDefault();select.focus();
      }
    };
    select.onchange=async()=>{
      clearPreview();
      const row=entries.find(x=>x.id===select.value),ticket=generation;
      if(!row){tip.textContent='请选择要预览的记忆。';return;}
      tip.textContent='正在准备本轮预览…';
      try{
        const value=await api('memory-preview',id,row.id,row.revision);
        if(!ready(id,body)||ticket!==generation)return;
        preview.textContent=value.text;preview.hidden=false;prepared={row,value};use.disabled=false;
        tip.textContent='下面是本轮将附带的文本。添加完成后仍需按发送。';
      }catch(e){if(ready(id,body)&&ticket===generation)tip.textContent=fmtError(e);}
    };
    try{
      const result=await api('memory-list',id);
      if(!ready(id,body))return;
      ({entries,projectName}=result);search.disabled=false;paint();search.focus();
    }catch(e){if(ready(id,body))tip.textContent=fmtError(e);}
  }

  async function manage(origin){
    const id=conversationId();
    if(!id||dialog.open||!alive())return;
    const {body,footer,dismiss}=modal('管理记忆','记忆是你维护的本机 Markdown 笔记，按当前项目或全局整理，不会被自动扫描、发送或执行。',origin);
    let data=null,busy=false;
    const statusLine=status('正在读取记忆…');
    const area=h('div','chat-memory-manager');
    body.append(area,statusLine);
    const done=control('完成',()=>dialog.close());
    const create=control('新建记忆',()=>edit(),'primary');create.disabled=true;
    footer.append(done,create);
    const guard=event=>{if(busy)event.preventDefault();};
    dialog.addEventListener('cancel',guard);
    dialog.addEventListener('close',()=>dialog.removeEventListener('cancel',guard),{once:true});
    function controls(disabled){for(const el of [...area.querySelectorAll('button,input,select,textarea'),...footer.querySelectorAll('button'),dismiss])el.disabled=disabled;}
    async function load(){
      try{
        const result=await api('memory-list',id);
        if(!ready(id,body))return false;
        data=result;return true;
      }catch(e){if(ready(id,body))statusLine.textContent=fmtError(e);return false;}
    }
    async function mutate(action){
      if(busy||!ready(id,body))return;
      busy=true;controls(true);
      try{await action();}
      catch(e){if(ready(id,body))statusLine.textContent=fmtError(e);}
      finally{busy=false;if(ready(id,body))controls(false);}
    }
    function renderList(){
      area.replaceChildren();footer.replaceChildren(done,create);
      create.disabled=!data;
      if(!data)return;
      const {entries,projectId,projectName}=data;
      if(!entries.length){
        area.append(h('p','chat-memory-empty','还没有记忆。可以先添加常用的项目说明、偏好或操作准则。'));
      }else for(const level of projectId?['project','global']:['global']){
        const heading=h('h3','',level==='project'?'项目 · '+(projectName??'当前项目'):'全局');
        const box=h('section','chat-memory-group');box.append(heading);
        const visible=entries.filter(row=>(!!row.projectId)===(level==='project'));
        if(!visible.length)box.append(h('p','meta','尚无此范围的记忆。'));
        for(const row of visible){
          const entry=h('div','chat-memory-row'),name=h('strong','',row.title);
          const actions=h('div','chat-memory-actions');
          const change=control('编辑',()=>edit(row));
          change.setAttribute('aria-label','编辑记忆：'+row.title);
          const remove=control('删除',()=>confirmDelete(row));
          remove.setAttribute('aria-label','删除记忆：'+row.title);
          actions.append(change,remove);entry.append(name,actions);box.append(entry);
        }
        area.append(box);
      }
      statusLine.textContent=entries.length?'显示 '+entries.length+' 条记忆。':'';
    }
    function edit(row=null){
      if(busy||!data)return;
      area.replaceChildren();footer.replaceChildren();
      const title=h('input'),text=h('textarea'),scope=h('select');
      title.required=true;title.maxLength=80;title.value=row?.title??'';
      text.required=true;text.rows=8;text.maxLength=2_000;text.placeholder='输入 Markdown 文本';text.value=row?.body??'';
      scope.append(makeOption('global','全局 · 本机所有对话'));
      if(data.projectId)scope.append(makeOption('project','项目 · '+(data.projectName??'当前项目')));
      scope.value=row?(row.projectId?'project':'global'):data.projectId?'project':'global';
      area.append(h('h3','',row?'编辑记忆':'新建记忆'),field('标题',title),field('可见范围',scope),field('记忆正文',text),
        h('p','meta','正文最多 2,000 字。请勿保存密钥、密码或不适合附给模型的业务数据。'));
      const goBack=control('返回列表',()=>mutate(async()=>{if(await load())renderList();}));
      const save=control('保存记忆',()=>mutate(async()=>{
        if(!title.value.trim()||!text.value.trim()){statusLine.textContent='请填写标题和记忆正文。';return;}
        const updated=await api('memory-save',id,{...(row?{id:row.id,revision:row.revision}:{}),title:title.value,body:text.value,scope:scope.value});
        if(!ready(id,body))return;
        data=updated;notify('记忆已保存到本机。');renderList();
      }),'primary');
      footer.append(goBack,save);statusLine.textContent='';title.focus();
    }
    function confirmDelete(row){
      if(busy||!data)return;
      area.replaceChildren(h('h3','','删除记忆'),h('p','','确定删除「'+row.title+'」？此操作不会删除历史对话。'),
        h('p','meta','范围：'+scopeName(row,data.projectName)));
      statusLine.textContent='';
      const cancel=control('取消',()=>renderList());
      const remove=control('确认删除',()=>mutate(async()=>{
        const updated=await api('memory-delete',id,row.id,row.revision);
        if(!ready(id,body))return;
        data=updated;notify('记忆已删除。');renderList();
      }),'chat-remove-confirm');
      footer.replaceChildren(cancel,remove);cancel.focus();
    }
    if(await load())renderList();
  }
  return {manage,pick};
}
