import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hostExtensions} from '../app/host-extensions.mjs';
import {desktopConnectors} from '../app/desktop-connectors.mjs';
import {desktopTaskDirectory,taskDirectory} from '../app/desktop-tasks.mjs';
import {composeChatContext} from '../app/chat-context.mjs';
import {connectorDirectory} from '../renderer/connector-directory.js';

test('host discovery is inert; registration rejects overlaps and unknown versions',()=>{
  let calls=0;
  const units=[{id:'demo',apiVersion:1,actions:{ping:()=>++calls}}];
  const scope=hostExtensions(units),handlers={};
  assert.deepEqual(scope.endpoints(),['demo-ping']);assert.equal(calls,0);
  scope.bind((key,fn)=>{handlers[key]=fn;});assert.equal(calls,0);
  assert.equal(handlers['demo-ping'](),1);
  assert.throws(()=>scope.bind(()=>{}),/绑定/);
  assert.throws(()=>hostExtensions([...units,units[0]]),/重复/);
  assert.throws(()=>hostExtensions([{...units[0],apiVersion:2}]),/无效/);
  assert.throws(()=>hostExtensions([
    {id:'demo',apiVersion:1,actions:{'other-ping':()=>{}}},
    {id:'demo-other',apiVersion:1,actions:{ping:()=>{}}}
  ]),/重复/);
});

test('connector UI entrypoints and host namespaces match; host owns approvals and closes in reverse',async()=>{
  const order=[],channels={};let mark=0;
  const group=desktopConnectors({
    github:{repo:name=>name,close:()=>order.push('github')},
    feishu:{send:(input,confirm)=>confirm(input),openCliAuth:open=>open('https://fixture.invalid'),close:()=>order.push('feishu')},
    insight:{state:()=>({connected:false}),disconnect:()=>order.push('insight')},
    openAuth:url=>url,pickCli:()=>null,confirmSend:input=>{mark++;return input==='reviewed';}
  });
  assert.deepEqual(connectorDirectory.map(x=>x.id).sort(),[...new Set(group.endpoints().map(x=>x.split('-')[0]))].sort());
  assert.equal(mark,0);
  for(const entry of connectorDirectory)assert.equal(typeof await entry.open(),'function');
  group.bind((key,run)=>{channels[key]=run;});
  assert.equal(channels['github-public-repo']('octocat/example'),'octocat/example');
  assert.equal(channels['feishu-send']('reviewed'),true);assert.equal(mark,1);
  assert.equal(channels['feishu-cli-auth-open'](),'https://fixture.invalid');
  group.close();group.close();assert.deepEqual(order,['insight','feishu','github']);
  assert.throws(()=>channels['insight-state'](),/关闭/);
});

test('read-only task targets are extensible and project canonical kind plus trigger; no generic run capability',()=>{
  const id='66aa0000-0000-0000-0000-000000000000';
  const directory=desktopTaskDirectory({list:()=>[{id,manualOnly:true}],recent:()=>[{status:'succeeded',trigger:'manual',startedAt:'2025-01-01'}]},{
    commandPlans:()=>[],commandPlanRuns:()=>[{id:'run',source:'desktop',schedule:id,started:'2026-01-01',ended:'2026-01-01T00:00:02Z'}]
  });
  assert.deepEqual(directory.kinds(),['script','plugin']);
  assert.equal(directory.list().tasks[0].kind,'script');
  assert.deepEqual(directory.list().runs.map(x=>[x.kind,x.trigger]),[['plugin','manual'],['script','manual']]);
  assert.equal(directory.history('plugin',id)[0].finishedAt,'2026-01-01T00:00:02Z');
  assert.equal(directory.run,undefined);
  assert.throws(()=>directory.history('script','not-an-id'),/编号/);
  assert.throws(()=>directory.history('cloud',id),/类型/);
  const group=taskDirectory([{apiVersion:1,kind:'fixture',tasks:()=>[{kind:'plugin',id}],history:()=>[]}]);
  assert.equal(group.list().tasks[0].kind,'fixture');
});

test('context composition keeps latest complete pairs, removes current secrets and rejects over-budget encoded input',()=>{
  const context=composeChatContext({
    history:[{prompt:'old'.repeat(15000),reply:'old'},{prompt:'latest',reply:'latest reply'}],
    outbound:'current',attachment:{name:'fixture-key.txt',text:'body fixture-key'},
    skill:{id:'test-skill',body:'skill fixture-key'},redact:value=>value.replaceAll('fixture-key','[已隐去凭据]')
  });
  assert.deepEqual(context.map(m=>m.role),['user','assistant','user']);
  assert.match(context.at(-1).content,/skill \[已隐去凭据\]/);
  assert.match(context.at(-1).content,/body \[已隐去凭据\]/);
  assert.doesNotMatch(context.at(-1).content,/fixture-key/);
  assert.throws(()=>composeChatContext({history:[],outbound:'"'.repeat(30000),redact:x=>x}),/过长/);
});
