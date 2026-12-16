import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gzipSync} from 'node:zlib';
import {FeishuConnection,feishuPayload,validateWebhook} from '../app/feishu.mjs';
import {larkCliAuthUrl,larkCliEnvironment} from '../app/feishu-cli.mjs';
import {fromTar,fromZip,installLarkCli,larkInstallTarget,managedCliPath} from '../app/feishu-install.mjs';
const robot={label:'测试群',url:'https://open.feishu.cn/open-apis/bot/v2/hook/fake-token-only',secret:'synthetic-secret'};
const settings=()=>{
  const map=new Map();return {map,getSetting:k=>map.get(k),setSetting:(k,v)=>map.set(k,v)};
};
const accept=async()=>true;
const cliApp={brand:'feishu',appId:'cli_0123456789abcd',identities:{bot:{available:true}},note:'private-provider-output'};
const source=state=>JSON.stringify(state);
const zipSample=Buffer.from('UEsDBBQAAAAIAPUYfV1+q7K+DgAAAAwAAAAMAAAAbGFyay1jbGkuZXhlS8rMSyyq1M3NT85WBABQSwECFAMUAAAACAD1GH1dfquyvg4AAAAMAAAADAAAAAAAAAAAAAAAgAEAAAAAbGFyay1jbGkuZXhlUEsFBgAAAAABAAEAOgAAADgAAAAAAA==','base64');

test('official v2 webhook validation and HMAC sign; rejects alternative endpoints and stored-secret labels',()=>{
  assert.equal(validateWebhook({...robot,url:robot.url.replace('open.feishu.cn','open.larksuite.com')}).brand,'lark');
  for(const suffix of ['?next=internal','#fragment','/extra','%2fextra'])assert.throws(()=>validateWebhook({...robot,url:robot.url+suffix}),/官方 v2/);
  for(const origin of ['https://open.feishu.cn.evil.example','https://open.feishu.cn:443','https://someone@open.feishu.cn','http://open.feishu.cn'])
    assert.throws(()=>validateWebhook({...robot,url:origin+'/open-apis/bot/v2/hook/fake-token-only'}),/官方 v2/);
  assert.throws(()=>validateWebhook({...robot,label:'fake-token-only'}),/勿填写/);
  const stamp=1599360473000;
  assert.deepEqual(feishuPayload('测试','synthetic-secret',stamp),{msg_type:'text',content:{text:'测试'},timestamp:'1599360473',sign:'m6X/Z1bwYBgT0kiuHBKdLDk5uA3RfxuX58yFus9q5Mc='});
});

test('secrets only persist through OS encryption and never return in state',()=>{
  const s=settings();
  const noKey=new FeishuConnection(s,{safeStorage:{isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'basic_text'}});
  assert.throws(()=>noKey.saveWebhook({...robot,remember:true}),/密钥存储/);
  assert.equal(noKey.saveWebhook(robot).webhook.remembered,false);
  assert.equal(new FeishuConnection(s).state().webhook,null);
  const secure={
    isEncryptionAvailable:()=>true,
    encryptString:value=>Buffer.from([...Buffer.from(value)].map(n=>n^0xca)),
    decryptString:value=>Buffer.from([...value].map(n=>n^0xca)).toString()
  };
  const client=new FeishuConnection(s,{safeStorage:secure});
  assert.equal(client.saveWebhook({...robot,remember:true}).webhook.remembered,true);
  assert.doesNotMatch(source(s.map.get('feishu-webhook-v1')),/synthetic-secret|fake-token-only/);
  assert.doesNotMatch(source(new FeishuConnection(s,{safeStorage:secure}).state()),/synthetic-secret|fake-token-only/);
  client.clearWebhook();assert.equal(new FeishuConnection(s,{safeStorage:secure}).state().webhook,null);
});

