import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pluginZip} from './plugin-zip.mjs';

const names=['cap-tools.mjs','wire.mjs','README.md'];
export async function buildCliPackage(source){
  return pluginZip(await Promise.all(names.map(async name=>[name,await readFile(join(source,name))])));
}

export async function saveCliPackage(source,choose){
  const destination=await choose('Cap-Tools-CLI.zip');
  if(!destination)return false;
  if(!destination.toLowerCase().endsWith('.zip'))throw Error('请使用 .zip 扩展名保存');
  const bytes=await buildCliPackage(source);
  try{await writeFile(destination,bytes,{flag:'wx'});}
  catch(e){if(e.code==='EEXIST')throw Error('文件已存在，未覆盖。请选择新名称。');throw e;}
  return true;
}
