export const SIZES={
  square:{w:1080,h:1080,name:'商品主图',ratio:'1:1'},
  portrait:{w:1080,h:1350,name:'陈列海报',ratio:'4:5'},
  story:{w:1080,h:1920,name:'竖版故事',ratio:'9:16'},
  landscape:{w:1200,h:628,name:'社媒横图',ratio:'1.91:1'}
};
export const STYLES={
  studio:{name:'自然棚拍',palette:{bg:'#eae7dc',tile:'#d7ddc9',shadow:'#a1ac92',body:'#8b9a76',lid:'#414d39',ink:'#17271f',sub:'#415341'},layout:'cover'},
  gallery:{name:'杂志画廊',palette:{bg:'#f0e7db',tile:'#dfc9b5',shadow:'#ba9a84',body:'#ab725a',lid:'#57382c',ink:'#3f281f',sub:'#614437'},layout:'gallery'},
  minimal:{name:'极简商品',palette:{bg:'#e1e8ed',tile:'#bfcdd7',shadow:'#8ea6bb',body:'#738fa4',lid:'#304356',ink:'#152a3b',sub:'#385168'},layout:'minimal'}
};
export const DEFAULTS=Object.freeze({size:'square',style:'studio',title:'森林洗护',subtitle:'洗发水 · 300 mL',mark:'VERDE STUDIO',titleOn:true,markOn:true,fit:'cover',zoom:100,shiftX:0,shiftY:0});
const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,Math.round(n)));
export function safeDesign(raw={}){
  const d={...DEFAULTS};
  for(const [k,map] of [['size',SIZES],['style',STYLES]])if(typeof raw[k]==='string'&&Object.hasOwn(map,raw[k]))d[k]=raw[k];
  for(const [k,limit] of [['title',36],['subtitle',48],['mark',28]])if(typeof raw[k]==='string')d[k]=Array.from(raw[k].replace(/[\u0000-\u001f\u007f-\u009f]/g,'')).slice(0,limit).join('');
  for(const k of ['titleOn','markOn'])if(typeof raw[k]==='boolean')d[k]=raw[k];
  if(raw.fit==='contain')d.fit='contain';
  for(const [k,lo,hi] of [['zoom',100,175],['shiftX',-100,100],['shiftY',-100,100]])if(Number.isFinite(raw[k]))d[k]=clamp(raw[k],lo,hi);
  return d;
}
export function imagePlacement(iw,ih,w,h,style){
  const factor=(style.fit==='contain'?Math.min:Math.max)(w/iw,h/ih)*style.zoom/100;
  const sw=iw*factor,sh=ih*factor;
  // Crop controls move an image only when it exceeds the crop frame.
  return {x:(w-sw)/2+Math.max(0,sw-w)*style.shiftX/200,y:(h-sh)/2+Math.max(0,sh-h)*style.shiftY/200,w:sw,h:sh};
}
export const MAX_FILE=12*1024*1024;
export const MAX_IMAGE_PIXELS=24_000_000;
export function imageInfo(bytes){
  const n=bytes.length;
  const view=new DataView(bytes.buffer,bytes.byteOffset,n);
  if(n>=24&&view.getUint32(0)===0x89504e47&&view.getUint32(4)===0x0d0a1a0a&&view.getUint32(8)===13&&view.getUint32(12)===0x49484452){
    return {format:'png',width:view.getUint32(16),height:view.getUint32(20)};
  }
  if(n>=12&&view.getUint16(0)===0xffd8){
    let pos=2;
    const frame=new Set([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf]);
    while(pos+3<n){
      if(bytes[pos++]!==0xff)break;
      while(bytes[pos]===0xff)pos++;
      const type=bytes[pos++];
      if(type===0xd9||type===0xda||type===0x00||pos+2>n)break;
      const len=view.getUint16(pos);
      if(len<2||pos+len>n)break;
      if(frame.has(type)&&len>=8)return {format:'jpeg',width:view.getUint16(pos+5),height:view.getUint16(pos+3)};
      pos+=len;
    }
  }
  return null;
}
export function acceptablePhoto(bytes) {
  const info=imageInfo(bytes);
  if(!info)throw Error('不能识别图片。请选择 PNG 或 JPEG。');
  if(!info.width||!info.height||info.width*info.height>MAX_IMAGE_PIXELS||Math.max(info.width,info.height)>8192)
    throw Error('图片尺寸过大。最长边需不超过 8192 像素，总像素不超过 2400 万。');
  return info;
}
export function outputSize(preset,scale){
  if(!Object.hasOwn(SIZES,preset)||![1,.75,.5].includes(scale))throw Error('不支持此输出规格。');
  const {w,h}=SIZES[preset];
  return {width:Math.round(w*scale),height:Math.round(h*scale)};
}