test('webhook sends only after native confirmation, never retries and recognizes a hostile reply without leaking data',async()=>{
  const calls=[];let reply={code:0};
  const client=new FeishuConnection(settings(),{
    now:()=>1599360473000,request:async(url,options)=>{
      calls.push({url,options});return Response.json(reply);
    }
  });
  client.saveWebhook(robot);
  const input={channel:'webhook',text:'首行\n  按字面发送'};
  assert.deepEqual(await client.send(input,async({recipient,text})=>{
    assert.equal(recipient,'飞书 · 群机器人「测试群」');assert.equal(text,input.text);return false;
  }),{sent:false});
  assert.equal(calls.length,0);
  assert.deepEqual(await client.send(input,accept),{sent:true});
  assert.equal(calls.length,1);assert.equal(calls[0].options.redirect,'error');
  assert.deepEqual(JSON.parse(calls[0].options.body),feishuPayload(input.text,robot.secret,1599360473000));
  reply={code:19109,msg:'private-provider-output'};
  await assert.rejects(client.send(input,accept),e=>/19109/.test(e.message)&&!/private-provider-output/.test(e.message));
  assert.equal(calls.length,2);
  await assert.rejects(client.send({channel:'webhook',text:robot.url},accept),/包含本机机器人凭证/);
  await assert.rejects(client.send({channel:'webhook',text:'<at user_id="all">all</at>'},accept),/不支持/);
  assert.equal(calls.length,2);
});

test('changes while confirmation is open and concurrent invocation do not send',async()=>{
  let confirm;
  const s=new FeishuConnection(settings(),{request:async()=>{throw Error('should not dispatch');}});
  s.saveWebhook(robot);
  const input={channel:'webhook',text:'真实发送前检查'};
  const waiting=s.send(input,()=>new Promise(resolve=>confirm=resolve));
  await assert.rejects(s.send(input,accept),/待确认或发送中/);
  s.clearWebhook();confirm(true);
  await assert.rejects(waiting,/状态已变化/);
});

test('CLI channel uses fixed bot command and exact stdin, suppresses unrelated environment and confirms app identity',async()=>{
  const calls=[];
  const s=new FeishuConnection(settings(),{
    resolve:async path=>({path,identity:'fixture'}),launch:async(path,args,options)=>{
      calls.push({path,args,options});
      return args[0]==='auth'?cliApp:{ok:true,identity:'bot',data:{message_id:'om_fixture',private:'secret'}};
    }
  });
  await s.saveCli('/trusted/lark-cli');
  assert.deepEqual(await s.testCli(),{brand:'feishu',appId:cliApp.appId,botReady:true});
  assert.deepEqual(larkCliEnvironment({PATH:'/bin',HOME:'/u',NODE_OPTIONS:'--require=fixture',OPENCLAW_HOME:'/tmp',LARKSUITE_CLI_CONFIG_DIR:'/foreign',USER_SECRET:'no'}),{PATH:'/bin',HOME:'/u'});
  const input={channel:'cli',chatId:'oc_fixture',text:'@./private.txt\n  --no-such-arg'};
  const result=await s.send(input,async({recipient,text})=>{
    assert.match(recipient,/oc_fixture.*cli_0123456789abcd/);assert.equal(text,input.text);return true;
  });
  assert.deepEqual(result,{sent:true,messageId:'om_fixture'});
  const dispatch=calls.at(-1);
  assert.deepEqual(dispatch.args.slice(0,8),['im','+messages-send','--as','bot','--chat-id','oc_fixture','--text','-']);
  assert.equal(dispatch.options.stdin,input.text);
  assert.equal(dispatch.args.includes(input.text),false);
  assert.equal(calls.length,4);
  await assert.rejects(s.send({...input,chatId:'--as user'},accept),/群聊 ID/);
});

