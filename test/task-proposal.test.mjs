import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readTaskProposal,taskProposalPrompt} from '../renderer/task-proposal.js';
import {createScriptSchedules} from '../app/script-schedules.mjs';

const fence=p=>'\x60\x60\x60cap-task\n'+JSON.stringify(p)+'\n\x60\x60\x60';
const plan={name:'合成报告',kind:'script',runtime:'python',source:'print("ok")',timing:{mode:'weekly',time:'09:00',weekdays:[1,3,5]}};
test('accept exactly a supported bounded candidate and reject model-controlled enable and paths',()=>{
  assert.deepEqual(readTaskProposal(fence(plan)),plan);
  assert.equal(readTaskProposal(fence({...plan,enabled:true})),null);
  assert.equal(readTaskProposal(fence({...plan,path:'/anywhere'})),null);
  assert.equal(readTaskProposal(fence({...plan,timing:{...plan.timing,weekdays:[1,1]}})),null);
  assert.equal(readTaskProposal(fence(plan)+'\n'+fence(plan)),null);
  assert.match(taskProposalPrompt('每周生成报告',[]),/每周生成报告/);
});
test('proposal script creates only a paused schedule and cannot reuse a staged token',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cap-plan-test-'));let called=0;
  const s=createScriptSchedules({databasePath:join(dir,'tasks.sqlite'),dataRoot:dir,runScript:async()=>{called++;return {status:'succeeded'};}});
  t.after(async()=>{await s.close();await rm(dir,{recursive:true,force:true});});
  const ref=s.stageProposal(plan.runtime,plan.source);
  const originConversationId='12345678-0000-1234-1234-123456789000';
  const args={sourceId:ref.id,name:plan.name,calendar:{time:'09:00',weekdays:[1,3,5]},originConversationId};
  const task=s.create(args);
  assert.equal(task.enabled,false);assert.equal(task.nextRunAt,null);assert.equal(task.originConversationId,originConversationId);
  assert.equal(called,0);assert.throws(()=>s.create(args),/重新选择/);
});

test('only explicit plan replies can produce candidates, and the generated kind must match the request',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {Chat}=await import('../app/chat.mjs');
  const {readRequestedTaskProposal,readTaskPlanRequest}=await import('../renderer/task-proposal.js');
  const db=new DatabaseSync(':memory:'),prefs=new Map(),outbound=[];
  const store={db,getSetting:k=>prefs.get(k),setSetting:(k,v)=>prefs.set(k,v)};
  const adapters={compatible:{send:async({messages})=>{outbound.push(messages.at(-1).content);return fence(plan);}}};
  const chat=new Chat(store,adapters);
  t.after(()=>{chat.shutdown();db.close();});
  chat.save({kind:'compatible',label:'Demo',model:'demo',base:'https://example.invalid/v1'});
  const id=chat.create('Planning conversation');
  async function result(service=chat){
    for(let i=0;i<100;i++){
      const state=service.state(id);
      if(!state.active)return state.messages.at(-1);
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail('chat still active');
  }

  chat.start(id,'普通消息');
  const ordinary=await result();
  assert.equal(ordinary.purpose,'chat');
  assert.equal(readRequestedTaskProposal(ordinary),null);
  assert.equal(outbound[0],'普通消息');

  chat.startPlan(id,'   周一、三、五 09:00 整理报表   ','script',[{plugin:'secret-irrelevant'}]);
  assert.deepEqual(readRequestedTaskProposal(await result()),plan);
  assert.match(outbound[1],/只生成本地脚本候选/);
  assert.doesNotMatch(outbound[1],/secret-irrelevant/);
  const reopened=new Chat(store,adapters);
  assert.deepEqual(readRequestedTaskProposal(await result(reopened)),plan);
  assert.equal(reopened.state(id).messages.at(-2).content,'周一、三、五 09:00 整理报表');

  chat.startPlan(id,'必须使用插件','plugin',[{plugin:'local.test',command:'check'}]);
  const wrongKind=await result();
  assert.equal(wrongKind.purpose,'schedule-plugin');
  assert.match(outbound[2],/不要改成脚本/);
  assert.equal(readRequestedTaskProposal(wrongKind),null);
  assert.equal(readRequestedTaskProposal({...ordinary,purpose:'schedule',status:'loading'}),null);
  chat.startPlan(id,'每天上午 9 点运行测试脚本','script',[]);
  assert.equal((await result()).purpose,'schedule-recurring-script');
  assert.match(outbound.at(-1),/不得用仅手动冒充定时任务/);
  assert.throws(()=>chat.startPlan(id,'无效','shell',[]),/有效的任务类型/);
  assert.throws(()=>readTaskPlanRequest(' '.repeat(3001)),/3000/);
});

