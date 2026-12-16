import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

export const offlineMode='offline-wheels';
const canonical=name=>name.toLowerCase().replace(/[-_.]+/g,'-');
const pin=/^([a-zA-Z0-9][a-zA-Z0-9_.-]{0,79})==([0-9][a-zA-Z0-9.!+_-]{0,79})((?:\s+--hash=sha256:[0-9a-f]{64})+)$/;
const wheel=/^wheels\/([a-zA-Z0-9_.]{1,80})-([a-zA-Z0-9.!+_]{1,80})-(?:[0-9][a-zA-Z0-9_.]*-)?[a-zA-Z0-9_.]+-[a-zA-Z0-9_.]+-[a-zA-Z0-9_.]+\.whl$/;
export async function pythonDelivery(root,runtime,fingerprints){
  if(runtime.dependencyMode===undefined)return null;
  if(runtime.type!=='python'||runtime.dependencyMode!==offlineMode||!runtime.dependencyFile||
    !Object.hasOwn(fingerprints,runtime.dependencyFile)||runtime.dependencyFile.startsWith('wheels/'))
    throw Error('独立 Python 环境需要离线锁文件和 wheels/ 依赖');
  const raw=await readFile(join(root,runtime.dependencyFile),'utf8');
  if(Buffer.byteLength(raw)>32768)throw Error('离线依赖锁文件过大');
  const pins=new Map();
  for(const line of raw.split(/\r?\n/)){
    const clean=line.trim();if(!clean||clean.startsWith('#'))continue;
    const m=pin.exec(clean);
    if(!m)throw Error('离线锁文件只接受名称==版本及 SHA-256；不接受 URL、路径或构建选项');
    const name=canonical(m[1]), hashes=m[3].trim().split(/\s+/).map(s=>s.slice(14));
    if(pins.size>=40||pins.has(name)||new Set(hashes).size!==hashes.length)throw Error('离线锁文件的依赖重复或超过上限');
    pins.set(name,{name,version:m[2],hashes:new Set(hashes),matched:new Set()});
  }
  if(!pins.size)throw Error('离线锁文件不能为空');
  const wheels=[];
  for(const [path,digest] of Object.entries(fingerprints)){
    if(!path.startsWith('wheels/'))continue;
    const match=wheel.exec(path), row=match&&pins.get(canonical(match[1]));
    if(!row||row.version!==match[2]||!row.hashes.has(digest))throw Error('wheel 未锁定或校验失败：'+path);
    row.matched.add(digest);
    wheels.push({path,digest});
  }
  if(wheels.length>80||[...pins.values()].some(x=>x.hashes.size!==x.matched.size))
    throw Error('离线依赖包不全：锁文件中的每个摘要都必须有对应 wheel');
  return {pins:[...pins.values()].map(({name,version})=>[name,version]),wheels,lockDigest:fingerprints[runtime.dependencyFile]};
}
