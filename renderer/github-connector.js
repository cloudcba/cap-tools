const h=(tag,cls,content)=>{
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(content!=null)el.textContent=content;
  return el;
};
const date=value=>{
  if(!value)return '未公开';
  const parsed=new Date(value);
  return Number.isFinite(parsed.getTime())?new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short'}).format(parsed):'未公开';
};
const count=value=>value==null?'未公开':new Intl.NumberFormat('zh-CN').format(value);
const datum=(title,value,url=false)=>{
  const el=h('div','github-datum');
  el.append(h('dt','',title),h('dd','',url?null:value));
  if(url)el.lastChild.append(h('code','github-uri',value));
  return el;
};

export function renderGithubConnector(panel,{notify,back}={}){
  const root=h('section','github-connector'),head=h('header','github-intro');
  if(back){const b=h('button','text-action github-back','返回连接器');b.type='button';b.onclick=back;head.append(b);}
  head.append(h('span','github-kicker','插件管理 / 连接器'),h('h1','','GitHub'),h('p','meta','查看公开仓库概况和最新正式发布，无需登录，也不会修改仓库。'));
  const form=h('form','github-query');
  const label=h('label','github-field'),input=h('input');
  input.name='repository';input.autocomplete='off';input.spellcheck=false;input.maxLength=140;input.required=true;input.placeholder='例如 octocat/Hello-World';
  label.append(h('span','','公开仓库（owner/repository）'),input);
  const button=h('button','primary','查询仓库');button.type='submit';
  form.append(label,button);
  const status=h('p','github-status');status.setAttribute('role','status');status.hidden=true;
  const results=h('section','github-result');results.hidden=true;
  root.append(head,form,status,results);panel.append(root);
  let busy=false;
  function showInfo(info){
    results.hidden=false;
    const about=h('header','github-summary'),title=h('h2','',info.fullName);
    about.append(h('span','github-kicker','公开仓库'),title);
    if(info.archived||info.fork)about.append(h('p','meta',[info.archived?'已归档':'',info.fork?'派生仓库':''].filter(Boolean).join(' · ')));
    about.append(h('p','',info.description||'此仓库未提供简介。'));
    const data=h('dl','github-metadata');
    data.append(datum('默认分支',info.defaultBranch||'未公开'),datum('主要语言',info.language||'未公开'),
      datum('Stars',count(info.stars)),datum('Forks',count(info.forks)),datum('待处理 Issues / PR',count(info.openIssues)),
      datum('许可证',info.license||'未声明'),datum('最近推送',date(info.pushedAt)),datum('仓库地址',info.url,true));
    const latest=h('section','github-release');
    latest.append(h('h3','','最新正式发布'));
    if(info.releaseStatus==='available'){
      const r=info.release,meta=h('p','meta',date(r.publishedAt));
      latest.append(h('strong','',(r.title&&r.title!==r.tag?r.title+' · ':'')+r.tag),meta);
      if(r.url)latest.append(h('code','github-uri',r.url));
    }else{
      latest.append(h('p','meta',info.releaseStatus==='none'?'此仓库没有正式发布。':info.releaseStatus==='limited'?'GitHub 已限流，暂无法查询发布。':'暂时无法查询发布，仓库概况仍可查看。'));
    }
    results.replaceChildren(about,data,latest);
  }
  form.onsubmit=async event=>{
    event.preventDefault();
    if(busy||!input.value.trim())return;
    busy=true;button.disabled=true;input.readOnly=true;
    status.hidden=false;status.classList.remove('is-error');status.textContent='正在查询 GitHub 公开仓库…';results.hidden=true;
    try{
      const info=await globalThis.host['github-public-repo'](input.value.trim());
      if(!root.isConnected)return;
      showInfo(info);status.textContent='已取得公开仓库信息。';
    }catch(error){
      if(!root.isConnected)return;
      const message=String(error?.message??'查询失败').replace(/^Error invoking remote method '[^']+': Error: /,'');
      status.classList.add('is-error');status.textContent=message;
      notify?.(message);
    }finally{busy=false;button.disabled=false;input.readOnly=false;}
  };
}