test('a manual task proposal uses no time fields and remains a candidate only',()=>{
  const onDemand={...plan,timing:{mode:'manual'}};
  assert.deepEqual(readTaskProposal(fence(onDemand)),onDemand);
  assert.equal(readTaskProposal(fence({...onDemand,timing:{mode:'manual',minutes:1}})),null);
  assert.match(taskProposalPrompt('仅手动生成报告',[]),/\{"mode":"manual"\}/);
});

test('Cron proposals stay declarative, validate a five-field rule and reject OS crontab shell commands',()=>{
  const cron={...plan,timing:{mode:'cron',expression:'*/15 9-18 * * mon-fri'}};
  assert.deepEqual(readTaskProposal(fence(cron)).timing,{mode:'cron',expression:'*/15 9-18 * * MON-FRI'});
  assert.equal(readTaskProposal(fence({...cron,timing:{mode:'cron',expression:'* * * * * run'}})),null);
});

test('composer detects explicit and natural recurring task requests but not questions, quotes or code-only requests',async()=>{
  const {detectChatTaskIntent}=await import('../app/chat-task-intent.mjs');
  for(const phrase of [
    '帮我每天生成订单日报','把上面这段脚本设成定时任务','每周一上午 9 点导出库存，不要覆盖已有文件',
    '每隔 30 分钟检查库存','请手动创建一个定时任务','帮我设个定时任务','定个每天上午九点的任务','Run the inventory check every weekday'
  ])assert.equal(detectChatTaskIntent(phrase)?.recurring,true,phrase);
  for(const phrase of [
    '调度任务支持执行脚本吗','定时任务怎么创建？','这个可以创建定时任务吗？','请问如何每周生成日报？',
    '不要创建定时任务，只给我脚本','暂停每周执行的任务','帮我写一段每天生成报表的脚本',
    '翻译：“请帮我创建定时任务”','```txt\n每周一导出库存\n```','每天都会生成报告吗？','普通消息'
  ])assert.equal(detectChatTaskIntent(phrase),null,phrase);
  assert.deepEqual(detectChatTaskIntent('创建一个仅手动触发的任务'),{mode:'auto',recurring:false});
  assert.equal(detectChatTaskIntent('上午九点'),null);
  const previous={purpose:'schedule-recurring-script',status:'complete',reply:'[cap-task-clarify]\n每天几点生成？'};
  assert.deepEqual(detectChatTaskIntent('上午九点',previous),{mode:'script',recurring:true});
  assert.deepEqual(detectChatTaskIntent('上午九点',{...previous,reply:'请问每天几点生成？'}),{mode:'script',recurring:true});
  assert.equal(detectChatTaskIntent('换个问题，Python 是什么？',previous),null);
  const refused={purpose:'chat',status:'complete',prompt:'帮我创建每天上午9点运行的任务',reply:'当前工具没有创建或管理定时任务的功能。'};
  assert.deepEqual(detectChatTaskIntent('继续尝试',refused),{mode:'auto',recurring:true});
  assert.equal(detectChatTaskIntent('继续尝试',{...refused,prompt:'定时任务怎么创建？'}),null);
  assert.equal(detectChatTaskIntent('继续尝试',{...refused,reply:'任务已经创建。'}),null);
  assert.equal(detectChatTaskIntent('继续尝试',{...refused,status:'failed'}),null);
});

