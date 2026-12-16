import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createScriptSchedules} from '../app/script-schedules.mjs';
import {desktopTaskDirectory} from '../app/desktop-tasks.mjs';
import {chatTaskLinks,verifyTaskOrigin} from '../app/chat-task-links.mjs';

const cid='aa123456-0000-1234-1234-000000000000',different='bb123456-0000-1234-1234-000000000000';
const reply='cc123456-0000-1234-1234-000000000000:reply';
const plan={name:'测试报告',kind:'script',runtime:'javascript',source:'console.log("output fixture")',timing:{mode:'manual'}};
const proposal={id:reply,role:'assistant',status:'complete',purpose:'schedule-script',content:'\x60\x60\x60cap-task\n'+JSON.stringify(plan)+'\n\x60\x60\x60'};

test('source validation only accepts matching complete and expressly requested task proposals',()=>{
  assert.doesNotThrow(()=>verifyTaskOrigin([proposal],reply,'script'));
  assert.throws(()=>verifyTaskOrigin([proposal],reply,'plugin'),/变化/);
  assert.throws(()=>verifyTaskOrigin([{...proposal,purpose:'chat'}],reply,'script'),/变化/);
  assert.throws(()=>verifyTaskOrigin([{...proposal,status:'loading'}],reply,'script'),/变化/);
});

test('published candidate can be followed through saved task, real local run, restart, result and deletion',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'cap-task-links-'));
  const options={databasePath:join(folder,'scripts.sqlite'),dataRoot:folder};
  let service=createScriptSchedules(options),visible=true;
  t.after(async()=>{service.close();await rm(folder,{recursive:true,force:true});});
  const state=()=>{
    const directory=desktopTaskDirectory(service,{commandPlans:()=>[],commandPlanRuns:()=>[]});
    return chatTaskLinks({
      messagesFor:id=>id===cid&&visible?[proposal]:[],
      linkedTasks:id=>service.list(id).map(task=>({...task,kind:'script'})),
      history:(kind,id)=>directory.history(kind,id),
      result:(kind,id,run)=>run.output,
      redact:text=>text.replaceAll('fixture','[隐去]')
    });
  };
  const staged=service.stageProposal('javascript',plan.source);
  const task=service.create({name:plan.name,sourceId:staged.id,manualOnly:true,originConversationId:cid,originMessageId:reply});
  const duplicate=service.stageProposal('javascript',plan.source);
  assert.throws(()=>service.create({name:'Duplicate',sourceId:duplicate.id,manualOnly:true,originConversationId:cid,originMessageId:reply}),/UNIQUE/);
  assert.equal(state().list(cid)[0].state,'manual');assert.deepEqual(state().list(cid)[0].runs,[]);
  assert.deepEqual(state().list(different),[]);
  assert.throws(()=>state().result(different,task.id,'fake'),/不属于/);
  const run=await service.runNow(task.id);assert.equal(run.status,'succeeded',run.error);
  assert.equal(state().list(cid)[0].runs[0].trigger,'manual');
  service.close();service=createScriptSchedules(options);
  const restored=state(),result=restored.result(cid,task.id,run.id);
  assert.match(result.text,/output \[隐去\]/);assert.equal(result.format,'运行输出');assert.equal(result.truncated,false);
  visible=false;
  assert.throws(()=>state().result(cid,task.id,run.id),/不属于/);
  visible=true;service.remove(task.id);
  assert.deepEqual(state().list(cid),[]);
});
