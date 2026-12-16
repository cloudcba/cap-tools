import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Chat} from '../app/chat.mjs';
import {ProjectFiles} from '../app/project-files.mjs';
import {parseProjectAction,runProjectAgent,runProjectJavaScript,AGENT_ACTION_LIMIT} from '../app/chat-project-agent.mjs';

const signal=new AbortController().signal;
const encode=(cap_action,args)=>JSON.stringify({cap_action,...args});
test('project runtime runs actual JavaScript without Node, filesystem, shell or network globals',async()=>{
  const code='return {total:input.rows.reduce((a,b)=>a+b,0),host:[typeof process,typeof require,typeof fetch,typeof WebAssembly,typeof std,typeof os]};';
  assert.deepEqual(await runProjectJavaScript(code,{rows:[1,3,6]},signal),{total:10,host:Array(6).fill('undefined')});
  await assert.rejects(runProjectJavaScript('while(true){}',null,signal),/超时|资源/);
  await assert.rejects(runProjectJavaScript("return 'a'.repeat(5000);",null,signal),/结果超限/);
  await assert.rejects(runProjectJavaScript('return 1',null,AbortSignal.abort(new Error('cancelled'))),/cancelled/);
});
test('tool messages must match the exact protocol, not a quoted example or extra permission',()=>{
  assert.equal(parseProjectAction('说明：\n'+encode('list',{path:''})),null);
  assert.deepEqual(parseProjectAction('```json\n'+encode('list',{path:''})+'\n```'),{cap_action:'list',path:''});
  assert.throws(()=>parseProjectAction(encode('shell',{path:''})),/协议/);
  assert.throws(()=>parseProjectAction(encode('list',{path:'',elevated:true})),/协议/);
  assert.throws(()=>parseProjectAction('{"cap_action":'),/JSON/);
});
test('chat automatically reads, attempts a script, repairs it from error, saves and reports without per-action consent',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'cap-agent-work-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'input.json'),'[2,4,7]');
  const files=new ProjectFiles({lookup:id=>({projectId:id,contextKey:id,folderPath:dir,projectName:'test'})});
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const config=new Map();
  const prompts=[];
  const responses=[
    encode('read',{path:'input.json'}),
    encode('run_js',{source:'return missing();',input:null}),
    encode('run_js',{source:'return input.reduce((a,b)=>a+b,0);',input:[2,4,7]}),
    encode('create',{path:'result.txt',text:'13'}),
    '写入 result.txt，结果为 13。'
  ];
  const chat=new Chat({db,getSetting:k=>config.get(k),setSetting:(k,v)=>config.set(k,v)},{
    compatible:{send:async({messages,emit})=>{
      prompts.push(messages.at(-1).content);emit(responses.shift()??'仅回复');
    }}
  });
  chat.save({kind:'compatible',label:'test',model:'example',base:'https://models.example/v1'});
  const id=chat.create('autonomy');
  assert.equal(files.state(id).mode,'off');
  const check=()=>files.agentCheck(id);
  let approvals=0;
  await files.setMode(id,'read-create',async()=>{approvals++;return true;});
  const other=chat.create('untrusted');
  await assert.rejects(files.agentCheck(other),/项目开启/);
  const tools={check,read:path=>files.agentRead(id,path),create:(action,signal)=>files.create(id,action,async()=>{
    await check();signal.throwIfAborted();return true;
  })};
  chat.startProjectAgent(id,'求和，写入结果',tools);
  for(let i=0;i<500&&chat.state(id).active;i++)await sleep(10);
  const reply=chat.state(id).messages.at(-1);
  assert.equal(reply.status,'complete');
  assert.match(reply.content,/13/);
  assert.equal(await readFile(join(dir,'result.txt'),'utf8'),'13');
  assert.equal(approvals,1);
  assert.match(prompts[1],/\[2,4,7\]/);
  assert.match(prompts[2],/action failed/);
  assert.match(prompts[3],/13/);
  for(const step of ['agent_enabled','agent_read','agent_running','agent_executed','agent_created','completed'])
    assert.ok(reply.activity.some(x=>x.step===step),step);
  await assert.rejects(tools.create({path:'result.txt',text:'bad'},signal),/不会覆盖/);
  await assert.rejects(tools.read('../elsewhere.txt'),/可见/);
  await assert.rejects(tools.read('.env'),/可见/);
  files.revoke(id);
  await assert.rejects(check, /项目开启/);
  const output=encode('create',{path:'bad.txt',text:'never'});
  responses.push(output);
  chat.start(other,'普通对话');
  for(let i=0;i<100&&chat.state(other).active;i++)await sleep(10);
  assert.equal(chat.state(other).messages.at(-1).content,output);
  await assert.rejects(readFile(join(dir,'bad.txt')),{code:'ENOENT'});
});
test('bounded tool loop never retries indefinitely or executes after revocation',async()=>{
  let actions=0,calls=0;
  await assert.rejects(runProjectAgent({messages:[{role:'user',content:'run'}],signal,activity(){},
    send:async()=>{calls++;return encode('list',{path:''});},
    tools:{check:async()=>{},list:async()=>{actions++;return [];}}
  }),/8 步/);
  assert.equal(actions,AGENT_ACTION_LIMIT);assert.equal(calls,AGENT_ACTION_LIMIT+1);
  const stop=new AbortController();
  await assert.rejects(runProjectAgent({messages:[{role:'user',content:'run'}],signal:stop.signal,activity(){},
    send:async()=>{stop.abort(Error('撤回'));return encode('create',{path:'x.txt',text:'x'});},
    tools:{check:async()=>{},create:async()=>assert.fail('created after revocation')}
  }),/撤回/);
});

