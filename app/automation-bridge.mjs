import { randomBytes } from 'node:crypto';
import { lstat, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
// electron-builder places the portable CLI beside app.asar, not inside it.
const wireURL=new URL(import.meta.url.includes('/app.asar/app/')?'../../cli/wire.mjs':'../cli/wire.mjs',import.meta.url);
const {channelName,descriptor,open,requestLimit,requestName,responseLimit,seal}=await import(wireURL.href);

const pathOf=(root,name)=>join(root,name);
const ACTIVE_SCAN_MS=65, MAX_IDLE_SCAN_MS=700;
async function unlinkStale(root,path){
  try{
    const st=await lstat(path);
    if(!st.isFile()||st.size>2000)return;
    const d=JSON.parse(await readFile(path,'utf8'));
    if(d.version!==2||typeof d.channel!=='string'||!channelName.test(d.channel))return;
    const channel=pathOf(root,d.channel),dir=await lstat(channel);
    if(!dir.isDirectory())return;
    await rm(channel,{recursive:true,force:true});
  }catch{}
}
export class AutomationBridge {
  constructor(root,dispatch){this.root=root;this.dispatch=dispatch;}
  get enabled(){return !!this.session;}
  async clearStale(){
    if(this.session)return;
    const config=pathOf(this.root,descriptor);
    await unlinkStale(this.root,config);
    await rm(config,{force:true}).catch(()=>{});
  }
  async start(){
    if(this.session)return;
    const config=pathOf(this.root,descriptor), token=randomBytes(32).toString('hex');
    await this.clearStale();
    const directory=await mkdtemp(pathOf(this.root,'.cap-agent-'));
    const temp=pathOf(this.root,'.cap-agent-config-'+randomBytes(8).toString('hex'));
    try{
      await writeFile(temp,JSON.stringify({version:2,token,channel:basename(directory)}),{mode:0o600,flag:'wx'});
      await rename(temp,config);
      this.session={token,directory,seen:new Map()};
      this.#scheduleScan(this.session,ACTIVE_SCAN_MS);
    }catch(e){
      await rm(temp,{force:true}).catch(()=>{});
      await rm(directory,{recursive:true,force:true}).catch(()=>{});
      throw e;
    }
  }
  #scheduleScan(session,delay){
    this.timer=setTimeout(()=>{
      if(this.session!==session)return;
      let active=false;
      this.activeScan=this.#scan(session).then(work=>{active=work;}).catch(e=>{
        console.error('Cap Tools 本地 CLI 读取失败',e.code??'IO');
      }).finally(()=>{
        this.activeScan=null;
        if(this.session===session)this.#scheduleScan(session,active?ACTIVE_SCAN_MS:Math.min(delay*2,MAX_IDLE_SCAN_MS));
      });
    },delay);
  }
  async #scan(session){
    const files=await readdir(session.directory);
    const observed=Date.now();
    for(const [id,expiry] of session.seen)if(expiry<observed)session.seen.delete(id);
    const items=files.filter(name=>name.endsWith('.request')&&requestName.test(name.slice(0,-8))).slice(0,16);
    for(const file of items){
      if(this.session!==session)return;
      const id=file.slice(0,-8), from=pathOf(session.directory,file);
      let req;
      try{
        const st=await lstat(from);
        if(st.isFile()&&st.size<=requestLimit)req=open(session.token,'request:'+id,await readFile(from));
      }catch{}finally{await rm(from,{force:true}).catch(()=>{});}
      if(!req||!Number.isSafeInteger(req.expires)||req.expires<Date.now()||req.expires>Date.now()+8000)continue;
      if(this.session!==session)return;
      if(session.seen.has(id)||session.seen.size>=256)continue;
      session.seen.set(id,req.expires);
      let reply;
      try{reply={ok:true,data:await this.dispatch(req.request)};}
      catch(e){reply={ok:false,error:String(e.message).slice(0,300),code:/^[A-Z_]{1,48}$/.test(e.cliCode??'')?e.cliCode:'OPERATION_REJECTED'};}
      if(this.session!==session||Date.now()>req.expires)continue;
      let bytes=seal(session.token,'response:'+id,reply);
      if(bytes.length>responseLimit)bytes=seal(session.token,'response:'+id,{ok:false,error:'结果过大',code:'RESPONSE_TOO_LARGE'});
      const draft=pathOf(session.directory,id+'.replying');
      await writeFile(draft,bytes,{mode:0o600,flag:'wx'});
      await rename(draft,pathOf(session.directory,id+'.response'));
    }
    const now=Date.now();
    for(const name of files.filter(n=>/^[a-f0-9]{32}\.(?:response|replying|sending)$/.test(n)).slice(0,64)){
      const p=pathOf(session.directory,name);
      const st=await lstat(p).catch(()=>null);
      if(st&&now-st.mtimeMs>30000)await rm(p,{force:true}).catch(()=>{});
    }
    return items.length>0;
  }
  async stop(){
    const s=this.session;
    this.session=null;clearTimeout(this.timer);
    if(!s)return;
    await this.activeScan;
    const path=pathOf(this.root,descriptor);
    try{if(JSON.parse(await readFile(path,'utf8')).token===s.token)await rm(path,{force:true});}catch{}
    await rm(s.directory,{recursive:true,force:true}).catch(()=>{});
  }
}