test('retry after a mistaken ordinary-chat refusal routes to task planning',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {Chat}=await import('../app/chat.mjs');
  const db=new DatabaseSync(':memory:'),prefs=new Map(),outbound=[];
  const replies=['当前工具没有创建或管理定时任务的功能。','[cap-task-clarify]\n每天上午 9 点需要执行什么任务？'];
  const chat=new Chat({db,getSetting:k=>prefs.get(k),setSetting:(k,v)=>prefs.set(k,v)},
    {compatible:{send:async({messages})=>{outbound.push(messages);return replies.shift();}}});
  t.after(()=>{chat.shutdown();db.close();});
  chat.save({kind:'compatible',label:'Demo',model:'demo',base:'https://example.invalid/v1'});
  const id=chat.create('retry');
  const complete=async()=>{for(let i=0;i<100;i++){const state=chat.state(id);if(!state.active)return state.messages.at(-1);await new Promise(r=>setTimeout(r,10));}assert.fail('chat still active');};
  chat.start(id,'帮我创建每天上午9点运行的任务');
  assert.equal((await complete()).purpose,'chat');
  await chat.startFromComposer(id,'继续尝试');
  const response=await complete();
  assert.equal(response.purpose,'schedule-recurring');
  assert.match(outbound[1].at(-1).content,/直接创建并启用定时任务/);
  assert.match(outbound[1][0].content,/每天上午9点/);
  assert.equal(readTaskProposal(response.content),null);
});

test('normal send routes a clarification and its answer into a reviewed paused task without running project tools',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {Chat}=await import('../app/chat.mjs');
  const {verifyTaskOrigin}=await import('../app/chat-task-links.mjs');
  const {readRequestedTaskProposal}=await import('../renderer/task-proposal.js');
  const root=await mkdtemp(join(tmpdir(),'cap-composer-task-'));
  const db=new DatabaseSync(':memory:'),config=new Map(),outbound=[];
  let actual=0;
  const scheduler=createScriptSchedules({databasePath:join(root,'tasks.sqlite'),dataRoot:root,
    runScript:async()=>{actual++;return {status:'succeeded'};}});
  const store={db,getSetting:k=>config.get(k),setSetting:(k,v)=>config.set(k,v)};
  const daily={...plan,timing:{mode:'daily',time:'09:00'}};
  const replies=['[cap-task-clarify]\n每天几点生成订单日报？',fence(daily),fence(daily),
    fence({...daily,timing:{mode:'manual'}})];
  const adapters={compatible:{send:async({messages})=>{outbound.push(messages.map(x=>x.content));return replies.shift();}}};
  const chat=new Chat(store,adapters);
  t.after(async()=>{chat.shutdown();await scheduler.close();db.close();await rm(root,{recursive:true,force:true});});
  chat.save({kind:'compatible',label:'Demo',model:'demo',base:'https://example.invalid/v1'});
  const conversation=chat.create('订单日报');
  async function completed(service,id){
    for(let i=0;i<100;i++){
      const state=service.state(id);
      if(!state.active)return state.messages.at(-1);
      await new Promise(r=>setTimeout(r,10));
    }
    assert.fail('chat still active');
  }
  const projectTools=async()=>assert.fail('project tools must not run for a scheduled request');
  await assert.rejects(chat.startFromComposer(conversation,'帮我每天生成订单日报',
    {attachment:{name:'temporary.txt',text:'private'}}),/临时附件/);
  assert.equal(outbound.length,0);
  await chat.startFromComposer(conversation,'帮我每天生成订单日报',{projectTools});
  const question=await completed(chat,conversation);
  assert.equal(question.purpose,'schedule-recurring');
  assert.equal(readRequestedTaskProposal(question),null);
  assert.equal(scheduler.list().length,0);
  const reopened=new Chat(store,adapters);
  await reopened.startFromComposer(conversation,'上午九点',{projectTools});
  const reply=await completed(reopened,conversation);
  assert.equal(reply.purpose,'schedule-recurring');
  assert.match(outbound[1][0],/每天生成订单日报/);
  assert.match(outbound[1].at(-1),/上午九点/);
  const candidate=readRequestedTaskProposal(reply);
  assert.equal(candidate.timing.time,'09:00');
  assert.equal(scheduler.list().length,0);
  verifyTaskOrigin(reopened.state(conversation).messages,reply.id,'script');
  const ref=scheduler.stageProposal(candidate.runtime,candidate.source);
  const saved=scheduler.create({sourceId:ref.id,name:candidate.name,calendar:candidate.timing,
    originConversationId:conversation,originMessageId:reply.id});
  assert.equal(saved.enabled,false);assert.equal(saved.originMessageId,reply.id);
  assert.equal(actual,0);
  await reopened.startFromComposer(conversation,'调度任务支持执行脚本吗');
  assert.equal(readRequestedTaskProposal(await completed(reopened,conversation)),null);
  assert.equal(outbound[2].at(-1),'调度任务支持执行脚本吗');
  await reopened.startFromComposer(conversation,'每周一执行库存检查');
  assert.equal(readRequestedTaskProposal(await completed(reopened,conversation)),null,'manual fallback may not stand for a recurring schedule');
  assert.equal(scheduler.list().length,1);
});

