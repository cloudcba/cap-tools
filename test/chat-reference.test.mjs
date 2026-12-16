import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Chat } from '../app/chat.mjs';
import { ChatReferences } from '../app/chat-reference.mjs';

test('draft and release are distinguished; selected metadata is frozen and cannot cross a model or conversation',()=>{
  let model='p1';
  const d={id:'draft-1',plugin:'local.same',name:'同名工具',version:'2.0.0',base_version:'1.0.0',raw:'SECRET'};
  const p={id:'local.same',active:'1.0.0',enabled:true,manifest:{name:'同名工具',commands:[{id:'run',title:'运行',defaults:{password:'SECRET'}}]}};
  const refs=new ChatReferences({drafts:()=>[d],plugins:()=>[p],profile:()=>model});
  assert.deepEqual(refs.list().map(x=>[x.kind,x.version]),[['draft','2.0.0'],['plugin','1.0.0']]);
  const draft=refs.prepare('chat-a',refs.list()[0]);
  d.name='已编辑';
  assert.throws(()=>refs.use('chat-b',draft.token),/重新预览/);
  const approved=refs.use('chat-a',draft.token);
  assert.equal(approved.text,draft.text);
  assert.match(approved.text,/同名工具.*|2\.0\.0/);
  assert.doesNotMatch(approved.text,/已编辑|SECRET|draft-1/);
  assert.throws(()=>refs.use('chat-a',draft.token),/重新预览/);
  const release=refs.prepare('chat-a',refs.list()[1]);
  assert.match(release.text,/已安装插件/);
  assert.match(release.text,/运行/);
  assert.doesNotMatch(release.text,/SECRET|password/);
  model='p2';assert.throws(()=>refs.use('chat-a',release.token),/重新预览/);
  p.active='1.0.1';
  assert.throws(()=>refs.prepare('chat-a',{kind:'plugin',id:p.id,version:'1.0.0'}),/当前版本已变化/);
});

test('reference is sent only with the selected turn and does not enter local history',async()=>{
  const setting=new Map(),observed=[];
  const store={db:new DatabaseSync(':memory:'),getSetting:key=>setting.get(key),setSetting:(key,value)=>setting.set(key,value)};
  const adapters={compatible:{send({messages}){observed.push(messages);return '已回复';}}};
  const c=new Chat(store,adapters);
  c.save({kind:'compatible',label:'本地模拟',model:'fixture',base:'http://127.0.0.1:28882/v1'});
  const id=c.create('草稿咨询');
  const refs=new ChatReferences({drafts:()=>[{id:'d',version:'1.0.0',name:'合成草稿',plugin:'local.fixture'}],plugins:()=>[],profile:i=>c.profileForConversation(i)});
  const preview=refs.prepare(id,refs.list()[0]);
  assert.equal(observed.length,0);
  c.start(id,'检查设计',refs.use(id,preview.token));
  while(c.state(id).active)await new Promise(resolve=>setImmediate(resolve));
  assert.ok(observed[0][0].content.endsWith(preview.text));
  assert.equal(c.state(id).messages[0].attachmentKind,'reference');
  assert.equal(new Chat(store,adapters).state(id).messages.length,0);
  c.start(id,'普通问题');
  while(c.state(id).active)await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(observed[1],[{role:'user',content:'普通问题'}]);
});
