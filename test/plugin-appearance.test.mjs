import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {bindPluginAppearance,readPluginAppearance} from '../app/plugin-appearance.mjs';

const channel='plugin:appearance-changed';
const file=(name)=>readFile(new URL('../'+name,import.meta.url),'utf8');

test('plugin appearance reports only effective theme and locale, deduplicates updates, and detaches per page',()=>{
  const theme=new EventEmitter();
  theme.shouldUseDarkColors=false;
  const locale=()=> 'zh-CN';
  const page=()=>{
    const contents=new EventEmitter();
    const messages=[];
    contents.send=(...args)=>messages.push(args);
    contents.isDestroyed=()=>false;
    return {contents,messages};
  };
  const a=page(), b=page();
  assert.deepEqual(readPluginAppearance(theme,locale),{theme:'light',locale:'zh-CN'});
  assert.deepEqual(readPluginAppearance(theme,()=>''),{theme:'light',locale:'zh-CN'});
  bindPluginAppearance(a.contents,theme,locale);
  bindPluginAppearance(b.contents,theme,locale);
  theme.emit('updated');
  assert.equal(a.messages.length,0);
  theme.shouldUseDarkColors=true;
  theme.emit('updated');
  assert.deepEqual(a.messages,[[channel,{theme:'dark',locale:'zh-CN'}]]);
  assert.deepEqual(b.messages,a.messages);
  a.contents.emit('destroyed');
  theme.shouldUseDarkColors=false;
  theme.emit('updated');
  assert.equal(a.messages.length,1);
  assert.deepEqual(b.messages[1],[channel,{theme:'light',locale:'zh-CN'}]);
  b.contents.emit('destroyed');
  assert.equal(theme.listenerCount('updated'),0);
});

for(const [preload,readChannel] of [['plugin-preload','plugin:appearance'],['draft-preload','draft:appearance']]){
  test(preload+' exposes an optional read-only snapshot and forwards only data; dispose unsubscribes',async()=>{
    const ipcRenderer=new EventEmitter(), calls=[];
    ipcRenderer.invoke=(...args)=>{calls.push(args);return Promise.resolve({theme:'light',locale:'en-US'});};
    let api;
    const contextBridge={exposeInMainWorld(name,value){assert.equal(name,'capTools');api=value;}};
    vm.runInNewContext(await file('app/'+preload+'.cjs'),{require:module=>{
      assert.equal(module,'electron');
      return {contextBridge,ipcRenderer};
    }});
    assert.equal(api.setAppearance,undefined);
    assert.deepEqual(await api.appearance(),{theme:'light',locale:'en-US'});
    assert.deepEqual(calls,[[readChannel]]);
    assert.throws(()=>api.onAppearanceChanged('not a function'),/回调/);
    const received=[];
    const stop=api.onAppearanceChanged((...args)=>received.push(args));
    ipcRenderer.emit(readChannel+'-changed',{sender:'never pass the Electron event'},{theme:'dark',locale:'en-US'});
    stop();
    ipcRenderer.emit(readChannel+'-changed',{},{theme:'light',locale:'en-US'});
    assert.deepEqual(received,[[{theme:'dark',locale:'en-US'}]]);
    assert.equal(ipcRenderer.listenerCount(readChannel+'-changed'),0);
    if(preload==='draft-preload')await assert.rejects(api.start('run',{}),/只读草稿预览/);
  });
}

test('JSON page opts in to host appearance, reacts to updates, and works on old hosts',async()=>{
  const source=await file('examples/json-normalizer/ui/tool.js');
  for(const mode of ['legacy','follows','racing']){
    const nodes=new Map();
    const attrs={};
    const document={documentElement:{dataset:attrs},getElementById(id){
      if(!nodes.has(id))nodes.set(id,{value:''});
      return nodes.get(id);
    }};
    let listener,resolveInitial,hide,disposed=false;
    const api={info:async()=>({name:'JSON 整理'}),prefs:async()=>({}),records:async()=>[]};
    if(mode!=='legacy'){
      api.appearance=()=>new Promise(resolve=>{resolveInitial=resolve;});
      api.onAppearanceChanged=callback=>{listener=callback;return ()=>{disposed=true;};};
    }
    const done=vm.runInNewContext('(async()=>{'+source+'})()',{
      document,capTools:api,window:{capTools:api,addEventListener(name,callback){assert.equal(name,'pagehide');hide=callback;}}
    });
    if(mode==='racing')listener({theme:'dark'});
    resolveInitial?.({theme:'light'});
    await done;
    assert.equal(nodes.get('name').textContent,'JSON 整理');
    assert.equal(attrs.theme,mode==='legacy'?undefined:mode==='racing'?'dark':'light');
    if(mode!=='legacy'){
      listener({theme:'dark'});
      assert.equal(attrs.theme,'dark');
      listener({theme:'light'});
      assert.equal(attrs.theme,'light');
      hide();assert.equal(disposed,true);
    }
  }
});

test('workshop appearance references map only to shipped examples and do not accept a path',async()=>{
  const {pluginUiReferences,pluginUiReferencePath}=await import('../app/plugin-ui-reference.mjs');
  const {dirname,join}=await import('node:path');
  const {fileURLToPath}=await import('node:url');
  const examples=join(dirname(fileURLToPath(import.meta.url)),'..','examples');
  const references=pluginUiReferences();
  assert.deepEqual(references.map(x=>x.title),['实用工具','数据看板','设计画布']);
  for(const {id} of references){
    const page=await readFile(join(pluginUiReferencePath(examples,id),'index.html'),'utf8');
    assert.match(page,/<!doctype html>/i);
  }
  for(const id of ['/tmp/a','../json-normalizer','__proto__',null])assert.throws(()=>pluginUiReferencePath(examples,id),/未知/);
});

test('commerce renderer retains its own theme choice without reading host appearance',async()=>{
  const module=await file('examples/commerce-dashboard/ui/dashboard.mjs');
  const model=await import('../examples/commerce-dashboard/ui/model.mjs');
  const {loadSnapshot}=await import('../examples/commerce-dashboard/ui/snapshot.mjs');
  const elements=new Map(),dataset={};
  const element=()=>({value:'',validity:{},classList:{toggle(){}},replaceChildren(){},append(){},addEventListener(){},
    setAttribute(key,value){this[key]=value;}});
  const document={documentElement:{dataset},getElementById(id){
    if(!elements.has(id))elements.set(id,element());
    return elements.get(id);
  },createDocumentFragment:element,createElement:element};
  const forbidden=()=>{throw Error('Do not read or subscribe to the host theme');};
  vm.runInNewContext(module.replace(/^import .*;\n/gm,''),{
    document,Option:class{},...model,loadSnapshot,
    capTools:{appearance:forbidden,onAppearanceChanged:forbidden}
  });
  assert.equal(elements.get('source-badge').textContent,'模拟数据');
  assert.equal(dataset.theme,undefined); // static CSS defaults to its own light theme
  const control=elements.get('theme');
  control.onclick();
  assert.equal(dataset.theme,'dark');
  assert.equal(control['aria-pressed'],'true');
  control.onclick();
  assert.equal(dataset.theme,'light');
  assert.equal(control['aria-pressed'],'false');
});
