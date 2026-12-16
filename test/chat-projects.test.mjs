import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,writeFileSync,readdirSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ChatStore} from '../app/chat-store.mjs';
import {ChatProjects} from '../app/chat-projects.mjs';
import {Chat} from '../app/chat.mjs';

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'cap-tools-projects-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'db.sqlite');
  return {path,dir};
}

test('legacy SQLite migrations retain conversations and history',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec(`
      CREATE TABLE chat_conversations(id TEXT PRIMARY KEY,title TEXT NOT NULL,profile_id TEXT,context_key TEXT NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE chat_turns(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,context_key TEXT NOT NULL,source_label TEXT NOT NULL,
        prompt TEXT NOT NULL,reply TEXT NOT NULL,status TEXT NOT NULL,ordinal INTEGER NOT NULL);
      INSERT INTO chat_conversations VALUES('legacy','旧对话',NULL,'ctx',1);
      INSERT INTO chat_turns VALUES('turn','legacy','ctx','source','old prompt','old reply','complete',1);
    `);
    const chat=new ChatStore(db);
    assert.deepEqual(chat.list(),[{id:'legacy',title:'旧对话',projectId:null,profileId:null,updatedAt:1}]);
    assert.equal(chat.turns('legacy')[0].reply,'old reply');
    new ChatStore(db);
    assert.deepEqual(new ChatProjects(db).list(),[]);
  }finally{db.close();}
});

test('project folder survives restart and remove detaches conversations without touching user files',t=>{
  const {path,dir}=fixture(t);
  const folder=join(dir,'my project');
  mkdirSync(folder);writeFileSync(join(folder,'private.txt'),'not part of chat history');
  const id=(()=>{
    const db=new DatabaseSync(path);
    try{
      const chat=new ChatStore(db), projects=new ChatProjects(db);
      const project=projects.create(' 项目一 ');
      assert.equal(project.name,'项目一');
      assert.equal(project.folderPath,null);
      assert.equal(projects.bind(project.id,folder).folderPath,folder);
      assert.equal(projects.rename(project.id,'项目二').name,'项目二');
      const conversationId=chat.create('对话',null);
      assert.equal(projects.assign(conversationId,project.id),true);
      assert.equal(chat.get(conversationId).projectId,project.id);
      return {project:project.id,conversation:conversationId};
    }finally{db.close();}
  })();
  const db=new DatabaseSync(path,{enableForeignKeyConstraints:false});
  try{
    const chat=new ChatStore(db),projects=new ChatProjects(db);
    assert.equal(projects.list()[0].folderPath,folder);
    assert.equal(chat.get(id.conversation).projectId,id.project);
    assert.equal(projects.remove(id.project),true);
    assert.equal(chat.get(id.conversation).projectId,null);
    assert.deepEqual(readdirSync(folder),['private.txt']);
  }finally{db.close();}
});

test('project conversation creation is atomic, invalid IDs and folders are rejected',t=>{
  const {path,dir}=fixture(t);
  const file=join(dir,'document.txt');
  writeFileSync(file,'not a folder');
  const db=new DatabaseSync(path);t.after(()=>db.close());
  const chat=new Chat({db,getSetting:()=>null},{});
  const projects=new ChatProjects(db);
  assert.throws(()=>projects.create(''),/项目名称/);
  assert.throws(()=>projects.create('两\n行'),/项目名称/);
  assert.throws(()=>chat.create('无效分组','missing'),/未找到对话项目/);
  assert.equal(chat.list().length,0);
  const project=projects.create('测试项目');
  const id=chat.create(undefined,project.id);
  assert.equal(chat.list()[0].projectId,project.id);
  assert.throws(()=>projects.assign(id,'missing'),/未找到对话项目/);
  assert.throws(()=>projects.assign('missing',project.id),/未找到对话/);
  assert.throws(()=>projects.bind(project.id,'relative'),/本地文件夹/);
  assert.throws(()=>projects.bind(project.id,file),/文件夹不可用/);
  assert.throws(()=>projects.bind(project.id,join(dir,'missing')),/文件夹不可用/);
  projects.bind(project.id,dir);
  assert.equal(projects.bind(project.id,null).folderPath,null);
  projects.assign(id,null);
  assert.equal(chat.list()[0].projectId,null);
});

test('binding a folder does not add its path or files to a model request',async t=>{
  const {path,dir}=fixture(t);
  const folder=join(dir,'private-folder');
  mkdirSync(folder);writeFileSync(join(folder,'private.txt'),'PRIVATE LOCAL CONTENT');
  const db=new DatabaseSync(path);t.after(()=>db.close());
  const settings=new Map();
  let sent;
  const chat=new Chat({
    db,getSetting:key=>settings.get(key),setSetting:(key,value)=>settings.set(key,value)
  },{compatible:{send:async data=>{
    sent=data;
    data.emit('accepted');
    return {complete:true};
  }}});
  chat.save({kind:'compatible',label:'测试模型',model:'stub',base:'https://models.example/v1'});
  const projects=new ChatProjects(db),project=projects.create('项目');
  projects.bind(project.id,folder);
  const id=chat.create(undefined,project.id);
  chat.start(id,'普通对话');
  for(let i=0;i<30&&chat.state(id).active;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(chat.state(id).active,null);
  assert.deepEqual(sent.messages,[{role:'user',content:'普通对话'}]);
  const request=JSON.stringify(sent);
  assert.ok(!request.includes(folder));
  assert.ok(!request.includes('PRIVATE LOCAL CONTENT'));
});
