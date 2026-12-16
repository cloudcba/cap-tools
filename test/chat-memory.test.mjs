import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Chat} from '../app/chat.mjs';
import {ChatMemory} from '../app/chat-memory.mjs';
import {ChatProjects} from '../app/chat-projects.mjs';

function system(t,send=async()=> 'ok'){
  const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON;');
  const settings=new Map(),chat=new Chat({db,getSetting:key=>settings.get(key),setSetting:(key,v)=>settings.set(key,v)},{compatible:{send}});
  const profile=chat.save({kind:'compatible',label:'测试',model:'fixture',base:'https://example.invalid/v1',key:'secret-fixture'});
  const projects=new ChatProjects(db),m=new ChatMemory(db,text=>chat.redactForPreview(text));
  t.after(()=>{chat.shutdown();db.close();});return {db,chat,projects,m,profile};
}
test('local memory covers global/project scope, avoids promotion on project removal and rejects cross-project IDs',t=>{
  const {chat,projects,m}=system(t);
  const a=projects.create('项目甲'),b=projects.create('项目乙');
  const c=chat.create('对话甲',a.id),other=chat.create('对话乙',b.id);
  const global=m.save(c,{scope:'global',title:'通用',body:'每次用中文回答'}).entries[0];
  const privateNote=m.save(c,{scope:'project',title:'甲的事实',body:'只有甲可见'}).entries[0];
  assert.equal(m.list(c).projectName,'项目甲');
  assert.deepEqual(m.list(other).entries.map(x=>x.id),[global.id]);
  assert.throws(()=>m.preview(other,privateNote.id,privateNote.revision),/不属于/);
  assert.throws(()=>m.delete(other,privateNote.id,privateNote.revision),/不属于/);
  projects.assign(c,b.id);
  assert.throws(()=>m.preview(c,privateNote.id,privateNote.revision),/不属于/);
  projects.remove(a.id);assert.equal(m.db.prepare('SELECT COUNT(*) AS n FROM chat_memory').get().n,1);
});
test('memory edits are versioned, limit bounds, redact configured keys, and invalidate old selections',t=>{
  const {chat,m}=system(t),c=chat.create('会话');
  assert.throws(()=>m.save(c,{scope:'project',title:'not allowed',body:'无项目'}),/未加入项目/);
  assert.throws(()=>m.save(c,{scope:'global',title:'坏\n标题',body:'x'}),/标题/);
  assert.throws(()=>m.save(c,{scope:'global',title:'test',body:'x'.repeat(2001)}),/2,000/);
  const first=m.save(c,{scope:'global',title:'secret-fixture 备忘',body:'保留原文\r\nsecret-fixture'}).entries[0];
  const preview=m.preview(c,first.id,first.revision);
  assert.equal(preview.text,'标题：[已隐去凭据] 备忘\n正文：\n保留原文\n[已隐去凭据]');
  const changed=m.save(c,{scope:'global',id:first.id,revision:first.revision,title:'新标题',body:'修改'}).entries[0];
  assert.ok(changed.revision>first.revision);
  assert.throws(()=>m.preview(c,first.id,first.revision),/变化/);
  assert.deepEqual(m.delete(c,changed.id,changed.revision).entries,[]);
});
test('memory is never auto-read; only the chosen note goes out and that turn is not stored or replayed',async t=>{
  const received=[];
  const {chat,m,db}=system(t,async ({messages})=>{received.push(messages);return '收到';}),c=chat.create('会话');
  async function idle(){while(chat.state(c).active)await new Promise(r=>setImmediate(r));}
  const note=m.save(c,{scope:'global',title:'项目偏好',body:'测试资料 7A-only'}).entries[0];
  chat.start(c,'普通提问');await idle();
  assert.doesNotMatch(JSON.stringify(received[0]),/7A-only/);
  chat.start(c,'带记忆提问',{kind:'memory',...m.preview(c,note.id,note.revision)});await idle();
  assert.match(received[1].at(-1).content,/reference only/);
  assert.match(received[1].at(-1).content,/测试资料 7A-only/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_turns').get().n,1);
  chat.start(c,'下一轮');await idle();
  assert.doesNotMatch(JSON.stringify(received[2]),/7A-only|带记忆提问/);
  assert.equal(chat.search('7A-only').entries.length,0);
});

test('system memory management works without creating any chat and preserves project isolation',t=>{
  const {chat,projects,m,db}=system(t);
  const a=projects.create('项目 A'),b=projects.create('项目 B');
  assert.deepEqual(m.management().entries,[]);
  const global=m.saveManaged({projectId:null,title:'全局指引',body:'常规偏好'}).entries[0];
  const scoped=m.saveManaged({projectId:a.id,title:'项目笔记',body:'不对其他项目展示'}).entries.find(row=>row.projectId===a.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_conversations').get().n,0);
  assert.deepEqual(m.management().projects.map(x=>Object.keys(x)),[['id','name'],['id','name']]);
  assert.throws(()=>m.saveManaged({projectId:'missing',title:'无效',body:'校验'}),/范围/);
  const c=chat.create('B 对话',b.id);
  assert.deepEqual(m.list(c).entries.map(x=>x.id),[global.id]);
  const moved=m.saveManaged({...scoped,projectId:b.id}).entries.find(row=>row.id===scoped.id);
  assert.equal(m.list(c).entries.length,2);
  assert.throws(()=>m.deleteManaged(scoped.id,scoped.revision),/变化/);
  assert.equal(m.deleteManaged(moved.id,moved.revision).entries.length,1);
});
