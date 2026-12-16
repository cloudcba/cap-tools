import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseChatBlocks, renderChatMarkdown } from '../renderer/chat-markdown.js';

test('groups headings, paragraphs, lists, and simple tables without losing block order',()=>{
  const blocks=parseChatBlocks('# Summary #\r\n\r\nTwo lines\r\nwith inline tokens\r\n\r\n- **Alpha**\n- `Beta`\n\n4. start\n5. end\n\n| A | B |\n| :--- | ---: |\n| 1 | 2\\|3 |');
  assert.deepEqual(blocks,[
    {type:'heading',level:1,text:'Summary'},
    {type:'paragraph',text:'Two lines\nwith inline tokens'},
    {type:'list',ordered:false,start:null,items:['**Alpha**','`Beta`']},
    {type:'list',ordered:true,start:4,items:['start','end']},
    {type:'table',columns:['A','B'],rows:[['1','2|3']]}
  ]);
});

test('fences preserve code including smaller nested fences and reject incomplete closers',()=>{
  assert.deepEqual(parseChatBlocks('~~~~python extra\n  a()\n~~~\n\n~~~~~\n\nafter'),[
    {type:'code',language:'python',source:'  a()\n~~~\n\n'},
    {type:'paragraph',text:'after'}
  ]);
  for(const text of ['```js\n<script>  **keep**\n~~~','````js\n```\n# part of code','~~~\n\n~~~ unexpected tail']){
    assert.deepEqual(parseChatBlocks(text),[{type:'literal',text}]);
  }
  assert.deepEqual(parseChatBlocks('~~~language?\n~~~'),[{type:'code',language:'',source:''}]);
  const veryLong='.'.repeat(48_001);
  assert.deepEqual(parseChatBlocks(veryLong),[{type:'literal',text:veryLong}]);
});

function fixture(){
  // DOM contract fixture; deliberately forbids HTML injection and creating
  // an element that could navigate, request remote data or execute code.
  const allowed=new Set('h2 h3 h4 h5 h6 p strong code ol ul li div table thead tbody th td tr figure figcaption span pre button blockquote'.split(' '));
  class Element {
    children=[];attributes={};classes=new Set();listeners={};disabled=false;
    constructor(doc,tag,text=''){this.ownerDocument=doc;this.tag=tag;this._text=text;}
    get textContent(){return this._text+this.children.map(child=>child.textContent).join('');}
    set textContent(text){this._text=text;this.children=[];}
    set innerHTML(value){throw Error('Unsafe HTML');}
    get classList(){return this.classes;}
    get childNodes(){return this.children;}
    get lastChild(){return this.children.at(-1);}
    setAttribute(k,v){this.attributes[k]=v;}
    addEventListener(k,v){this.listeners[k]=v;}
    append(...kids){for(const kid of kids){if(kid.tag==='#fragment')this.append(...kid.children);else this.children.push(kid);}}
    replaceChildren(...children){this.textContent='';this.append(...children);}
    removeChild(child){this.children.splice(this.children.indexOf(child),1);}
    all(tag){return [...(this.tag===tag?[this]:[]),...this.children.flatMap(child=>child.all(tag))];}
  }
  const doc={
    createElement(tag){assert.ok(allowed.has(tag),tag);return new Element(doc,tag);},
    createDocumentFragment:()=>new Element(doc,'#fragment'),
    createTextNode:text=>new Element(doc,'#text',text)
  };
  return new Element(doc,'div');
}

test('unsafe model text stays inert while inline tokens and code acquire semantic structure',async()=>{
  const el=fixture(),copies=[];
  const code='<svg onload=alert(1)>\nfetch("https://invalid.example/")\n';
  renderChatMarkdown(el,'# Title\n\n**Answer** and `one` \n<img src=x onerror=example()> ![Remote](https://invalid.example/x)\n\n```html\n'+code+'```',{onCopy:text=>{copies.push(text);}});
  assert.equal(el.all('h2')[0].textContent,'Title');
  assert.equal(el.all('strong')[0].textContent,'Answer');
  assert.equal(el.all('code')[0].textContent,'one');
  assert.match(el.textContent,/<img src=x onerror=example\(\)> !\[Remote\]/);
  assert.equal(el.all('pre')[0].textContent,code);
  assert.equal(el.all('pre')[0].tabIndex,0);
  assert.equal(copies.length,0);
  const [button]=el.all('button');assert.equal(button.type,'button');
  await button.listeners.click();assert.deepEqual(copies,[code]);
  assert.match(el.textContent,/已复制/);
  renderChatMarkdown(el,'```sh\nls\n```',{onCopy:()=>false});
  await el.all('button')[0].listeners.click();assert.match(el.textContent,/复制失败/);
  renderChatMarkdown(el,'```js\nnot closed');
  assert.equal(el.textContent,'```js\nnot closed');
  assert.equal(el.all('button').length,0);
});

test('header column scopes and ordered list starting values are retained',()=>{
  const el=fixture();
  renderChatMarkdown(el,'9. Nine\n10. Ten\n\nField | Value\n---|---\nHi|**there**');
  assert.equal(el.all('ol')[0].start,9);
  assert.deepEqual(el.all('th').map(th=>th.scope),['col','col']);
  assert.equal(el.all('td')[1].textContent,'there');
});

test('streaming fences preview incomplete code without copy and preserve stable completed panels',async()=>{
  const el=fixture(),copies=[];
  const render=(text,streaming)=>renderChatMarkdown(el,text,{streaming,onCopy:s=>{copies.push(s);}});
  const js='```js\r\nconst sample = "<img src=x>";\r\n```';
  render(js,true);
  assert.equal(el.all('pre')[0].textContent,'const sample = "<img src=x>";\r\n');
  assert.match(el.textContent,/JavaScript.*正在生成/);
  assert.equal(el.all('button').length,0);
  render(js+'\r\n\n```py\nprint(',true);
  const completed=el.all('figure')[0],button=el.all('button')[0];
  assert.equal(el.all('figure').length,2);
  await button.listeners.click();assert.deepEqual(copies,['const sample = "<img src=x>";\r\n']);
  render(js+'\r\n\n```py\nprint(42)\n```',true);
  assert.equal(el.all('figure')[0],completed);
  assert.equal(el.all('button')[0],button);
  assert.match(completed.textContent,/已复制/);
  assert.equal(el.all('button').length,1);
  render(js+'\r\n\n```py\nprint(42)\n```',false);
  assert.equal(el.all('figure')[0],completed);
  assert.equal(el.all('button').length,2);
  await el.all('button')[1].listeners.click();assert.equal(copies.at(-1),'print(42)\n');
});

test('blockquote and pasted shell code remain inert and never gain a run button',()=>{
  const el=fixture();
  renderChatMarkdown(el,'> Note: **no execution**\n> <img src=never>\n\n```sh\n./local-script\n```');
  assert.equal(el.all('blockquote')[0].textContent,'Note: no execution\n<img src=never>');
  assert.equal(el.all('pre')[0].textContent,'./local-script\n');
  assert.equal(el.all('button').length,0);
});
