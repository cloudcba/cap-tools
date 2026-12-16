import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { inspect } from './catalog.mjs';

const FILE='README.md', LIMIT=64*1024;
const idSyntax=/^[a-z][a-z0-9.-]{0,62}$/;
const versionSyntax=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const location=path=>lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
const fingerprint=bytes=>createHash('sha256').update(bytes).digest('hex');
const invalid=()=>Error('插件版本文档校验失败，请从可信安装包重新导入');

export async function readPluginDocs(catalog,id,requestedVersion,expectedDigest){
  if(typeof id!=='string'||!idSyntax.test(id))throw Error('无效的插件 ID');
  const plugin=catalog.get(id);
  if(!plugin)throw Error('未找到已安装插件');
  const version=requestedVersion??plugin.active;
  if(typeof version!=='string'||version.length>80||!versionSyntax.test(version))throw Error('无效的插件版本');
  const digest=catalog.digest(id,version);
  if(!digest||expectedDigest!==undefined&&digest!==expectedDigest)throw Error('未找到匹配的插件版本');
  const directory=catalog.entry(id,version), file=join(directory,FILE);
  if(!(await location(catalog.plugins))?.isDirectory()||
     !(await location(dirname(directory)))?.isDirectory()||
     !(await location(directory))?.isDirectory())throw invalid();
  const realDirectory=await realpath(directory);
  if(realDirectory!==join(await realpath(catalog.plugins),id,version))throw invalid();
  const marker=await location(file);
  if(marker&&!marker.isFile())throw invalid();
  if(marker&&marker.size>LIMIT)throw Error('README.md 超过 64 KiB，暂无法预览');
  const bundle=await inspect(directory);
  if(bundle.digest!==digest||bundle.manifest.id!==id||bundle.manifest.version!==version)throw invalid();
  if(!catalog.get(id)||catalog.digest(id,version)!==digest)throw invalid();
  const base={plugin:id,version,format:'markdown'};
  if(!Object.hasOwn(bundle.fingerprints,FILE))return {...base,available:false};
  if(!marker||!marker.isFile())throw invalid();
  let fd;
  try{
    if(await realpath(file)!==join(realDirectory,FILE))throw invalid();
    fd=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    const info=await fd.stat();
    if(!info.isFile()||info.size>LIMIT||info.dev!==marker.dev||info.ino!==marker.ino)throw invalid();
    const bytes=Buffer.alloc(LIMIT+1);let used=0;
    while(used<bytes.length){
      const {bytesRead}=await fd.read(bytes,used,bytes.length-used,used);
      if(!bytesRead)break;
      used+=bytesRead;
    }
    if(used>LIMIT||fingerprint(bytes.subarray(0,used))!==bundle.fingerprints[FILE])throw invalid();
    let text;
    try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used));}
    catch{throw Error('README.md 必须是有效的 UTF-8 文本');}
    if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text))throw Error('README.md 含不可见控制字符，拒绝显示');
    if(!catalog.get(id)||catalog.digest(id,version)!==digest)throw invalid();
    return text.trim()?{...base,available:true,text}:{...base,available:false};
  }catch(e){
    if(e.code)throw invalid();
    throw e;
  }finally{await fd?.close();}
}
