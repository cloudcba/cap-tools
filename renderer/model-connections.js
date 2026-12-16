import {h,makeOption,effortName,field,set,fmtError} from './chat-dom.js';

// Share the same connection editor between Chat and Settings. The host
// controls whether saving also selects the connection for a conversation.
export function createModelConnections({getData,api,modal,dialog,control,notify,isBusy,refresh,
  onTesting=()=>{},onSaved=()=>{},onRemoved=()=>{}}){
  let testing=false;
  const kindFor=id=>getData().kinds.find(k=>k.id===id);
  const sourceTitle=id=>{
    const kind=kindFor(id);
    return getData().providers.find(p=>p.id===kind.provider).label+' · '+kind.label;
  };
  function showConnections(){
    if(isBusy()||testing){notify('请先等待回复或停止当前对话。');return;}
    if(!getData().profiles.length){edit(null);return;}
    const {body,footer}=modal('模型连接','在这里编辑或测试连接。回到输入框即可选择使用的模型。');
    for(const p of getData().profiles){
      const row=h('div','chat-connection-row'),caption=h('div');
      caption.append(h('strong','',p.label),h('p','meta',sourceTitle(p.kind)+' · '+(p.model||'CLI 默认模型')+(p.effort?' · 推理 '+effortName(p.effort):'')));
      const editButton=control('编辑',()=>edit(p));editButton.setAttribute('aria-label','编辑 '+p.label);
      row.append(caption,editButton);body.append(row);
    }
    footer.append(control('关闭',()=>dialog.close()),control('＋ 添加模型',()=>edit(null),'primary'));
  }
  function edit(p){
    if(isBusy()||testing){notify('请先等待回复或停止当前对话。');return;}
    const {body,footer,dismiss}=modal(p?'编辑模型':'添加模型','选择供应商和接入类型，填写模型后可在保存前测试。');
    const provider=h('select'),kind=h('select'),label=h('input'),model=h('input'),base=h('input'),key=h('input'),hint=h('p','meta');
    provider.append(...getData().providers.map(x=>makeOption(x.id,x.label)));
    provider.value=kindFor(p?.kind??'codex').provider;
    const typeOptions=(selected)=>{
      kind.replaceChildren(...getData().kinds.filter(k=>k.provider===provider.value).map(k=>makeOption(k.id,k.label)));
      if(selected)kind.value=selected;
    };
    typeOptions(p?.kind??'codex');provider.disabled=kind.disabled=!!p;
    label.value=p?.label??'';label.maxLength=60;label.placeholder='例如 工作助手';
    model.value=p?.model??'';model.maxLength=150;
    const preset=h('select'),presetField=field('模型 ID',preset),modelField=field('模型 ID',model);
    const modelFieldLabel=modelField.firstElementChild,custom='@custom';
    const effort=h('select'),effortField=field('推理强度',effort),effortHint=h('p','meta');
    let catalog=null,selectedEffort=p?.effort??'';
    let codexModelSelection=p?.kind==='codex'&&p.model?(kindFor('codex').models.includes(p.model)?p.model:custom):'';
    base.value=p?.base??'';base.placeholder='https://api.example.com/v1';base.maxLength=400;
    key.type='password';key.autocomplete='new-password';key.maxLength=4096;
    if(p?.hasSessionKey)key.placeholder='当前 Key 已暂存；留空保持';
    const clearKey=h('input');clearKey.type='checkbox';
    const region=h('select'),workspace=h('input'),modelChoices=h('datalist');
    modelChoices.id='cap-chat-model-presets';workspace.placeholder='例如 llm-abc123';workspace.maxLength=63;
    const qwen=kindFor('qwen');region.append(...Object.entries(qwen.regions).map(([code,name])=>makeOption(code,name)));
    const qwenFields=h('div','chat-qwen-fields');qwenFields.append(field('百炼区域',region),field('业务空间 ID',workspace));
    const currentEndpoint=p?.base?.match(/^https:\/\/([a-z0-9-]+)\.([a-z0-9-]+)\.maas\.aliyuncs\.com\//);
    if(currentEndpoint){workspace.value=currentEndpoint[1];region.value=currentEndpoint[2];}
    function autofill(){
      if(kind.value!=='qwen')return;
      const value=workspace.value.trim().toLowerCase();
      if(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)&&Object.hasOwn(qwen.regions,region.value))
        base.value=qwen.endpointTemplate.replace('{workspace}',value).replace('{region}',region.value);
      else if(base.value.includes('.maas.aliyuncs.com/'))base.value='';
    }
    workspace.oninput=autofill;region.onchange=autofill;
    const apiRow=h('div','chat-api-row'),keyField=field('API Key',key);
    const endpoint=field('接口地址',base),forget=field('清除本次会话凭据',clearKey);
    const codexGuide=h('div','chat-codex-guide');
    codexGuide.append(h('p','meta','使用本机 Codex 的登录状态和配置。如尚未登录，请在终端运行 codex login，然后重试。'));
    const cap=h('div','chat-capabilities'),result=h('p','chat-probe-result');result.hidden=true;result.setAttribute('role','status');
    const modelValue=()=>kind.value==='codex'&&preset.value!==custom?preset.value:model.value;
    const values=(requireCustom=false)=>{
      const selectedModel=modelValue().trim();
      if(requireCustom&&kind.value==='codex'&&preset.value===custom&&!selectedModel)throw Error('请填写自定义模型 ID');
      return {id:p?.id,provider:provider.value,kind:kind.value,label:label.value.trim()||sourceTitle(kind.value),
        model:selectedModel,base:base.value,key:key.value,clearKey:clearKey.checked,
        ...(kind.value==='codex'?{effort:effort.value}:{})};
    };
    async function probe(check){
      if(testing)return;
      const payload=check==='catalog'?{id:p?.id,kind:'codex',provider:provider.value,check}:{...values(check==='reply'),check};
      testing=true;onTesting(true);
      for(const c of dialog.querySelectorAll('button, input, select'))if(!c.disabled){c.dataset.probeLock='1';c.disabled=true;}
      result.hidden=false;result.dataset.phase='testing';set(result,check==='reply'?'正在等待模型测试回复…':check==='catalog'?'正在读取 Codex 模型目录…':'正在测试连接…');
      try{
        const report=await api('probe-draft',payload);
        if(check==='reply'&&report.replyVerified!==true)throw Error('未确认收到模型回复');
        result.dataset.phase=report.requiresAuth&&!report.signedIn?'waiting':'ok';
        if(check==='catalog'){
          if(!Array.isArray(report.models))throw Error('未收到有效模型目录');
          const previousModel=modelValue().trim();
          catalog=report.models;paintModelOptions(previousModel);modelControls();
          set(result,'已读取 '+catalog.length+' 个目录模型'+(report.truncated?'（结果达到读取上限）':'')+'。'+
            (report.requiresAuth&&!report.signedIn?'本机 Codex 尚未登录。':'')+'目录不验证账号推理权限。');
        }else if(check==='reply'||kind.value!=='codex')set(result,'测试通过，已收到模型回复。');
        else set(result,'已连接 Codex App Server'+(report.version?' · '+report.version:'')+'。'+
          (report.signedIn?'本机 Codex 已登录。':report.requiresAuth?'尚未登录，请在终端运行 codex login。':'当前配置不要求 OpenAI 登录。')+
          ' 此结果未验证所选模型能否回复。');
      }catch(e){result.dataset.phase='error';set(result,fmtError(e));}
      finally{
        testing=false;onTesting(false);for(const c of dialog.querySelectorAll('[data-probe-lock]')){delete c.dataset.probeLock;c.disabled=false;}
        await refresh(false);
      }
    }
    const test=control('测试连接',()=>probe('connection'));
    const testReply=control('测试模型回复',()=>probe('reply'));
    const testCatalog=control('读取模型列表',()=>probe('catalog'));
    const testGroup=h('div','chat-probe-buttons');testGroup.append(test,testCatalog,testReply);
    apiRow.append(keyField,testGroup);
    function paintModelOptions(current){
      const entries=catalog??kindFor('codex').models.map(id=>({id,label:id,offline:true}));
      const discoveredDefault=catalog?.find(x=>x.default);
      preset.replaceChildren(makeOption('','使用 Codex 默认模型'+(discoveredDefault?' · '+discoveredDefault.label:'')),
        ...entries.filter(x=>x.id!==custom).map(x=>makeOption(x.id,x.offline?x.id+'（离线预设）':x.label===x.id?x.id:x.label+' · '+x.id)),makeOption(custom,'自定义模型 ID…'));
      if(current!==undefined){
        if(current&&!entries.some(x=>x.id===current)){codexModelSelection=custom;model.value=current;}
        else codexModelSelection=current;
      }
      preset.value=codexModelSelection;
    }
    function modelControls(){
      const c=kind.value==='codex',modelId=modelValue().trim();
      presetField.hidden=!c;modelField.hidden=c&&preset.value!==custom;effortField.hidden=!c;effortHint.hidden=!c;
      set(modelFieldLabel,c?'自定义模型 ID':'模型 ID');
      if(!c)return;
      const item=catalog?.find(x=>x.id===modelId),available=item?.supportedEfforts??[];
      effort.replaceChildren(makeOption('','模型默认'+(item?.defaultEffort?' · '+effortName(item.defaultEffort):'')),
        ...available.map(v=>makeOption(v,effortName(v))));
      if(selectedEffort&&!available.includes(selectedEffort))
        effort.append(makeOption(selectedEffort,effortName(selectedEffort)+'（待目录确认）'));
      effort.value=selectedEffort;
      set(effortHint,!modelId?'使用 CLI 默认模型时，推理强度由 Codex 决定。':available.length?
        '强度选项由此模型的 Codex 目录提供。':catalog?'当前目录未列出这个模型的强度选项，可使用默认强度。':'读取模型列表后可选择支持的推理强度。');
    }
    effort.onchange=()=>{selectedEffort=effort.value;};
    model.addEventListener('input',()=>{if(kind.value==='codex'){selectedEffort='';modelControls();}});
    preset.onchange=()=>{
      codexModelSelection=preset.value;selectedEffort='';
      result.hidden=true;modelControls();
      if(preset.value===custom)model.focus();
    };
    function paint(){
      const selectedKind=kindFor(kind.value),c=kind.value==='codex',q=kind.value==='qwen';
      qwenFields.hidden=!q;endpoint.hidden=c;keyField.hidden=c;apiRow.classList.toggle('codex',c);
      codexGuide.hidden=!c;forget.hidden=c||!p?.hasSessionKey;
      model.placeholder=c?'填写你的 Codex 模型 ID':q?'选择示例，或填写已开通的模型 ID':'请填提供商要求的模型 ID';
      modelChoices.replaceChildren(...(q?selectedKind.models:[]).map(m=>makeOption(m,m)));
      if(q)model.setAttribute('list',modelChoices.id);else model.removeAttribute('list');
      if(c)paintModelOptions();
      modelControls();testReply.hidden=testCatalog.hidden=!c;
      base.placeholder=q?'按区域和业务空间生成，也可粘贴百炼接口':'https://api.example.com/v1';
      set(hint,c?'读取列表只获取目录，不发送对话。测试连接会启动 App Server 并检查登录；只有测试模型回复才发送一条短消息，可能消耗用量。':q?
        '请使用同一区域的百炼 API Key。测试会发送短消息，可能产生费用。':
        '地址可填基础地址或完整 Chat Completions 接口。测试会发送短消息，可能产生费用。');
      cap.replaceChildren(...selectedKind.capabilities.map(t=>h('span','',t)));
      result.hidden=true;
    }
    const reset=()=>{label.value='';model.value='';base.value='';key.value='';codexModelSelection='';selectedEffort='';paint();};
    kind.onchange=reset;
    provider.onchange=()=>{typeOptions();reset();};
    body.addEventListener('input',()=>{if(!testing)result.hidden=true;});
    paint();
    const save=control('保存',async()=>{
      const id=await api('save',values(true));
      await onSaved(id);
      dialog.close();await refresh(true);
    },'primary');
    if(p){
      footer.append(control('移除连接',()=>{
        let confirm=footer.querySelector('.chat-remove-confirm');
        if(confirm){confirm.focus();return;}
        confirm=control('确认移除',async()=>{
          await api('remove',p.id);
          await onRemoved(p.id);
          dialog.close();await refresh(true);
        },'chat-remove-confirm');footer.prepend(confirm);confirm.focus();
      },'chat-remove'));
    }
    footer.append(control('取消',()=>dialog.close()),save);
    const identity=h('div','chat-source-fields');identity.append(field('供应商',provider),field('接入类型',kind));
    body.append(identity,field('连接名称',label),qwenFields,endpoint,presetField,modelField,effortField,effortHint,modelChoices,apiRow,forget,
      hint,result,codexGuide,cap);
    dismiss.title='关闭设置（未保存的修改会丢弃）';
  }
  return {showConnections,edit};
}
