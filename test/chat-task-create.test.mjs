import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Chat} from '../app/chat.mjs';
import {createScriptSchedules} from '../app/script-schedules.mjs';
import {createChatTaskCreator} from '../app/chat-task-create.mjs';
const fence=value=>'```cap-task\n'+JSON.stringify(value)+'\n```';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
test('conversation automatically creates and enables a named script path, then runs its fixed copy',async t=>{
 const root=await mkdtemp(join(tmpdir(),'cap-chat-auto-')),db=new DatabaseSync(':memory:'),settings=new Map();
 const file=join(root,'hello.mjs');await writeFile(file,'console.log("synthetic original");');
 let now=new Date(2026,10,29,8,0).getTime();
 const scheduler=createScriptSchedules({databasePath:join(root,'tasks.sqlite'),dataRoot:root,clock:()=>now});
 const plan={name:'合成任务',kind:'script',timing:{mode:'daily',time:'09:00'},path:file};
 const chat=new Chat({db,getSetting:k=>settings.get(k),setSetting:(k,v)=>settings.set(k,v)},
  {compatible:{send:async()=>fence(plan)}});
 const linkedTasks=id=>scheduler.list(id).map(task=>({...task,kind:'script'}));
 const create=createChatTaskCreator({messagesFor:id=>chat.state(id).messages,linkedTasks,scripts:scheduler,automation:{}});
 chat.setTaskPlanHandler(create);
 t.after(async()=>{chat.shutdown();await scheduler.stop();scheduler.close();db.close();await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 chat.save({kind:'compatible',label:'fixture',model:'fixture',base:'https://example.invalid/v1'});
 const id=chat.create('fixture');await chat.startFromComposer(id,`每天上午9点运行脚本 ${file}`);
 for(let i=0;i<300&&chat.state(id).active;i++)await wait(10);
 assert.equal(chat.state(id).active,null);
 const reply=chat.state(id).messages.at(-1);assert.equal(reply.error,null);
 const [task]=linkedTasks(id);assert.ok(task);assert.equal(task.enabled,true);assert.equal(task.sourceName,'hello.mjs');assert.equal(task.originMessageId,reply.id);
 const second=await create(id,reply.id);assert.equal(second.id,task.id);assert.equal(linkedTasks(id).length,1);
 await writeFile(file,'console.log("changed original");');
 now=Date.parse(task.nextRunAt);scheduler.tick();for(let i=0;i<400&&scheduler.busy;i++)await wait(10);
 const [run]=scheduler.recent(task.id);assert.equal(run.status,'succeeded',run.error);assert.match(run.output,/synthetic original/);assert.doesNotMatch(run.output,/changed original/);
});
test('model cannot schedule a path not explicitly supplied by the user',async()=>{
 const plan={name:'bad',kind:'script',timing:{mode:'daily',time:'09:00'},path:join(tmpdir(),'not-authorized.py')};
 const messages=[{role:'user',content:'每天九点运行测试'},{role:'assistant',id:'a',status:'complete',purpose:'schedule-recurring',content:fence(plan)}];
 const create=createChatTaskCreator({messagesFor:()=>messages,linkedTasks:()=>[],scripts:{stageFile:()=>assert.fail('must not read the file')},automation:{}});
 await assert.rejects(create('conversation','a'),/用户在对话中明确提供/);
});
test('authorized plugin plan is enabled once even with concurrent creation requests',async()=>{
 const plan={name:'fixture',kind:'plugin',timing:{mode:'daily',time:'09:00'},plugin:'local.test',command:'run',input:{}};
 const messages=[{role:'user',content:'每天九点执行'},{role:'assistant',id:'a',status:'complete',purpose:'schedule-recurring',content:fence(plan)}];
 let created=0,enabled=0;
 const create=createChatTaskCreator({messagesFor:()=>messages,linkedTasks:()=>[],scripts:{},automation:{
  createCommandPlan:async()=>{created++;await wait(20);return 'task';},enableCommandPlan:(id,on,opts)=>{assert.equal(id,'task');assert.equal(on,true);assert.equal(opts.allowWithoutTrial,true);enabled++;},commandPlan:()=>({id:'task'})}});
 const [a,b]=await Promise.all([create('conversation','a'),create('conversation','a')]);assert.equal(a.id,b.id);assert.equal(created,1);assert.equal(enabled,1);
});
test('generated script is saved and enabled without a file picker',async()=>{
 const plan={name:'generated',kind:'script',timing:{mode:'interval',minutes:60},runtime:'javascript',source:'console.log("synthetic")'};
 const messages=[{role:'user',content:'每小时输出测试'},{role:'assistant',id:'b',status:'complete',purpose:'schedule-recurring',content:fence(plan)}];
 let captured,enabled=false;
 const create=createChatTaskCreator({messagesFor:()=>messages,linkedTasks:()=>[],automation:{},scripts:{stageProposal:(runtime,source)=>{assert.equal(runtime,'javascript');assert.equal(source,plan.source);return {id:'stage'};},create:data=>{captured=data;return {id:'task'};},setEnabled:(id,on)=>{enabled=on;return {id,enabled:on};}}});
 const result=await create('conversation','b');assert.equal(result.enabled,true);assert.equal(enabled,true);assert.equal(captured.sourceId,'stage');assert.equal(captured.intervalMinutes,60);
});
