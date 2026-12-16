import {access,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createHmac,randomUUID} from 'node:crypto';
import {larkCliExecutable,larkCliExec,larkCliStatus,larkCliSetup,larkCliAuthUrl} from './feishu-cli.mjs';

import {installLarkCli,managedCliPath,larkInstallTarget,LARK_CLI_VERSION} from './feishu-install.mjs';

const BOT_SETTING='feishu-webhook-v1',CLI_SETTING='lark-cli-path-v1';
const WEBHOOK=/^https:\/\/(open\.feishu\.cn|open\.larksuite\.com)\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]{8,200}$/;
const ID=/^oc_[a-zA-Z0-9_-]{4,128}$/;
const MAX_RESPONSE=64*1024;
export function validateWebhook(raw){
  const url=typeof raw?.url==='string'?raw.url.trim():'',label=typeof raw?.label==='string'?raw.label.trim():'';
  if(!WEBHOOK.test(url))throw Error('请输入飞书或 Lark 官方 v2 群机器人 Webhook 地址');
  if(!label||label.length>60||/[\x00-\x1f\x7f]/.test(label))throw Error('请填写目标群名称（1 至 60 字）');
  const secret=raw.secret??'';
  if(typeof secret!=='string'||secret.length>256||/[\x00-\x20\x7f]/.test(secret))throw Error('直接粘贴机器人签名密钥，不含空白字符');
  if(label.includes(url)||secret&&label.includes(secret)||label.includes(new URL(url).pathname.split('/').at(-1)))throw Error('群名称中请勿填写 Webhook 地址或签名密钥');
  return {url,label,secret,brand:new URL(url).hostname==='open.feishu.cn'?'feishu':'lark'};
}
export function feishuPayload(text,secret='',now=Date.now()){
  const message={msg_type:'text',content:{text}};
  if(secret){
    message.timestamp=String(Math.floor(now/1000));
    message.sign=createHmac('sha256',message.timestamp+'\n'+secret).digest('base64');
  }
  return message;
}
function validateText(value){
  // No markup mentions: they can notify other users even though this is a plain-text channel.
  if(typeof value!=='string'||!value.trim()||value.length>1200||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value))
    throw Error('消息须为 1 至 1,200 字的普通文本');
  if(/<\s*at\b|@_all\b/i.test(value))throw Error('飞书连接暂不支持通过标签提及成员或全体');
  return value;
}
const brandName=brand=>brand==='feishu'?'飞书':'Lark';
function protectedStorage(storage){
  try{return storage?.isEncryptionAvailable()&&storage.getSelectedStorageBackend?.()!=='basic_text';}
  catch{return false;}
}
async function readReply(response){
  if(!response.ok){
    void response.body?.cancel().catch(()=>{});
    throw Error('机器人服务拒绝了请求（HTTP '+response.status+'）');
  }
  const reader=response.body?.getReader();
  if(!reader)throw Error('未收到机器人回执；消息可能已发送，请先检查群聊');
  const decoder=new TextDecoder();
  let size=0,body='';
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;
      if(size>MAX_RESPONSE)throw Error();
      body+=decoder.decode(value,{stream:true});
    }
    body+=decoder.decode();
  }catch{
    void reader.cancel().catch(()=>{});
    throw Error('机器人回执不可读取；消息可能已发送，请先检查群聊');
  }finally{reader.releaseLock();}
  let json;try{json=JSON.parse(body);}catch{throw Error('机器人回执格式异常；消息可能已发送，请先检查群聊');}
  const code=json?.code??json?.StatusCode;
  if(typeof code!=='number')throw Error('未收到明确的机器人回执；消息可能已发送，请先检查群聊');
  if(code!==0||typeof json.StatusCode==='number'&&json.StatusCode!==0){
    const errorCode=code||json.StatusCode;
    throw Error('机器人未接收消息（错误码 '+errorCode+'），请检查签名、关键词、IP 限制及频率');
  }
}
export class FeishuConnection{
  #webhook=null;#cliPath='';#pending=false;#installing=false;#auth=null;#changed=0;#closed=new AbortController();
  constructor(settings,{safeStorage,request=globalThis.fetch,launch=larkCliExec,resolve=larkCliExecutable,now=Date.now,cliDirectory,install=installLarkCli,setup=larkCliSetup}={}){
    this.settings=settings;this.storage=safeStorage;this.request=request;this.launch=launch;this.resolve=resolve;this.now=now;
    this.cliDirectory=cliDirectory;this.install=install;this.setup=setup;
    this.#cliPath=settings.getSetting(CLI_SETTING)||'';
    const contents=settings.getSetting(BOT_SETTING);
    if(contents&&protectedStorage(safeStorage)){
      try{this.#webhook={...validateWebhook(JSON.parse(safeStorage.decryptString(Buffer.from(contents,'base64')))),remembered:true};}catch{ /* Reconfigure after moving to a different system keychain. */ }
    }
  }
  #managed(path=this.#cliPath){return Boolean(this.cliDirectory&&path===managedCliPath(this.cliDirectory));}
  #configDirectory(path=this.#cliPath){return this.#managed(path)?join(this.cliDirectory,'profile'):undefined;}
  state(){
    const w=this.#webhook;
    return {webhook:w?{label:w.label,brand:w.brand,signed:Boolean(w.secret),remembered:w.remembered}:null,
      secureStorage:Boolean(protectedStorage(this.storage)),cliPath:this.#cliPath,
      cliManaged:this.#managed(),cliInstallable:Boolean(this.cliDirectory&&larkInstallTarget()),cliVersion:LARK_CLI_VERSION};
  }
  saveWebhook(input){
    const next=validateWebhook(input);
    const remembered=input.remember===true;
    let encoded='';
    if(remembered){
      if(!protectedStorage(this.storage))throw Error('本机密钥存储不可用，请取消记住凭证');
      try{encoded=this.storage.encryptString(JSON.stringify(next)).toString('base64');}catch{throw Error('无法安全保存机器人凭证，请检查系统密钥存储');}
    }
    this.settings.setSetting(BOT_SETTING,encoded);
    this.#webhook={...next,remembered};this.#changed++;
    return this.state();
  }
  clearWebhook(){
    this.settings.setSetting(BOT_SETTING,'');this.#webhook=null;this.#changed++;return this.state();
  }
  async saveCli(path){
    if(this.#installing)throw Error('请等待 Lark CLI 安装完成');
    const version=this.#changed;
    const raw=typeof path==='string'?path.trim():'';
    await this.resolve(raw);
    if(this.#changed!==version)throw Error('连接配置已变更，请重试');
    this.cancelCliAuth();
    this.settings.setSetting(CLI_SETTING,raw);this.#cliPath=raw;this.#changed++;
    return this.state();
  }
  clearCli(){
    if(this.#installing)throw Error('请等待 Lark CLI 安装完成');
    this.cancelCliAuth();
    this.settings.setSetting(CLI_SETTING,'');this.#cliPath='';this.#changed++;return this.state();
  }
  async testCli(){
    const path=this.#cliPath,version=this.#changed;
    if(!path)throw Error('请先保存官方 Lark CLI 路径');
    const result=await larkCliStatus(this.launch,await this.resolve(path),this.#closed.signal,this.#configDirectory(path));
    if(this.#changed!==version)throw Error('连接配置已变更，请重试');
    return result;
  }
  async installCli(){
    if(!this.cliDirectory)throw Error('应用未配置 Lark CLI 安装目录');
    if(this.#installing||this.#auth?.pending||this.#pending)throw Error('请先结束正在进行的 Lark CLI 操作');
    const signal=this.#closed.signal;
    if(signal.aborted)throw Error('工作台正在关闭');
    this.#installing=true;
    try{
      await this.install(this.cliDirectory,{signal});
      const file=managedCliPath(this.cliDirectory);
      await this.resolve(file);
      if(signal.aborted)throw Error('工作台正在关闭');
      this.settings.setSetting(CLI_SETTING,file);this.#cliPath=file;this.#changed++;
      this.#auth=null;
      return this.state();
    }finally{this.#installing=false;}
  }
  cliAuthState(){
    const job=this.#auth;
    return {status:job?.status??'idle',canOpen:Boolean(job?.pending&&job.url),result:job?.result??null};
  }
  async startCliAuth(brand){
    if(!this.#managed())throw Error('仅可在应用内授权工作台安装的 Lark CLI；已有官方 CLI 请使用其原有认证');
    if(!['feishu','lark'].includes(brand))throw Error('请选择飞书或 Lark 区域');
    if(this.#installing||this.#pending||this.#auth?.pending)throw Error('请先结束正在进行的 Lark CLI 操作');
    if(this.#closed.signal.aborted)throw Error('工作台正在关闭');
    const path=this.#cliPath,configDir=this.#configDirectory(),generation=this.#changed;
    const job={pending:true,status:'starting',url:null,result:null,controller:new AbortController()};
    this.#auth=job;
    const signal=AbortSignal.any([this.#closed.signal,job.controller.signal]);
    try{
      // Never replace a previously configured application in this isolated profile.
      try{await access(join(configDir,'config.json'));throw Error('工作台 CLI 已有配置，请检测当前认证状态，不会覆盖已有凭证');}
      catch(e){if(e.code!=='ENOENT')throw e;}
      await mkdir(configDir,{recursive:true,mode:0o700});
      const exe=await this.resolve(path);
      if(signal.aborted||this.#changed!==generation)throw Error('认证已取消');
      void (async()=>{
        try{
          await this.setup(exe.path,brand,{signal,configDir,onLink:link=>{
            if(signal.aborted||!job.pending||job.url)return;
            const url=larkCliAuthUrl(link);if(!url)return;
            job.url=url;job.status='authorize';
          }});
          if(signal.aborted)return;
          job.result=await larkCliStatus(this.launch,exe,signal,configDir);
          if(!signal.aborted)job.status=job.result.botReady?'ready':'failed';
        }catch{if(!signal.aborted)job.status='failed';}
        finally{job.pending=false;job.url=null;}
      })();
      return this.cliAuthState();
    }catch(e){
      job.pending=false;job.status=signal.aborted?'cancelled':'failed';
      throw e;
    }
  }
  cancelCliAuth(){
    const job=this.#auth;
    if(job?.pending){
      job.controller.abort();job.status='cancelled';job.url=null;
    }
    return this.cliAuthState();
  }
  async openCliAuth(open){
    const job=this.#auth;
    if(typeof open!=='function'||!job?.pending||!job.url)throw Error('当前没有可打开的认证链接');
    await open(job.url);
    return this.cliAuthState();
  }
  close(){this.cancelCliAuth();this.#closed.abort();}
  async send(input,confirm){
    if(this.#pending)throw Error('已有一条消息待确认或发送中');
    if(this.#installing||this.#auth?.pending)throw Error('请先完成 Lark CLI 的安装或认证');
    if(typeof confirm!=='function')throw Error('发送消息需要桌面确认');
    const {channel,chatId}=input??{},text=validateText(input?.text);
    const version=this.#changed;
    const w=this.#webhook,path=this.#cliPath,signal=this.#closed.signal,configDir=this.#configDirectory();
    if(signal.aborted)throw Error('工作台正在关闭');
    this.#pending=true;
    try{
      let recipient,executable,status;
      if(channel==='webhook'){
        if(!w)throw Error('请先连接群机器人');
        if(text.includes(w.url)||text.includes(new URL(w.url).pathname.split('/').at(-1))||w.secret&&text.includes(w.secret))throw Error('消息中包含本机机器人凭证，未发送');
        recipient=brandName(w.brand)+' · 群机器人「'+w.label+'」';
      }else if(channel==='cli'){
        if(!path)throw Error('请先连接官方 Lark CLI');
        if(typeof chatId!=='string'||!ID.test(chatId))throw Error('请填写官方群聊 ID（oc_ 开头）');
        executable=await this.resolve(path);
        status=await larkCliStatus(this.launch,executable,signal,configDir);
        if(!status.botReady)throw Error('官方 Lark CLI 尚未配置可用的机器人身份');
        recipient=brandName(status.brand)+' · 群聊 '+chatId+' · 应用机器人 '+status.appId;
      }else throw Error('请选择消息通道');
      if(this.#changed!==version||signal.aborted)throw Error('连接状态已变化，请重试');
      if(!await confirm({recipient,text}))return {sent:false};
      if(this.#changed!==version||signal.aborted)throw Error('连接状态已变化，本次未发送');
      if(channel==='webhook'){
        let response;
        try{response=await this.request(w.url,{method:'POST',redirect:'error',
          headers:{'content-type':'application/json; charset=utf-8'},
          body:JSON.stringify(feishuPayload(text,w.secret,this.now())),
          signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});}
        catch{throw Error('无法确认机器人接收结果，请先检查群聊，避免重复发送');}
        await readReply(response);return {sent:true};
      }
      const current=await this.resolve(path);
      if(current.path!==executable.path||current.identity!==executable.identity)throw Error('Lark CLI 文件已变更，请重新确认');
      const checked=await larkCliStatus(this.launch,current,signal,configDir);
      if(!checked.botReady||checked.appId!==status.appId||checked.brand!==status.brand||this.#changed!==version||signal.aborted)
        throw Error('Lark CLI 机器人身份或连接配置已变更，本次未发送');
      // Send only a fixed operation; text travels over stdin, not argv or the Shell.
      let out;
      try{out=await this.launch(current.path,['im','+messages-send','--as','bot','--chat-id',chatId,'--text','-',
        '--idempotency-key',randomUUID(),'--format','json'],{stdin:text,signal,configDir});}
      catch{throw Error('无法确认 Lark CLI 发送结果，请先检查群聊或核对应用权限，避免重复发送');}
      if(out?.ok!==true||out.identity!=='bot')throw Error('未收到明确的 Lark CLI 机器人回执，请先检查群聊');
      const messageId=out?.data?.message_id;
      return {sent:true,...(typeof messageId==='string'&&/^om_[a-zA-Z0-9_-]{1,128}$/.test(messageId)?{messageId}:{})};
    }finally{this.#pending=false;}
  }
}
