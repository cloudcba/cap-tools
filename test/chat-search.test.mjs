import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Chat} from '../app/chat.mjs';
import {ChatStore} from '../app/chat-store.mjs';
import {ChatProjects} from '../app/chat-projects.mjs';
import {chatSearchSnippet} from '../app/chat-search.mjs';

function setup(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  return db;
}
function turn(s,id,turnId,ordinal,prompt,reply,{persist=true,status='complete',activity=[]}={}){
  s.start({id:turnId,conversationId:id,contextKey:'context',label:'模型',prompt,ordinal,activity},{persist});
  if(persist)s.finish(turnId,status,reply,activity);
}
test('searches title, question and reply across projects and highlights a literal Unicode substring',t=>{
  const db=setup(t),s=new ChatStore(db),project=new ChatProjects(db).create('研究').id;
  const title=s.create('上架报告 ＡＢＣ',null),user=s.create('第一组',null,project),reply=s.create('第二组',null);
  turn(s,user,'prompt-match',1,'先测试！  上架报告\nABC 与 100%_done','收到');
  turn(s,reply,'reply-match',2,'问题','准备归档，上架报告 ABC 已完成');
  const r=s.search('  上架报告 abc ');
  assert.deepEqual(r.entries.map(x=>x.id).sort(),[title,user,reply].sort());
  assert.equal(r.entries.find(x=>x.id===title).titleMatch.match,'上架报告 ABC');
  const question=r.entries.find(x=>x.id===user),answer=r.entries.find(x=>x.id===reply);
  assert.equal(question.projectId,project);
  assert.deepEqual(question.hit,{id:'prompt-match',role:'user',before:'先测试! ',match:'上架报告 ABC',after:' 与 100%_done'});
  assert.equal(answer.hit.id,'reply-match:reply');assert.equal(answer.hit.role,'assistant');
  assert.equal(s.search('%_').entries[0].id,user);
  assert.equal(s.search("' OR 1=1 --").entries.length,0);
  assert.deepEqual(s.search('   '),{entries:[],truncated:false});
  assert.throws(()=>s.search('X'.repeat(81)),/80/);
});
test('returns the latest matched stored message; rename and deletion cannot leave stale hits',t=>{
  const s=new ChatStore(setup(t)),id=s.create('题目',null);
  turn(s,id,'older',1,'命中提问','命中回复');
  turn(s,id,'latest',2,'无关','最终命中',{status:'incomplete'});
  const revision=s.searchRevision;
  assert.equal(s.search('命中').entries[0].hit.id,'latest:reply');
  s.deleteTurn(id,'latest');assert.ok(s.searchRevision>revision);
  assert.equal(s.search('命中').entries[0].hit.id,'older');
  s.rename(id,'新名称');assert.equal(s.search('题目').entries.length,0);
  assert.equal(s.search('新名称').entries[0].hit,null);
  s.delete(id);assert.equal(s.search('命中').entries.length,0);
});
test('excludes session-only attachment turns and activity, returns only short snippets',async t=>{
  const db=setup(t),settings=new Map();
  const chat=new Chat({db,getSetting:k=>settings.get(k),setSetting:(k,v)=>settings.set(k,v)},{
    compatible:{send:async()=> '仅当前回复'}
  });
  chat.save({kind:'compatible',label:'模型',model:'test',base:'https://example.invalid/v1'});
  const id=chat.create('工作对话');
  chat.start(id,'仅当前提问',{name:'来源.txt',text:'附件原文'});
  while(chat.state(id).active)await new Promise(r=>setImmediate(r));
  assert.equal(chat.state(id).messages.length,2);
  for(const q of ['来源.txt','附件原文','仅当前提问','仅当前回复'])assert.equal(chat.search(q).entries.length,0);
  turn(chat.conversations,id,'persist',3,'🙂'.repeat(70)+'目标词'+'尾'.repeat(100),'', {activity:[{private:'活动记录'}]});
  assert.equal(chat.search('活动记录').entries.length,0);
  const {before,match,after}=chat.search('目标词').entries[0].hit;
  assert.equal(before,'…'+'🙂'.repeat(14));assert.equal(match,'目标词');assert.equal(after,'尾'.repeat(42)+'…');
  assert.deepEqual(chatSearchSnippet('A İX','x'),{before:'A İ',match:'X',after:''});
});
test('caps results to 50 conversations in most-recent-first order, with a truncation flag',t=>{
  const s=new ChatStore(setup(t)),ids=[];
  for(let i=0;i<53;i++)ids.push(s.create('同一词 '+i,null));
  const found=s.search('同一词');
  assert.equal(found.truncated,true);
  assert.deepEqual(found.entries.map(x=>x.id),ids.slice(-50).reverse());
});
