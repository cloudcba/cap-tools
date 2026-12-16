import {ProjectFiles} from './project-files.mjs';

const same=(a,b)=>a?.projectId===b?.projectId&&a?.folderPath===b?.folderPath&&
  a?.profileId===b?.profileId&&a?.contextKey===b?.contextKey;
const changed=()=>Error('项目文件夹或模型授权已变化，请重新授权。');

export class ProjectAgentAccess {
  #grants=new Map();
  #requests=new Map();
  #files;
  constructor({lookup,redact,onRevoke=()=>{}}){
    this.lookup=lookup;this.onRevoke=onRevoke;
    // Use the conversation id, never the shared project id, as grant identity.
    this.#files=new ProjectFiles({lookup:id=>{
      const target=lookup(id);
      return {...target,projectId:target.projectId?id:null};
    },redact});
  }
  state(id){
    const target=this.lookup(id);
    return {bound:!!target.projectId&&!!target.folderPath,enabled:this.#files.state(id).mode==='read-create'&&same(target,this.#grants.get(id))};
  }
  revoke(id){
    this.#requests.delete(id);
    this.#files.revoke(id);
    if(this.#grants.delete(id))this.onRevoke(id);
  }
  revokeProject(projectId){
    const affected=new Set();
    for(const entries of [this.#requests,this.#grants])
      for(const [id,target] of entries)if(target.projectId===projectId)affected.add(id);
    for(const id of affected)this.revoke(id);
  }
  async enable(id,approve){
    if(this.state(id).enabled)return this.state(id);
    const target=this.lookup(id);
    if(!target.projectId||!target.folderPath)throw Error('请先绑定专用项目文件夹。');
    if(!target.profileId)throw Error('请先选择模型。');
    if(this.#requests.has(id))throw Error('此对话已有待确认的授权。');
    this.#requests.set(id,target);
    try{
      const granted=await this.#files.setMode(id,'read-create',async info=>
        !!await approve(info)&&this.#requests.get(id)===target&&same(this.lookup(id),target));
      if(!same(this.lookup(id),target)||this.#requests.get(id)!==target)throw changed();
      if(granted.mode==='read-create')this.#grants.set(id,target);
      return this.state(id);
    }finally{if(this.#requests.get(id)===target)this.#requests.delete(id);}
  }
  async toolsFor(id,{isAvailable=()=>true}={}){
    const grant=this.#grants.get(id);
    const check=async()=>{
      const verify=()=>{if(!grant||this.#grants.get(id)!==grant||!this.state(id).enabled||!isAvailable())throw changed();};
      verify();await this.#files.agentCheck(id);verify();
    };
    await check();
    return {
      check,
      list:async path=>{await check();const output=await this.#files.list(id,path);await check();return output;},
      read:async path=>{await check();const output=await this.#files.agentRead(id,path);await check();return output;},
      create:async({path,text},signal)=>{
        await check();signal.throwIfAborted();
        return this.#files.create(id,{path,text},async()=>{
          await check();signal.throwIfAborted();return true;
        });
      }
    };
  }
}
