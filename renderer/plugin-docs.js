import { renderChatMarkdown } from './chat-markdown.js';

const node=(tag,cls,text)=>{
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!==undefined)el.textContent=text;
  return el;
};

const button=(text,cls,action)=>{
  const el=node('button',cls,text);
  el.type='button';el.onclick=action;return el;
};

const errorText=e=>String(e?.message??'读取失败').replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'').slice(0,200);

// The caller preserves catalog state and owns the page's only vertical scrollbar.
export function mountPluginDocs(section,{plugin,mark,listVersions,read,copy,onClose,toTop}){
  const back=button('← 返回插件管理','plugin-docs-back',onClose);
  const head=node('header','plugin-docs-head');
  const identity=node('div','plugin-docs-identity'),titles=node('div','plugin-docs-titles');
  const title=node('h1','',plugin.manifest.name+' · 使用文档');
  title.tabIndex=-1;
  titles.append(node('p','plugin-docs-kicker','插件文档'),title,node('p','meta',plugin.id));
  if(mark)identity.append(mark);
  identity.append(titles);
  const label=node('label','plugin-docs-version'),select=node('select','field');
  label.append(node('span','','文档版本'),select);head.append(identity,label);
  const layout=node('div','plugin-docs-layout'),article=node('article','plugin-docs-article');
  const toc=node('nav','plugin-docs-toc');
  toc.setAttribute('aria-label','文档目录');toc.hidden=true;
  const tocList=node('ol','plugin-docs-toc-list');
  toc.append(node('h2','','文档目录'),tocList);
  const status=node('p','plugin-docs-status');
  status.setAttribute('role','status');
  const doc=node('div','plugin-docs-content');
  const retry=button('重试读取','text-action',()=>void retryLoad());retry.hidden=true;
  const trust=node('p','meta plugin-docs-trust','文档由插件作者提供。链接和图片仅显示为文本。');trust.hidden=true;
  article.append(status,retry,doc,trust);layout.append(article,toc);section.append(back,head,layout);
  let generation=0,versionsLoaded=false;
  function fillVersions(versions){
    const candidates=[...new Set([plugin.active,...versions.map(row=>row.version)].filter(Boolean))];
    select.replaceChildren(...candidates.map(value=>{
      const option=node('option','',value===plugin.active?value+'（当前）':value);
      option.value=value;return option;
    }));
    select.disabled=candidates.length<2;
  }
  function updateToc(){
    const headings=[...doc.querySelectorAll('.chat-md-heading')];
    const lowest=Math.min(...headings.map(heading=>Number(heading.tagName.slice(1))));
    tocList.replaceChildren(...headings.map(heading=>{
      heading.tabIndex=-1;
      const item=node('li','plugin-docs-toc-item');
      item.dataset.depth=String(Math.min(3,Number(heading.tagName.slice(1))-lowest));
      item.append(button(heading.textContent,'plugin-docs-toc-link',()=>{
        heading.focus({preventScroll:true});heading.scrollIntoView({block:'start'});
      }));
      return item;
    }));
    toc.hidden=headings.length===0;
  }
  async function load(){
    const n=++generation;
    const alive=()=>section.isConnected&&generation===n;
    doc.replaceChildren();tocList.replaceChildren();
    toc.hidden=true;status.hidden=false;retry.hidden=true;trust.hidden=true;
    article.setAttribute('aria-busy','true');status.textContent='正在读取版本文档…';
    try{
      const report=await read(plugin.id,select.value);
      if(!alive())return;
      if(!report.available){status.textContent='此版本未提供使用文档。插件作者可在包根目录添加 README.md。';return;}
      renderChatMarkdown(doc,report.text,{onCopy:copy});updateToc();
      status.hidden=true;trust.hidden=false;
    }catch(e){
      if(!alive())return;
      status.textContent='无法读取使用文档：'+errorText(e);retry.hidden=false;
    }finally{if(alive())article.removeAttribute('aria-busy');}
  }
  async function retryLoad(){
    if(versionsLoaded)return load();
    const n=++generation;
    const alive=()=>section.isConnected&&generation===n;
    status.textContent='正在读取已安装版本…';retry.hidden=true;select.disabled=true;article.setAttribute('aria-busy','true');
    try{
      const versions=await listVersions(plugin.id);
      if(!alive())return;
      fillVersions(versions);versionsLoaded=true;
    }catch(e){
      if(!alive())return;
      status.textContent='无法读取已安装版本：'+errorText(e);retry.hidden=false;
      article.removeAttribute('aria-busy');return;
    }
    return load();
  }
  const escape=event=>{
    if(event.key!=='Escape'||event.defaultPrevented||event.target===select)return;
    event.preventDefault();event.stopPropagation();onClose();
  };
  section.addEventListener('keydown',escape);
  select.onchange=()=>{toTop?.();void load();};
  fillVersions([]);toTop?.();title.focus({preventScroll:true});void retryLoad();
  return ()=>{generation++;section.removeEventListener('keydown',escape);section.replaceChildren();};
}
