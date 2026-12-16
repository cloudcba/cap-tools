import {test} from 'node:test';
import assert from 'node:assert/strict';
import {connectorDirectory,connectorStatus,feishuConnectorStatus,renderConnectorDirectory} from '../renderer/connector-directory.js';
import {renderInsightConnector} from '../renderer/insight-connector.js';

const later=()=>new Promise(resolve=>setImmediate(resolve));

function fixture(t,host){
  const priorDocument=globalThis.document,priorHost=globalThis.host;
  class Element{
    children=[];attributes={};dataset={};classList={toggle(){}};
    isConnected=true;hidden=false;disabled=false;_text='';
    constructor(tag){this.tagName=tag;}
    append(...children){this.children.push(...children);}
    replaceChildren(...children){this._text='';this.children=children;}
    setAttribute(k,v){this.attributes[k]=v;}
    get textContent(){return this._text+this.children.map(x=>x.textContent).join('');}
    set textContent(value){this._text=value;this.children=[];}
    get value(){return this._value??this.children[0]?.value??'';}
    set value(value){this._value=value;}
    search(match){return [...(match(this)?[this]:[]),...this.children.flatMap(el=>el.search(match))];}
  }
  globalThis.document={createElement:tag=>new Element(tag),createElementNS:(_ns,tag)=>new Element(tag)};
  globalThis.host=host;
  t.after(()=>{globalThis.document=priorDocument;globalThis.host=priorHost;});
  return new Element('main');
}

test('connector statuses distinguish public, local state, auth progress and verified credentials',async()=>{
  const untouched=new Proxy({},{get(){throw Error('GitHub must not call the host from discovery');}});
  assert.equal((await connectorStatus('github',untouched)).label,'无需登录');
  const host={'feishu-state':()=>({cliPath:'C:/official.exe'}),'feishu-cli-auth-state':()=>({status:'authorize'})};
  assert.equal((await connectorStatus('feishu',host)).label,'等待认证');
  assert.equal((await connectorStatus('feishu',{'feishu-state':host['feishu-state']})).label,'已配置 · 尚未检测');
  assert.equal(feishuConnectorStatus({cliPath:'/cli'},null,{botReady:true}).label,'本机凭证已检出');
  assert.equal(feishuConnectorStatus({cliPath:'/cli'},null,{botReady:false}).label,'机器人认证未就绪');
  const fail=await connectorStatus('insight',{'insight-state':()=>{throw Error('secret-should-not-be-rendered');}});
  assert.equal(fail.label,'状态待确认');
  assert.doesNotMatch(JSON.stringify(fail),/secret-should-not-be-rendered/);
});

test('the connector list paints available capabilities and calls only local snapshot endpoints on entry',async t=>{
  const calls=[],opened=[];
  const host=new Proxy({
    'feishu-state':()=>({cliPath:'C:/private-precise-path.exe',webhook:{label:'private-chat'}}),
    'feishu-cli-auth-state':()=>({status:'ready',result:{botReady:true,appId:'private-app'}}),
    'insight-state':()=>({connected:true,url:'https://private-host.invalid',scopes:['metadata:read']})
  },{get(target,key){calls.push(key);return target[key];}});
  const panel=fixture(t,host);
  renderConnectorDirectory(panel,{open:id=>opened.push(id)});
  assert.match(panel.textContent,/检查本机状态/);
  await later();
  assert.match(panel.textContent,/本机凭证已检出/);
  assert.match(panel.textContent,/本会话已连接/);
  assert.match(panel.textContent,/无需登录/);
  assert.match(panel.textContent,/不查询私有仓库/);
  assert.doesNotMatch(panel.textContent,/private-|C:\//);
  assert.deepEqual([...new Set(calls)].sort(),['feishu-cli-auth-state','feishu-state','insight-state']);
  const buttons=panel.search(el=>el.tagName==='button');
  assert.deepEqual(buttons.map(el=>el.attributes['aria-label']),['管理连接：飞书 / Lark','查询公开仓库：GitHub','管理连接：AI Insight']);
  for(const button of buttons)button.onclick();
  assert.deepEqual(opened,connectorDirectory.map(x=>x.id));
});

test('AI Insight detail does not read projects until requested and presents reconnect after expiry',async t=>{
  let connected=true;const calls=[];
  const panel=fixture(t,{
    'insight-state':()=>{calls.push('state');return {connected,url:connected?'https://fixture.invalid':''};},
    'insight-projects':()=>{calls.push('projects');connected=false;throw Error('集成令牌无效或已过期，请重新连接');}
  });
  await renderInsightConnector(panel);
  assert.deepEqual(calls,['state']);
  assert.match(panel.textContent,/本会话已连接/);
  const [read]=panel.search(el=>el.tagName==='button'&&el.textContent==='读取授权项目');
  await read.onclick();
  assert.deepEqual(calls,['state','projects','state']);
  assert.equal(panel.search(el=>el.tagName==='form')[0].hidden,false);
  assert.match(panel.textContent,/请重新连接/);
  assert.match(panel.textContent,/未连接/);
});
