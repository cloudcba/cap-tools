import {createHash} from 'node:crypto';

export const MAX_SKILL_RESOURCES=24;
export const MAX_SKILL_RESOURCE_BYTES=256*1024;
export const MAX_SKILL_RESOURCE_TOTAL=1024*1024;
const safePart=/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]{0,79}$/u;
const reserved=/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const textExtension=/\.(?:md|txt|csv|json|yaml|yml)$/i;
const imageExtension=/\.(?:png|jpg|jpeg|webp)$/i;

export function validateSkillParts(path){
  if(typeof path!=='string'||path!==path.normalize('NFC')||path.length>192)throw Error('技能包路径格式无效。');
  const parts=path.split('/');
  if(parts.length>6||parts.some(p=>!safePart.test(p)||p.endsWith('.')||p.endsWith(' ')||reserved.test(p)))
    throw Error('技能包包含不安全的路径。');
  return parts;
}

export function skillResourceType(path){
  const [folder,...parts]=validateSkillParts(path);
  if(!parts.length||!['assets','references'].includes(folder))throw Error('只支持 references/ 与 assets/ 下的资料；不安装 scripts/ 或其他可执行内容。');
  if(textExtension.test(path))return 'text';
  if(folder==='assets'&&imageExtension.test(path))return 'image';
  throw Error('技能资源仅接受 UTF-8 资料或 PNG、JPEG、WebP 图片。');
}

export function skillResources(input=[]){
  if(!Array.isArray(input)||input.length>MAX_SKILL_RESOURCES)throw Error('技能资源数量超出限制。');
  let total=0;const names=new Set(),entries=[];
  for(const {path,bytes} of input){
    const kind=skillResourceType(path),key=path.toLowerCase();
    if([...names].some(n=>key===n||key.startsWith(n+'/')||n.startsWith(key+'/')))throw Error('技能包包含重名或冲突资源。');
    names.add(key);
    if(!(bytes instanceof Uint8Array)||bytes.length>MAX_SKILL_RESOURCE_BYTES||(total+=bytes.length)>MAX_SKILL_RESOURCE_TOTAL)
      throw Error('技能资源超过 256 KiB/文件或 1 MiB/包。');
    const content=Buffer.from(bytes);
    if(kind==='text'){
      let decoded;
      try{decoded=new TextDecoder('utf-8',{fatal:true}).decode(content);}catch{throw Error('技能文本资源必须是 UTF-8。');}
      if(/\0/.test(decoded))throw Error('技能文本资源包含无效字符。');
    }else{
      const ext=path.split('.').at(-1).toLowerCase();
      const good=ext==='png'?content.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
        ext==='webp'?content.toString('ascii',0,4)==='RIFF'&&content.toString('ascii',8,12)==='WEBP':
        content.subarray(0,3).equals(Buffer.from([255,216,255]));
      if(!good)throw Error('技能图片内容与扩展名不符。');
    }
    entries.push({path,kind,size:content.length,sha256:createHash('sha256').update(content).digest('hex'),bytes:content});
  }
  return entries.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}

export function skillDigest(bodyDigest,index){
  return index.length?createHash('sha256').update(JSON.stringify([bodyDigest,index])).digest('hex'):bodyDigest;
}