test('chat-created recurring task executes a real process after approval and exposes its linked output',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {Chat}=await import('../app/chat.mjs');
  const {chatTaskLinks,verifyTaskOrigin}=await import('../app/chat-task-links.mjs');
  const {readRequestedTaskProposal}=await import('../renderer/task-proposal.js');
  const {setTimeout:wait}=await import('node:timers/promises');
  const root=await mkdtemp(join(tmpdir(),'cap-composer-exec-'));
  const store=new DatabaseSync(':memory:'),settings=new Map();
  let now=new Date(2026,10,29,8,0).getTime();
  const options={databasePath:join(root,'schedule.sqlite'),dataRoot:root,clock:()=>now};
  let scheduler=createScriptSchedules(options);
  const modelOutput={name:'订单日报',kind:'script',timing:{mode:'daily',time:'09:00'},runtime:'javascript',source:'console.log("synthetic order total:", [2,3,5].reduce((a,b)=>a+b,0));'};
  const replies=['[cap-task-clarify]\n计划在几点运行？',fence(modelOutput)];
  let modelCalls=0;
  const chat=new Chat({db:store,getSetting:k=>settings.get(k),setSetting:(k,v)=>settings.set(k,v)},
    {compatible:{send:async()=>{modelCalls++;return replies.shift();}}});
  t.after(async()=>{chat.shutdown();await scheduler.stop();scheduler.close();store.close();await rm(root,{recursive:true,force:true});});
  chat.save({kind:'compatible',label:'合成模型',model:'test',base:'https://model.invalid/v1'});
  const conversation=chat.create('订单日报');
  const settled=async()=>{
    for(let i=0;i<100&&chat.state(conversation).active;i++)await wait(10);
    assert.equal(chat.state(conversation).active,null);
    return chat.state(conversation).messages.at(-1);
  };
  await chat.startFromComposer(conversation,'帮我每天生成订单日报');
  assert.equal(readRequestedTaskProposal(await settled()),null);
  await chat.startFromComposer(conversation,'上午九点');
  const reply=await settled(),candidate=readRequestedTaskProposal(reply);
  verifyTaskOrigin(chat.state(conversation).messages,reply.id,'script');
  const ref=scheduler.stageProposal(candidate.runtime,candidate.source);
  const task=scheduler.create({name:candidate.name,calendar:candidate.timing,sourceId:ref.id,
    originConversationId:conversation,originMessageId:reply.id});
  assert.equal(task.enabled,false);assert.equal(scheduler.recent(task.id).length,0);
  const first=Date.parse(scheduler.setEnabled(task.id,true).nextRunAt);
  now=first-1000;scheduler.tick();assert.equal(scheduler.recent(task.id).length,0);
  now=first;scheduler.tick();
  for(let i=0;i<400&&scheduler.busy;i++)await wait(10);
  assert.equal(scheduler.busy,false);
  const run=scheduler.recent(task.id)[0];
  assert.equal(run.status,'succeeded',run.error);
  assert.equal(run.trigger,'schedule');assert.match(run.output,/synthetic order total: 10/);
  scheduler.tick();assert.equal(scheduler.recent(task.id).length,1);
  assert.equal(modelCalls,2,'no model during scheduling or execution');
  await scheduler.stop();scheduler.close();scheduler=createScriptSchedules(options);
  const links=chatTaskLinks({messagesFor:id=>chat.state(id).messages,
    linkedTasks:id=>scheduler.list(id).map(x=>({...x,kind:'script'})),
    history:(_,taskId)=>scheduler.recent(taskId),result:(_,__,record)=>record.output});
  assert.equal(links.list(conversation)[0].messageId,reply.id);
  assert.match(links.result(conversation,task.id,run.id).text,/synthetic order total: 10/);
});

