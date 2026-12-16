import {writeFile} from 'node:fs/promises';
import {basename,extname} from 'node:path';
import {crc32} from 'node:zlib';
import yauzl from 'yauzl';
import {pluginZip} from './plugin-zip.mjs';
import {readStableFile} from './managed-artifacts.mjs';
import {MAX_SKILL_BYTES,parseSkill} from './chat-skills.mjs';
import {MAX_SKILL_RESOURCE_BYTES,MAX_SKILL_RESOURCE_TOTAL,skillResources,skillResourceType,validateSkillParts} from './skill-resources.mjs';

const MAX_ARCHIVE=2*1024*1024;
const md=bytes=>{
  try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch{throw Error('SKILL.md 必须为 UTF-8。');}
};
const zipStream=(zip,entry)=>new Promise((resolve,reject)=>zip.openReadStream(entry,(error,stream)=>error?reject(error):resolve(stream)));

export function readSkillZip(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length>MAX_ARCHIVE)throw Error('技能 ZIP 不可超过 2 MiB。');
  return new Promise((resolve,reject)=>yauzl.fromBuffer(bytes,{lazyEntries:true,strictFileNames:true,validateEntrySizes:true},(error,zip)=>{
    if(error){reject(Error('无法读取技能 ZIP。',{cause:error}));return;}
    const members=[],seen=new Set();let total=0;
    const fail=e=>{zip.close();reject(e);};
    if(zip.entryCount>64){fail(Error('技能包文件数量超出限制。'));return;}
    zip.once('error',fail);
    zip.on('entry',entry=>void (async()=>{
      const file=entry.fileName,directory=file.endsWith('/'),name=directory?file.slice(0,-1):file;
      validateSkillParts(name);
      if(seen.has(name.toLowerCase()))throw Error('技能 ZIP 包含重名路径。');
      seen.add(name.toLowerCase());
      const mode=(entry.externalFileAttributes>>>16)&0o170000;
      if((entry.generalPurposeBitFlag&1)||mode!==0&&mode!==(directory?0o040000:0o100000))throw Error('技能 ZIP 不允许加密文件、链接或特殊文件。');
      if(directory){if(entry.uncompressedSize!==0)throw Error('技能 ZIP 目录记录异常。');zip.readEntry();return;}
      const leaf=basename(name),limit=leaf==='SKILL.md'?MAX_SKILL_BYTES:MAX_SKILL_RESOURCE_BYTES;
      if(entry.uncompressedSize>limit||(total+=entry.uncompressedSize)>MAX_SKILL_RESOURCE_TOTAL+MAX_SKILL_BYTES)
        throw Error('技能 ZIP 解包大小超出限制。');
      const stream=await zipStream(zip,entry),chunks=[];let size=0;
      for await(const chunk of stream){if((size+=chunk.length)>limit)throw Error('技能 ZIP 解包大小超出限制。');chunks.push(chunk);}
      const contents=Buffer.concat(chunks);
      if(crc32(contents)!==entry.crc32)throw Error('技能 ZIP 内容校验失败。');
      members.push([name,contents]);zip.readEntry();
    })().catch(fail));
    zip.once('end',()=>{
      try{
        const candidates=members.filter(([p])=>/^(?:[^/]+\/)?SKILL\.md$/.test(p));
        if(candidates.length!==1)throw Error('技能 ZIP 需要恰好一个 SKILL.md，放在根目录或同名技能目录。');
        const [main,content]=candidates[0],prefix=main.slice(0,-'SKILL.md'.length);
        const raw=md(content),parsed=parseSkill(raw);
        if(prefix&&prefix!==parsed.id+'/')throw Error('技能目录名必须与 SKILL.md 的 name 相同。');
        const assets=members.filter(([p])=>p!==main).map(([p,bytes])=>{
          if(!p.startsWith(prefix))throw Error('技能包不得混入其他目录。');
          const path=p.slice(prefix.length);skillResourceType(path);return {path,bytes};
        });
        resolve({raw,parsed,resources:skillResources(assets)});
      }catch(e){reject(e);}
    });
    zip.readEntry();
  }));
}

export async function readSkillPackage(path){
  if(extname(path).toLowerCase()==='.zip')return readSkillZip(await readStableFile(path,MAX_ARCHIVE));
  if(basename(path).toLowerCase()!=='skill.md')throw Error('请选择 SKILL.md 或技能 ZIP。');
  const raw=md(await readStableFile(path,MAX_SKILL_BYTES));
  return {raw,parsed:parseSkill(raw),resources:[]};
}

export async function exportSkillPackage(library,id,digest,choose){
  const requested=library.read(id,digest);
  const path=await choose(requested.id+'.zip');
  if(!path)return false;
  if(typeof path!=='string'||!/\.zip$/i.test(path))throw Error('请使用 .zip 扩展名保存。');
  const skill=library.read(id,digest);
  const members=library.resourceBytes(id,digest);
  const zip=pluginZip([[skill.id+'/SKILL.md',Buffer.from(skill.text,'utf8')],...members.map(r=>[skill.id+'/'+r.path,r.bytes])]);
  try{await writeFile(path,zip,{flag:'wx',mode:0o600});}
  catch(e){if(e.code==='EEXIST')throw Error('文件已存在，未覆盖。请选择新名称。');throw e;}
  return true;
}
