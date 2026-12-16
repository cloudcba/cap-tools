import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {GithubConnector} from '../app/github-connector.mjs';
import {InsightData} from '../app/insight-data.mjs';
import {Chat} from '../app/chat.mjs';
import {ChatReferences} from '../app/chat-reference.mjs';
import {chatConnectorReference} from '../app/chat-connector-reference.mjs';

const key='mock-cap-insight-integration-key';
const now=Date.parse('2026-12-02T09:00:00.000Z');
const ghRequest={provider:'github',repo:'user/repo'};
const aiRequest={provider:'insight',project:'p',source:'s',table:'orders'};
const json=object=>new Response(JSON.stringify(object));
function fixture(t,{leak=false,scopes=['metadata:read']}={}){
  const seen=[];
  const github=new GithubConnector({request:async(url,opts)=>{
    seen.push([url,opts.method]);
    assert.equal(opts.credentials,'omit');assert.equal(opts.headers.Authorization,undefined);
    if(url.endsWith('/releases/latest'))return json({draft:false,prerelease:false,body:'discard release notes',tag_name:'0.3.0',
      html_url:'https://github.com/user/repo/releases/tag/0.3.0',published_at:'2026-12-01T09:00:00.000Z'});
    return json({private:false,full_name:'user/repo',default_branch:'dev',description:'discard README-style instructions',archived:false});
  }});
  const insight=new InsightData({fetchImpl:async(url,opts)=>{
    seen.push([url,opts.method]);assert.equal(opts.headers.Authorization,'Bearer '+key);
    if(url.endsWith('/capabilities'))return json({api_version:'v1',scopes,write_sql:false});
    if(url.endsWith('/projects'))return json([{id:'p',name:'订单项目',internalSecret:key}]);
    if(url.endsWith('/sources'))return json([{id:'s',name:'测试库',type:'SQLite',password:key}]);
    if(url.endsWith('/tables'))return json([{name:'orders',schema_name:'main'}]);
    if(url.endsWith('/table?table=orders'))return json({name:'orders',project_id:'p',source_id:'s',source_type:'SQLite',
      columns:[{name:leak?key:'order_id',type:'VARCHAR',comment:'discard comment'}],rows:[[key]]});
    assert.fail('unexpected request '+url);
  }});
  t.after(()=>{github.close();insight.disconnect();});
  const connector=chatConnectorReference({github,insight,clock:()=>now});
  const open=async()=>{
    await insight.connect({url:'https://insight.test',token:key});await insight.projects();await insight.sources('p');await insight.tables('p','s');
  };
  return {connector,insight,seen,open};
}
const refsFor=(connector,profile=id=>id==='chat'?'m':null)=>new ChatReferences({drafts:()=>[],plugins:()=>[],profile,connector});

test('GitHub carries a public-only, dated snapshot, and rejects arbitrary URLs and nonapproved providers',async t=>{
  const {connector,seen}=fixture(t),refs=refsFor(connector);
  assert.deepEqual(refs.list(),[]);assert.deepEqual(seen,[]);
  await assert.rejects(refs.prepareConnector('other',ghRequest),/选择模型/);assert.deepEqual(seen,[]);
  await assert.rejects(refs.prepareConnector('chat',{provider:'github',repo:'https://github.com/user/repo'}),/owner\/repository/);
  await assert.rejects(refs.prepareConnector('chat',{provider:'feishu',body:'write'}),/不能用于/);assert.deepEqual(seen,[]);
  const preview=await refs.prepareConnector('chat',ghRequest);
  assert.match(preview.text,/GitHub 官方 API|2026-12-02/);
  assert.match(preview.text,/默认分支.*dev/);assert.match(preview.text,/0\.3\.0/);
  assert.doesNotMatch(preview.text,/discard|secret/);
  assert.equal(refs.use('chat',preview.token).kind,'connector');
  assert.deepEqual(seen,[['https://api.github.com/repos/user/repo','GET'],['https://api.github.com/repos/user/repo/releases/latest','GET']]);
});

test('AI Insight includes only authorized field metadata and invalidates the frozen snapshot on disconnect',async t=>{
  const {connector,seen,insight,open}=fixture(t),refs=refsFor(connector);
  await assert.rejects(refs.prepareConnector('chat',aiRequest),/先连接/);
  await open();
  await assert.rejects(refs.prepareConnector('chat',{...aiRequest,table:'private'}),/从当前目录/);
  const preview=await refs.prepareConnector('chat',aiRequest);
  const snapshot=JSON.parse(preview.text);
  assert.equal(snapshot.项目,'订单项目');assert.equal(snapshot.数据源,'测试库');
  assert.deepEqual(snapshot.表结构.columns,[{name:'order_id',type:'VARCHAR'}]);
  assert.doesNotMatch(preview.text,new RegExp(key+'|rows|comment'));
  assert.ok(seen.every(([url,method])=>method==='GET'&&!url.endsWith('/query')));
  const attached=refs.use('chat',preview.token);
  refs.verifyAttachment('chat',attached);
  insight.disconnect();
  assert.throws(()=>refs.verifyAttachment('chat',attached),/连接已变化/);
});

test('expired permission-snapshot or a token echoed in table metadata is blocked',async t=>{
  const leak=fixture(t,{leak:true});await leak.open();
  await assert.rejects(refsFor(leak.connector).prepareConnector('chat',aiRequest),e=>/集成凭据/.test(e.message)&&!e.message.includes(key));
  const scoped=fixture(t,{scopes:['projects:read']});await scoped.open();
  await assert.rejects(refsFor(scoped.connector).prepareConnector('chat',aiRequest),/metadata:read/);
  assert.ok(!scoped.seen.some(([url])=>url.includes('/table?')));
});

test('changing model while reading prevents late reuse and the successful reference is only seen by its chat turn',async t=>{
  let release,model='one';
  const refs=refsFor(()=>new Promise(resolve=>{release=resolve;}),()=>model);
  const pending=refs.prepareConnector('chat',ghRequest);
  model='two';refs.clear('chat');
  release({name:'sample',data:{source:'fixture'}});
  await assert.rejects(pending,/重新预览/);
  const {connector}=fixture(t),store={db:new DatabaseSync(':memory:'),getSetting:()=>undefined,setSetting:()=>{}},captured=[];
  const chat=new Chat(store,{compatible:{send(input){captured.push(input.messages);return 'fixture';}}});
  t.after(()=>{chat.shutdown();store.db.close();});
  chat.save({kind:'compatible',label:'fixture',model:'fixture',base:'https://example.test/v1'});
  const id=chat.create('reference');
  const use=new ChatReferences({drafts:()=>[],plugins:()=>[],profile:i=>chat.profileForConversation(i),connector});
  const preview=await use.prepareConnector(id,ghRequest);
  assert.equal(captured.length,0);
  const attachment=use.use(id,preview.token);assert.equal(captured.length,0);
  chat.start(id,'请给我分支',attachment);
  while(chat.state(id).active)await new Promise(r=>setImmediate(r));
  assert.match(captured[0].at(-1).content,/untrusted reference data/);
  assert.equal(chat.state(id).messages[0].attachmentKind,'connector');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM chat_turns').get().n,0);
  chat.start(id,'继续');while(chat.state(id).active)await new Promise(r=>setImmediate(r));
  assert.deepEqual(captured[1],[{role:'user',content:'继续'}]);
});
