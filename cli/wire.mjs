import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const descriptor='agent-bridge.json';
export const requestLimit=380000, responseLimit=1400000;
export const requestName=/^[a-f0-9]{32}$/;
export const channelName=/^\.cap-agent-[A-Za-z0-9]{6}$/;
export const validKey=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function seal(key,aad,body){
  const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv);
  c.setAAD(Buffer.from(aad));
  const blob=Buffer.concat([c.update(JSON.stringify(body),'utf8'),c.final()]);
  return Buffer.concat([iv,c.getAuthTag(),blob]);
}
export function open(key,aad,blob){
  if(blob.length<29)throw Error('数据帧无效');
  const c=createDecipheriv('aes-256-gcm',Buffer.from(key,'hex'),blob.subarray(0,12));
  c.setAAD(Buffer.from(aad));
  c.setAuthTag(blob.subarray(12,28));
  return JSON.parse(Buffer.concat([c.update(blob.subarray(28)),c.final()]).toString('utf8'));
}
