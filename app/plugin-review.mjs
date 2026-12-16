import {migrationChain} from './plugin-migration.mjs';
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import { inside, safePath } from './catalog.mjs';

const textPath=/\.(?:[cm]?[jt]sx?|json|py|css|html|md|txt|lock|ya?ml|toml|sql|svg|csv)$/i;
export async function reviewedText(root,path,hash,max=64_000){
  if(!hash||!textPath.test(path))return null;
  const file=safePath(root,path),actual=await realpath(file),origin=await realpath(root), st=await lstat(file);
  if(!inside(origin,actual)||relative(origin,actual)!==relative(root,file)||!st.isFile())throw Error('文件路径已变化，请重新校验');
  if(st.size>max)return null;
  const bytes=await readFile(file);
  if(bytes.length>max||createHash('sha256').update(bytes).digest('hex')!==hash)throw Error('文件内容已变化，请重新校验');
  if(bytes.includes(0))return null;
  try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return null;}
}
const equal=(a,b)=>JSON.stringify(ordered(a))===JSON.stringify(ordered(b));
function ordered(x){
  if(Array.isArray(x))return x.map(ordered);
  if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(k=>[k,ordered(x[k])]));
  return x;
}
const schemaDelta=(a,b)=>{
  const propsA=a?.properties??{},propsB=b?.properties??{};
  return {
    added:Object.keys(propsB).filter(k=>!Object.hasOwn(propsA,k)).sort(),
    removed:Object.keys(propsA).filter(k=>!Object.hasOwn(propsB,k)).sort(),
    changed:Object.keys(propsA).filter(k=>Object.hasOwn(propsB,k)&&!equal(propsA[k],propsB[k])).sort(),
    requiredAdded:(b?.required??[]).filter(k=>!(a?.required??[]).includes(k)),
    requiredRemoved:(a?.required??[]).filter(k=>!(b?.required??[]).includes(k))
  };
};
export function upgradeImpact(old,candidate){
  if(!old)return null;
  const issues=[];
  const add=(kind,label,blocking=false)=>issues.push({kind,label,blocking});
  const before=old.manifest,after=candidate.manifest;
  const storage=m=>m.storage?.sqlite?m.storage.schemaVersion:0;
  if(storage(before)!==storage(after)){
    const allowed=!!migrationChain(before,after);
    add('storage','业务 SQLite 版本 '+storage(before)+' → '+storage(after)+(allowed?'；发布后需确认迁移并切换':'；缺少适用的受保护迁移路径'),!allowed);
  }
  if(!equal(before.runtime,after.runtime))add('runtime','执行器、解释器版本或依赖声明有变化');
  if(!equal(before.platforms??[],after.platforms??[]))add('platform','目标系统声明有变化');
  const locks=[before.runtime.dependencyFile,after.runtime.dependencyFile].filter(Boolean);
  if(locks.some(x=>old.fingerprints[x]!==candidate.fingerprints[x]))add('dependency','依赖清单内容有变化');
  for(const [id,c] of old.commands){
    const target=candidate.commands.get(id);
    if(!target){add('command-removed',id+' 命令被移除');continue;}
    if(!equal(c.paths??{},target.paths??{})||Boolean(c.confirm)!==Boolean(target.confirm)||!equal(c.automation??null,target.automation??null))
      add('permissions',id+' 的文件授权、确认或自动化声明有变化');
    for(const field of ['input','output']){
      const a=c[field+'Definition'],b=target[field+'Definition'];if(equal(a,b))continue;
      const delta=schemaDelta(a,b), labels=[];
      for(const [k,title] of Object.entries({added:'新增',removed:'删除',changed:'约束变化',requiredAdded:'新增必填',requiredRemoved:'移除必填'}))
        if(delta[k].length)labels.push(title+' '+delta[k].slice(0,12).join('、')+(delta[k].length>12?' …':''));
      add(field,id+' '+(field==='input'?'输入':'输出')+'：'+(labels.join('；')||'结构有变化'));
    }
  }
  for(const id of candidate.commands.keys())if(!old.commands.has(id))add('command-added',id+' 新增命令');
  return {before:before.version,after:after.version,issues,blocking:issues.some(i=>i.blocking)};
}

function lines(t){return t===''?[]:t.split('\n').map(v=>v.endsWith('\r')?v.slice(0,-1):v);}
export function lineDiff(a,b,{maxLines=540,context=3}={}){
  const old=lines(a), newer=lines(b);
  if(old.length>maxLines||newer.length>maxLines)return {kind:'summary',reason:'文本较长，请在外部编辑器审阅',oldLines:old.length,newLines:newer.length};
  const cols=newer.length+1, dp=new Uint16Array((old.length+1)*cols);
  for(let i=old.length-1;i>=0;i--)for(let j=newer.length-1;j>=0;j--){
    const k=i*cols+j;
    dp[k]=old[i]===newer[j]?1+dp[k+cols+1]:Math.max(dp[k+cols],dp[k+1]);
  }
  const all=[];
  for(let i=0,j=0;i<old.length||j<newer.length;){
    if(i<old.length&&j<newer.length&&old[i]===newer[j])all.push({t:'same',old:++i,next:++j,text:old[i-1]});
    else if(i<old.length&&(j===newer.length||dp[(i+1)*cols+j]>=dp[i*cols+j+1]))all.push({t:'delete',old:++i,text:old[i-1]});
    else all.push({t:'add',next:++j,text:newer[j-1]});
  }
  const keep=new Set();
  all.forEach((x,i)=>{if(x.t!=='same')for(let j=Math.max(0,i-context);j<=Math.min(all.length-1,i+context);j++)keep.add(j);});
  const rows=[];let omitted=0;
  all.forEach((x,i)=>{if(!keep.has(i)){omitted++;return;}if(omitted){rows.push({t:'gap',count:omitted});omitted=0;}rows.push(x);});
  if(omitted&&rows.length)rows.push({t:'gap',count:omitted});
  return {kind:'text',rows,added:all.filter(x=>x.t==='add').length,removed:all.filter(x=>x.t==='delete').length,
    lineEndingsChanged:a!==b&&all.every(x=>x.t==='same')};
}
