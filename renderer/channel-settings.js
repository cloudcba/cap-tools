import {h} from './chat-dom.js';
import {icon} from './icons.js';

export async function renderChannels(panel,{safe,notify,notification,openNotifications,openDirectory,openChat,openConnector}){
  if(notification){
    const slot=h('div');panel.append(slot);
    const {renderFeishuNotifications}=await import('./feishu.js');
    if(slot.isConnected)return renderFeishuNotifications(slot,{notify,back:()=>safe(openDirectory),openOther:()=>safe(openConnector)});
    return;
  }
  const page=h('section','channel-settings'),intro=h('div','section-title');
  intro.append(h('h1','','对话通道'),h('p','sub','管理在哪里和 Cap Tools 对话。通道不等同于工具访问权限。'));
  const action=(text,run,style)=>{
    const btn=h('button',style,text);btn.type='button';btn.onclick=()=>safe(run);return btn;
  };
  const item=({name,status,description,symbol,enabled,control})=>{
    const card=h('article','channel-tile'),head=h('div','channel-tile-head'),mark=h('span','channel-tile-icon');
    mark.append(icon(symbol));
    const label=h('span','channel-tile-state',status);label.dataset.active=String(enabled===true);
    head.append(mark,h('h3','',name),label);
    card.append(head,h('p','meta',description));
    if(control)card.append(control);
    return card;
  };
  const grid=h('div','channel-settings-grid');
  grid.append(
    item({name:'Cap Tools 桌面对话',status:'可用',description:'从本机工作台发消息并接收回复，不需要绑定外部聊天账号。',symbol:'local',enabled:true,control:action('打开对话',openChat)}),
    item({name:'飞书 / Lark 对话',status:'未开放',description:'当前不接收入站消息，也不会在飞书群聊里自动回复或执行任务。群通知和官方 CLI 的授权不会开启此通道。',symbol:'chat'})
  );
  const outbound=h('section','channel-settings-section'),help=h('div','channel-settings-help');
  outbound.append(h('h2','','通知 · 仅出站'),
    item({name:'飞书 / Lark 群通知',status:'Webhook',description:'通过群机器人手动发送通知。每次发送前确认目标和正文；群内消息不会同步到 Cap Tools。',symbol:'bell',control:action('配置群通知',openNotifications,'primary')}));
  help.append(h('p','meta','需要安装官方 Lark CLI 或授权应用机器人？这是连接器能力。'),action('打开飞书连接器',openConnector,'text-action'));
  page.append(intro,grid,outbound,help);panel.append(page);
}
