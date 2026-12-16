import {feishuConnectorStatus} from './connector-directory.js';
const h=(tag,cls,text)=>{
  const el=document.createElement(tag);if(cls)el.className=cls;if(text!=null)el.textContent=text;return el;
};
const label=(title,control)=>{
  const el=h('label','feishu-field');el.append(h('span','',title),control);return el;
};
const field=(placeholder,type='text')=>{
  const el=h('input');el.type=type;el.placeholder=placeholder;el.autocomplete='off';el.spellcheck=false;
  return el;
};
function option(value,text){const el=h('option','',text);el.value=value;return el;}
function card(kicker,title,description){
  const el=h('section','feishu-card'),body=h('div','feishu-card-body');
  const heading=h('header','feishu-card-head');
  heading.append(h('span','feishu-kicker',kicker),h('h2','',title),h('p','meta',description));el.append(heading,body);
  return {el,body};
}
function button(text,action,style=''){
  const el=h('button',style,text);el.type='button';el.onclick=action;return el;
}
const name=brand=>brand==='lark'?'Lark':'飞书';

export const renderFeishuConnector=(panel,options)=>renderFeishu(panel,{...options,surface:'connector'});
export const renderFeishuNotifications=(panel,options)=>renderFeishu(panel,{...options,surface:'notifications'});

