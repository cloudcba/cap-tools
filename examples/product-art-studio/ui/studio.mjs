import {acceptablePhoto,DEFAULTS,MAX_FILE,SIZES,outputSize,safeDesign} from './model.mjs';
import {paint} from './canvas.mjs';
const $=id=>document.getElementById(id);
const host=window.capTools;
const MAX_BASE64=470_000;
const MAX_PAYLOAD=Math.floor(MAX_BASE64/4)*3;
const terminals=new Set(['succeeded','failed','cancelled','timed_out','interrupted']);
const edit=['size','fit','zoom','shiftX','shiftY','title','subtitle','mark','titleOn','markOn'];
let design=safeDesign(),image=null,photoName='',saved,exporting=false,photoSeq=0,raf,lastOutput;
const native=!!host&&!host.preview;
const styleButtons=[...document.querySelectorAll('[data-style]')];
function message(text='',tone='info'){
  const status=$('status');status.textContent=text;status.hidden=!text;status.dataset.tone=tone;
}
const errorText=e=>String(e?.message??e).replace(/^Error invoking remote method '[^']+': Error: /,'');
function showError(e){message(errorText(e),'error');}
function photoMessage(text='',isError=false){
  const feedback=$('image-feedback');feedback.textContent=text;feedback.hidden=!text;feedback.dataset.tone=isError?'error':'info';
}
function refreshControls(){
  for(const id of edit){
    const el=$(id);
    if(el.type==='checkbox')el.checked=design[id];else el.value=design[id];
  }
  for(const card of styleButtons)card.setAttribute('aria-pressed',String(card.dataset.style===design.style));
}
function update(){
  const size=SIZES[design.size],pixels=outputSize(design.size,Number($('scale').value));
  $('size-note').textContent=`${size.ratio} · ${size.w} × ${size.h}`;
  $('output-size').textContent=`${pixels.width} × ${pixels.height} 像素`;
  $('zoom-value').value=design.zoom+'%';
  for(const slider of ['shiftX','shiftY'])$(slider+'-value').value=String(design[slider]);
  $('title').disabled=$('subtitle').disabled=!design.titleOn;$('mark').disabled=!design.markOn;
  $('photo-badge').textContent=image?'本地图片':'示例插画';
  const source=$('photo-source');source.textContent=image?photoName:'选择或拖入商品照片开始编辑';source.title=image?photoName:'';
  $('crop').hidden=$('clear-photo').hidden=!image;
  $('save-template').disabled=!native;$('open-template').disabled=!native||!saved;
  $('export').disabled=!native||exporting;
  $('export').textContent=exporting?'生成中…':'生成 PNG';
  $('reveal').hidden=!lastOutput;
  if(!raf)raf=requestAnimationFrame(()=>{
    raf=null;const previewSize=SIZES[design.size], ratio=Math.min(1,960/Math.max(previewSize.w,previewSize.h));
    const preview=$('preview');
    preview.setAttribute('aria-label',`${previewSize.name}预览，${image?'本地图片':'内置示例插画'}`);
    paint(preview,design,image,Math.round(previewSize.w*ratio),Math.round(previewSize.h*ratio));
  });
}
function use(values){design=safeDesign(values);refreshControls();update();}
for(const id of edit){
  const el=$(id);el.addEventListener('input',()=>{
    const value=el.type==='checkbox'?el.checked:el.type==='range'?el.valueAsNumber:el.value;
    design=safeDesign({...design,[id]:value});update();
  });
}
for(const card of styleButtons)card.addEventListener('click',()=>use({...design,style:card.dataset.style}));
$('scale').addEventListener('change',update);
async function loadPhoto(file){
  if(!file)return;
  const seq=++photoSeq;photoMessage('正在读取本地图片…');
  try{
    if(!file.size||file.size>MAX_FILE)throw Error('请选择 12 MiB 以内的 PNG 或 JPEG。');
    const bytes=await file.arrayBuffer();
    const info=acceptablePhoto(new Uint8Array(bytes));
    const decoded=await createImageBitmap(new Blob([bytes],{type:info.format==='png'?'image/png':'image/jpeg'}));
    if(seq!==photoSeq){decoded.close();return;}
    image?.close();image=decoded;photoName=file.name;
    use({...design,zoom:DEFAULTS.zoom,shiftX:DEFAULTS.shiftX,shiftY:DEFAULTS.shiftY});photoMessage();
  }catch(e){if(seq===photoSeq)photoMessage(errorText(e),true);}
}
$('pick-photo').addEventListener('click',()=>$('photo-file').click());
$('photo-file').addEventListener('change',e=>{
  const file=e.target.files[0];e.target.value='';void loadPhoto(file);
});
$('clear-photo').addEventListener('click',()=>{
  photoSeq++;image?.close();image=null;photoName='';use({...design,zoom:100,shiftX:0,shiftY:0});photoMessage();
});
const stage=$('stage');
const hasFile=e=>e.dataTransfer?.types.includes('Files');
stage.addEventListener('dragover',e=>{if(hasFile(e)){e.preventDefault();stage.classList.add('dragging');e.dataTransfer.dropEffect='copy';}});
stage.addEventListener('dragleave',e=>{if(!(e.relatedTarget instanceof Node)||!stage.contains(e.relatedTarget))stage.classList.remove('dragging');});
window.addEventListener('dragover',e=>{if(hasFile(e))e.preventDefault();});
window.addEventListener('drop',e=>{if(hasFile(e))e.preventDefault();stage.classList.remove('dragging');});
stage.addEventListener('drop',e=>{if(hasFile(e)){e.preventDefault();const files=e.dataTransfer.files;
  if(files.length!==1)photoMessage('每次请选择一张图片。',true);else void loadPhoto(files[0]);}});
