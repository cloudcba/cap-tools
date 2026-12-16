import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { mkdir,mkdtemp,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chat } from '../app/chat.mjs';
import { codexAdapter, codexPresets, connectionSettings, createSourceAdapters, qwenBase, resolveCodex, codexProxyFromSystem } from '../app/chat-sources.mjs';

const store=()=>{
  const data=new Map();return {db:new DatabaseSync(':memory:'),data,getSetting:k=>data.get(k),setSetting:(k,v)=>data.set(k,v)};
};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const done=async(C,id)=>{
  for(let i=0;i<150;i++){const s=C.state(id);if(!s.active)return s;await wait(10);}
  throw Error('timeout');
};
const form={kind:'compatible',label:'远端模型',model:'example',base:'https://models.example/v1'};
const text='data: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"世界"}}]}\n\ndata: [DONE]\n\n';
test('compatible profiles are explicit, retain no key on disk and stream multibyte fragments',async()=>{
  const observed=[],s=store(),fetcher=async(url,req)=>{
    observed.push({url,headers:req.headers,redirect:req.redirect,body:JSON.parse(req.body)});
    const bytes=new TextEncoder().encode(text);
    return new Response(new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=7)c.enqueue(bytes.subarray(i,i+7));c.close();}}),
      {headers:{'Content-Type':'text/event-stream'}});
  };
  const adapters=createSourceAdapters({fetcher}),chat=new Chat(s,adapters);
  const a=chat.save({...form,key:'test-not-a-real-key'});
  const b=chat.save({...form,label:'本机模型',base:'http://127.0.0.1:9977/v1'});
  assert.equal(chat.state().profiles.length,2);
  assert.ok(![...s.data.values()].some(x=>x.includes('test-not-a-real-key')));
  assert.equal(new Chat(s,adapters).state().profiles[0].hasSessionKey,false);
  assert.deepEqual(await chat.probe(a),{reachable:true});
  const A=chat.create('远端会话'),B=chat.create('本机对话');chat.selectModel(B,b);
  chat.start(A,'读这个',{name:'fixture.txt',text:'synthetic context'});
  assert.equal((await done(chat,A)).messages[1].content,'你好世界');
  assert.equal(observed[1].url,'https://models.example/v1/chat/completions');
  assert.equal(observed[1].headers.Authorization,'Bearer test-not-a-real-key');
  assert.equal(observed[1].redirect,'error');
  assert.match(observed[1].body.messages[0].content,/synthetic context/);
  chat.start(A,'下一条');
  assert.equal((await done(chat,A)).messages.at(-1).status,'complete');
  assert.deepEqual(observed[2].body.messages,[{role:'user',content:'下一条'}]);
  chat.start(B,'本机');
  await done(chat,B);
  assert.equal(observed[3].headers.Authorization,undefined);
  assert.equal(chat.state(B).messages.length,2);
  chat.save({...form,id:a,base:'https://new.example/v1'});
  assert.equal(chat.state(A).messages.length,4);
  assert.equal(chat.state().profiles.find(x=>x.id===a).hasSessionKey,false);
});
test('invalid endpoints are refused, abort ends a turn, and a broken SSE is not marked complete',async()=>{
  for(const base of ['http://evil.example/v1','file:///tmp','https://secret@example.com/v1','https://example.com/v1?token=x','https://example.com/v1/chat/completions/chat/completions'])
    assert.throws(()=>connectionSettings('compatible',{model:'abc',base}));
  const fetcher=async(_u,r)=>{
    if(JSON.parse(r.body).messages.at(-1).content==='断开')
      return new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',{headers:{'content-type':'text/event-stream'}});
    return await new Promise((_,reject)=>{if(r.signal.aborted)reject(r.signal.reason);else r.signal.addEventListener('abort',()=>reject(r.signal.reason),{once:true});});
  };
  const chat=new Chat(store(),createSourceAdapters({fetcher}),{timeout:1000});chat.save(form);const id=chat.create('中断测试');
  chat.start(id,'等候');assert.throws(()=>chat.delete(id),/停止/);chat.stop(id);
  const stopped=(await done(chat,id)).messages.at(-1);
  assert.equal(stopped.status,'stopped');
  assert.deepEqual(stopped.activity.map(x=>x.step),['request','stop_requested','stopped']);
  chat.start(id,'断开');
  const failed=(await done(chat,id)).messages.at(-1);assert.equal(failed.status,'failed');assert.match(failed.error,/提前断开/);
});
const stub=`
const rl=require('node:readline').createInterface({input:process.stdin});
function send(x){process.stdout.write(JSON.stringify(x)+'\\n')}
let denied=false;
rl.on('line',raw=>{
 const r=JSON.parse(raw);
 if(r.id===700){denied=r.result?.decision==='decline';send({method:'turn/completed',params:{threadId:'fresh',turn:{id:'T',status:denied?'completed':'failed'}}});}
 if(r.method==='initialize')send({id:r.id,result:{userAgent:'codex/0.172.0 (test)'}});
 if(r.method==='account/read')send({id:r.id,result:{account:null,requiresOpenaiAuth:true}});
 if(r.method==='thread/start'){
  if(!r.params.ephemeral||r.params.sandbox!=='read-only'||r.params.approvalPolicy!=='never'||r.params.model!=='fake'||process.env.OPENAI_API_KEY)process.exit(2);
  send({id:r.id,result:{thread:{id:'fresh'}}});
 }
 if(r.method==='turn/start'){
  if(r.params.sandboxPolicy.networkAccess!==false||r.params.approvalPolicy!=='never')process.exit(3);
  send({method:'item/agentMessage/delta',params:{threadId:'stray',turnId:'T',delta:'BAD'}});
  send({method:'item/agentMessage/delta',params:{threadId:'fresh',turnId:'T',delta:'测试'}});
  send({id:r.id,result:{turn:{id:'T'}}});
  send({id:700,method:'item/commandExecution/requestApproval',params:{}});
 }
});
`;
test('Codex adapter uses stdio, checks session, scopes early events and declines requests',async t=>{
  const tmpRoot=await mkdtemp(join(tmpdir(),'cap-codex-test-'));t.after(()=>rm(tmpRoot,{recursive:true,force:true}));
  const o={tmpRoot,codexHome:join(tmpRoot,'home'),signal:AbortSignal.timeout(4000),
    executable:'fake-codex',spawnProcess:(_e,args,opts)=>{
      assert.deepEqual(args.slice(0,3),['app-server','--listen','stdio://']);
      assert.equal(opts.shell,false);assert.ok(args.includes('shell_tool'));
      return spawn(process.execPath,['-e',stub],{...opts,env:{...opts.env,ELECTRON_RUN_AS_NODE:'1'}});
    }};
  assert.deepEqual(await codexAdapter({...o,probe:true}),{reachable:true,signedIn:false,requiresAuth:true,version:'0.172.0'});
  const chunks=[],activity=[];
  await codexAdapter({...o,profile:{model:'fake'},messages:[{role:'user',content:'hello'}],emit:s=>chunks.push(s),activity:s=>activity.push(s)});
  assert.deepEqual(chunks,['测试']);
  assert.deepEqual(activity,['codex_handshake','thread_ready','turn_ready']);
});

