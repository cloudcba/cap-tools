import {constants} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {basename,extname} from 'node:path';
import {maxChatAttachmentBytes} from '../renderer/chat-file-paste.js';

export const chatAttachmentExtensions=Object.freeze(['txt','md','csv','json','tsv','log']);

const extensions=new Set(chatAttachmentExtensions.map(x=>'.'+x));
function checkName(name){
  if(typeof name!=='string'||name.length>255||name.includes('/')||name.includes('\\')||
    /[:\p{Cc}\p{Cf}]/u.test(name)||!extensions.has(extname(name).toLowerCase()))
    throw Error('仅支持 TXT、Markdown、CSV、JSON、TSV 与 LOG 文本文件');
}
export function decodeChatAttachment(name,bytes){
  checkName(name);
  if(!(bytes instanceof Uint8Array)||bytes.byteLength>maxChatAttachmentBytes)
    throw Error('请选择 24 KB 以内的普通文本文件');
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch{throw Error('文件不是有效的 UTF-8 文本');}
  if(text.includes('\0'))throw Error('文件不是可用的纯文本');
  return {name,text};
}
export async function readChatAttachment(path){
  const actual=await realpath(path),name=basename(actual);
  checkName(name);
  if(!(await lstat(actual)).isFile())throw Error('请选择普通文本文件');
  const fd=await open(actual,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    const stat=await fd.stat();
    if(!stat.isFile()||stat.size>maxChatAttachmentBytes)throw Error('请选择 24 KB 以内的普通文本文件');
    const buffer=Buffer.alloc(maxChatAttachmentBytes+1);
    let size=0;
    while(size<buffer.length){
      const {bytesRead}=await fd.read(buffer,size,buffer.length-size,size);
      if(!bytesRead)break;
      size+=bytesRead;
    }
    return decodeChatAttachment(name,buffer.subarray(0,size));
  }finally{await fd.close();}
}
