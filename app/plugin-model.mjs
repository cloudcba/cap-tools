const MAX_MESSAGES=8, MAX_BYTES=4096;
const invisible=/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u;
export function pluginModelMessages(raw,redact){
  if(!Array.isArray(raw)||!raw.length||raw.length>MAX_MESSAGES||raw.length%2===0)
    throw Error('插件模型请求需要以提问开始和结束，最多四轮。');
  let bytes=0,lines=0;
  return raw.map((cell,index)=>{
    const role=index%2?'assistant':'user';
    if(!cell||Object.keys(cell).length!==2||cell.role!==role||typeof cell.content!=='string'||
       !cell.content.trim()||invisible.test(cell.content)||cell.content.length>MAX_BYTES)
      throw Error('插件模型只接受交替的纯文本提问与回复，不接受工具或系统消息。');
    const content=redact(cell.content.trim()).replaceAll('\t','    ');
    bytes+=Buffer.byteLength(content);lines+=content.split('\n').length;
    if(bytes>MAX_BYTES||lines>24)throw Error('本次请求过长，无法完整展示供用户确认。');
    return {role,content};
  });
}
export class PluginModelBridge {
  #pending=null;
  constructor(chat){this.chat=chat;}
  cancel(){
    this.#pending?.abort(Error('插件已离开前台，模型请求取消。'));
  }
  async request({manifest,version,active,choose,approve},raw){
    if(manifest.ui?.modelChat!==true)throw Error('插件未声明模型对话。');
    if(!active())throw Error('请先切回这个插件标签页。');
    if(this.#pending)throw Error('已有一条插件模型请求正在确认或执行。');
    const messages=pluginModelMessages(raw,text=>this.chat.redactForPreview(text));
    const profiles=this.chat.profiles();
    if(!profiles.length)throw Error('请先在「设置与帮助 → 模型连接」添加模型。');
    const controller=this.#pending=new AbortController();
    const ensure=()=>{
      controller.signal.throwIfAborted();
      if(!active())throw Error('插件或版本已变化，本次请求已取消。');
    };
    try{
      const label=manifest.name+' ('+manifest.id+') · v'+version;
      const profile=profiles.length===1?profiles[0]:profiles[await choose(label,profiles.map(p=>p.label+' · '+(p.model||'默认模型')))];
      ensure();
      if(!profile)return {status:'cancelled'};
      const destination=(profile.provider||profile.kind)+' / '+(profile.model||'默认模型')+
        (profile.base?'\n端点：'+profile.base:'');
      if(!await approve({label,destination,messages}))return {status:'cancelled'};
      ensure();
      const text=await this.chat.askFromPlugin(profile,messages,controller.signal);
      ensure();
      return {status:'ok',text};
    }finally{if(this.#pending===controller)this.#pending=null;}
  }
}
