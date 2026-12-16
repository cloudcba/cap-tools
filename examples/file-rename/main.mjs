import { createHash } from 'node:crypto';
import { link, lstat, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
const fold = x => x.normalize('NFC').toLowerCase();
function checkPrefix(prefix){
  if(/[\x00-\x1f<>:"/\\|?*]/u.test(prefix)||!prefix.trim()||/[. ]$/.test(prefix))throw Error('前缀不能含路径符号、控制字符或以空格、点结尾');
}
function collides(names,targets,dest,toName){
  return names.has(dest)||targets.has(dest)||Buffer.byteLength(toName)>255||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(toName)||/[. ]$/.test(toName);
}

function planNames(input){
  const {names: supplied,prefix}=input;
  checkPrefix(prefix);
  if(!Array.isArray(supplied)||supplied.length>400||supplied.some(x=>typeof x!=='string'||!x||x==='.'||x==='..'||/[\x00-\x1f\x7f<>:"/\\|?*]/u.test(x)||Buffer.byteLength(x)>255))
    throw Error('只接收最多 400 个文件名，不接收路径');
  if(new Set(supplied).size!==supplied.length)throw Error('文件名列表不能重复');
  const names=new Set(supplied.map(fold)),targets=new Set(), rows=[];
  for(const fromName of [...supplied].sort()){
    if(fromName.startsWith('.')||fromName.startsWith(prefix))continue;
    const toName=prefix+fromName,dest=fold(toName);
    const conflict=collides(names,targets,dest,toName);
    targets.add(dest);rows.push({fromName,toName,conflict});
  }
  return {count:rows.length,rows};
}
async function plan(directory,prefix){
  checkPrefix(prefix);
  const entries=await readdir(directory,{withFileTypes:true});
  if(entries.length>400)throw Error('目录超过 400 个条目，请拆分后再试');
  const names=new Set(entries.map(x=>fold(x.name))), targets=new Set(), rows=[], signatures=[];
  for(const e of entries.filter(x=>x.isFile()&&!x.name.startsWith('.')&&!x.name.startsWith(prefix)).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
    const fromName=e.name,toName=prefix+fromName;
    const dest=fold(toName), info=await lstat(join(directory,fromName));
    if(!info.isFile())throw Error('源文件已改变，请重新预览');
    const conflict=collides(names,targets,dest,toName);
    targets.add(dest);rows.push({fromName,toName,conflict});signatures.push([fromName,toName,info.dev,info.ino,info.size,info.mtimeMs]);
  }
  const proof=createHash('sha256').update(JSON.stringify([directory,prefix,rows,signatures])).digest('hex');
  return {proof,count:rows.length,rows};
}
export async function run(input,ctx){
  if(Object.hasOwn(input,'names'))return planNames(input);
  const {directory,prefix,proof}=input;
  const result=await plan(directory,prefix);
  if(!proof)return result;
  if(result.proof!==proof)throw Error('目录内容或前缀已有变化，请重新预览');
  if(result.rows.some(x=>x.conflict))throw Error('改名存在冲突，未修改文件');
  const done=[];
  for(const {fromName,toName} of result.rows){
    try {
      const from=join(directory,fromName),to=join(directory,toName);
      await link(from,to); // atomically fails if the destination exists
      try {
        const [old,created]=await Promise.all([lstat(from),lstat(to)]);
        if(!old.isFile()||!created.isFile()||old.dev!==created.dev||old.ino!==created.ino)throw Error('源文件在改名时发生改变');
        await unlink(from);
      }catch(e){throw Error('未确认完成，目标可能保留了副本 '+toName+': '+e.message);}
      done.push(fromName);ctx.log(fromName+' → '+toName);
      ctx.progress(done.length/result.rows.length);
    }catch(e){throw Error('已完成 '+done.length+' 项，后续未执行。请核对文件。'+e.message);}
  }
  return {renamed:done.length};
}
