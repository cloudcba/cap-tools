import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {ChatSkills,MAX_SKILL_BYTES,parseSkill} from '../app/chat-skills.mjs';
import {Chat} from '../app/chat.mjs';

const markdown=(name='local-review',body='# Checklist\nOnly cite verified evidence.')=>
  '---\nname: '+name+'\ndescription: >-\n  Verify data\n  before conclusions.\nallowed-tools: Bash Read\n---\n\n'+body+'\n';

function setup(t){
  const db=new DatabaseSync(':memory:');
  const skills=new ChatSkills(db);t.after(()=>db.close());return {db,skills};
}
test('supports standard YAML name, multiline description and Markdown; metadata is descriptive only',()=>{
  const p=parseSkill('\ufeff'+markdown().replace(/\n/g,'\r\n'));
  assert.equal(p.id,'local-review');
  assert.equal(p.description,'Verify data before conclusions.');
  assert.equal(p.body,'# Checklist\nOnly cite verified evidence.');
  assert.match(p.text,/allowed-tools/);
  assert.equal(p.digest,parseSkill(markdown()).digest);
  for(const value of [markdown('Bad/Name'),markdown().replace('name:', 'unknown:'),markdown().replace('name: local-review','name: a\nname: b'),
    markdown().replace('description: >-\n  Verify data\n  before conclusions.','description: [a, b]'),markdown('a',' '),
    markdown('a','\u202eunsafe'),markdown('a','x'.repeat(MAX_SKILL_BYTES))])assert.throws(()=>parseSkill(value));
});
test('library is local and durable, local update invalidates stale digest and cannot overwrite builtins',t=>{
  const {db,skills}=setup(t);
  const builtin=skills.list()[0];
  assert.throws(()=>skills.install(markdown(builtin.id)),/内置/);
  assert.throws(()=>skills.remove(builtin.id),/内置/);
  skills.enable(builtin.id,false);
  assert.equal(new ChatSkills(db).list().find(x=>x.id===builtin.id).enabled,false);
  const first=skills.install(markdown()).find(x=>x.id==='local-review');
  assert.equal(first.origin,'local');assert.equal(first.text,undefined);
  assert.match(skills.read(first.id,first.digest).text,/Checklist/);
  const updated=skills.install(markdown('local-review','Version 2.')).find(x=>x.id===first.id);
  assert.notEqual(first.digest,updated.digest);
  assert.throws(()=>skills.selected(first.id,first.digest),/更新/);
  skills.enable(updated.id,false);assert.throws(()=>skills.selected(updated.id,updated.digest),/停用/);
  skills.enable(updated.id,true);assert.deepEqual(new ChatSkills(db).selected(updated.id,updated.digest).body,'Version 2.');
  skills.remove(updated.id);assert.throws(()=>skills.selected(updated.id,updated.digest),/移除/);
});
test('explicit skill reaches one model request, grants no tools, and is not stored or replayed',async t=>{
  const {db,skills}=setup(t),trace=[],settings=new Map();
  const chat=new Chat({db,getSetting:k=>settings.get(k),setSetting:(k,v)=>settings.set(k,v)},{compatible:{send:async input=>{
    trace.push(input);return 'synthetic reply';
  }}});
  t.after(()=>chat.shutdown());
  chat.save({kind:'compatible',label:'contract',key:'fixture-private',model:'fixture',base:'https://example.invalid/v1'});
  const id=chat.create('thread'), row=skills.install(markdown('local-review','Method reference 7A-only; fixture-private')).find(x=>x.origin==='local');
  async function idle(){while(chat.state(id).active)await new Promise(r=>setImmediate(r));}
  chat.start(id,'Use method',undefined,skills.selected(row.id,row.digest));await idle();
  const emitted=trace[0].messages.at(-1).content;
  assert.match(emitted,/7A-only/);
  assert.match(emitted,/cannot grant tools/);
  assert.doesNotMatch(emitted,/allowed-tools|fixture-private/);
  assert.equal(db.prepare('SELECT prompt FROM chat_turns').get().prompt,'Use method');
  chat.start(id,'Now next');await idle();
  assert.doesNotMatch(JSON.stringify(trace[1].messages),/7A-only/);
  assert.equal(chat.search('7A-only').entries.length,0);
  chat.start(id,'Use with explicit note',{name:'checked.txt',text:'selected attachment'},skills.selected(row.id,row.digest));await idle();
  const combined=trace[2].messages.at(-1).content;
  assert.match(combined,/7A-only/);assert.match(combined,/selected attachment/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_turns').get().n,2);
});

test('explicit task generation can use the selected skill without attaching files or executing the proposal',async t=>{
  const {db,skills}=setup(t),trace=[],settings=new Map();
  const candidate={name:'仅手动报告',kind:'script',timing:{mode:'manual'},runtime:'javascript',source:'console.log("preview only")'};
  const chat=new Chat({db,getSetting:k=>settings.get(k),setSetting:(k,v)=>settings.set(k,v)},{compatible:{send:async input=>{
    trace.push(input.messages);return '\x60\x60\x60cap-task\n'+JSON.stringify(candidate)+'\n\x60\x60\x60';
  }}});
  t.after(()=>chat.shutdown());
  chat.save({kind:'compatible',label:'contract',model:'fixture',base:'https://example.invalid/v1'});
  const id=chat.create('thread'), skill=skills.install(markdown('local-review','Verify adoption against marker QA-105.')).find(x=>x.origin==='local');
  chat.startPlan(id,'生成仅手动报告','script',[],skills.selected(skill.id,skill.digest));
  while(chat.state(id).active)await new Promise(r=>setImmediate(r));
  assert.match(trace[0].at(-1).content,/QA-105/);
  assert.doesNotMatch(trace[0].at(-1).content,/User-provided file|User-selected local memory/);
  const {readRequestedTaskProposal}=await import('../renderer/task-proposal.js');
  assert.deepEqual(readRequestedTaskProposal(chat.state(id).messages.at(-1)),candidate);
  assert.equal(db.prepare('SELECT prompt FROM chat_turns').get().prompt,'生成仅手动报告');
  assert.equal(chat.search('QA-105').entries.length,0);
});

test('package reference is sent as explicitly selected reference data only, and does not persist',async t=>{
  const {db,skills}=setup(t),wire=[];
  const chat=new Chat({db,getSetting:()=>undefined,setSetting:()=>{}},{compatible:{send:async input=>{
    wire.push(input.messages.at(-1).content);return 'fixture reply';
  }}});
  t.after(()=>chat.shutdown());
  chat.save({kind:'compatible',label:'fixture',base:'https://example.invalid/v1',model:'fixture',key:'test-token-skill-2'});
  const thread=chat.create('fixture'),path='references/field-guide.md';
  const row=skills.install(markdown(),[{path,bytes:Buffer.from('fixture-data-only test-token-skill-2')}]).find(x=>x.origin==='local');
  const send=async skill=>{chat.start(thread,'Check fields',undefined,skill);while(chat.state(thread).active)await new Promise(r=>setImmediate(r));};
  await send(skills.selected(row.id,row.digest,path));
  assert.match(wire[0],/Reference data only/);assert.match(wire[0],/fixture-data-only/);
  assert.doesNotMatch(wire[0],/test-token-skill-2/);
  await send(skills.selected(row.id,row.digest));
  assert.doesNotMatch(wire[1],/fixture-data-only/);
  assert.equal(chat.search('fixture-data-only').entries.length,0);
});

test('an older profile gains a metadata-only index; disabled state and snapshots remain accurate',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec('CREATE TABLE cap_chat_skills(id TEXT PRIMARY KEY,source TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1)');
  db.prepare('INSERT INTO cap_chat_skills VALUES(?,?,?)').run('local-review',markdown('local-review','Hidden body'),0);
  const skills=new ChatSkills(db), row=skills.list().find(x=>x.id==='local-review');
  assert.equal(row.enabled,false);
  assert.equal(row.digest,parseSkill(markdown('local-review','Hidden body')).digest);
  const indexed=JSON.parse(db.prepare('SELECT catalog_info FROM cap_chat_skills').get().catalog_info);
  assert.equal(indexed.body,undefined);assert.equal(indexed.text,undefined);
  // A temporarily unavailable body must not prevent the picker from listing other entries.
  db.prepare('UPDATE cap_chat_skills SET source=?').run('invalid fixture');
  assert.ok(skills.list().some(x=>x.id==='local-review'));
  assert.throws(()=>skills.read(row.id,row.digest),/Markdown/);
});

test('optional local recommendation tags are bounded metadata, not extra prompt text',()=>{
  const text=markdown().replace('allowed-tools:', 'metadata:\n  cap-tools-keywords: "库存, CSV；订单口径"\nallowed-tools:');
  const row=parseSkill(text);
  assert.deepEqual(row.keywords,['库存','CSV','订单口径']);
  assert.doesNotMatch(row.body,/关键词|库存|cap-tools-keywords/);
  assert.equal(parseSkill(text.replace('库存, CSV；订单口径','x'.repeat(361))).keywords,undefined);
});