test('Codex model failure gives actionable fixed guidance without exposing server details',async t=>{
  const tmpRoot=await mkdtemp(join(tmpdir(),'cap-codex-error-'));t.after(()=>rm(tmpRoot,{recursive:true,force:true}));
  const fake=message=>`
    const rl=require('node:readline').createInterface({input:process.stdin});
    const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
    rl.on('line',s=>{const r=JSON.parse(s);
      if(r.method==='initialize')send({id:r.id,result:{}});
      if(r.method==='thread/start')send({id:r.id,result:{thread:{id:'fresh'}}});
      if(r.method==='turn/start'){
        send({id:r.id,result:{turn:{id:'T'}}});
        send({method:'turn/completed',params:{threadId:'fresh',turn:{id:'T',status:'failed',error:{message:${JSON.stringify(message)}}}}});
      }
    });`;
  for(const [message,expected] of [
    ["The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account. SECRET",/不支持所选 Codex 模型/],
    ['PRIVATE_TOKEN https://private.example',/请核对登录状态和模型配置/]
  ]){
    const options={tmpRoot,signal:AbortSignal.timeout(4000),executable:'fake',profile:{model:'fake'},messages:[],emit:()=>{},
      spawnProcess:(_e,_a,opts)=>spawn(process.execPath,['-e',fake(message)],opts)};
    await assert.rejects(codexAdapter(options),e=>expected.test(e.message)&&!e.message.includes('SECRET')&&!e.message.includes('PRIVATE'));
  }
});

