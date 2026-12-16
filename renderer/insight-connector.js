import {h,field,fmtError,makeOption} from './chat-dom.js';
import {insightConnectorStatus} from './connector-directory.js';
export async function renderInsightConnector(panel,{notify,back}={}){
  const api=(op,...args)=>globalThis.host['insight-'+op](...args);
  const root=h('section','github-connector'),heading=h('header','github-intro'),status=h('p','github-status');
  status.setAttribute('role','status');status.hidden=true;
  const button=(caption,fn)=>{const b=h('button','',caption);b.type='button';b.onclick=fn;return b;};
  if(back){const ret=button('返回连接器',back);ret.className='text-action github-back';heading.append(ret);}
  heading.append(h('span','github-kicker','插件管理 / 连接器'),h('h1','','AI Insight'),h('p','meta','使用 Open API 集成令牌，只读查看你可访问的项目和数据源。令牌仅保留在本次工作台会话。'));
  const readiness=h('p','meta');heading.append(readiness);
  const form=h('form','github-query'),url=h('input'),token=h('input'),save=h('button','primary','测试并连接');
  url.type='url';url.required=true;url.placeholder='https://insight.example';
  token.type='password';token.required=true;token.autocomplete='off';token.maxLength=8192;
  form.append(field('服务地址',url),field('集成令牌',token),save);
  const connected=h('div','github-result'),header=h('div','github-summary'),detail=h('p','meta');
  const project=h('select'),results=h('ul'),actions=h('div','toolbar');
  const refresh=button('读取授权项目',()=>run(loadProjects)),disconnect=button('断开连接',()=>run(async()=>{
    state=await api('disconnect');clear();paint();message('已断开。');
  }));
  actions.append(refresh,disconnect);header.append(detail,actions,field('授权项目',project),h('h3','','数据源'),results);connected.append(header);
  root.append(heading,status,form,connected);panel.append(root);
  let state=null,busy=false;
  function message(value,error=false){
    status.hidden=!value;status.classList.toggle('is-error',error);status.textContent=value;
    if(error)notify?.(value);
  }
  function paint(){
    form.hidden=!!state?.connected;connected.hidden=!state?.connected;
    const connection=insightConnectorStatus(state);
    readiness.textContent=connection.label+' · '+connection.next;
    detail.textContent=state?.connected?state.url:'';
    save.disabled=refresh.disabled=disconnect.disabled=project.disabled=busy||!state;
  }
  function clear(){project.replaceChildren(makeOption('','选择项目'));results.replaceChildren();}
  async function run(fn){
    if(busy||!root.isConnected)return;
    busy=true;paint();message('');
    try{await fn();}catch(e){
      if(!root.isConnected)return;
      // Host invalidates expired tokens. Re-read its local snapshot before
      // painting so the reconnect form becomes available immediately.
      const wasConnected=state?.connected;
      try{state=await api('state');}catch{/* Retain the last successfully read local snapshot. */}
      if(root.isConnected){
        if(wasConnected&&state?.connected===false)clear();
        message(fmtError(e),true);
      }
    }finally{busy=false;if(root.isConnected)paint();}
  }
  async function loadProjects(){
    clear();
    const list=await api('projects');
    if(!root.isConnected)return;
    for(const row of list)project.append(makeOption(row.id,row.name));
    if(!list.length)message('当前令牌没有可见项目。');
  }
  project.onchange=()=>run(async()=>{
    const id=project.value;results.replaceChildren();if(!id)return;
    const rows=await api('sources',id);
    if(!root.isConnected||project.value!==id)return;
    for(const row of rows)results.append(h('li','',row.name+(row.type?' · '+row.type:'')));
    if(!results.children.length)results.append(h('li','meta','此项目没有可见数据源。'));
  });
  form.onsubmit=e=>{e.preventDefault();void run(async()=>{
    const credentials={url:url.value,token:token.value};token.value='';
    state=await api('connect',credentials);paint();await loadProjects();
  });};
  clear();paint();
  await run(async()=>{state=await api('state');if(root.isConnected)url.value=state.url||'';});
}