test('real authorization only enables bound conversations and cannot survive a rebind or pending revoke',async t=>{
  const {ProjectAgentAccess}=await import('../app/project-agent-access.mjs');
  const dir=await realpath(await mkdtemp(join(tmpdir(),'cap-agent-grant-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'x.txt'),'data');
  const target={projectId:'shared',folderPath:dir,profileId:'model',contextKey:'ctx',projectName:'共享项目'};
  const records=new Map([['a',target],['b',target],['unbound',{...target,folderPath:null}]]);
  const revoked=[];
  const auth=new ProjectAgentAccess({lookup:id=>records.get(id),onRevoke:id=>revoked.push(id)});
  let consent=0;
  const approve=async()=>{consent++;return true;};
  await assert.rejects(auth.enable('unbound',approve),/绑定/);
  await assert.rejects(auth.toolsFor('a'),/重新授权/);
  assert.equal(consent,0);
  assert.deepEqual(await auth.enable('a',approve),{bound:true,enabled:true});
  assert.deepEqual(auth.state('b'),{bound:true,enabled:false});
  await assert.rejects(auth.toolsFor('b'),/重新授权/);
  const tools=await auth.toolsFor('a');
  assert.deepEqual(await tools.read('x.txt'),{name:'x.txt',text:'data'});
  auth.revokeProject('shared');
  assert.deepEqual(revoked,['a']);
  await assert.rejects(tools.read('x.txt'),/重新授权/);
  let accept,opened;
  const seen=new Promise(r=>{opened=r;});
  const pending=auth.enable('a',()=>new Promise(resolve=>{accept=resolve;opened();}));
  await seen;
  auth.revokeProject('shared');
  accept(true);
  await assert.rejects(pending,/重新授权/);
  assert.deepEqual(auth.state('a'),{bound:true,enabled:false});
  await auth.enable('a',approve);
  const second=await auth.toolsFor('a');
  records.set('a',{...target,folderPath:null});
  assert.deepEqual(auth.state('a'),{bound:false,enabled:false});
  await assert.rejects(second.create({path:'never.txt',text:'data'},signal),/重新授权/);
  await assert.rejects(readFile(join(dir,'never.txt')),{code:'ENOENT'});
});
