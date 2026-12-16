import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat,mkdir,open,realpath,writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const MAX_MANAGED_FILE=8*1024*1024;
const basenamePattern=/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const device=/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
export function managedFileName(name){
  if(typeof name!=='string'||!basenamePattern.test(name)||name.endsWith('.')||device.test(name))
    throw Error('文件产物必须是本次运行目录中的安全文件名');
  return name;
}
export async function managedRunDir(dataRoot,runId,{create=false}={}){
  if(typeof runId!=='string'||!(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(runId)))throw Error('无效的运行 ID');
  const runs=join(await realpath(dataRoot),'runs');
  if(create)await mkdir(runs,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
  if(!(await lstat(runs)).isDirectory())throw Error('文件产物根目录无效');
  const dir=join(runs,runId);
  if(create)await mkdir(dir,{mode:0o700});
  return dir;
}
async function managedPath(workDir,name){
  managedFileName(name);
  const rootStat=await lstat(workDir);
  if(!rootStat.isDirectory())throw Error('文件产物的运行目录无效');
  const root=await realpath(workDir);
  return join(root,name);
}
function valid(info,limit){
  return info.isFile()&&info.nlink===1n&&info.size<=BigInt(limit);
}
function same(a,b){
  return a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
}
export async function readManagedFile(workDir,name){
  const path=await managedPath(workDir,name);
  return {name,path,bytes:await readStableFile(path,MAX_MANAGED_FILE)};
}

// Callers must supply a host-resolved path, never an Agent argument.
export async function readStableFile(path,limit,{authorize}={}){
  const exact={bigint:true};
  const before=await lstat(path,exact);
  if(!valid(before,limit)||(authorize&&!authorize(before)))throw Error('文件不是普通单链接文件，或超过 '+Math.floor(limit/(1024*1024))+' MiB');
  const handle=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    const opened=await handle.stat(exact);
    if(!valid(opened,limit)||!same(before,opened)||(authorize&&!authorize(opened)))throw Error('文件产物在读取前发生变更');
    const bytes=Buffer.alloc(Number(opened.size));
    let offset=0;
    while(offset<bytes.length){
      const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
      if(!bytesRead)throw Error('文件产物在读取时缩短');
      offset+=bytesRead;
    }
    if(!same(opened,await handle.stat(exact))||!same(opened,await lstat(path,exact)))throw Error('文件产物在读取时发生变更');
    return bytes;
  }finally{await handle.close();}
}

export async function stageManagedInput(command,data,managed,workDir){
  const port=command.automation?.inputContract;
  if(port?.transport!=='file'){
    if(managed)throw Error('此指令不接收受管文件');
    return;
  }
  if(!managed||managed.name!==data[port.field]||!Buffer.isBuffer(managed.bytes)||managed.bytes.length>MAX_MANAGED_FILE)
    throw Error('此指令只接受本次流程由宿主提供的受管文件');
  const path=await managedPath(workDir,managed.name);
  await writeFile(path,managed.bytes,{flag:'wx',mode:0o600});
}


export const managedDigest=bytes=>createHash('sha256').update(bytes).digest('hex');

// User-triggered reading is scoped to the caller's plugin and to an exact
// declared file contract. Only outcomes hashed by the host can be reopened.
export async function readTextArtifact(catalog,runId,plugin,type,version){
  const row=catalog.record(runId,plugin), port=catalog.managedOutputPort(row);
  if(!port||type!==port.type||version!==port.version||!row.artifact_digest)
    throw Error('没有与此插件和格式匹配的已校验产物。');
  const {bytes}=await readManagedFile(await managedRunDir(catalog.root,row.id),row.result[port.field]);
  if(managedDigest(bytes)!==row.artifact_digest)throw Error('文件产物内容已变化，请重新生成。');
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}
