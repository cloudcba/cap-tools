const h=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
const field=(name,node)=>{const l=h('label',undefined,'chat-field');l.append(h('span',name),node);return l;};
const select=()=>h('select',undefined,'field');
const option=(value,label)=>Object.assign(h('option',label),{value});
const placeholder=(node,label,entries=[])=>node.replaceChildren(option('',label),...entries.map(([k,v])=>option(k,v)));
const remembered=new Map();
const errorText=e=>String(e?.message??e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'').slice(0,300);

export async function openInsight(container,{conversationId,afterDraft,onClose,onContext,canDraft=true,initialDraft=false}={}){
  const host=(name,...args)=>globalThis.host['insight-'+name](...args);
  const pane=h('section',undefined,'insight-pane insight-content');
  pane.setAttribute('aria-label','AI Insight 数据源');
  const isMounted=()=>pane.isConnected&&pane.parentElement===container;
  const header=h('div',undefined,'insight-head');
  const intro=h('div',undefined,'insight-intro');
  intro.append(h('p','AI INSIGHT / OPEN API','chat-eyebrow'),h('h2','数据源'));
  const closeButton=h('button','关闭', 'insight-close');closeButton.type='button';
  function close(){
    if(!isMounted())return;
    key.value='';pane.remove();onClose?.();
  }
  closeButton.onclick=close;
  intro.append(closeButton);
  header.append(intro,h('p','使用当前账号的访问范围。连接凭据和查询结果不会发送给模型。','meta'));
  const announce=h('p','正在加载连接状态…','insight-status');announce.setAttribute('role','status');
  const connection=h('section',undefined,'insight-section');
  const addr=h('input',undefined,'field');addr.type='url';addr.placeholder='https://insight.example.com';addr.autocomplete='off';
  const key=h('input',undefined,'field');key.type='password';key.autocomplete='off';key.placeholder='仅保存在本次应用会话';
  const catalog=h('section',undefined,'insight-section');catalog.hidden=true;
  const project=select(),source=select(),table=select();
  const selectors=h('div',undefined,'insight-selectors');
  selectors.append(field('项目',project),field('数据源',source),field('数据表',table));
  const fields=h('div',undefined,'insight-fields');
  const question=h('textarea',undefined,'field');question.rows=2;question.maxLength=2500;question.placeholder='例如：按月份汇总订单数量';
  const sql=h('textarea',undefined,'field');sql.rows=5;sql.maxLength=6000;sql.spellcheck=false;sql.placeholder='SELECT ...';
  const draftBox=h('section',undefined,'insight-section');draftBox.hidden=true;
  const queryBox=h('section',undefined,'insight-section');queryBox.hidden=true;
  const results=h('div',undefined,'insight-results');results.setAttribute('aria-live','polite');
  let busy=false,state={},sources=[],schema=null, contextSignature;
  const note=(value,error=false)=>{announce.textContent=value;announce.dataset.error=error?'1':'';};
  const binding=()=>({project:project.value,source:source.value,table:table.value});
  function reportContext(value){
    if(!isMounted())return;
    const signature=value?JSON.stringify(value):null;
    if(signature===contextSignature)return;
    contextSignature=signature;onContext?.(value);
  }
  function remember(){
    if(!conversationId)return;
    remembered.delete(conversationId);
    if(!project.value)return;
    remembered.set(conversationId,{epoch:state.epoch,...binding()});
    while(remembered.size>24)remembered.delete(remembered.keys().next().value);
  }
  function action(title,fn,style){
    const b=h('button',title,style);b.type='button';
    b.onclick=()=>{void run(fn);};return b;
  }
  async function run(fn){
    if(busy||!isMounted())return;
    busy=true;paint();
    try{await fn();}
    catch(e){
      if(!isMounted())return;
      note(errorText(e),true);
      try{
        const fresh=await host('state');
        if(!isMounted())return;
        if(!fresh.connected||(state.epoch!==undefined&&fresh.epoch!==state.epoch)){
          state=fresh;resetCatalog();
          if(state.connected){addr.value=state.url;await loadProjects({report:false});}
        }
      }catch{/* report original failure */}
    }finally{busy=false;if(isMounted())paint();}
  }
  function resetSelection(){
    fields.replaceChildren();results.replaceChildren();schema=null;sql.value='';question.value='';reportContext(null);
  }
  function resetCatalog(){
    sources=[];resetSelection();
    for(const [n,msg] of [[project,'选择项目'],[source,'先选择项目'],[table,'先选择数据源']])placeholder(n,msg);
  }
  async function loadProjects({report=true}={}){
    resetCatalog();
    const rows=await host('projects');
    if(!isMounted())return;
    placeholder(project,rows.length?'选择项目':'没有可访问的项目',rows.map(x=>[x.id,x.name]));
    if(report)note(state.query?'已连接 · 具有 SQLite 只读查询范围':'已连接 · 可查看结构，当前令牌没有只读执行范围');
    const last=remembered.get(conversationId);
    if(!last||last.epoch!==state.epoch)return;
    if(rows.some(x=>x.id===last.project)){
      project.value=last.project;await pickProject();
      if(!isMounted())return;
      if(sources.some(x=>x.id===last.source)){
        source.value=last.source;await pickSource();
        if(!isMounted())return;
        if([...table.options].some(x=>x.value&&x.value===last.table)){
          table.value=last.table;await pickTable();
          if(!isMounted())return;
        }
      }
    }
    remember();
    return Boolean(schema&&last.project===project.value&&last.source===source.value&&last.table===table.value);
  }
  function paint(){
    const selected=sources.find(x=>x.id===source.value),readable=state.query&&selected?.type==='SQLite';
    catalog.hidden=!state.connected;draftBox.hidden=!schema;queryBox.hidden=!selected;
    for(const n of [addr,key,project,source,table,question,sql])n.disabled=busy;
    source.disabled||=!project.value;table.disabled||=!source.value;
    connection.classList.toggle('insight-connected',Boolean(state.connected));
    connect.hidden=state.connected;addr.disabled||=state.connected;key.disabled||=state.connected;
    keyField.hidden=Boolean(state.connected);connectionHint.hidden=Boolean(state.connected);
    disconnect.hidden=!state.connected;disconnect.disabled=busy;
    connect.disabled=busy;preview.disabled=busy||!readable||!schema;
    draft.disabled=busy||!schema||!conversationId||!canDraft||!question.value.trim();
    fromChat.disabled=busy||!conversationId||!schema;query.disabled=busy||!readable||!sql.value.trim();
    queryHint.textContent=readable?'最多读取 '+(state.queryMaxRows??50)+' 行。执行前必须确认，结果仅在此处显示。':'执行需 SQLite 数据源及 sql:read 集成授权；起草不等于执行。';
  }
  function present(result,title){
    if(!isMounted())return;
    const status=h('p',title+' · 显示 '+result.rowCount+' 行'+(result.truncated?' · 服务提示还有更多结果，不是全量':'') ,'meta');
    const grid=h('table'),thead=h('thead'),head=h('tr'),body=h('tbody');
    for(const c of result.columns){const th=h('th',c);th.scope='col';head.append(th);}
    for(const r of result.rows){const row=h('tr');for(const c of r)row.append(h('td',c===null?'NULL':String(c)));body.append(row);}
    thead.append(head);grid.append(thead,body);
    const wrap=h('div',undefined,'insight-table');wrap.append(grid);results.replaceChildren(status,wrap);
  }
  const connect=action('测试并连接',async()=>{
    const token=key.value;key.value='';
    const fresh=await host('connect',{url:addr.value,token});
    if(!isMounted())return;
    state=fresh;addr.value=state.url;await loadProjects();
  },'primary');
  const disconnect=action('断开连接',async()=>{
    const fresh=await host('disconnect');
    remembered.clear();
    if(!isMounted())return;
    state=fresh;resetCatalog();note('令牌已从本次应用会话清除。');
  });
  const preview=action('读取 5 行预览',async()=>{
    if(!state.query||!schema)return;
    results.replaceChildren();
    present(await host('preview',project.value,source.value,table.value),'表预览');
  });
  const draft=action('发给当前模型起草',async()=>{
    if(!schema||!conversationId||!canDraft||!question.value.trim())return;
    await host('draft',conversationId,{...binding(),question:question.value});
    if(!isMounted())return;
    note('已提交给当前模型起草 SQL，未执行查询。');
    await afterDraft?.();
  },'primary');
  async function loadDraft(){
    if(!schema||!conversationId)return;
    const result=await host('load-draft',conversationId,binding());
    if(!isMounted())return;
    sql.value=result;note('已载入草稿，尚未执行。');
  }
  const fromChat=action('载入上一条 SQL 草稿',loadDraft);
  const query=action('审核并执行',async()=>{
    if(!state.query||!sql.value.trim()||sources.find(x=>x.id===source.value)?.type!=='SQLite')return;
    results.replaceChildren();
    const result=await host('query',{project:project.value,source:source.value,sql:sql.value});
    if(!isMounted())return;
    if(result)present(result,'只读查询');
    else note('已取消，未执行查询。');
  },'primary');
  const queryHint=h('p',undefined,'meta');
  const keyField=field('集成令牌',key);
  const connectionHint=h('p','使用 AI Insight Open API 的集成令牌，不是数据库密码。不要把令牌发到聊天。','meta');
  connection.append(h('h3','连接 AI Insight'),field('服务地址',addr),keyField,connectionHint,connect,disconnect);
  catalog.append(h('h3','选择项目与表'),selectors,fields,preview);
  draftBox.append(h('h3','起草 SQL'),field('查询需求',question),
    h('p',conversationId&&canDraft?'点击后只发送所选表的字段名、类型和你的问题，不发送预览行。该轮问答不写入 SQLite。':'请在此对话中先选择一个模型，再从这里起草。','meta'),draft);
  queryBox.append(h('h3','检查查询'),queryHint,field('SQL（可先编辑）',sql),h('div',undefined,'insight-actions'));
  queryBox.lastElementChild.append(fromChat,query);
  pane.append(header,announce,connection,catalog,draftBox,queryBox,results);
  pane.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!event.defaultPrevented&&!event.isComposing){
      event.preventDefault();event.stopPropagation();close();
    }
  });
  for(const n of [question,sql])n.oninput=paint;
  async function pickProject(){
    placeholder(source,'选择数据源');placeholder(table,'先选择数据源');resetSelection();sources=[];
    if(!project.value)return;
    const values=await host('sources',project.value);
    if(!isMounted())return;
    sources=values;
    placeholder(source,sources.length?'选择数据源':'没有可访问的数据源',sources.map(s=>[s.id,s.name+' · '+s.type]));
  }
  async function pickSource(){
    placeholder(table,'选择数据表');resetSelection();
    if(!source.value)return;
    const values=await host('tables',project.value,source.value);
    if(!isMounted())return;
    placeholder(table,values.length?'选择数据表':'没有可访问的数据表',values.map(t=>[t.name,t.name]));
  }
  async function pickTable(){
    resetSelection();
    if(!table.value)return;
    const value=await host('describe',project.value,source.value,table.value);
    if(!isMounted())return;
    schema=value;
    for(const c of schema.columns)fields.append(h('span',c.name+(c.type?' · '+c.type:''),'chat-capability'));
    reportContext({table:table.value,sourceName:sources.find(x=>x.id===source.value)?.name??''});
  }
  function onSelect(pick){
    return ()=>{void run(async()=>{
      // A new selection deliberately supersedes any older source binding even
      // when the new schema cannot be loaded.
      remembered.delete(conversationId);
      await pick();
      if(isMounted())remember();
    });};
  }
  project.onchange=onSelect(pickProject);
  source.onchange=onSelect(pickSource);
  table.onchange=onSelect(pickTable);
  resetCatalog();container.replaceChildren(pane);closeButton.focus({preventScroll:true});
  await run(async()=>{
    const fresh=await host('state');
    if(!isMounted())return;
    state=fresh;
    if(!state.connected){reportContext(null);note('连接后可查看已授权的项目数据源。');return;}
    addr.value=state.url;
    const restored=await loadProjects();
    if(!isMounted()||!initialDraft)return;
    if(!restored){note('请先选中起草 SQL 时使用的项目、数据源和表，再载入草稿。');return;}
    await loadDraft();
  });
  if(isMounted()&&initialDraft&&sql.value)sql.focus({preventScroll:true});
}
