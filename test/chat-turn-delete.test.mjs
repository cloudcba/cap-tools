import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Chat} from '../app/chat.mjs';

function fixture(t,send){
  const db=new DatabaseSync(':memory:');
  const prefs=new Map();
  const store={db,getSetting:k=>prefs.get(k),setSetting:(k,v)=>prefs.set(k,v)};
  const adapters={compatible:{send}};
  const chat=new Chat(store,adapters);
  chat.save({kind:'compatible',label:'Synthetic source',model:'demo',base:'https://example.invalid/v1'});
  t.after(()=>{chat.shutdown();db.close();});
  return {chat,db,reopen:()=>new Chat(store,adapters)};
}

async function settled(chat,id){
  for(let i=0;i<100;i++){
    const s=chat.state(id);
    if(!s.active)return s;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.fail('chat did not settle');
}

test('deleting one persisted turn removes both messages, survives reopen and excludes its data from future turns',async t=>{
  const requests=[];
  const {chat,db,reopen}=fixture(t,async({messages,activity})=>{
    requests.push(messages.map(m=>m.content));
    activity('first_text');
    return 'Answer to '+messages.at(-1).content;
  });
  const a=chat.create('Keep title'), b=chat.create('Other');
  chat.start(a,'Keep');await settled(chat,a);
  chat.start(a,'Forget');await settled(chat,a);
  const turn=chat.state(a).messages[2].id;
  assert.throws(()=>chat.deleteTurn(b,turn),/未找到该轮消息/);
  assert.throws(()=>chat.deleteTurn(a,turn+':reply'),/未找到该轮消息/);
  assert.equal(chat.deleteTurn(a,turn),true);
  assert.equal(db.prepare('SELECT id FROM chat_turns WHERE id=?').get(turn),undefined);
  assert.throws(()=>chat.deleteTurn(a,turn),/未找到该轮消息/);
  const restart=reopen();
  assert.equal(restart.state(a).conversation.title,'Keep title');
  assert.deepEqual(restart.state(a).messages.map(m=>m.content),['Keep','Answer to Keep']);
  restart.start(a,'Continue');await settled(restart,a);
  assert.deepEqual(requests.at(-1),['Keep','Answer to Keep','Continue']);
  assert.ok(restart.state(b).conversation);
});

test('live conversation is protected; stopped and temporary attachment turns can be deleted',async t=>{
  const {chat,db}=fixture(t,({messages,signal,emit})=>{
    if(messages.at(-1).content==='Hold'){
      emit('partial');
      return new Promise((_,reject)=>{
        if(signal.aborted)reject(signal.reason);
        else signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
      });
    }
    return 'ok';
  });
  const id=chat.create('One'), b=chat.create('Two');
  chat.start(b,'Other prompt');await settled(chat,b);
  chat.start(id,'Hold');
  const turn=chat.state(id).messages[0].id;
  assert.throws(()=>chat.deleteTurn(id,turn),/先等待回复或停止/);
  assert.equal(chat.deleteTurn(b,chat.state(b).messages[0].id),true);
  chat.stop(id);const state=await settled(chat,id);
  assert.equal(state.messages[1].status,'stopped');
  assert.equal(chat.deleteTurn(id,turn),true);
  assert.equal(db.prepare('SELECT id FROM chat_turns WHERE id=?').get(turn),undefined);
  chat.start(id,'Temporary prompt',{name:'fixture.txt',text:'Synthetic attachment'});await settled(chat,id);
  const attachmentTurn=chat.state(id).messages[0].id;
  assert.equal(db.prepare('SELECT id FROM chat_turns WHERE id=?').get(attachmentTurn),undefined);
  assert.equal(chat.deleteTurn(id,attachmentTurn),true);
  assert.deepEqual(chat.state(id).messages,[]);
  assert.equal(chat.state(id).conversation.title,'One');
});