test('authorization isolates CLI profile, only opens verified links after explicit request, and reuses bot-only status',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cap-lark-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const authUrl='https://open.feishu.cn/page/cli?user_code=fixture';
  let complete,cancelled=false,request,launched;
  const open=[];const settingsStore=settings();
  const s=new FeishuConnection(settingsStore,{
    request:()=>assert.fail('startup must not download'),cliDirectory:dir,resolve:async path=>({path,identity:'fixture'}),
    install:async(root,opts)=>{request={root,signal:opts.signal};return managedCliPath(root);},
    setup:async(path,brand,options)=>{
      launched={path,brand,options};
      options.onLink('https://accounts.feishu.cn.evil.test/verification?fixture=1');
      options.onLink(authUrl);
      options.signal.addEventListener('abort',()=>{cancelled=true;complete?.();},{once:true});
      await new Promise(resolve=>{complete=resolve;});
    },
    launch:async(path,args,options)=>{
      assert.equal(path,managedCliPath(dir));assert.deepEqual(args,['auth','status','--json']);assert.equal(options.configDir,join(dir,'profile'));
      return cliApp;
    }
  });
  assert.equal(request,undefined);assert.equal(launched,undefined);
  assert.equal((await s.installCli()).cliManaged,true);
  assert.equal(request.root,dir);
  assert.equal(larkCliAuthUrl(null),null);
  assert.equal(larkCliAuthUrl('https://accounts.feishu.cn.evil.test/verification?fixture=1'),null);
  await s.startCliAuth('feishu');
  assert.equal(launched.options.configDir,join(dir,'profile'));
  assert.deepEqual(s.cliAuthState(),{status:'authorize',canOpen:true,result:null});
  assert.deepEqual(open,[]);
  await s.openCliAuth(async url=>open.push(url));
  assert.deepEqual(open,[authUrl]);
  complete();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(s.cliAuthState(),{status:'ready',canOpen:false,result:{appId:cliApp.appId,brand:'feishu',botReady:true}});
  assert.doesNotMatch(source([...settingsStore.map]),/user_code=fixture/);
  await writeFile(join(dir,'profile','config.json'),'existing');
  await assert.rejects(s.startCliAuth('feishu'),/不会覆盖/);
  await rm(join(dir,'profile','config.json'));
  await s.startCliAuth('lark');s.close();assert.equal(cancelled,true);
  assert.equal(s.cliAuthState().status,'cancelled');
});

test('install permits only supported platform assets, bounded download and pinned checksum before touching install location',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cap-lark-install-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  assert.equal(larkInstallTarget('win32','x64')[0],'windows-amd64.zip');
  assert.equal(larkInstallTarget('darwin','arm64')[0],'darwin-arm64.tar.gz');
  assert.equal(larkInstallTarget('plan9','x64'),null);
  const called=[];
  await assert.rejects(installLarkCli(dir,{platform:'win32',arch:'x64',request:async(url,options)=>{
    called.push(url);assert.equal(options.redirect,'manual');
    return called.length===1?new Response('',{status:302,headers:{location:'https://release-assets.githubusercontent.com/fixture'}}):new Response('not signed');
  }}),/校验未通过/);
  assert.equal(called.length,2);
  await assert.rejects(installLarkCli(dir,{platform:'darwin',arch:'arm64',request:async()=>new Response('',{status:302,headers:{location:'https://127.0.0.1/fixture'}})}),/异常跳转/);
});

test('archive readers only obtain an explicitly named standalone executable, not directories or relative paths',async()=>{
  function tar(name,type='0'){
    const content=Buffer.from('mock executable');
    const header=Buffer.alloc(512);
    header.write(name);header.write(content.length.toString(8).padStart(11,'0'),124);header.write(type,156);
    return gzipSync(Buffer.concat([header,content,Buffer.alloc(512-content.length+1024)]));
  }
  assert.equal(fromTar(tar('./lark-cli'),'lark-cli').toString(),'mock executable');
  assert.throws(()=>fromTar(tar('../../lark-cli'),'lark-cli'),/找不到/);
  assert.throws(()=>fromTar(tar('lark-cli','2'),'lark-cli'),/结构无效/);
  assert.equal((await fromZip(zipSample,'lark-cli.exe')).toString(),'binary-mock!');
  await assert.rejects(fromZip(zipSample,'another.exe'),/找不到/);
});