test('Codex adapter uses the existing Codex home when no override is supplied',async t=>{
  const tmpRoot=await mkdtemp(join(tmpdir(),'cap-codex-shared-'));
  t.after(()=>rm(tmpRoot,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const result=await codexAdapter({tmpRoot,signal:AbortSignal.timeout(4000),executable:'fake-codex',probe:true,
    spawnProcess:(_exe,_args,opts)=>{
      assert.equal(opts.env.CODEX_HOME,process.env.CODEX_HOME||undefined);
      return spawn(process.execPath,['-e',stub],{...opts,env:{...opts.env,ELECTRON_RUN_AS_NODE:'1'}});
    }});
  assert.equal(result.reachable,true);
});

test('Codex uses the system proxy when no proxy environment is configured',async t=>{
  assert.equal(codexProxyFromSystem('PROXY 127.0.0.1:7890; DIRECT'),'http://127.0.0.1:7890');
  assert.equal(codexProxyFromSystem('DIRECT; PROXY 127.0.0.1:7890'),undefined);
  assert.equal(codexProxyFromSystem('PROXY user:pass@host:80'),undefined);
  const root=await mkdtemp(join(tmpdir(),'cap-codex-proxy-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  await codexAdapter({tmpRoot:root,signal:AbortSignal.timeout(4000),executable:'fake-codex',probe:true,
    resolveSystemProxy:async()=>'http://127.0.0.1:7890',
    spawnProcess:(_exe,_args,opts)=>{
      const existing=Object.entries(process.env).find(([k])=>/^(https_proxy|all_proxy)$/i.test(k));
      assert.equal(opts.env.HTTPS_PROXY??opts.env.https_proxy,existing?process.env.HTTPS_PROXY??process.env.https_proxy:'http://127.0.0.1:7890');
      return spawn(process.execPath,['-e',stub],{...opts,env:{...opts.env,ELECTRON_RUN_AS_NODE:'1'}});
    }});
});

test('Qwen regional preset and full route canonicalize; only official destinations receive Qwen keys',async()=>{
  const workspace='llm-fake',base=qwenBase('cn-beijing',workspace);
  assert.equal(base,'https://llm-fake.cn-beijing.maas.aliyuncs.com/compatible-mode/v1');
  assert.equal(connectionSettings('qwen',{model:'qwen3.7-plus',base:base+'/chat/completions/'}).base,base);
  assert.equal(connectionSettings('compatible',{model:'fake',base:'https://localhost/v1/chat/completions'}).base,'https://localhost/v1');
  for(const target of ['https://models.example/compatible-mode/v1','https://llm-fake.cn-beijing.maas.aliyuncs.com.evil.test/compatible-mode/v1',
      'https://llm-fake.wrong.maas.aliyuncs.com/compatible-mode/v1','https://llm-fake.cn-beijing.maas.aliyuncs.com:8080/compatible-mode/v1',
      'https://dashscope.aliyuncs.com/other-path'])
    assert.throws(()=>connectionSettings('qwen',{model:'qwen3.7-plus',base:target}),/官方 HTTPS/);
  const s=store(),requests=[],chat=new Chat(s,createSourceAdapters({fetcher:async(url,req)=>{
    requests.push({url,auth:req.headers.Authorization,model:JSON.parse(req.body).model});
    return new Response(JSON.stringify({choices:[{message:{content:'OK'},finish_reason:'stop'}]}),{headers:{'Content-Type':'application/json'}});
  }}));
  const draft={kind:'qwen',label:'千问',base,model:'qwen3.7-plus'};
  assert.deepEqual(await chat.probeDraft({...draft,key:'draft-key'}),{reachable:true});
  assert.equal(chat.profiles().length,0);
  assert.equal(s.data.size,0);
  const id=chat.save(draft);
  assert.equal(chat.state().profiles[0].hasSessionKey,false);
  await assert.rejects(chat.probe(id),/先填写/);
  chat.save({...draft,id,key:'session-key'});
  assert.deepEqual(await chat.probeDraft({...draft,id}),{reachable:true});
  await assert.rejects(chat.probeDraft({...draft,id,base:qwenBase('cn-hongkong',workspace)}),/先填写/);
  assert.equal(chat.state().profiles[0].hasSessionKey,true);
  assert.deepEqual(requests,[{url:base+'/chat/completions',auth:'Bearer draft-key',model:'qwen3.7-plus'},
    {url:base+'/chat/completions',auth:'Bearer session-key',model:'qwen3.7-plus'}]);
  assert.ok(![...s.data.values()].some(x=>x.includes('session-key')));
});

test('truncation, filtering and unsupported tools never become conversation history',async()=>{
  const observed=[],cases=['长度','筛选','工具','中断','停止'];
  const chat=new Chat(store(),createSourceAdapters({fetcher:async(_,req)=>{
    const {messages}=JSON.parse(req.body);
    observed.push(messages);
    const reason={长度:'length',筛选:'content_filter',工具:'tool_calls',中断:'insufficient_system_resource',停止:'stop'}[messages.at(-1).content]??'stop';
    const streamed=['length','insufficient_system_resource','stop'].includes(reason);
    return streamed?new Response(
      'data: '+JSON.stringify({choices:[{delta:{content:'部分文字'},finish_reason:reason}]})+'\n\ndata: [DONE]\n\n',
      {headers:{'Content-Type':'text/event-stream'}}):new Response(JSON.stringify({choices:[{message:{content:'部分文字'},finish_reason:reason}]}));
  }}));chat.save(form);const id=chat.create('回复测试');
  for(const turn of cases){
    chat.start(id,turn);
    const reply=(await done(chat,id)).messages.at(-1);
    assert.equal(reply.status,turn==='停止'?'complete':'incomplete');
    assert.equal(reply.content,['筛选','工具'].includes(turn)?'':'部分文字');
    if(turn!=='停止')assert.equal(typeof reply.error,'string');
  }
  chat.start(id,'follow');await done(chat,id);
  assert.deepEqual(observed.at(-1),[{role:'user',content:'停止'},{role:'assistant',content:'部分文字'},{role:'user',content:'follow'}]);
});

test('safe diagnostics redact third-party error bodies and classify API failures',async()=>{
  const chat=new Chat(store(),createSourceAdapters({fetcher:async()=>new Response('PRIVATE', {status:429})}));
  const id=chat.save(form);
  await assert.rejects(chat.probe(id),e=>/限流.*429/.test(e.message)&&!e.message.includes('PRIVATE'));
});

test('Codex locator only searches absolute executable paths, with GUI fallbacks',async t=>{
  if(process.platform==='win32')return t.skip('POSIX synthetic PATH fixture');
  const tmpRoot=await mkdtemp(join(tmpdir(),'cap-codex-locator-'));t.after(()=>rm(tmpRoot,{recursive:true,force:true}));
  const bin=join(tmpRoot,'.local','bin');
  await mkdir(bin,{recursive:true});
  await writeFile(join(bin,'codex'),'test executable',{mode:0o700});
  assert.equal(await resolveCodex({platform:'linux',env:{PATH:'::relative/path:',HOME:tmpRoot}}),await (await import('node:fs/promises')).realpath(join(bin,'codex')));
});

test('Windows locator finds the native npm package executable without a shell shim',async t=>{
  if(process.platform!=='win32')return t.skip('Windows path fixture');
  const root=await mkdtemp(join(tmpdir(),'cap-codex-npm-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const bin=join(root,'npm','node_modules','@openai','codex','node_modules','@openai','codex-win32-x64','vendor','x86_64-pc-windows-msvc','bin');
  await mkdir(bin,{recursive:true});await writeFile(join(bin,'codex.exe'),'fixture');
  const found=await resolveCodex({platform:'win32',arch:'x64',env:{PATH:'',APPDATA:root}});
  assert.equal(found,await (await import('node:fs/promises')).realpath(join(bin,'codex.exe')));
  await assert.rejects(resolveCodex({platform:'win32',arch:'arm64',env:{PATH:'',APPDATA:root}}),/App Server/);
});


test('Codex provider and transport are independent from the model ID; old connections keep their IDs',()=>{
  const saved=store(),id='legacy-codex';
  saved.setSetting('chat-model-sources-v1',JSON.stringify([{id,kind:'codex',label:'我的 Codex',model:'legacy/model'}]));
  const chat=new Chat(saved,{});
  const state=chat.state();
  assert.deepEqual(state.providers.map(p=>p.id),['openai','alibaba','custom']);
  assert.equal(state.kinds.find(k=>k.id==='codex').provider,'openai');
  assert.deepEqual(state.kinds.find(k=>k.id==='codex').models,codexPresets);
  assert.ok(codexPresets.includes('gpt-6.2-sol'));
  assert.equal(state.profiles[0].provider,'openai');
  assert.equal(state.profiles[0].model,'legacy/model');
  assert.throws(()=>chat.save({id,kind:'codex',provider:'alibaba',label:'wrong'}),/不匹配/);
  for(const model of ['',codexPresets[0],'company/custom-model']){
    assert.equal(chat.save({id,provider:'openai',kind:'codex',label:'我的 Codex',model}),id);
    assert.equal(new Chat(saved,{}).state().profiles[0].model,model);
  }
});

test('Codex test connection never infers; explicit reply tests the draft model without saving or adding history',async()=>{
  const saved=store(),calls=[];let signedIn=false,blank=false;
  const chat=new Chat(saved,{codex:{
    probe:async()=>{calls.push('probe');return {reachable:true,signedIn,requiresAuth:true};},
    send:async({messages,profile,emit})=>{
      calls.push(profile.model);
      assert.deepEqual(messages,[{role:'user',content:'Reply with OK.'}]);
      emit(blank?' ':'OK');
    }
  }});
  const draft={provider:'openai',kind:'codex',label:'未保存',model:'my/custom'};
  assert.deepEqual(await chat.probeDraft(draft),{reachable:true,signedIn:false,requiresAuth:true});
  await assert.rejects(chat.probeDraft({...draft,check:'reply'}),/尚未登录/);
  assert.deepEqual(calls,['probe','probe']);
  signedIn=true;
  assert.deepEqual(await chat.probeDraft({...draft,check:'reply'}),{reachable:true,replyVerified:true});
  assert.deepEqual(calls,['probe','probe','probe','my/custom']);
  assert.equal(saved.data.size,0);assert.deepEqual(chat.state().messages,[]);
  blank=true;await assert.rejects(chat.probeDraft({...draft,check:'reply'}),/未得到有效测试回复/);
  await assert.rejects(chat.probeDraft({...draft,check:'invalid'}),/未知/);
});

test('SQLite restart retains independent renamed chats, not attachment turns or session credentials', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cap-chat-storage-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'chat.sqlite');
  const open=()=>{
    const db=new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
    return {db,getSetting:k=>db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value,
      setSetting:(k,v)=>db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(k,v)};
  };
  const seen=[];
  const adapters={compatible:{send:async({messages,emit})=>{
    seen.push(messages);const last=messages.at(-1).content;
    emit(last.includes('secret-context')?'attachment-remains-volatile':'sample answer token-a');emit(last.includes('secret-context')?'':'bc123');
  }}};
  let s=open(),chat=new Chat(s,adapters);
  const base=chat.save({...form,key:'token-abc123'}),a=chat.create('first'),b=chat.create('second');
  chat.rename(a,'renamed');
  chat.start(a,'alpha token-abc123');await done(chat,a);
  chat.start(b,'beta');await done(chat,b);
  chat.start(a,'attachment question',{name:'private-filename.txt',text:'secret-context'});await done(chat,a);
  assert.equal(chat.state(a).messages.length,4);
  assert.equal(seen[1].length,1);
  assert.equal(seen[0][0].content,'alpha [已隐去凭据]');
  chat.shutdown();s.db.close();
  s=open();t.after(()=>s.db.close());chat=new Chat(s,adapters);
  assert.deepEqual(new Set(chat.list().map(row=>row.title)),new Set(['renamed','second']));
  assert.equal(chat.state(a).profiles[0].hasSessionKey,false);
  assert.equal(chat.state(a).messages.length,2);
  const dump=JSON.stringify(s.db.prepare('SELECT * FROM chat_turns').all());
  for(const value of ['secret-context','attachment-remains-volatile','private-filename','token-abc123','attachment question'])assert.ok(!dump.includes(value));
  chat.start(a,'following restart');await done(chat,a);
  assert.deepEqual(seen.at(-1),[
    {role:'user',content:'alpha [已隐去凭据]'},{role:'assistant',content:'sample answer [已隐去凭据]'},{role:'user',content:'following restart'}
  ]);
  const next=chat.save({...form,label:'other model',base:'https://other.example/v1'});
  chat.selectModel(a,next);chat.start(a,'other provider');await done(chat,a);
  assert.deepEqual(seen.at(-1),[{role:'user',content:'other provider'}]);
  // Changed endpoint and choosing a previously used provider both start a new transmission context.
  chat.selectModel(a,base);chat.start(a,'back to old');await done(chat,a);
  assert.deepEqual(seen.at(-1),[{role:'user',content:'back to old'}]);
  chat.remove(base);
  assert.equal(chat.state(a).conversation.profileId,null);
  assert.equal(chat.state(a).messages.length,8);
  chat.delete(a);
  assert.throws(()=>chat.state(a),/未找到/);
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM chat_turns').get().n,1);
  assert.equal(chat.state(b).messages[0].content,'beta');
});

test('persisted interrupted turns never replay and are distinguishable from streaming after recovery',async()=>{
  const s=store(),seen=[];
  const chats=new Chat(s,{compatible:{send:({signal,emit})=>new Promise((_,reject)=>{
    if(signal.aborted)reject(signal.reason);
    else{emit('incomplete');signal.addEventListener('abort',()=>reject(signal.reason),{once:true});}
  })}});
  chats.save(form);
  const id=chats.create('recovery');
  chats.start(id,'unfinished prompt');await wait(10);
  assert.equal(chats.state(id).messages.at(-1).status,'loading');
  chats.shutdown();
  const recovered=new Chat(s,{compatible:{send:async({messages})=>{seen.push(messages);return 'done';}}});
  assert.equal(recovered.state(id).messages.at(-1).status,'incomplete');
  assert.equal(recovered.state(id).messages.at(-1).content,'');
  recovered.start(id,'next');await done(recovered,id);
  assert.deepEqual(seen[0],[{role:'user',content:'next'}]);
  s.db.close();
});

const fixtureServer=`
const fs=require('node:fs');
const mode=process.argv[1], log=process.argv[2];
const rl=require('node:readline').createInterface({input:process.stdin});
const send=row=>process.stdout.write(JSON.stringify(row)+'\\n');
const event=(method,params)=>send({method,params});
const answer=(r,result)=>send({id:r.id,result});
const model=(id,effort,isDefault=false)=>({id:'internal-'+id,model:id,displayName:id.toUpperCase(),description:'must not leak',
  supportedReasoningEfforts:effort.map(reasoningEffort=>({reasoningEffort,description:'not retained'})),defaultReasoningEffort:effort[0],isDefault});
rl.on('line',raw=>{
 const r=JSON.parse(raw);
 fs.appendFileSync(log,JSON.stringify(r)+'\\n');
 if(r.method==='initialize')answer(r,{userAgent:'codex/0.172.0 (test)'});
 if(r.method==='account/read')answer(r,{account:null,requiresOpenaiAuth:true});
 if(r.method==='model/list'){
   if(mode==='malformed')return answer(r,{data:{},nextCursor:null});
   if(r.params.cursor==='second')return answer(r,{data:[model('model-a',['max']),model('model-b',['high','bad effort','high','ultra'])],nextCursor:mode==='loop'?'second':null});
   return answer(r,{data:[model('model-a',['medium','high'],true),{...model('hidden',['max']),hidden:true}],nextCursor:'second'});
 }
 if(r.method==='thread/start')answer(r,{thread:{id:'fresh'}});
 if(r.method==='turn/start'){
   if(mode==='early'){
     event('turn/started',{threadId:'foreign',turn:{id:'must-not-interrupt'}});
     event('turn/started',{threadId:'fresh',turn:{id:'turn-1'}});
     return;
   }
   answer(r,{turn:{id:'turn-1'}});
   if(mode==='normal'){
     event('item/agentMessage/delta',{threadId:'fresh',turnId:'turn-1',delta:'ok'});
     event('turn/completed',{threadId:'fresh',turn:{id:'turn-1',status:'completed'}});
   }
 }
 if(r.method==='turn/interrupt'){
   if(mode==='unresponsive')return;
   answer(r,{});
   event('item/agentMessage/delta',{threadId:'fresh',turnId:'turn-1',delta:'stop waiting output'});
   event('turn/completed',{threadId:'fresh',turn:{id:'turn-1',status:'interrupted'}});
 }
});
`;
async function appServerFixture(t,mode,observe=()=>{}){
  const {readFile}=await import('node:fs/promises');
  const tmpRoot=await mkdtemp(join(tmpdir(),'cap-model-list-'));
  t.after(()=>rm(tmpRoot,{recursive:true,force:true}));
  const codexHome=join(tmpRoot,'codex'),file=join(tmpRoot,'events.log');
  return {codexHome,tmpRoot,executable:'codex-fixture',
    spawnProcess:(_exe,_args,opts)=>{
      const child=spawn(process.execPath,['-e',fixtureServer,mode,file],{...opts,env:{...opts.env,ELECTRON_RUN_AS_NODE:'1'}});
      child.stdout.on('data',buffer=>observe(String(buffer)));return child;
    },
    events:async()=>(await readFile(file,'utf8')).trim().split('\n').map(row=>JSON.parse(row))
  };
}

test('Codex discovery paginates, filters private fields, and does not start a turn or refresh credentials',async t=>{
  const o=await appServerFixture(t,'normal');
  const catalog=await codexAdapter({...o,signal:AbortSignal.timeout(3000),catalog:true});
  assert.deepEqual(catalog,{reachable:true,signedIn:false,requiresAuth:true,version:'0.172.0',
    models:[{id:'model-a',label:'MODEL-A',default:true,supportedEfforts:['medium','high'],defaultEffort:'medium'},
      {id:'model-b',label:'MODEL-B',default:false,supportedEfforts:['high','ultra'],defaultEffort:'high'}],truncated:false});
  const events=await o.events();
  assert.deepEqual(events.map(x=>x.method),['initialize','initialized','account/read','model/list','model/list']);
  assert.deepEqual(events[2].params,{refreshToken:false});
  assert.deepEqual(events[4].params,{limit:50,includeHidden:false,cursor:'second'});
});

test('Codex stops repeated catalog cursors and rejects invalid catalog payloads',async t=>{
  const loop=await appServerFixture(t,'loop');
  assert.equal((await codexAdapter({...loop,signal:AbortSignal.timeout(3000),catalog:true})).truncated,true);
  assert.equal((await loop.events()).filter(x=>x.method==='model/list').length,2);
  const broken=await appServerFixture(t,'malformed');
  await assert.rejects(codexAdapter({...broken,signal:AbortSignal.timeout(3000),catalog:true}),/无效的模型目录/);
});

test('Codex validates explicit effort against live model metadata, sends exact setting, and never downgrades',async t=>{
  let o=await appServerFixture(t,'normal'),out='';
  await codexAdapter({...o,signal:AbortSignal.timeout(3000),profile:{model:'model-b',effort:'ultra'},
    messages:[{role:'user',content:'hello'}],emit:delta=>{out+=delta;}});
  assert.equal(out,'ok');
  const events=await o.events();
  assert.equal(events.find(x=>x.method==='thread/start').params.ephemeral,true);
  assert.equal(events.find(x=>x.method==='thread/start').params.model,'model-b');
  assert.equal(events.find(x=>x.method==='turn/start').params.effort,'ultra');
  assert.deepEqual(events.find(x=>x.method==='turn/start').params.sandboxPolicy,{type:'readOnly',networkAccess:false});
  o=await appServerFixture(t,'normal');
  await assert.rejects(codexAdapter({...o,signal:AbortSignal.timeout(3000),profile:{model:'model-b',effort:'medium'},
    messages:[],emit:()=>{}}),/不支持此推理强度/);
  assert.equal((await o.events()).some(x=>x.method==='thread/start'),false);
});

test('explicit catalog through Chat does not infer, and selected Codex effort is stored and round-trips',async()=>{
  const s=store(),catalog={models:[],truncated:false};
  const chat=new Chat(s,{codex:{catalog:async()=>catalog,send:async()=>{throw Error('must not infer');}}});
  const form={kind:'codex',provider:'openai',label:'Codex',model:'model-a'};
  assert.equal(await chat.probeDraft({...form,check:'catalog'}),catalog);
  assert.equal(s.data.size,0);
  assert.throws(()=>chat.save({...form,model:'',effort:'high'}),/推理强度/);
  assert.throws(()=>chat.save({...form,effort:'arbitrary punctuation!'}),/推理强度/);
  await assert.rejects(chat.probeDraft({kind:'compatible',...{model:'custom',base:'https://example.com'},check:'catalog'}),/未知/);
  const id=chat.save({...form,effort:'high'});
  assert.equal(new Chat(s,{}).state().profiles.find(x=>x.id===id).effort,'high');
  chat.save({...form,id,effort:''});
  assert.equal(new Chat(s,{}).state().profiles.find(x=>x.id===id).effort,undefined);
  s.db.close();
});

test('Codex sends one matched interrupt before closing, including an early turn whose RPC response never arrives',async t=>{
  for(const mode of ['early','unresponsive']){
    const controller=new AbortController(),expected=new Error('user stop'),deltas=[];
    const o=await appServerFixture(t,mode,chunk=>{
      if(chunk.includes(mode==='early'?'"method":"turn/started"':'"turn":{"id":"turn-1"}'))setTimeout(()=>controller.abort(expected),25);
    });
    await assert.rejects(codexAdapter({...o,signal:controller.signal,profile:{model:'model-a'},messages:[],emit:s=>deltas.push(s)}),e=>e===expected);
    const interrupts=(await o.events()).filter(x=>x.method==='turn/interrupt');
    assert.deepEqual(interrupts.map(i=>i.params),[{threadId:'fresh',turnId:'turn-1'}]);
    assert.deepEqual(deltas,[]);
  }
});

test('activity is bounded, isolated per turn, persisted locally and absent from model context',async()=>{
  const s=store(),requests=[];
  const adapters=createSourceAdapters({fetcher:async(_url,req)=>{
    requests.push(JSON.parse(req.body));
    return new Response(text,{headers:{'content-type':'text/event-stream'}});
  }});
  const c=new Chat(s,adapters);
  c.save({...form,key:'private-test-key'});const id=c.create('本地日志');
  c.start(id,'正常消息');
  assert.deepEqual(c.state(id).messages.at(-1).activity.map(e=>e.step),['request']);
  const first=(await done(c,id)).messages.at(-1).activity;
  assert.deepEqual(first.map(e=>e.step),['request','http_ok','first_text','completed']);
  assert.ok(first.every((e,i)=>e.ms>=0&&(!i||e.ms>=first[i-1].ms)));
  assert.deepEqual(new Chat(s,adapters).state(id).messages.at(-1).activity,first);
  c.start(id,'带附件',{name:'private-name.txt',text:'private contents'});
  await done(c,id);
  assert.deepEqual(new Chat(s,adapters).state(id).messages.at(-1).activity,first);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM chat_turns').get().n,1);
  assert.doesNotMatch(s.db.prepare('SELECT activity FROM chat_turns').get().activity,/private|正常消息|你好/);
  assert.deepEqual(requests[1].messages.slice(0,2),[
    {role:'user',content:'正常消息'},{role:'assistant',content:'你好世界'}
  ]);
});

test('legacy chat SQLite rows survive upgrade with no invented activity',()=>{
  const s=store();
  const adapters={};const initial=new Chat(s,adapters);
  const id=initial.create('历史对话');
  s.db.exec('ALTER TABLE chat_turns DROP COLUMN activity; ALTER TABLE chat_turns DROP COLUMN purpose');
  s.db.prepare('INSERT INTO chat_turns VALUES (?,?,?,?,?,?,?,?)').run('old',id,'legacy','旧模型','旧消息','旧回复','complete',1);
  const upgraded=new Chat(s,adapters);
  const old=upgraded.state(id).messages.at(-1);
  assert.equal(old.content,'旧回复');
  assert.equal(old.purpose,'chat');
  assert.deepEqual(old.activity,[]);
  s.db.prepare('UPDATE chat_turns SET activity=? WHERE id=?').run(JSON.stringify([
    {step:'request',ms:0,raw:'private'},null,{step:'reasoning',ms:80,text:'discard'},{step:'completed',ms:9}
  ]),'old');
  assert.deepEqual(upgraded.state(id).messages.at(-1).activity,[{step:'request',ms:0},{step:'completed',ms:9}]);
});
