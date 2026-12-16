import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {Chat} from '../app/chat.mjs';
import {inspect} from '../app/catalog.mjs';
import {PluginModelBridge,pluginModelMessages} from '../app/plugin-model.mjs';

function system(t,send){
  const db=new DatabaseSync(':memory:'),settings=new Map();
  const chat=new Chat({db,getSetting:k=>settings.get(k),setSetting:(k,v)=>settings.set(k,v)},{compatible:{send}});
  chat.save({kind:'compatible',label:'Fixture',model:'local-demo',base:'https://example.invalid/v1',key:'demo-key'});
  t.after(()=>{chat.shutdown();db.close();});
  return {chat,bridge:new PluginModelBridge(chat)};
}
const request=[{role:'user',content:'提问 demo-key'}];
const scope={manifest:{id:'local.example',name:'示例',ui:{modelChat:true}},version:'1.0.0',active:()=>true};
test('plugin model bridge sends only the approved, redacted transcript and stores no chat',async t=>{
  const {chat,bridge}=system(t,async ({messages,key,emit})=>{
    assert.equal(key,'demo-key');assert.deepEqual(messages,[{role:'user',content:'提问 [已隐去凭据]'}]);
    emit('<script>still plain text</script> demo-key');
  });
  const result=await bridge.request({...scope,approve:async ({destination,messages})=>{
    assert.match(destination,/example\.invalid/);assert.doesNotMatch(JSON.stringify(messages),/demo-key/);return true;
  }},request);
  assert.deepEqual(result,{status:'ok',text:'<script>still plain text</script> [已隐去凭据]'});
  assert.deepEqual(chat.list(),[]);
  assert.equal(chat.store.db.prepare('SELECT count(*) AS n FROM chat_turns').get().n,0);
});
test('never calls provider without declaration, foreground, or approval; limits request shape',async t=>{
  const {bridge}=system(t,async()=>assert.fail('must not send'));
  await assert.rejects(bridge.request({...scope,manifest:{ui:{}}},request),/未声明/);
  await assert.rejects(bridge.request({...scope,active:()=>false},request),/切回/);
  const r=await bridge.request({...scope,approve:async()=>false},request);
  assert.deepEqual(r,{status:'cancelled'});
  for(const raw of [
    [{role:'system',content:'no'}],[{role:'user',content:'x',image:'x'}],[{role:'user',content:'中文'.repeat(1000)}],
    [{role:'user',content:'x\u202efoo'}],[{role:'user',content:'one'},{role:'assistant',content:'two'}]
  ])assert.throws(()=>pluginModelMessages(raw,x=>x));
});
test('closing or switching while confirming or generating prevents delivery',async t=>{
  let calls=0,start;
  const begun=new Promise(r=>{start=r;});
  const {bridge}=system(t,async ({signal})=>{
    calls++;start();return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('raw provider info')),{once:true}));
  });
  let accept;
  const waiting=bridge.request({...scope,approve:()=>new Promise(r=>{accept=r;})},request);
  await assert.rejects(bridge.request({...scope,approve:async()=>true},request),/正在确认/);
  bridge.cancel();accept(true);await assert.rejects(waiting,/取消/);assert.equal(calls,0);
  const running=bridge.request({...scope,approve:async()=>true},request);
  await begun;bridge.cancel();await assert.rejects(running,/取消/);assert.equal(calls,1);
});
test('provider failures are bounded and cannot reveal raw error or partial reply',async t=>{
  const {bridge}=system(t,async ({emit})=>{emit('部分回答');throw Error('sensitive endpoint feedback');});
  await assert.rejects(bridge.request({...scope,approve:async()=>true},request),e=>e.message==='插件模型未返回可用回复，请在「模型连接」检查。');
});
test('bundled example declares only foreground model capability and no automation',async()=>{
  const p=await inspect(fileURLToPath(new URL('../examples/model-chat/',import.meta.url)));
  assert.equal(p.manifest.ui.modelChat,true);assert.ok(p.manifest.commands.every(c=>!c.automation));
});
