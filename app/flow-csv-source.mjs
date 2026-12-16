import {createHash} from 'node:crypto';
import {lstat,realpath} from 'node:fs/promises';
import {extname,isAbsolute} from 'node:path';
import {readStableFile} from './managed-artifacts.mjs';

export const MAX_FLOW_SOURCE_CSV=3*1024*1024;
const changed='绑定的 CSV 已变更位置、被替换或不可读取，请在桌面重新绑定';
export function csvDigest(bytes){
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_FLOW_SOURCE_CSV||bytes.includes(0))
    throw Error('请选择非空的 UTF-8 CSV（最多 3 MiB）');
  try{new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw Error('CSV 必须为 UTF-8 编码');}
  return createHash('sha256').update(bytes).digest('hex');
}
const fileIdentity=info=>info.ino!==0n&&info.birthtimeNs>0n&&[info.dev,info.ino,info.birthtimeNs].join(':');
async function pathStillBound(path,identity){
  const resolved=await realpath(path);
  if(resolved!==path||fileIdentity(await lstat(path,{bigint:true}))!==identity)throw Error(changed);
}
async function readCsv(path,identity){
  const authorize=stat=>fileIdentity(stat)===identity;
  let bytes;
  try{
    if(typeof path!=='string'||!isAbsolute(path)||extname(path).toLowerCase()!=='.csv'||
      typeof identity!=='string'||!/^\d+:\d+:\d+$/.test(identity))throw Error(changed);
    await pathStillBound(path,identity);
    bytes=await readStableFile(path,MAX_FLOW_SOURCE_CSV,{authorize});
    await pathStillBound(path,identity);
  }catch{throw Error(changed);}
  return {bytes,digest:csvDigest(bytes)};
}
// This runs only after the host's file picker, never on a plugin or CLI argument.
export async function prepareLiveCsv(path){
  if(typeof path!=='string'||!isAbsolute(path)||extname(path).toLowerCase()!=='.csv')throw Error('请选择 CSV 文件');
  const info=await lstat(path,{bigint:true});
  if(!info.isFile())throw Error('请选择真实 CSV 文件，不支持文件链接');
  path=await realpath(path);
  const identity=fileIdentity(info);
  if(!identity)throw Error('当前文件系统无法可靠地确认文件身份，请使用快照模式');
  const {digest}=await readCsv(path,identity);
  return {path,identity,digest};
}
export function readLiveCsv({path,identity}){
  return readCsv(path,identity);
}