$('save-template').addEventListener('click',async()=>{
  const target=safeDesign(design);
  try{
    await host.prefs({savedComposition:JSON.stringify(target)});
    saved=target;message('已保存版式、尺寸和文字。原图没有写入模板。','success');update();
  }catch(e){showError(e);}
});
$('open-template').addEventListener('click',()=>{
  if(saved){use(saved);message('已应用模板，当前图片保持不变。','success');}
});
const imageBlob=(canvas,type,quality)=>new Promise((resolve,reject)=>{
  canvas.toBlob(blob=>blob?resolve(blob):reject(Error('无法生成图像。')),type,quality);
});
async function chooseEncoding(canvas,lossless){
  const png=await imageBlob(canvas,'image/png');
  if(png.size<=MAX_PAYLOAD)return {blob:png,format:'png'};
  if(lossless)throw Error('无损文件超出宿主传输上限。请降低导出比例，或取消「仅无损」。');
  for(const quality of [.94,.89,.82,.73,.60,.44]){
    const blob=await imageBlob(canvas,'image/jpeg',quality);
    if(blob.type==='image/jpeg'&&blob.size<=MAX_PAYLOAD)return {blob,format:'jpeg'};
  }
  throw Error('图片细节较多，超出宿主传输上限。请将导出比例调低后重试。');
}
async function toBase64(blob){
  const bytes=new Uint8Array(await blob.arrayBuffer());let binary='';
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary);
}
async function poll(id){
  for(let n=0;n<240;n++){
    const r=await host.result(id);
    if(!r||!r.status)throw Error('找不到本次导出记录。');
    if(terminals.has(r.status))return r;
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  throw Error('导出仍在等待，请在工作台「运行记录」查看结果。');
}
$('export').addEventListener('click',async()=>{
  if(exporting||!native)return;
  exporting=true;lastOutput=null;update();message('正在生成 PNG…');
  const {width,height}=outputSize(design.size,Number($('scale').value));
  const canvas=document.createElement('canvas');
  try{
    paint(canvas,design,image,width,height);
    const {blob,format}=await chooseEncoding(canvas,$('lossless').checked);
    const id=await host.start('save-png',{width,height,format,base64:await toBase64(blob)});
    const result=await poll(id);
    if(result.status!=='succeeded'||!result.result)throw Error(result.error??'未能生成 PNG。');
    lastOutput=id;
    const {bytes,compressed}=result.result;
    const volume=bytes<1048576?Math.max(1,Math.round(bytes/1024))+' KiB':(bytes/1048576).toFixed(1)+' MiB';
    message(`${width} × ${height} PNG 已生成 · ${volume} · ${compressed?'经轻量压缩':'无损'}`,'success');
  }catch(e){showError(e);}
  finally{canvas.width=canvas.height=1;exporting=false;update();}
});
$('reveal').addEventListener('click',async()=>{
  if(lastOutput)try{await host.reveal(lastOutput);}catch(e){showError(e);}
});
window.addEventListener('pagehide',e=>{if(!e.persisted){photoSeq++;image?.close();}});
use(DEFAULTS);
if(native){
  host.prefs().then(prefs=>{
    if(typeof prefs?.savedComposition==='string'){saved=safeDesign(JSON.parse(prefs.savedComposition));update();}
  }).catch(showError);
}else message('预览可编辑。导出 PNG 和保存模板需从 Cap Tools 打开插件。');
