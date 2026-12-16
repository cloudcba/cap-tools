import {h,field,fmtError,makeOption} from './chat-dom.js';

const fill=(input,label,rows,selectValue)=>input.replaceChildren(makeOption('',label),
  ...rows.map(row=>makeOption(selectValue(row),row.name)));

export function openChatConnectorPicker({id,api,modal,dialog,control,origin,stillCurrent,onAttach}){
  const {body,footer,dismiss}=modal('引用连接器','只读取你选中的公开仓库或授权表结构。预览后添加，按发送才交给当前模型；本轮问答不保存。',origin);
  const provider=h('select');
  provider.append(makeOption('','选择连接器'),makeOption('github','GitHub · 公开仓库'),makeOption('insight','AI Insight · 表结构'));
  const repo=h('input');repo.type='text';repo.placeholder='owner/repo';repo.maxLength=256;repo.autocomplete='off';
  const githubFields=field('公开仓库',repo);
  const project=h('select'),source=h('select'),table=h('select');
  const insightFields=h('div','chat-connector-fields');
  const tip=h('p','meta','选择连接器不会读取外部信息。');tip.setAttribute('role','status');
  const preview=h('pre','chat-reference-preview');preview.tabIndex=0;preview.hidden=true;
  preview.setAttribute('aria-label','本轮将发送的连接器摘要');
  let pending=null,busy=false,using=false;
  const alive=()=>dialog.open&&body.isConnected&&stillCurrent();
  const cancelPending=()=>{
    if(pending)void api('chat-reference-cancel',id,pending.token).catch(()=>{});
    pending=null;preview.textContent='';preview.hidden=true;
  };
  const paint=()=>{
    const isGit=provider.value==='github',isInsight=provider.value==='insight';
    githubFields.hidden=!isGit;insightFields.hidden=!isInsight;
    provider.disabled=repo.disabled=busy;
    projects.disabled=busy;
    project.disabled=busy||project.options.length<2;
    source.disabled=busy||source.options.length<2;
    table.disabled=busy||table.options.length<2;
    load.hidden=!isGit&&!isInsight;
    load.disabled=busy||!(isGit?repo.value.trim():project.value&&source.value&&table.value);
    use.disabled=busy||!pending;
    cancel.disabled=dismiss.disabled=using;
  };
  async function run(work){
    if(busy||!alive())return;
    cancelPending();busy=true;tip.textContent='正在读取…';paint();
    try{await work();}
    catch(e){if(alive())tip.textContent=fmtError(e);}
    finally{busy=false;if(alive())paint();}
  }
  const resetSources=()=>fill(source,'选择数据源',[],row=>row.id);
  const resetTables=()=>fill(table,'选择表',[],row=>row.name);
  const resetInsight=()=>{fill(project,'选择项目',[],row=>row.id);resetSources();resetTables();};
  const projects=control('读取授权项目',()=>run(async()=>{
    resetInsight();
    const state=await api('insight-state');
    if(!alive())return;
    if(!state.connected){tip.textContent='请先在「插件管理 → 连接器 → AI Insight」连接，再回来读取项目。';return;}
    const rows=await api('insight-projects');
    if(!alive())return;
    fill(project,'选择项目',rows,row=>row.id);
    tip.textContent=rows.length?'请选择一个授权项目。':'当前连接没有可见项目。';
  }));
  insightFields.append(projects,field('授权项目',project),field('数据源',source),field('数据表',table));
  project.onchange=()=>{
    resetSources();resetTables();
    if(!project.value){cancelPending();paint();return;}
    void run(async()=>{
      const rows=await api('insight-sources',project.value);if(!alive())return;
      fill(source,'选择数据源',rows,row=>row.id);
      tip.textContent=rows.length?'请选择数据源。':'此项目没有可见数据源。';
    });
  };
  source.onchange=()=>{
    resetTables();
    if(!source.value){cancelPending();paint();return;}
    void run(async()=>{
      const rows=await api('insight-tables',project.value,source.value);if(!alive())return;
      fill(table,'选择表',rows,row=>row.name);
      tip.textContent=rows.length?'选表后可预览字段，不读取数据行。':'此数据源没有可见表。';
    });
  };
  const invalidate=()=>{cancelPending();tip.textContent='点击预览后才读取所选信息。';paint();};
  table.onchange=invalidate;repo.oninput=invalidate;
  provider.onchange=()=>{
    cancelPending();resetInsight();
    tip.textContent=provider.value==='insight'?'点击「读取授权项目」开始。':
      provider.value==='github'?'输入 owner/repo，点击预览后才访问 GitHub。':'选择连接器不会读取外部信息。';paint();
  };
  const load=control('读取预览',()=>run(async()=>{
    const request=provider.value==='github'?{provider:'github',repo:repo.value.trim()}:
      {provider:'insight',project:project.value,source:source.value,table:table.value};
    const result=await api('chat-connector-prepare',id,request);
    if(!alive()){
      void api('chat-reference-cancel',id,result.token).catch(()=>{});return;
    }
    pending=result;preview.textContent=result.text;preview.hidden=false;
    tip.textContent='仅下方内容会随本轮发送。添加会替换本轮已有文件或引用。';
  }));
  const cancel=control('取消',()=>dialog.close());
  const use=control('添加到本轮',async()=>{
    if(!pending||busy||!alive())return;
    using=busy=true;paint();
    try{
      const result=await api('chat-reference-use',id,pending.token);
      if(!alive()){await api('chat-detach',id,result.token);return;}
      pending=null;
      onAttach(result,id);dialog.close();
    }catch(e){if(alive()){cancelPending();tip.textContent=fmtError(e);}}
    finally{using=busy=false;if(alive())paint();}
  },'primary');
  const prevent=event=>{if(using)event.preventDefault();};
  dialog.addEventListener('cancel',prevent);
  dialog.addEventListener('close',()=>{
    dialog.removeEventListener('cancel',prevent);
    cancelPending();
  },{once:true});
  body.append(field('连接器',provider),githubFields,insightFields,tip,preview);
  footer.append(cancel,load,use);
  resetInsight();paint();provider.focus();
}
