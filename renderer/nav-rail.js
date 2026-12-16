import {maxRailWidth,railWidth,railLayout,railSizes} from './nav-rail-policy.js';

export function createNavRail({root,handle,toggle,api,onError,onCollapse,view=window}){
  let preferred=railSizes.compact,collapsed=false,drag=null,saving=false,initialized=false;
  const viewport=()=>view.innerWidth;
  function paint(){
    const {width,mode}=railLayout(drag?.width??preferred,collapsed,viewport());
    root.style.setProperty('--rail-preferred-w',width+'px');
    root.classList.toggle('rail-collapsed',collapsed);
    root.classList.toggle('rail-resizing',Boolean(drag));
    root.dataset.railMode=mode;
    toggle.setAttribute('aria-expanded',String(mode!=='icons'));
    toggle.setAttribute('aria-label',mode==='icons'?'展开全局导航':'折叠为图标导航');
    toggle.title=toggle.getAttribute('aria-label');
    toggle.disabled=saving||!initialized;
    handle.hidden=collapsed||!initialized;
    handle.setAttribute('aria-valuenow',String(width));
    handle.setAttribute('aria-valuemax',String(maxRailWidth(viewport())));
    handle.setAttribute('aria-valuetext',width+' 像素，'+(mode==='full'?'完整菜单':mode==='icons'?'仅图标':'紧凑菜单'));
  }
  const finish=async commit=>{
    const active=drag;if(!active)return;
    drag=null;
    if(handle.hasPointerCapture(active.id))handle.releasePointerCapture(active.id);
    saving=true;
    if(commit&&active.moved)root.style.setProperty('--rail-preferred-w',active.width+'px');
    else paint();
    try{
      await active.begin;
      if(commit&&active.moved)preferred=await api.width('save',active.width);
      else await api.width('cancel');
    }catch(e){onError(e);}
    finally{saving=false;paint();}
  };
  handle.addEventListener('pointerdown',e=>{
    if(e.button!==0||!e.isPrimary||saving||collapsed||!initialized||drag)return;
    const current=railWidth(preferred,viewport());
    const begin=Promise.resolve(api.width('begin')).catch(e=>{onError(e);return false;});
    drag={id:e.pointerId,x:e.clientX,origin:current,width:current,begin,moved:false};
    handle.focus();handle.setPointerCapture(e.pointerId);paint();e.preventDefault();
  });
  handle.addEventListener('pointermove',e=>{
    if(drag?.id!==e.pointerId)return;
    const delta=e.clientX-drag.x;
    if(!drag.moved&&Math.abs(delta)<2)return;
    drag.moved=true;drag.width=railWidth(drag.origin+delta,viewport());paint();
  });
  handle.addEventListener('pointerup',e=>{if(drag?.id===e.pointerId)void finish(true);});
  for(const ev of ['pointercancel','lostpointercapture'])handle.addEventListener(ev,e=>{if(drag?.id===e.pointerId)void finish(false);});
  async function saveWidth(next){
    if(saving||!initialized||collapsed||maxRailWidth(viewport())<=railSizes.icons)return;
    saving=true;
    try{preferred=await api.width('save',railWidth(next,viewport()));}
    catch(e){onError(e);}
    finally{saving=false;paint();}
  }
  handle.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&drag){e.preventDefault();void finish(false);return;}
    if(drag||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    e.preventDefault();
    const step=e.shiftKey?24:8, current=railWidth(preferred,viewport());
    const next=e.key==='Home'?railSizes.icons:e.key==='End'?maxRailWidth(viewport()):current+(e.key==='ArrowRight'?step:-step);
    void saveWidth(next);
  });
  toggle.onclick=async()=>{
    if(saving||!initialized)return;
    if(drag)await finish(false);
    if(!collapsed&&railWidth(preferred,viewport())===railSizes.icons){await saveWidth(railSizes.compact);return;}
    saving=true;paint();
    try{collapsed=await api.toggle(!collapsed);if(collapsed)onCollapse();}
    catch(e){onError(e);}
    finally{saving=false;paint();}
  };
  view.addEventListener('blur',()=>{void finish(false);});
  view.addEventListener('resize',paint);
  paint();
  return {initialize(info){preferred=railWidth(info.railWidth);collapsed=Boolean(info.collapsed);initialized=true;paint();}};
}
