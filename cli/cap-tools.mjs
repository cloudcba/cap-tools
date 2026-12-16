#!/usr/bin/env node
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { link,lstat,mkdtemp,open as openFile,readFile,realpath,rename,rm,writeFile } from 'node:fs/promises';
import { channelName, descriptor, open, requestLimit, responseLimit, seal, validKey } from './wire.mjs';
import { dirname,join,resolve } from 'node:path';
import { constants } from 'node:fs';
import { homedir } from 'node:os';

const cliVersion='1.3.0';
const coded=(code,message)=>Object.assign(new Error(message),{code});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const usage='cap-tools [--data-dir 目录] [--json] doctor | capabilities | list | discover <插件> | flows | describe <插件> <命令> | plugin-doc <插件> <命令> | check-link <产出插件/命令> <接收插件/命令> | validate <插件> <命令> [--csv-file 路径] | run <插件> <命令> [--csv-file 路径] [--request-id UUID] [--expect-version 版本] [--wait [秒]] | flow <流程ID> | status <运行ID> | result <运行ID> | artifact <运行ID> --out <文件> | cancel <运行ID> | task-propose | task-status <请求ID> | task-withdraw <请求ID> | --version\n插件开发：draft-list | draft-new | draft-open <插件ID> | draft-check <草稿ID> | draft-submit <草稿ID> <摘要> | draft-publish <草稿ID> <摘要> | draft-publish-status <草稿ID> <摘要>。draft-new 从 stdin 读取 JSON；需单独启用开发权限。\nvalidate / run / flow / task-propose 从 stdin 读取 JSON，不把业务参数放进 shell 历史。\ntask-propose 提议两步流程与可选间隔计划，须在「开放 CLI」审阅。';
async function defaultDir(){
  const home=homedir();
  const base=process.platform==='darwin'?join(home,'Library','Application Support'):
    process.platform==='win32'?process.env.APPDATA||join(home,'AppData','Roaming'):process.env.XDG_CONFIG_HOME||join(home,'.config');
  const candidates=[join(base,'Cap Tools'),join(base,'cap-tools')];
  const present=[];
  for(const dir of candidates){
    try{await lstat(join(dir,descriptor));present.push(dir);}catch(e){if(e.code!=='ENOENT')throw e;}
  }
  if(present.length>1)throw coded('AMBIGUOUS_DATA_DIR','发现多个工作台连接，请使用 --data-dir 明确选择。');
  return present[0]??candidates[0];
}
async function stdin(){
  let n=0,parts=[];
  for await(const chunk of process.stdin){
    n+=chunk.length;if(n>240000)throw coded('INVALID_INPUT','JSON 数据过大');
    parts.push(chunk);
  }
  if(!n)throw coded('INVALID_INPUT','请从 stdin 传入 JSON 对象');
  try{return JSON.parse(Buffer.concat(parts).toString('utf8'));}
  catch{throw coded('INVALID_INPUT','stdin 不是有效的 JSON');}
}
async function session(dir){
  const path=join(dir,descriptor);
  try{
    const st=await lstat(path);
    const privateToUser=st=>process.platform==='win32'||((st.mode&0o077)===0&&st.uid===process.getuid());
    if(!st.isFile()||st.size>2000||!privateToUser(st))throw Error();
    const d=JSON.parse(await readFile(path,'utf8'));
    if(d.version!==2||typeof d.channel!=='string'||!channelName.test(d.channel)||!validKey(d.token))throw Error();
    const channel=join(dir,d.channel),directory=await lstat(channel);
    if(!directory.isDirectory()||!privateToUser(directory))throw Error();
    return {...d,directory:channel};
  }catch(e){
    if(e.code==='ENOENT')throw coded('BRIDGE_NOT_CONNECTED','本地 CLI 未连接。请启动工作台，在「开放 CLI」启用 CLI；必要时指定 --data-dir。');
    throw coded('BRIDGE_CONFIGURATION_INVALID','本地连接配置无法读取或不兼容；请检查数据目录并在桌面重新开启 CLI。');
  }
}
async function invoke(d,request,timeoutMs=5000){
  const id=randomBytes(16).toString('hex'),expires=Date.now()+timeoutMs;
  const file=suffix=>join(d.directory,id+suffix);
  const bytes=seal(d.token,'request:'+id,{expires,request});
  if(bytes.length>requestLimit)throw coded('INVALID_INPUT','请求过大');
  try{
    await writeFile(file('.sending'),bytes,{mode:0o600,flag:'wx'});
    await rename(file('.sending'),file('.request'));
    while(Date.now()<expires){
      const st=await lstat(file('.response')).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
      if(st){
        if(!st.isFile()||st.size>responseLimit)throw coded('INVALID_RESPONSE','本地响应无效');
        let response;
        try{response=open(d.token,'response:'+id,await readFile(file('.response')));}
        catch{throw coded('INVALID_RESPONSE','本地响应无法校验');}
        if(!response.ok)throw coded(response.code??'OPERATION_REJECTED',response.error);
        return response.data;
      }
      await sleep(Math.min(60,Math.max(0,expires-Date.now())));
    }
    throw coded('BRIDGE_TIMEOUT','本地 CLI 响应超时。若为提交请求，请先查询运行 ID，不要换新 ID 重试。');
  }finally{
    for(const suffix of ['.sending','.request','.response'])await rm(file(suffix),{force:true}).catch(()=>{});
  }
}

