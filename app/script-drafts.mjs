import {writeFile,realpath} from 'node:fs/promises';
import {basename, dirname, extname, isAbsolute, join, relative, sep} from 'node:path';

const types={javascript:'.mjs',python:'.py'};
const under=(root,target)=>{
  const r=relative(root,target);return r===''||!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep);
};
export async function saveScriptDraft({kind,source,managedRoot,choose}){
  if(!Object.hasOwn(types,kind)||typeof source!=='string'||!source.trim()||Buffer.byteLength(source)>64*1024||source.includes('\0'))
    throw Error('仅支持不超过 64 KiB 的 JavaScript 或 Python 草稿');
  const extension=types[kind],path=await choose('Cap-Tools-script-draft'+extension,extension.slice(1));
  if(!path)return false;
  if(!isAbsolute(path)||extname(path).toLowerCase()!==extension)throw Error('请选择 '+extension+' 文件');
  const root=await realpath(managedRoot), parent=await realpath(dirname(path)), target=join(parent,basename(path));
  if(under(root,target))throw Error('请存到工作台数据目录之外，避免改动正式插件和本机数据');
  try{await writeFile(target,source.endsWith('\n')?source:source+'\n',{mode:0o600,flag:'wx'});}
  catch(e){if(e.code==='EEXIST')throw Error('同名文件已存在，未覆盖');throw e;}
  return true;
}
