import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,open,opendir,realpath,unlink} from 'node:fs/promises';
import {basename,dirname,extname,join,parse,relative,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {readStableFile} from './managed-artifacts.mjs';

const modes=new Set(['off','read','read-create']);
const extensions=new Set(['.md','.txt','.json','.yaml','.yml','.toml','.csv','.tsv','.js','.mjs','.cjs','.jsx','.ts','.tsx','.css','.html','.py','.sql']);
const hidden=/^(?:node_modules|secrets?|credentials?|private[-_]?keys?|tokens?|passwd|passwords?|id_(?:rsa|dsa|ecdsa|ed25519))(?:[._-]|$)/i;
const reserved=/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const forbiddenChars=/[\\:\x00-\x1f\x7f\p{Cf}<>"|?*]/u;
const MAX_READ=16*1024,TTL=5*60_000;
const same=(a,b)=>a===b;
const fingerprint=s=>[s.dev,s.ino,s.birthtimeNs].join(':');
const digest=t=>createHash('sha256').update(t).digest('hex');
const expired=()=>Error('项目目录或权限已变化，请重新授权和选择文件。');
const fileChanged=()=>Error('项目文件已变化，请重新预览。');
function nameOK(name){
  return !!name&&name.length<=120&&!name.startsWith('.')&&!/[. ]$/.test(name)&&
    !forbiddenChars.test(name)&&!reserved.test(name)&&!hidden.test(name);
}
export function projectRelativePath(value,{directory=false}={}){
  if(directory&&value==='')return [];
  if(typeof value!=='string'||value.length>450)throw Error('请输入项目内相对路径。');
  const parts=value.split('/');
  if(parts.length>12||parts.some(name=>!nameOK(name))||!directory&&!extensions.has(extname(parts.at(-1)).toLowerCase()))
    throw Error('只允许项目内可见的文本文件或目录，不接受绝对路径、链接或敏感路径。');
  return parts;
}
async function directoryAnchor(path){
  const record=await lstat(path,{bigint:true});
  if(!record.isDirectory()||record.isSymbolicLink()||path!==await realpath(path))throw expired();
  return fingerprint(record);
}
const contained=(base,value)=>{const r=relative(base,value);return !!r&&!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+(process.platform==='win32'?'\\':'/'));};

export class ProjectFiles {
  #revision=0;#grants=new Map();#pending=new Map();#writing=new Set();
  constructor({lookup,redact=value=>value,clock=Date.now}){
    this.lookup=lookup;this.redact=redact;this.clock=clock;
  }
  state(id){
    const p=this.lookup(id),g=this.#grants.get(p?.projectId);
    return {bound:!!p?.folderPath,projectName:p?.projectName??null,mode:g?.binding===p?.folderPath?g?.mode??'off':'off'};
  }
  revoke(projectId){
    this.#revision++;this.#grants.delete(projectId);
    for(const [token,entry] of this.#pending)if(entry.projectId===projectId)this.#pending.delete(token);
  }
  clear(id){for(const [token,entry] of this.#pending)if(entry.id===id)this.#pending.delete(token);}
  #sameProject(id,p){
    const current=this.lookup(id);
    if(!current?.projectId||p.projectId!==current.projectId||p.folderPath!==current.folderPath||
      p.contextKey!==current.contextKey)throw expired();
    return current;
  }
  async setMode(id,mode,approve){
    if(!modes.has(mode))throw Error('项目权限模式无效。');
    const p=this.lookup(id);
    if(!p?.projectId)throw Error('请先在项目菜单绑定专用文件夹。');
    if(mode==='off'){this.revoke(p.projectId);return this.state(id);}
    if(!p.folderPath)throw Error('请先在项目菜单绑定专用文件夹。');
    const revision=this.#revision;
    const root=await realpath(p.folderPath);
    const home=await realpath(homedir()).catch(()=>homedir());
    if(dirname(root)===parse(root).root||root===home||contained(root,home)||
      relative(home,root).split(/[\\/]/).some(part=>part.startsWith('.')&&part!=='..')||
      !nameOK(basename(root))||!(await lstat(p.folderPath)).isDirectory())
      throw Error('请选择一个可见的专用项目文件夹，不要授权磁盘根目录、主目录、隐藏目录或目录链接。');
    if(root!==p.folderPath)throw Error('请直接绑定真实项目目录，不使用链接。');
    const key=await directoryAnchor(root);
    if(!await approve({mode,root,name:p.projectName}))return this.state(id);
    this.#sameProject(id,p);
    if(await directoryAnchor(root)!==key||revision!==this.#revision)throw expired();
    this.revoke(p.projectId);
    this.#grants.set(p.projectId,{mode,root,binding:p.folderPath,key});
    return this.state(id);
  }
  async #scope(id,write=false){
    const p=this.lookup(id),grant=this.#grants.get(p?.projectId);
    if(!grant||grant.binding!==p?.folderPath||write&&grant.mode!=='read-create')throw Error('请先在当前项目开启所需文件权限。');
    const check=async()=>{
      const now=await directoryAnchor(grant.root).catch(()=>null);
      this.#sameProject(id,p);
      if(this.#grants.get(p.projectId)!==grant||now!==grant.key)throw expired();
    };
    await check();return {p,grant,check};
  }
  async #directory(context,parts){
    const {grant,check}=context;
    let dir=grant.root;const chain=[];
    for(const name of parts){
      dir=join(dir,name);
      if(!contained(grant.root,dir))throw expired();
      chain.push([dir,await directoryAnchor(dir)]);
    }
    const verify=async()=>{
      await check();
      for(const [path,key] of chain)if(!same(await directoryAnchor(path).catch(()=>null),key))throw expired();
    };
    await verify();return {dir,verify,key:chain.at(-1)?.[1]??grant.key};
  }
  async list(id,relativeDir=''){
    const parts=projectRelativePath(relativeDir,{directory:true}),context=await this.#scope(id);
    const {dir,verify}=await this.#directory(context,parts),found=[];
    const handle=await opendir(dir);let scanned=0;
    for await(const item of handle){
      if(++scanned>2048||found.length>=100)break;
      if(!nameOK(item.name)||item.isSymbolicLink())continue;
      const kind=item.isDirectory()?'directory':item.isFile()&&extensions.has(extname(item.name).toLowerCase())?'file':null;
      if(kind)found.push({name:item.name,path:[...parts,item.name].join('/'),kind});
    }
    await verify();
    return found.sort((a,b)=>(a.kind===b.kind?0:a.kind==='directory'?-1:1)||a.name.localeCompare(b.name));
  }
  async #read(id,path){
    const parts=projectRelativePath(path),name=parts.pop(),context=await this.#scope(id);
    const {dir,verify}=await this.#directory(context,parts),file=join(dir,name);
    const before=await lstat(file,{bigint:true}).catch(()=>null);
    if(!before?.isFile()||before.isSymbolicLink()||before.nlink!==1n||file!==await realpath(file).catch(()=>null))
      throw Error('项目文件不可读或不是普通单链接文件。');
    let bytes,text;
    try{bytes=await readStableFile(file,MAX_READ,{authorize:s=>fingerprint(s)===fingerprint(before)});text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
    catch{throw Error('只可读取 16 KiB 以内、未发生变化的 UTF-8 文本。');}
    if(text.includes('\0'))throw Error('不是可预览的 UTF-8 文本。');
    await verify();
    return {name:path,text:this.redact(text),hash:digest(bytes),projectId:context.p.projectId,contextKey:context.p.contextKey};
  }
  async agentRead(id,path){
    const {name,text}=await this.#read(id,path);
    return {name,text};
  }
  async agentCheck(id){await this.#scope(id,true);}
  async preview(id,path){
    const file=await this.#read(id,path),token=randomUUID();
    this.clear(id);
    for(const [key,p] of this.#pending)if(p.expires<=this.clock())this.#pending.delete(key);
    if(this.#pending.size>=32)this.#pending.delete(this.#pending.keys().next().value);
    const entry={...file,id,token,path,expires:this.clock()+TTL};
    this.#pending.set(token,entry);
    return {token,name:file.name,text:file.text};
  }
  async use(id,token){
    const entry=this.#pending.get(token);
    if(!entry||entry.id!==id||entry.expires<=this.clock())throw fileChanged();
    this.#pending.delete(token);
    await this.verifyAttachment(entry);
    return {...entry,kind:'project-file'};
  }
  async verifyAttachment(entry){
    if(entry.expires<=this.clock())throw fileChanged();
    const file=await this.#read(entry.id,entry.path);
    if(file.hash!==entry.hash||file.text!==entry.text||file.projectId!==entry.projectId||file.contextKey!==entry.contextKey)
      throw fileChanged();
  }
  async create(id,{path,text}={},approve){
    if(typeof text!=='string'||!text.trim()||text.length>6000||text.includes('\0')||Buffer.byteLength(text)>MAX_READ)
      throw Error('只支持 6,000 字符以内的 UTF-8 文本。');
    const parts=projectRelativePath(path),name=parts.pop(),context=await this.#scope(id,true);
    const {dir,verify,key}=await this.#directory(context,parts),target=join(dir,name);
    if(this.#writing.has(context.p.projectId))throw Error('此项目已有待确认的写入。');
    this.#writing.add(context.p.projectId);
    let anchor,fd,createdPath,createdFingerprint;
    try{
      if(await lstat(target).catch(e=>{if(e.code==='ENOENT')return null;throw e;}))throw Error('文件已存在，不会覆盖。');
      if(!await approve({path,target,text,name:context.p.projectName}))return null;
      await verify();
      if(process.platform==='linux'){
        anchor=await open(dir,constants.O_RDONLY|(constants.O_DIRECTORY??0)|(constants.O_NOFOLLOW??0));
        if(fingerprint(await anchor.stat({bigint:true}))!==key)throw expired();
        createdPath=join('/proc/self/fd',String(anchor.fd),name);
      }else createdPath=target;
      fd=await open(createdPath,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW??0),0o600);
      createdFingerprint=fingerprint(await fd.stat({bigint:true}));
      await verify();
      if(fingerprint(await lstat(target,{bigint:true}))!==createdFingerprint)throw expired();
      await fd.writeFile(text,'utf8');await verify();
      return {created:true};
    }catch(e){
      if(createdFingerprint&&createdPath){
        const own=await lstat(createdPath,{bigint:true}).catch(()=>null);
        if(own&&fingerprint(own)===createdFingerprint)await unlink(createdPath).catch(()=>{});
      }
      if(e.code==='EEXIST')throw Error('文件已存在，不会覆盖。');
      throw e;
    }finally{
      await fd?.close().catch(()=>{});await anchor?.close().catch(()=>{});
      this.#writing.delete(context.p.projectId);
    }
  }
}
