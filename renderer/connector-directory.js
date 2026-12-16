import {icon} from './icons.js';

// Static metadata is inexpensive to discover; implementations load only on open.
export const connectorDirectory=Object.freeze([
  Object.freeze({id:'feishu',name:'飞书 / Lark',kind:'官方 CLI · 应用机器人',symbol:'environment',
    description:'以应用机器人身份发送群消息，发送前由你核对目标和正文。',action:'管理连接',
    open:async()=> (await import('./feishu.js')).renderFeishuConnector}),
  Object.freeze({id:'github',name:'GitHub',kind:'公开仓库 · 只读',symbol:'workshop',
    description:'查看公开仓库、默认分支和最新正式发布。不查询私有仓库。',action:'查询公开仓库',
    open:async()=> (await import('./github-connector.js')).renderGithubConnector}),
  Object.freeze({id:'insight',name:'AI Insight',kind:'Open API · 只读',symbol:'database',
    description:'查看已授权的项目和数据源，不写入数据。令牌仅保留在本次会话。',action:'管理连接',
    open:async()=> (await import('./insight-connector.js')).renderInsightConnector})
]);

const badge=(tone,label,next)=>({tone,label,next});
const checking=badge('neutral','检查本机状态…','不访问外部服务。');
const unverified=badge('neutral','状态待确认','打开详情查看配置和可用操作。');

// These snapshots describe local configuration only. No automatic probes of
// external endpoints, subprocess launches, or user-visible writes.
export function feishuConnectorStatus(state,auth,verified){
  if(!state||typeof state.cliPath!=='string')return unverified;
  if(!state.cliPath)return badge('attention','未配置 CLI',state.cliInstallable?'安装官方 CLI 后开始机器人认证。':'连接已有的官方 CLI。');
  if(['starting','authorize'].includes(auth?.status))return badge('attention','等待认证','在官方页面完成认证后返回。');
  const result=verified===undefined?auth?.result:verified;
  if(result?.botReady===true)return badge('positive','本机凭证已检出','发送还需目标群和消息权限，发送前会再次核对。');
  if(result?.botReady===false||auth?.status==='failed')return badge('attention','机器人认证未就绪','检查官方 CLI 的应用配置或重新认证。');
  return badge('neutral','已配置 · 尚未检测','打开详情，选择「检测连接」检查本机凭证。');
}
export function insightConnectorStatus(state){
  if(typeof state?.connected!=='boolean')return unverified;
  return state.connected?badge('positive','本会话已连接','读取授权项目时会再次检验令牌。'):
    badge('attention','未连接','输入服务地址和集成令牌，测试后连接。');
}
export async function connectorStatus(id,host=globalThis.host){
  if(id==='github')return badge('neutral','无需登录','输入公开仓库名称，仅在查询时访问 GitHub。');
  try{
    if(id==='feishu'){
      let auth=null;
      const state=await host['feishu-state']();
      if(state?.cliPath&&typeof host['feishu-cli-auth-state']==='function'){
        try{auth=await host['feishu-cli-auth-state']();}catch{/* Configuration can still be shown. */}
      }
      return feishuConnectorStatus(state,auth);
    }
    if(id==='insight')return insightConnectorStatus(await host['insight-state']());
  }catch{/* Never display raw errors or credential/configuration fields in the overview. */}
  return unverified;
}

const element=(tag,className,text)=>{
  const el=document.createElement(tag);
  if(className)el.className=className;
  if(text!==undefined)el.textContent=text;
  return el;
};
export function renderConnectorDirectory(panel,{open,host=globalThis.host}={}){
  const head=element('div','library-head');
  head.append(element('h2','','连接器'),element('span','muted','查看可用动作和当前连接状态'));
  const grid=element('div','capability-connectors');
  panel.append(head,grid);
  for(const {id,name,kind,symbol,description,action} of connectorDirectory){
    const card=element('article','capability-connector-card'),mark=element('div','capability-connector-icon '+id);
    const content=element('div','capability-connector-copy');
    mark.append(icon(symbol));
    content.append(element('h3','',name),element('p','meta',kind),element('p','capability-connector-description',description));
    const footer=element('div','capability-connector-foot'),status=element('div','capability-connector-status');
    status.setAttribute('role','status');
    const label=element('span','capability-connector-state'),next=element('p','meta');
    function paint(value){label.dataset.tone=value.tone;label.textContent=value.label;next.textContent=value.next;}
    status.append(label,next);paint(checking);
    const button=element('button','capability-connector-open');
    button.type='button';button.setAttribute('aria-label',action+'：'+name);
    button.append(element('span','',action),icon('arrow'));button.onclick=()=>open?.(id);
    footer.append(status,button);card.append(mark,content,footer);grid.append(card);
    void connectorStatus(id,host).then(value=>{if(card.isConnected)paint(value);});
  }
}
