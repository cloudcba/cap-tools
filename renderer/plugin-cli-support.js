const levelLabel={
  supported:'CLI 已支持',partial:'CLI 部分支持','csv-required':'CLI 可传 CSV','workflow-only':'CLI 仅流程',none:'CLI 暂不支持'
};
const commandModes=new Map([
  ['standalone','可直接运行'],['csv-file','需要 CSV'],['workflow-only','仅流程调用'],['desktop-only','仅界面']
]);
const authorizationLabels=new Map([
  ['local-default','本机 CLI 默认开放'],['cli-denied','已明确关闭'],['authorized','已授权'],['local-direct','已授权 · 本机直调'],['not-authorized','未授权'],['not-applicable','不适用']
]);
const desktopReasons={
  'plugin-database':'读写插件 SQLite，需要由桌面管理数据和权限。',
  'desktop-confirmation':'此操作需要桌面确认。',
  'file-picker':'必须由用户在桌面选择文件或目录。',
  'interactive-credentials':'实时查询凭据不通过插件 CLI 传入。',
  'desktop-export':'桌面保存文件；CLI 可用 encode-png 导出小图数据。',
  'foreground-model':'调用系统模型需要在插件页面确认。',
  'not-declared':'此命令没有声明 CLI 接口。',
  'not-eligible':'当前运行环境或命令不支持独立调用。'
};
const availabilityLabels={
  'disabled':'插件已停用','plugin-cli-off':'插件 CLI 已关闭',
  'protected':'运行待核对','bridge-off':'本机 CLI 未连接','local-direct-off':'本机 CLI 未连接'
};
function element(tag,cls,text){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text)node.textContent=text;
  return node;
}
function action(text,fn,label){
  const button=element('button','text-action',text);
  button.type='button';
  if(label)button.setAttribute('aria-label',label);
  button.addEventListener('click',fn);
  return button;
}
export function pluginCliLabel(plugin){
  const info=plugin.cliSupport;
  return info?.version===plugin.active&&Object.hasOwn(levelLabel,info?.level)?levelLabel[info.level]:'CLI 未知';
}
export function pluginCliSupport(plugin,{openAgent,setCliEnabled,copyExample}={}){
  const info=plugin.cliSupport;
  if(!info||info.version!==plugin.active||!Object.hasOwn(levelLabel,info.level)||!Array.isArray(info.commands))return null;
  const body=element('div','plugin-cli-detail');
  body.append(element('p','meta','能力和授权按当前版本 v'+info.version+' 显示。插件声明且支持的 CLI 命令默认开放；流程和计划仍按原授权。'));
  const policy=element('div','plugin-cli-switches');
  const global=element('div','plugin-cli-switch');
  global.append(element('span','meta','全局 CLI · '+(info.globalEnabled?(info.bridgeEnabled?'已开启':'已开启 · 未连接'):'已关闭')));
  if(openAgent)global.append(action('前往开放 CLI',()=>openAgent()));
  policy.append(global);
  if(info.level!=='none'){
    const local=element('div','plugin-cli-switch');
    local.append(element('span','meta','此插件的 CLI · '+(info.cliEnabled?'已开启':'已关闭')));
    if(setCliEnabled){
      const toggle=action(info.cliEnabled?'关闭此插件的 CLI':'开启此插件的 CLI',async()=>{
        toggle.disabled=true;
        try{await setCliEnabled(!info.cliEnabled);}finally{toggle.disabled=false;}
      });
      local.append(toggle);
    }
    policy.append(local);
  }
  body.append(policy);
  if(!info.pluginEnabled)body.append(element('p','meta','插件已停用，当前不能调用。'));
  else if(info.commands.some(c=>c.availability==='protected'))body.append(element('p','meta','运行暂时受保护，请先在工作台核对上次执行结果。'));
  const list=element('ul','plugin-cli-commands');
  for(const c of info.commands){
    const row=element('li','plugin-cli-command'),name=c.title||c.id;
    const title=element('span','',name);
    title.append(element('code','meta',c.id));
    const facts=element('div','plugin-cli-command-facts');
    facts.append(element('span','plugin-cli-mode',commandModes.get(c.mode)??'能力未知'),
      element('span','meta','授权：'+(authorizationLabels.get(c.authorization)??'状态未知')));
    if(availabilityLabels[c.availability])facts.append(element('span','meta',availabilityLabels[c.availability]));
    if(c.mode==='desktop-only'&&desktopReasons[c.reason])facts.append(element('span','meta',desktopReasons[c.reason]));
    const actions=element('div','plugin-cli-command-actions');
    if(openAgent&&info.pluginEnabled&&['not-authorized','cli-denied'].includes(c.authorization)){
      actions.append(action('去授权',()=>openAgent({commandId:c.id,version:info.version}),'前往授权 '+name));
    }
    if(copyExample&&['standalone','csv-file'].includes(c.mode)){
      actions.append(action('复制调用示例',()=>copyExample(c.id),'复制调用示例 '+name));
    }
    if(actions.childElementCount)facts.append(actions);
    row.append(title,facts);list.append(row);
  }
  if(info.commands.length)body.append(list);
  if(info.level==='none')body.append(element('p','meta','当前版本未开放 CLI 调用。界面内可用不等于外部 Agent 可调用。'));
  return body;
}
