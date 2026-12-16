import {lstat,open,opendir,realpath,rm} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';

export const digestPattern=/^[a-f0-9]{64}$/;
export const generationPattern=/^(?:env|stage)-[A-Za-z0-9]{6,20}$/;
const prefixPattern=/^[a-f0-9]{28}$/;
const currentPattern=/^env-[A-Za-z0-9]{6,20}$/;
const ownership='.cap-tools-owner';
// A crash can leave a venv/pip child briefly alive after its host exits.
const unfinishedGrace=10*60*1000;
export const generationOwner=generation=>join(generation,ownership);
const stat=p=>lstat(p).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
async function smallFile(path,limit){
  const s=await stat(path);
  if(!s?.isFile()||s.size>limit)return null;
  const fd=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    if(!(await fd.stat()).isFile())return null;
    const buffer=Buffer.alloc(limit+1),{bytesRead}=await fd.read(buffer,0,buffer.length,0);
    return bytesRead<=limit?buffer.toString('utf8',0,bytesRead):null;
  }finally{await fd.close();}
}
async function readReady(release,digest){
  const path=join(release,'ready.json');
  if(!await stat(path))return {env:null,valid:true};
  try{
    const m=JSON.parse(await smallFile(path,1024));
    return m?.digest===digest&&currentPattern.test(m.env)?{env:m.env,valid:true}:{valid:false};
  }catch{return{valid:false};}
}
async function scanBytes(path,budget,depth=0){
  if(depth>64||--budget.left<0)return {bytes:0,complete:false};
  const s=await stat(path);
  if(!s)return {bytes:0,complete:false};
  if(s.isSymbolicLink())return {bytes:0,complete:true};
  if(s.isFile())return {bytes:s.size,complete:true};
  if(!s.isDirectory())return {bytes:0,complete:false};
  let bytes=0, complete=true;
  for await(const e of await opendir(path)){
    const result=await scanBytes(join(path,e.name),budget,depth+1);
    bytes+=result.bytes;
    complete&&=result.complete;
    if(budget.left<0)break;
  }
  return {bytes,complete};
}
export async function inspectPythonStorage(root,protectedDigests,{limit=200000,maxEntries=1000}={}){
  if(protectedDigests==null||typeof protectedDigests==='string'||!protectedDigests[Symbol.iterator])
    throw Error('缺少需要保留的插件版本清单');
  const keep=new Set(protectedDigests);
  if([...keep].some(x=>!digestPattern.test(x)))throw Error('插件版本摘要无效');
  const base=join(await realpath(root),'pyenv'), baseInfo=await stat(base);
  const rows=[], budget={left:limit}, observedAt=Date.now(); let truncated=false, skipped=0;
  const output=()=>({
    totalBytes:rows.reduce((n,r)=>n+r.bytes,0),
    reclaimableBytes:rows.reduce((n,r)=>n+(r.removable?r.bytes:0),0),
    truncated,skipped,entries:rows.map(({path,identity,...info})=>info),
    candidates:rows.filter(r=>r.removable)
  });
  if(!baseInfo)return output();
  if(!baseInfo.isDirectory())throw Error('Python 环境目录异常');
  outer: for await(const folder of await opendir(base)){
    if(--budget.left<0){truncated=true;break;}
    if(!folder.isDirectory()||!prefixPattern.test(folder.name)){skipped++;continue;}
    const release=join(base,folder.name);
    if(!(await stat(release))?.isDirectory()){skipped++;continue;}
    const digest=await smallFile(join(release,'owner'),64);
    if(!digestPattern.test(digest)||!digest.startsWith(folder.name)){skipped++;continue;}
    const ready=await readReady(release,digest);
    for await(const entry of await opendir(release)){
      if(--budget.left<0||rows.length>=maxEntries){truncated=true;break outer;}
      if(!generationPattern.test(entry.name))continue;
      const path=join(release,entry.name);
      const info=entry.isDirectory()?await stat(path):null;
      if(!info?.isDirectory()){skipped++;continue;}
      // A valid current marker also establishes ownership for pre-0.2.6 venvs.
      const owned=ready.env===entry.name||await smallFile(generationOwner(path),64)===digest;
      if(!owned){skipped++;continue;}
      const {bytes,complete}=await scanBytes(path,budget);
      const recent=ready.env!==entry.name&&observedAt-info.mtimeMs<unfinishedGrace;
      const state=!ready.valid?'unverified':keep.has(digest)||recent?'retained':complete?'unused':'unverified';
      rows.push({id:digest+'/'+entry.name,digest,generation:entry.name,bytes,state,removable:state==='unused',path,identity:{dev:info.dev,ino:info.ino,mtimeMs:info.mtimeMs,birthtimeMs:info.birthtimeMs}});
      if(budget.left<0){truncated=true;break outer;}
      if(!complete)truncated=true;
    }
  }
  return output();
}
export async function removePythonCandidates(candidates,ids){
  const removed=[], failed=[];
  for(const {id,digest,generation,path,bytes,identity} of candidates){
    if(!ids.has(id))continue;
    try{
      const current=await stat(path);
      if(!current?.isDirectory()||Object.keys(identity).some(key=>identity[key]!==current[key]))throw Error('环境目录已变更');
      const release=join(path,'..');
      if(!(await stat(release))?.isDirectory()||await smallFile(join(release,'owner'),64)!==digest)
        throw Error('环境所有权已变更');
      const ready=await readReady(release,digest);
      if(!ready.valid||ready.env!==generation&&await smallFile(generationOwner(path),64)!==digest)
        throw Error('环境所有权无法确认');
      await rm(path,{recursive:true,force:false});
      removed.push({id,bytes});
    }catch{failed.push({id,error:'未删除，目录已变更或正在使用。'});}
  }
  return {removed,failed,removedBytes:removed.reduce((n,r)=>n+r.bytes,0)};
}
