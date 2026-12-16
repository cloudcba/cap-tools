import {STYLES,SIZES,imagePlacement} from './model.mjs';

const FONT='"PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", system-ui, sans-serif';
const SERIF='"Songti SC", "SimSun", "Noto Serif CJK SC", Georgia, serif';
const fill=(ctx,color,x,y,w,h)=>{ctx.fillStyle=color;ctx.fillRect(x,y,w,h);};
function rounded(ctx,color,x,y,w,h,r){
  ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fillStyle=color;ctx.fill();
}
function sample(ctx,p,x,y,w,h){
  ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();
  fill(ctx,p.tile,x,y,w,h);
  // A simple, editable demo composition, not a third-party stock photograph.
  const light=ctx.createLinearGradient(x,y,x+w,y+h);
  light.addColorStop(0,'#ffffff58');light.addColorStop(1,'#00000017');fill(ctx,light,x,y,w,h);
  const bw=Math.min(w*.35,h*.4),bh=bw*1.54,bx=x+(w-bw)/2,by=y+(h-bh)/2+h*.03;
  ctx.save();ctx.translate(bx+bw*.63,by+bh*.99);ctx.rotate(-.17);
  const shadow=ctx.createRadialGradient(0,0,0,0,0,bw*.97);shadow.addColorStop(0,p.shadow);shadow.addColorStop(1,'#00000000');
  ctx.scale(1,.21);fill(ctx,shadow,-bw,-bw,bw*2,bw*2);ctx.restore();
  const bottle=ctx.createLinearGradient(bx,by,bx+bw,by);
  bottle.addColorStop(0,p.body);bottle.addColorStop(.46,p.shadow);bottle.addColorStop(1,p.body);
  rounded(ctx,bottle,bx,by+bh*.17,bw,bh*.82,bw*.11);
  rounded(ctx,p.lid,bx+bw*.27,by,bw*.46,bh*.163,bw*.045);
  rounded(ctx,p.bg,bx+bw*.12,by+bh*.38,bw*.76,bh*.38,bw*.015);
  ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=p.ink;
  ctx.font='600 '+Math.round(bw*.126)+'px Georgia, serif';
  ctx.fillText('VERDE',bx+bw/2,by+bh*.53,bw*.71);
  ctx.font=Math.round(bw*.047)+'px '+FONT;ctx.fillText('BOTANICAL CARE',bx+bw/2,by+bh*.62,bw*.71);
  ctx.restore();
}
function photo(ctx,image,design,p,x,y,w,h){
  if(!image){sample(ctx,p,x,y,w,h);return;}
  fill(ctx,p.tile,x,y,w,h);ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();
  const destination=imagePlacement(image.width,image.height,w,h,design);
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
  ctx.drawImage(image,x+destination.x,y+destination.y,destination.w,destination.h);ctx.restore();
}
function text(ctx,s,x,y,available,size,color,{align='left',serif=false,weight=600}={}){
  if(!s||available<=0)return;
  ctx.textAlign=align;ctx.textBaseline='top';ctx.fillStyle=color;
  const font=serif?SERIF:FONT;
  ctx.font=weight+' '+size+'px '+font;
  const width=ctx.measureText(s).width;
  // Shrink long text modestly. The browser compresses any remaining overflow.
  if(width>available){size=Math.max(size*.55,size*available/width);ctx.font=weight+' '+size+'px '+font;}
  ctx.fillText(s,x,y,available);
}
export function paint(canvas,design,image,width=SIZES[design.size].w,height=SIZES[design.size].h){
  if(canvas.width!==width)canvas.width=width;
  if(canvas.height!==height)canvas.height=height;
  const ctx=canvas.getContext('2d',{alpha:false});
  const {palette:p,layout}=STYLES[design.style];
  fill(ctx,p.bg,0,0,width,height);
  const unit=Math.min(width,height), inset=Math.round(unit*.075);
  const titles=design.titleOn&&(design.title||design.subtitle), brand=design.markOn&&design.mark;
  const footer=brand?unit*.11:inset;
  if(width/height>1.45 && layout!=='minimal' && titles){
    const left=width*.415,available=left-inset*1.45;
    photo(ctx,image,design,p,left+inset*.25,inset,width-left-inset*1.25,height-inset-footer);
    text(ctx,design.title,inset,height*.36,available,unit*.105,p.ink,{serif:true});
    text(ctx,design.subtitle,inset,height*.56,available,unit*.031,p.sub,{weight:500});
    if(brand)text(ctx,design.mark,inset,height-inset*.84,width-inset*2,unit*.023,p.sub);
    return;
  }
  if(layout==='cover'){
    const titleSpace=titles?unit*.22:0;
    if(titles){
      text(ctx,design.title,inset,inset*.83,width-inset*2,unit*.087,p.ink,{serif:true});
      text(ctx,design.subtitle,inset,inset+unit*.135,width-inset*2,unit*.027,p.sub,{weight:500});
    }
    const top=inset+titleSpace;
    photo(ctx,image,design,p,inset,top,width-inset*2,height-top-footer);
    if(brand)text(ctx,design.mark,inset,height-footer*.73,width-inset*2,unit*.021,p.sub);
  }else if(layout==='gallery'){
    const caption=titles?unit*.205:0;
    photo(ctx,image,design,p,inset,inset,width-inset*2,height-inset-footer-caption);
    if(titles){
      text(ctx,design.title,width/2,height-footer-caption+unit*.035,width-inset*2,unit*.078,p.ink,{serif:true,align:'center'});
      text(ctx,design.subtitle,width/2,height-footer-unit*.07,width-inset*2,unit*.028,p.sub,{align:'center',weight:500});
    }
    if(brand)text(ctx,design.mark,width/2,height-footer*.78,width-inset*2,unit*.02,p.sub,{align:'center'});
  }else{
    const top=brand?unit*.08:0, band=titles?unit*.19:0;
    photo(ctx,image,design,p,0,top,width,height-top-band);
    if(brand)text(ctx,design.mark,inset,top*.34,width-inset*2,unit*.025,p.sub);
    if(titles){
      text(ctx,design.title,inset,height-band+unit*.023,width-inset*2,unit*.074,p.ink);
      text(ctx,design.subtitle,inset,height-unit*.057,width-inset*2,unit*.027,p.sub,{weight:500});
    }
  }
}
