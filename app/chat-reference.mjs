import {randomUUID} from 'node:crypto';

const clean=(value,limit)=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,limit):'';

export class ChatReferences{
  #pending; #loading;
  constructor({drafts,plugins,profile,connector,redact=x=>x}){
    Object.assign(this,{drafts,plugins,profile,connector,redact});
  }
  list(){
    return [
      ...this.drafts().map(d=>({kind:'draft',id:d.id,name:d.name,version:d.version})),
      ...this.plugins().map(p=>({kind:'plugin',id:p.id,name:p.manifest.name,version:p.active}))
    ];
  }
  prepare(conversation,{kind,id,version}={}){
    const target=this.profile(conversation);
    if(!target)throw Error('请先选择模型连接');
    if(typeof id!=='string'||id.length>100||typeof version!=='string'||version.length>40)throw Error('无效的插件引用');
    const field=(v,n)=>clean(this.redact(clean(v,n)),n);
    let details;
    if(kind==='draft'){
      const draft=this.drafts().find(d=>d.id===id&&d.version===version);
      if(!draft)throw Error('草稿已变化，请重新选择');
      details={类型:'插件草稿',名称:field(draft.name,72),插件ID:field(draft.plugin,100),
        草稿版本:field(draft.version,40),基于版本:field(draft.base_version,40)||'独立草稿',
        状态:draft.published?'已有发布记录':'未发布',说明:'仅草稿登记信息，未读取开发目录或源码。'};
    }else if(kind==='plugin'){
      const p=this.plugins().find(p=>p.id===id&&p.active===version);
      if(!p)throw Error('插件的当前版本已变化，请重新选择');
      details={类型:'已安装插件',名称:field(p.manifest.name,72),插件ID:field(p.id,100),版本:field(p.active,40),
        状态:p.enabled?'已启用':'已停用',简介:field(p.manifest.description,300),运行类型:field(p.manifest.runtime?.type,30),
        命令:(p.manifest.commands??[]).slice(0,30).map(c=>({ID:field(c.id,70),名称:field(c.title,70)}))};
    }else throw Error('无效的插件引用类型');
    const text=JSON.stringify(details,null,2);
    const name=details.类型+' · '+details.名称+' v'+field(version,40);
    const token=randomUUID();
    this.#loading=null;
    this.#pending={id:conversation,target,token,kind:'reference',name,text};
    return {token,name,text};
  }
  async prepareConnector(id,request){
    const target=this.profile(id);
    if(!target)throw Error('请先选择模型连接');
    if(typeof this.connector!=='function')throw Error('未提供对话连接器');
    this.#pending=null;
    const ticket={id,target};this.#loading=ticket;
    try{
      const result=await this.connector(request);
      if(this.#loading!==ticket||this.profile(id)!==target)throw Error('引用已变化，请重新预览');
      result.verify?.();
      const name=clean(this.redact(result.name),220);
      const text=this.redact(JSON.stringify(result.data,null,2));
      if(typeof text!=='string'||text.length>12000)throw Error('引用信息过长，请选择更小的范围');
      const token=randomUUID();
      this.#pending={id,target,token,kind:'connector',name,text,verify:result.verify};
      return {token,name,text};
    }finally{if(this.#loading===ticket)this.#loading=null;}
  }
  verifyAttachment(id,ref){
    if(!ref||ref.id!==id||this.profile(id)!==ref.target)throw Error('模型已变化，请重新添加引用');
    ref.verify?.();
  }
  use(id,token){
    const p=this.#pending;
    if(!p||p.id!==id||p.token!==token||this.profile(id)!==p.target)throw Error('引用已变化，请重新预览');
    this.verifyAttachment(id,p);
    this.#pending=null;
    return p;
  }
  clearProfile(id){if(this.#pending?.target===id)this.#pending=null;if(this.#loading?.target===id)this.#loading=null;}
  clear(id,token){if(this.#pending?.id===id&&(token===undefined||this.#pending.token===token))this.#pending=null;if(token===undefined&&this.#loading?.id===id)this.#loading=null;}
}