test('weekly chat task records a real failure and a missed restart without duplicate execution',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {Chat}=await import('../app/chat.mjs');
  const {readRequestedTaskProposal}=await import('../renderer/task-proposal.js');
  const {setTimeout:wait}=await import('node:timers/promises');
  const root=await mkdtemp(join(tmpdir(),'cap-weekly-failure-'));
  const db=new DatabaseSync(':memory:'),cfg=new Map();
  let now=new Date(2026,10,30,8).getTime();
  const options={databasePath:join(root,'schedule.sqlite'),dataRoot:root,clock:()=>now};
  let scheduler=createScriptSchedules(options);
  const candidate={name:'每周失败样例',kind:'script',timing:{mode:'weekly',time:'09:00',weekdays:[1]},
    runtime:'javascript',source:'console.log("样例标准输出"); console.error("样例异常日志"); process.exitCode=9;'};
  const chat=new Chat({db,getSetting:k=>cfg.get(k),setSetting:(k,v)=>cfg.set(k,v)},{compatible:{send:async()=>fence(candidate)}});
  t.after(async()=>{chat.shutdown();await scheduler.stop();scheduler.close();db.close();await rm(root,{recursive:true,force:true});});
  chat.save({kind:'compatible',label:'模拟模型',model:'test',base:'https://model.invalid/v1'});
  const id=chat.create('每周任务');
  await chat.startFromComposer(id,'每周一上午九点执行合成测试');
  for(let i=0;i<100&&chat.state(id).active;i++)await wait(10);
  const reply=chat.state(id).messages.at(-1),plan=readRequestedTaskProposal(reply);
  const src=scheduler.stageProposal(plan.runtime,plan.source);
  const task=scheduler.create({name:plan.name,calendar:plan.timing,sourceId:src.id,originConversationId:id,originMessageId:reply.id});
  assert.equal(task.enabled,false);
  now=Date.parse(scheduler.setEnabled(task.id,true).nextRunAt);scheduler.tick();
  for(let i=0;i<400&&scheduler.busy;i++)await wait(10);
  const [failed]=scheduler.recent(task.id);
  assert.equal(failed.status,'failed');assert.match(failed.error,/9/);
  assert.match(failed.stdout,/样例标准输出/);assert.match(failed.stderr,/样例异常日志/);
  const next=Date.parse(scheduler.list()[0].nextRunAt);
  scheduler.tick();assert.equal(scheduler.recent(task.id).length,1);
  await scheduler.stop();scheduler.close();
  now=next+60_000;scheduler=createScriptSchedules(options);
  const runs=scheduler.recent(task.id);
  assert.deepEqual(runs.map(x=>x.status),['skipped','failed']);
  assert.match(runs[1].stderr,/样例异常日志/);
  assert.ok(Date.parse(scheduler.list()[0].nextRunAt)>now);
});