async function renderFeishu(panel,{notify,back,surface,openOther}){
  const notifications=surface==='notifications';
  const host=(verb,...a)=>globalThis.host['feishu-'+verb](...a);
  const root=h('section','feishu-connector');
  const status=h('p','feishu-status');status.setAttribute('role','status');status.hidden=true;
  const controls=[];let busy=false,state,auth={status:'idle'},cliCheck=null,authWatch=null,ticket=0;
  const announce=(text,error=false)=>{
    status.hidden=!text;status.textContent=text;status.classList.toggle('is-error',error);
    if(error)notify?.(text);
  };
  const errorText=e=>String(e?.message??'操作未完成').replace(/^Error invoking remote method '[^']+': Error: /,'');
  const run=(fn,waiting)=>async()=>{
    if(busy||!root.isConnected)return;
    busy=true;paint();
    try{announce(waiting??'');await fn();}catch(e){announce(errorText(e),true);}
    finally{busy=false;if(root.isConnected)paint();}
  };
  const action=(text,fn,style,waiting)=>{
    const el=button(text,run(fn,waiting),style);controls.push(el);return el;
  };
  const intro=h('header','feishu-intro');
  intro.append(h('span','feishu-kicker',notifications?'设置 / 对话通道 / 出站通知':'插件管理 / 连接器'),
    h('h1','',notifications?'飞书 / Lark 群通知':'飞书 / Lark 连接器'),
    h('p','meta',notifications?'使用群自定义机器人发送通知。Webhook 只发消息，不接收群聊消息。':
      '通过官方 Lark CLI 使用已授权的应用机器人发送群消息。它不会把飞书群聊接进 Cap Tools 对话。'));
  if(back)intro.prepend(button(notifications?'返回对话通道':'返回连接器',()=>back(),'text-action feishu-back'));
  root.append(intro,status);

  const robot=card('01 / OUTBOUND','群机器人','将自定义机器人添加到目标群，然后粘贴该群专属的 Webhook。无需安装 CLI。');
  const robotState=h('p','feishu-state');
  const group=field('例如：运营通知测试群');group.maxLength=60;
  const hook=field('官方群机器人 Webhook 地址','password'),secret=field('机器人开启签名校验时填写','password');
  hook.maxLength=350;secret.maxLength=256;
  const remember=h('input');remember.type='checkbox';
  const memoryLabel=h('label','feishu-check');memoryLabel.append(remember,h('span','','使用本机系统密钥存储记住凭证'));
  const memoryHint=h('p','meta');
  const saveRobot=action('保存机器人',async()=>{
    state=await host('webhook-save',{label:group.value,url:hook.value,secret:secret.value,remember:remember.checked});
    hook.value='';secret.value='';announce('已保存机器人配置，尚未发送消息。');
  },'primary');
  const clearRobot=action('断开连接',async()=>{state=await host('webhook-clear');group.value='';hook.value='';secret.value='';announce('已断开群机器人。');});
  const robotActions=h('div','feishu-actions');robotActions.append(saveRobot,clearRobot);
  robot.body.append(robotState,label('群聊名称',group),label('Webhook 地址',hook),label('签名密钥（选填）',secret),memoryLabel,memoryHint,robotActions);

  const cli=card('01 / LARK CLI','官方 Lark CLI','安装到工作台的私有目录并通过官方页面认证。不安装全局工具，不读取浏览器会话。');
  const cliState=h('p','feishu-state'),cliNext=h('p','meta'),authStatus=h('p','meta');authStatus.setAttribute('role','status');
  const brand=h('select');brand.append(option('feishu','飞书（中国大陆）'),option('lark','Lark（国际版）'));
  const cliPath=field('官方 lark-cli 或 lark-cli.exe 的绝对路径');cliPath.maxLength=1300;
  const cliInstall=action('安装官方 Lark CLI',async()=>{
    state=await host('cli-install');cliCheck=null;auth={status:'idle'};cliPath.value=state.cliPath||'';
    announce('已安装官方 CLI。选择地区后，点击开始认证。');
  },'primary','正在从官方发布页下载并校验 Lark CLI…');
  function poll(){
    clearTimeout(authWatch);
    if(!root.isConnected||!['starting','authorize'].includes(auth.status))return;
    const seq=ticket;
    authWatch=setTimeout(async()=>{
      try{
        const next=await host('cli-auth-state');if(seq!==ticket||!root.isConnected)return;
        auth=next;
        if(auth.status==='ready'){cliCheck=auth.result;announce('机器人应用已连接。发送前请先在飞书为该应用启用消息权限并将它加入目标群。');}
        paint();poll();
      }catch(e){if(seq===ticket&&root.isConnected)announce(errorText(e),true);}
    },850);
  }
  const startAuth=action('开始机器人认证',async()=>{
    ticket++;auth=await host('cli-auth-start',brand.value);poll();
  },'primary','正在获取官方认证链接…');
  const openAuth=action('打开官方认证页面',async()=>{auth=await host('cli-auth-open');announce('请在浏览器完成认证，再回到 Cap Tools。');poll();},'primary');
  const cancelAuth=action('取消等待',async()=>{ticket++;auth=await host('cli-auth-cancel');announce('已停止等待认证。浏览器里的操作仍需你自行取消。');});
  const testCli=action('检测连接',async()=>{
    cliCheck=null;cliCheck=await host('cli-test');
    announce(cliCheck.botReady?'已读取本机机器人应用配置；未向任何群发送消息。':'已检测到应用，但机器人的本地凭证还不可用。',!cliCheck.botReady);
  });
  const clearCli=action('断开 CLI',async()=>{
    ticket++;state=await host('cli-clear');auth={status:'idle'};cliCheck=null;cliPath.value='';
    announce('已断开工作台的 CLI 连接。未卸载 CLI 或撤销飞书侧授权。');
  });
  const chooseCli=action('选择本机文件',async()=>{const value=await host('cli-pick');if(value)cliPath.value=value;});
  const useCli=action('使用已有 CLI',async()=>{
    ticket++;state=await host('cli-save',cliPath.value);auth={status:'idle'};cliCheck=null;
    announce('已连接可执行文件；点击检测连接确认机器人应用配置。');
  });
  const managedActions=h('div','feishu-actions');managedActions.append(cliInstall,startAuth,openAuth,cancelAuth,testCli,clearCli);
  const advanced=h('details','feishu-details');advanced.append(h('summary','','已有官方 CLI？手动连接'));
  const manualActions=h('div','feishu-actions');manualActions.append(chooseCli,useCli);
  advanced.append(h('p','meta','只选择你信任的官方执行文件。不支持 .cmd 启动器，也不会覆盖原有 CLI 应用认证。'),label('本机执行文件',cliPath),manualActions);
  const brandField=label('认证区域',brand);
  cli.body.append(cliState,cliNext,brandField,managedActions,authStatus,advanced);

  const send=card('02 / SEND',notifications?'发送群通知':'发送群消息','输入要发送的文本。Cap Tools 会展示目标和全文供你确认。');
  const method=notifications?'webhook':'cli';
  const chatId=field('oc_…');chatId.maxLength=135;const target=label('目标群聊 ID',chatId);
  const text=h('textarea');text.rows=5;text.maxLength=1200;text.placeholder='输入要发送的文本…';text.spellcheck=false;
  const counter=h('span','meta','0 / 1,200');
  const sendBtn=action('审核并发送',async()=>{
    const receipt=await host('send',{channel:method,...(notifications?{}:{chatId:chatId.value.trim()}),text:text.value});
    if(!receipt.sent){announce('已取消，没有发送。');return;}
    text.value='';announce(receipt.messageId?'已发送 · 消息编号 '+receipt.messageId:'已发送，机器人已回执。');
  },'primary','等待确认发送…');
  const sendActions=h('div','feishu-actions');sendActions.append(sendBtn,counter);
  const sendHint=h('p','meta');
  if(!notifications)send.body.append(target);
  send.body.append(label('消息正文',text),sendHint,sendActions);
  const grid=h('div','feishu-grid feishu-split');grid.append(notifications?robot.el:cli.el,send.el);root.append(grid);
  if(openOther){
    const link=h('p','meta feishu-related');
    link.append(h('span','',notifications?'需要通过 CLI 使用应用机器人？':'只想用群 Webhook 发送通知？'),
      button(notifications?'打开飞书连接器':'打开群通知设置',()=>openOther(),'text-action'));
    root.append(link);
  }
  panel.append(root);
  function paint(){
    for(const b of controls)b.disabled=busy||!state;
    if(!state)return;
    robotState.textContent=state.webhook?name(state.webhook.brand)+' · '+state.webhook.label+' · '+(state.webhook.signed?'签名验证':'未启用签名'):'未连接群机器人';
    clearRobot.hidden=!state.webhook;
    remember.disabled=busy||!state.secureStorage;
    memoryHint.textContent=state.secureStorage?(state.webhook?.remembered?'当前连接已记住。':'默认仅在本次运行有效。'):'系统密钥存储不可用。凭证只在本次运行有效。';
    const readiness=feishuConnectorStatus(state,auth,cliCheck);
    cliState.textContent=readiness.label+(state.cliManaged?' · '+state.cliVersion:'')+
      (cliCheck?.appId?' · '+name(cliCheck.brand)+' 应用 '+cliCheck.appId:'');
    cliNext.textContent=readiness.next;
    const pending=['starting','authorize'].includes(auth.status);
    cliInstall.hidden=!state.cliInstallable||state.cliManaged;
    startAuth.hidden=!state.cliManaged||pending||cliCheck?.botReady;
    brandField.hidden=startAuth.hidden;
    openAuth.hidden=!auth.canOpen;
    cancelAuth.hidden=!pending;
    testCli.hidden=clearCli.hidden=!state.cliPath||pending;
    cliInstall.disabled||=pending;
    useCli.disabled||=pending;
    authStatus.textContent=auth.status==='starting'?'正在获取认证链接…':auth.status==='authorize'?'等待你在官方页面完成认证。':auth.status==='failed'?'认证未完成。网络、链接过期或组织策略均可能阻止认证；可检测已有配置或重试。':'';
    const useRobot=notifications;
    target.hidden=useRobot;
    sendHint.textContent=useRobot?(state.webhook?'目标：'+state.webhook.label:'请先连接群机器人。'):(state.cliPath?'以所配置的应用机器人身份发送，不以用户身份发送。':'请先安装并连接 Lark CLI。');
    counter.textContent=text.value.length+' / 1,200';
    sendBtn.disabled||=pending||!text.value.trim()||(useRobot?!state.webhook:!state.cliPath||!chatId.value.trim());
  }
  chatId.oninput=text.oninput=paint;
  paint();
  try{
    [state,auth]=await Promise.all([host('state'),notifications?{status:'idle'}:host('cli-auth-state')]);
    if(!root.isConnected)return;
    group.value=state.webhook?.label??'';remember.checked=Boolean(state.webhook?.remembered);
    cliPath.value=state.cliPath??'';cliCheck=auth.result;paint();poll();
  }catch(e){if(root.isConnected)announce(errorText(e),true);}
}
