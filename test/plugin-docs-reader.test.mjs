import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mountPluginDocs} from '../renderer/plugin-docs.js';

const nextTurn=()=>new Promise(resolve=>setImmediate(resolve));
const plugin={id:'local.sample',active:'2.0.0',manifest:{name:'示例'}};

function fixture(t){
  const previous=globalThis.document;
  class Element {
    children=[]; attributes={}; listeners={}; classList=new Set(); dataset={};
    isConnected=true; hidden=false; disabled=false; _text='';
    constructor(tag){this.tagName=tag.toUpperCase();}
    get ownerDocument(){return globalThis.document;}
    set innerHTML(_){throw Error('Unsafe HTML');}
    get textContent(){return this._text+this.children.map(x=>x.textContent).join('');}
    set textContent(value){this._text=value;this.children=[];}
    get childNodes(){return this.children;}
    get lastChild(){return this.children.at(-1);}
    get value(){return this._value??this.children[0]?.value??'';}
    set value(value){this._value=value;}
    setAttribute(k,v){this.attributes[k]=v;}
    removeAttribute(k){delete this.attributes[k];}
    addEventListener(k,v){this.listeners[k]=v;}
    removeEventListener(k,v){if(this.listeners[k]===v)delete this.listeners[k];}
    append(...kids){for(const kid of kids){if(kid.tagName==='#FRAGMENT')this.append(...kid.children);else this.children.push(kid);}}
    replaceChildren(...kids){this.textContent='';this.append(...kids);}
    removeChild(child){this.children.splice(this.children.indexOf(child),1);}
    focus(){document.activeElement=this;}
    scrollIntoView(options){this.scrollOptions=options;}
    querySelectorAll(selector){return this.all(e=>e.className?.split(' ').includes(selector.slice(1)));}
    all(match){return [...(match(this)?[this]:[]),...this.children.flatMap(child=>child.all(match))];}
  }
  globalThis.document={
    createElement:tag=>new Element(tag),createDocumentFragment:()=>new Element('#fragment'),
    createTextNode:text=>{const n=new Element('#text');n.textContent=text;return n;}
  };
  t.after(()=>{globalThis.document=previous;});
  return new Element('section');
}

test('wide reader lists unique versions, links headings inside the page, and copies literal code',async t=>{
  const page=fixture(t),calls=[],copied=[];
  const raw='echo "<img src=example>"\n';
  let closed=false,tops=0;
  const unmount=mountPluginDocs(page,{plugin,listVersions:async()=>[{version:'2.0.0'},{version:'1.0.0'},{version:'2.0.0'}],
    read:async(id,v)=>{calls.push([id,v]);return {available:true,text:'# 用法\n\n## 示例\n\n```sh\n'+raw+'```'};},
    copy:source=>{copied.push(source);},onClose:()=>{closed=true;},toTop:()=>{tops++;}});
  assert.equal(document.activeElement.tagName,'H1');await nextTurn();
  const [select]=page.all(e=>e.tagName==='SELECT');
  assert.deepEqual(select.children.map(e=>e.value),['2.0.0','1.0.0']);assert.equal(select.disabled,false);
  assert.deepEqual(calls,[[plugin.id,'2.0.0']]);
  const links=page.querySelectorAll('.plugin-docs-toc-link');
  assert.deepEqual(links.map(e=>e.textContent),['用法','示例']);
  links[1].onclick();assert.equal(document.activeElement.textContent,'示例');
  assert.deepEqual(document.activeElement.scrollOptions,{block:'start'});
  const [copy]=page.querySelectorAll('.chat-md-copy');await copy.listeners.click();assert.deepEqual(copied,[raw]);
  assert.equal(page.all(e=>e.tagName==='IMG').length,0);
  select.value='1.0.0';select.onchange();await nextTurn();
  assert.deepEqual(calls.at(-1),[plugin.id,'1.0.0']);assert.equal(tops,2);
  page.listeners.keydown({key:'Escape',target:select});assert.equal(closed,false);
  page.listeners.keydown({key:'Escape',target:links[0],preventDefault(){},stopPropagation(){}});assert.equal(closed,true);
  unmount();assert.equal(page.children.length,0);
});

test('reader retries version discovery and ignores an obsolete version response',async t=>{
  const page=fixture(t);let calls=0,older;
  mountPluginDocs(page,{plugin,onClose(){},listVersions:async()=>{
    if(++calls===1)throw Error('暂不可用');return [{version:'1.0.0'}];
  },read:async(_id,v)=>v==='2.0.0'?new Promise(resolve=>{older=resolve;}):{available:false}});
  await nextTurn();assert.match(page.textContent,/无法读取已安装版本：暂不可用/);
  const [retry]=page.all(e=>e.tagName==='BUTTON'&&e.textContent==='重试读取');assert.equal(retry.hidden,false);
  retry.onclick();await nextTurn();
  const [select]=page.all(e=>e.tagName==='SELECT');select.value='1.0.0';select.onchange();await nextTurn();
  assert.match(page.textContent,/此版本未提供使用文档/);
  older({available:true,text:'# 过期内容'});await nextTurn();assert.doesNotMatch(page.textContent,/过期内容/);
  assert.equal(page.querySelectorAll('.plugin-docs-toc')[0].hidden,true);
});