function runOptions(rest){
  const [plugin,command,...options]=rest;
  if(!plugin||!command||plugin.startsWith('--')||command.startsWith('--'))throw coded('USAGE',usage);
  let id, wait=0, csvFile, expectedVersion;
  while(options.length){
    switch(options.shift()){
      case '--csv-file':
        if(csvFile||!(csvFile=options.shift())||csvFile.startsWith('--'))throw coded('USAGE','--csv-file 需要指定一个 CSV 文件');
        break;
      case '--request-id':
        if(id||!uuid.test(id=options.shift()??''))throw coded('USAGE','--request-id 必须是小写 UUID v4');
        break;
      case '--expect-version':
        if(expectedVersion||!/^(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})$/.test(expectedVersion=options.shift()??''))
          throw coded('USAGE','--expect-version 需要三段数字版本号');
        break;
      case '--wait': {
        if(wait)throw coded('USAGE','请只指定一次 --wait');
        const seconds=options[0]&&!options[0].startsWith('--')?options.shift():'30';
        if(!/^[1-9]\d{0,2}$/.test(seconds)||Number(seconds)>120)throw coded('USAGE','--wait 等待秒数必须是 1 到 120');
        wait=Number(seconds);
        break;
      }
      default:throw coded('USAGE',usage);
    }
  }
  return {plugin,command,id:id??randomUUID(),wait,csvFile,expectedVersion};
}
async function csvContents(path){
  if(!path.toLowerCase().endsWith('.csv'))throw coded('INVALID_INPUT','请选择 CSV 文件');
  const info=await lstat(path);
  if(!info.isFile()||info.size<1||info.size>200000)throw coded('INVALID_INPUT','CSV 必须是非空普通文件，大小不超过 200000 字节');
  const handle=await openFile(path,'r');
  try{
    const before=await handle.stat();
    if(!before.isFile()||before.size!==info.size||before.size>200000||before.ino!==info.ino||before.dev!==info.dev)throw coded('INVALID_INPUT','CSV 文件已发生变化');
    const bytes=Buffer.alloc(before.size+1),{bytesRead}=await handle.read(bytes,0,bytes.length,0),after=await handle.stat();
    if(bytesRead!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs)throw coded('INVALID_INPUT','读取期间 CSV 文件已发生变化');
    return bytes.subarray(0,bytesRead).toString('base64');
  }finally{await handle.close();}
}
// Read only the one run-owned file selected by the host; no arbitrary paths
// cross the bridge. Hash the actual bytes before creating the requested export.
async function exportArtifact(dir,id,destination){
  const d=await session(dir),caps=await invoke(d,{op:'capabilities'});
  if(caps.fileArtifact?.version!==1)throw coded('UPDATE_DESKTOP','请更新 Cap Tools 桌面端，当前版本不支持产物导出');
  const {name,type,version,sha256,runDirectory}=await invoke(d,{op:'artifact',id});
  if(!uuid.test(runDirectory??'')||typeof name!=='string'||!(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/).test(name)||name.endsWith('.')||
    /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name)||!/^[a-f0-9]{64}$/.test(sha256??''))
    throw coded('INVALID_RESPONSE','文件产物回执无效');
  let bytes;
  try{
    const root=await realpath(dir),runs=join(root,'runs'),job=join(runs,runDirectory);
    if(!(await lstat(runs)).isDirectory()||!(await lstat(job)).isDirectory())throw Error();
    const path=join(job,name),pre=await lstat(path);
    if(!pre.isFile()||pre.nlink!==1||pre.size>8*1024*1024)throw Error();
    const fd=await openFile(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try{
      const st=await fd.stat();
      if(!st.isFile()||st.nlink!==1||st.ino!==pre.ino||st.dev!==pre.dev||st.size!==pre.size)throw Error();
      const buffer=Buffer.alloc(st.size+1);
      let offset=0;
      while(offset<buffer.length){
        const {bytesRead}=await fd.read(buffer,offset,buffer.length-offset,offset);
        if(!bytesRead)break;
        offset+=bytesRead;
      }
      if(offset!==st.size)throw Error();
      bytes=buffer.subarray(0,offset);
    }finally{await fd.close();}
    if(createHash('sha256').update(bytes).digest('hex')!==sha256)throw Error();
  }catch{throw coded('ARTIFACT_CHANGED','文件缺失、不是受管普通文件或摘要不匹配；没有写入目标');}
  const output=resolve(destination);
  const staging=await mkdtemp(join(dirname(output),'.cap-artifact-'));
  try{
    const temp=join(staging,'verified');
    await writeFile(temp,bytes,{mode:0o600,flag:'wx'});
    try{await link(temp,output);}
    catch(e){if(e.code==='EEXIST')throw coded('OUTPUT_EXISTS','目标文件已存在，没有覆盖');throw e;}
  }finally{await rm(staging,{recursive:true,force:true}).catch(()=>{});}
  return {id,name,type,version,sha256,bytes:bytes.length,output};
}
const active=new Set(['queued','starting','running','stopping']);
async function waitForRun(d,receipt,seconds){
  const end=performance.now()+seconds*1000;
  let current=receipt;
  while(active.has(current.status)&&performance.now()<end){
    await sleep(Math.min(350,Math.max(0,end-performance.now())));
    if(performance.now()>=end)break;
    const remaining=Math.max(1,Math.ceil(end-performance.now()));
    try{current=await invoke(d,{op:'status',id:receipt.id},Math.min(5000,remaining));}
    catch(e){if(e.code==='BRIDGE_TIMEOUT'&&remaining<=5000)break;throw e;}
  }
  if(active.has(current.status))return {...current,replayed:receipt.replayed,waitTimedOut:true};
  return {...await invoke(d,{op:'result',id:receipt.id}),replayed:receipt.replayed,waitTimedOut:false};
}
const output=value=>console.log(JSON.stringify(value));
function errorInfo(e){
  return typeof e.errno==='number'
    ?{code:'LOCAL_IO_ERROR',message:'无法读写本地 CLI 通道，请确认工作台仍在运行。'}
    :{code:e.code??'CLI_ERROR',message:e.message};
}
async function doctor(dir){
  const info={cliVersion,nodeVersion:process.versions.node,platform:process.platform};
  let connected=false;
  try{
    const d=await session(dir||await defaultDir()), caps=await invoke(d,{op:'capabilities'});
    connected=true;
    const commands=await invoke(d,{op:'list'});
    const runnable=commands.filter(x=>x.cliRunnable).length;
    const csvConsumers=commands.filter(x=>!x.cliRunnable&&x.desktopCsvSource).length;
    output({...info,ok:true,connected,protocol:caps.protocol,runReceiptVersion:caps.runReceipt?.version??null,
      authorization:{availableCommands:commands.length,grantedCommands:commands.length,runnableCommands:runnable,csvConsumers,workshop:!!caps.workshop?.enabled},
      next:caps.runReceipt?.version!==1?'UPDATE_DESKTOP':runnable?'DISCOVER_TOOLS':csvConsumers?(caps.cliCsv?.version===1?'USE_CSV_FILE':'DESKTOP_CSV_REQUIRED'):commands.length?'WORKFLOW_REQUIRED':'CHECK_PLUGIN_CLI_SUPPORT'});
  }catch(e){output({...info,ok:false,connected,error:errorInfo(e)});process.exitCode=2;}
}
let json=false,runId=null;
try{
  const args=process.argv.slice(2);
  let dir=process.env.CAP_TOOLS_DATA_DIR;
  while(['--data-dir','--json'].includes(args[0])){
    if(args.shift()==='--json')json=true;
    else{dir=args.shift();if(!dir||dir.startsWith('--'))throw coded('USAGE','需要指定数据目录');}
  }
  const [op,...rest]=args;
  if(!op||op==='--help')console.log(usage);
  else if(op==='--version'&&!rest.length)console.log(cliVersion);
  else if(op==='doctor'&&(rest.length===0||(rest.length===1&&rest[0]==='--json')))await doctor(dir);
  else{
    dir||=await defaultDir();
    const arity={capabilities:0,list:0,discover:1,flows:0,describe:2,'plugin-doc':2,'check-link':2,validate:2,flow:1,status:1,result:1,cancel:1,'task-propose':0,'task-status':1,'task-withdraw':1,'draft-list':0,'draft-new':0,'draft-open':1,'draft-check':1,'draft-submit':2,'draft-publish':2,'draft-publish-status':2};
    if(op==='run'){
      const {plugin,command,id,wait,csvFile,expectedVersion}=runOptions(rest);
      runId=id;
      const input=await stdin(),d=await session(dir);
      const capability=await invoke(d,{op:'capabilities'});
      if(capability.runReceipt?.version!==1)throw coded('UPDATE_DESKTOP','请更新 Cap Tools 桌面端；当前版本不支持可恢复的运行回执，未提交运行');
      if(csvFile&&capability.cliCsv?.version!==1)throw coded('UPDATE_DESKTOP','请更新 Cap Tools 桌面端；当前版本不支持 CLI CSV 交接，未提交运行');
      if(expectedVersion&&capability.runReceipt?.expectedVersion!==true)throw coded('UPDATE_DESKTOP','请更新 Cap Tools 桌面端；当前版本不支持锁定插件版本，未提交运行');
      const csv=csvFile?await csvContents(csvFile):undefined;
      const receipt=await invoke(d,{op,plugin,command,input,requestId:id,...(expectedVersion?{expectedVersion}:{}),...(csv===undefined?{}:{csv})});
      if(receipt.id!==id||typeof receipt.status!=='string')throw coded('INVALID_RESPONSE','运行回执无效，请按运行 ID 核对结果');
      output(wait?await waitForRun(d,receipt,wait):receipt);
    }else if(op==='artifact'){
      if(rest.length!==3||!uuid.test(rest[0])||rest[1]!=='--out'||!rest[2]||rest[2].startsWith('--'))
        throw coded('USAGE','用法：cap-tools artifact <运行ID> --out <新文件>');
      output(await exportArtifact(dir,rest[0],rest[2]));
    }else{
      let csvFile;
      if(op==='validate'&&rest.length===4&&rest[2]==='--csv-file'){csvFile=rest[3];rest.splice(2,2);}
      if(!Object.hasOwn(arity,op)||arity[op]!==rest.length)throw coded('USAGE',usage);
      const d=await session(dir),request={op};
      if(['describe','plugin-doc','validate'].includes(op)){[request.plugin,request.command]=rest;if(op==='validate'){request.input=await stdin();if(csvFile){const caps=await invoke(d,{op:'capabilities'});if(caps.cliCsv?.version!==1)throw coded('UPDATE_DESKTOP','请更新 Cap Tools 桌面端；当前版本不支持 CLI CSV 交接');request.csv=await csvContents(csvFile);}}}
      else if(op==='check-link'){[request.from,request.to]=rest;}
      else if(op==='flow'){[request.id]=rest;request.input=await stdin();}
      else if(op==='task-propose'||op==='draft-new')request.input=await stdin();
      else if(op==='discover'){
        const caps=await invoke(d,{op:'capabilities'});
        if(caps.commandCatalog?.version!==1)throw coded('UPDATE_DESKTOP','请更新 Cap Tools 桌面端，当前版本不提供插件能力目录');
        [request.plugin]=rest;
      }
      else if(op==='draft-open')[request.plugin]=rest;
      else if(['draft-submit','draft-publish','draft-publish-status'].includes(op))[request.id,request.digest]=rest;
      else if(rest.length)[request.id]=rest;
      const result=await invoke(d,request);
      output(result);
      if(op==='draft-check'&&(result.valid===false||result.blocking))process.exitCode=2;
    }
  }
}catch(e){
  const error=errorInfo(e);
  console.error(json?JSON.stringify({ok:false,error,...(runId?{id:runId}:{})}):error.message+(runId?'（运行 ID：'+runId+'）':''));
  process.exitCode=1;
}
