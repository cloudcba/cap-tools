import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import {Chat} from '../app/chat.mjs';
import {ChatMemory} from '../app/chat-memory.mjs';
import {ChatProjects} from '../app/chat-projects.mjs';
import {ChatMemorySuggestions,extractMemorySuggestion} from '../app/chat-memory-suggestions.mjs';

function fixture(t){
  const db=new DatabaseSync(':memory:'),values=new Map();
  const sent=[];let gate=null;
  const store={db,getSetting:key=>values.get(key),setSetting:(key,value)=>values.set(key,value)};
  const chat=new Chat(store,{compatible:{send:async({messages})=>{sent.push(messages);if(gate)await gate;return '以后我们自动记录助手声明，不当成用户输入。';}}});
  chat.save({kind:'compatible',label:'合成模型',model:'synthetic',base:'https://test.invalid/v1',key:'abc-ActiveKey-Sample-999'});
  const memory=new ChatMemory(db,value=>chat.redactForPreview(value));
  const suggestions=new ChatMemorySuggestions({...store,memory});
  chat.setMemorySuggestions(suggestions);
  const projects=new ChatProjects(db);
  t.after(()=>{chat.shutdown();db.close();});
  const waitDone=async()=>{
    for(let i=0;i<80;i++){
      if(!chat.state().active)return;
      await wait(10);
    }
    assert.fail('chat did not complete');
  };
  const turn=async(id,prompt,attachment,skill)=>{chat.start(id,prompt,attachment,skill);await waitDone();};
  return {chat,db,memory,suggestions,projects,turn,sent,waitDone,gate:p=>{gate=p;}};
}
test('local extraction accepts explicit durable statements and ignores temporary, quoted and sensitive messages',()=>{
  assert.deepEqual(extractMemorySuggestion('以后默认用中文回复。'),{title:'对话约定',body:'默认用中文回复',evidence:'以后默认用中文回复。'});
  assert.equal(extractMemorySuggestion('这个项目日期统一用北京时间').title,'项目约定');
  assert.equal(extractMemorySuggestion('我偏好简洁的表格').title,'长期偏好');
  for(const text of ['今天临时采用英文','这次请记住下面的值','请不要记住账号','以后怎么做？','“以后统一用北京时间”',
    '请记住密码是 fake','以后联系 person@example.test','请记住账号 1234567890','请记住地址 https://example.test',
    '请记住abc-ActiveKey-[已隐去凭据]','以后用\n文本','普通消息'])assert.equal(extractMemorySuggestion(text),null,text);
});
test('default-on captures only new user turns locally; scope, provenance, dismiss and save are explicit',async t=>{
  const {chat,db,memory,suggestions,projects,turn,sent}=fixture(t);
  const a=projects.create('项目 A'),b=projects.create('项目 B');
  const ca=chat.create('库存会话',a.id),cb=chat.create('另一个会话',b.id),global=chat.create('日常');
  assert.equal(suggestions.management().suggestions.enabled,true);
  await turn(ca,'这个项目统一使用北京时间。');
  assert.equal(sent.length,1,'no extra model call');
  assert.equal(memory.management().entries.length,0,'not saved automatically');
  const proposal=suggestions.management().suggestions.pending[0];
  assert.equal(proposal.projectId,a.id);
  assert.equal(proposal.conversationId,ca);
  assert.equal(proposal.turnId,chat.state(ca).messages[0].id);
  assert.equal(proposal.evidence,'这个项目统一使用北京时间。');
  await turn(ca,'这个项目统一使用北京时间！');
  assert.equal(suggestions.count(ca),1,'normalized duplicate');
  await turn(cb,'这个项目统一使用北京时间。');
  assert.equal(suggestions.count(cb),1,'same text in a separate project may be suggested');
  const saved=suggestions.resolve(proposal.id,'save');
  assert.equal(saved.entries.length,1);assert.equal(saved.entries[0].projectId,a.id);
  assert.equal(memory.list(cb).entries.length,0);
  assert.throws(()=>suggestions.resolve(proposal.id,'save'),/已处理/);
  const other=saved.suggestions.pending.find(x=>x.projectId===b.id);
  suggestions.resolve(other.id,'dismiss');
  await turn(cb,'这个项目统一使用北京时间。');
  assert.equal(suggestions.count(cb),0);
  await turn(global,'以后默认用中文回复。');
  assert.equal(suggestions.management().suggestions.pending[0].projectId,null);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM chat_memory_suggestions WHERE resolved_at IS NOT NULL AND body IS NOT NULL').get().total,0);
  assert.ok(!JSON.stringify(sent.at(-1)).includes('项目统一使用北京时间'),'no automatic recall across contexts');
});
test('disable, scope changes, tool turns and temporary sources cannot add or reuse candidates',async t=>{
  const {chat,suggestions,projects,turn,waitDone,gate}=fixture(t);
  const a=projects.create('项目 A'),b=projects.create('项目 B');
  const id=chat.create('切换项目',a.id);
  suggestions.setEnabled(false);
  await turn(id,'以后默认用中文回复。');
  assert.equal(suggestions.count(id),0);
  suggestions.setEnabled(true);
  assert.equal(suggestions.count(id),0,'not retroactive');
  await turn(id,'以后默认用英文回复。',{name:'fixture.md',text:'temp'});
  await turn(id,'以后默认用德语回复。',null,{id:'fake',body:'fake'});
  await turn(id,'请记住我的配置 abc-ActiveKey-Sample-999。');
  let release;
  gate(new Promise(resolve=>{release=resolve;}));
  chat.start(id,'以后默认用法语回复。');
  suggestions.setEnabled(false);suggestions.setEnabled(true);release();await waitDone();gate(null);
  assert.equal(suggestions.count(id),0);
  await turn(id,'这个项目统一使用简体中文。');
  const proposal=suggestions.management().suggestions.pending[0];
  projects.assign(id,b.id);
  assert.equal(suggestions.count(id),0);
  assert.throws(()=>suggestions.resolve(proposal.id,'save'),/范围已变化/);
  await turn(id,'这个项目统一使用繁体中文。');
  const next=suggestions.management().suggestions.pending[0];
  chat.deleteTurn(id,next.turnId);
  assert.equal(suggestions.count(id),0);
  assert.throws(()=>suggestions.resolve(next.id,'save'),/范围已变化/);
});
