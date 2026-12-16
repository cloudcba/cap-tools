import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {deflateSync,inflateSync} from 'node:zlib';
import decodeJpeg from './vendor/jpeg-decoder.cjs';
import {imageInfo} from './ui/model.mjs';

const PNG=Buffer.from([137,80,78,71,13,10,26,10]);
const RESULT='商品素材.png';
const INPUT_LIMIT=470_000;
const OUTPUT_LIMIT=8*1024*1024;
const MAX_PIXELS=1080*1920;
const crcTable=Uint32Array.from({length:256},(_,i)=>{
  for(let k=0;k<8;k++)i=i&1?(i>>>1)^0xedb88320:i>>>1;
  return i>>>0;
});
function crc(data){
  let c=0xffffffff;
  for(let i=0;i<data.length;i++)c=(c>>>8)^crcTable[(c^data[i])&255];
  return (c^0xffffffff)>>>0;
}
function chunk(type,data){
  const result=Buffer.allocUnsafe(data.length+12);
  result.writeUInt32BE(data.length);result.write(type,4,'ascii');data.copy(result,8);
  result.writeUInt32BE(crc(result.subarray(4,8+data.length)),8+data.length);
  return result;
}
function verifyPng(data,width,height){
  let pos=8, seenHeader=false, seenEnd=false, bpp, segments=[];
  while(pos+12<=data.length){
    const len=data.readUInt32BE(pos), end=pos+len+12;
    if(end>data.length)break;
    const kind=data.toString('ascii',pos+4,pos+8);
    if(crc(data.subarray(pos+4,end-4))!==data.readUInt32BE(end-4))throw Error('PNG 校验失败。');
    if(kind==='IHDR'&&pos===8&&len===13){
      const bits=data[pos+16],color=data[pos+17];
      if(bits!==8||![2,6].includes(color)||data[pos+18]||data[pos+19]||data[pos+20])throw Error('不支持此 PNG 输出格式。');
      bpp=color===2?3:4;seenHeader=true;
    }else if(seenHeader&&kind==='IDAT')segments.push(data.subarray(pos+8,end-4));
    else if(seenHeader&&kind==='IEND'&&len===0&&end===data.length){seenEnd=true;break;}
    else if(!seenHeader||!/^[a-z][A-Za-z]{3}$/.test(kind))throw Error('不支持此 PNG 数据块。');
    pos=end;
  }
  if(!seenEnd||!segments.length)throw Error('PNG 文件不完整。');
  const stride=width*bpp+1;
  const pixels=inflateSync(Buffer.concat(segments),{maxOutputLength:stride*height});
  if(pixels.length!==stride*height)throw Error('PNG 尺寸校验失败。');
  for(let p=0;p<pixels.length;p+=stride)if(pixels[p]>4)throw Error('PNG 像素过滤格式无效。');
}
function jpegAsPng(data,width,height){
  const decoded=decodeJpeg(data,{useTArray:true,formatAsRGBA:false,maxResolutionInMP:2.1,maxMemoryUsageInMB:64,tolerantDecoding:false});
  if(decoded.width!==width||decoded.height!==height||decoded.data.length!==width*height*3)throw Error('导出像素与预期尺寸不一致。');
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
  const row=width*3, raw=Buffer.allocUnsafe((row+1)*height);
  for(let y=0;y<height;y++){
    const target=y*(row+1), source=y*row;
    raw[target]=1; // PNG Sub filter reduces photo and UI color entropy.
    for(let x=0;x<row;x++)raw[target+x+1]=decoded.data[source+x]-(x>=3?decoded.data[source+x-3]:0);
  }
  return Buffer.concat([PNG,chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
export async function run({base64,format,width,height,target},ctx){
  if(typeof base64!=='string'||base64.length>INPUT_LIMIT||base64.length%4||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)||!['png','jpeg'].includes(format)||
    !Number.isInteger(width)||!Number.isInteger(height)||Math.min(width,height)<1||Math.max(width,height)>1920||width*height>MAX_PIXELS)
    throw Error('导出图像超过支持的大小。');
  const input=Buffer.from(base64,'base64');
  if(input.toString('base64')!==base64)throw Error('图像编码无效。');
  const info=imageInfo(input);
  if(!info||info.format!==format||info.width!==width||info.height!==height)throw Error('导出图片格式或尺寸不正确。');
  let png=input;
  if(format==='png')verifyPng(input,width,height);
  else png=jpegAsPng(input,width,height);
  if(png.length>OUTPUT_LIMIT)throw Error('PNG 超过 8 MiB，请降低导出比例。');
  const metadata={width,height,bytes:png.length,compressed:format==='jpeg'};
  if(target==='inline'){
    const pngBase64=png.toString('base64');
    if(pngBase64.length>180000)throw Error('输出太大，请改用桌面导出');
    return {pngBase64,...metadata};
  }
  const outputFile=join(ctx.workDir,RESULT);
  await writeFile(outputFile,png,{flag:'wx'});
  return {outputFile,...metadata};
}
