import { launchWorker, signalManaged } from './process-lifecycle.mjs';
import { pythonStatus } from './runner.mjs';
import {scriptOutputCapture} from './script-output.mjs';

const MAX_STDOUT=24576,MAX_STDERR=8192;
const BASE_ENV=/^(PATH|HOME|USERPROFILE|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|LANG|LC_ALL)$/i;
export async function runScheduledScript({source,extension,workDir,signal,timeoutMs=60000,
  resolvePython=pythonStatus,launch=launchWorker,sendSignal=signalManaged,platform=process.platform}){
  const runtime=extension==='.py'?await resolvePython():{ok:true,path:process.execPath};
  if(signal.aborted)return {status:'interrupted',error:'应用退出，脚本未启动。'};
  if(!runtime.ok)return {status:'failed',error:runtime.error};
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>BASE_ENV.test(key)));
  if(extension!=='.py')env.ELECTRON_RUN_AS_NODE='1';

  return new Promise(resolve=>{
    let child, settled=false, stopReason, timeout, hardKill, deadline, drain, exited=false, cleanup=true;
    const stdout=scriptOutputCapture(MAX_STDOUT,platform==='win32'),stderr=scriptOutputCapture(MAX_STDERR,platform==='win32');
    const signalChild=kind=>{try{return sendSignal(child,kind,platform);}catch{return false;}};
    const finish=(status,error,cleanupUnconfirmed=false)=>{
      if(settled)return;
      settled=true;[timeout,hardKill,deadline,drain].forEach(clearTimeout);
      signal.removeEventListener('abort',onAbort);
      for(const pipe of [child?.stdin,child?.stdout,child?.stderr])pipe?.destroy();
      child?.unref?.();
      const out=stdout.finish(),err=stderr.finish();
      const output=out&&err?out+(out.endsWith('\n')?'':'\n')+err:out||err;
      resolve({status,error,cleanupUnconfirmed,output,stdout:out,stderr:err});
    };
    const terminate=(status,error)=>{
      if(stopReason||settled)return;
      stopReason={status,error};
      if(exited)return;
      if(child.pid)signalChild('SIGTERM');
      hardKill=setTimeout(()=>{if(!exited)signalChild('SIGKILL');},750);
      deadline=setTimeout(()=>finish('interrupted','无法确认脚本进程已停止，请核对执行结果；已暂停计划。',true),4000);
    };
    const onAbort=()=>terminate('interrupted','应用退出已停止运行；不会重试。');
    const complete=code=>{
      if(!cleanup)return finish('interrupted','无法确认脚本关联进程已停止，请核对执行结果；已暂停计划。',true);
      if(stopReason)return finish(stopReason.status,stopReason.error);
      if(platform==='win32'&&code===125)return finish('failed','Windows 进程管理器启动失败或脚本返回了保留退出码 125。');
      if(code===0)return finish('succeeded',null);
      return finish('failed',code===null?'脚本异常终止。':`脚本退出码：${code}`);
    };
    try{
      const args=extension==='.py'?['-I','-X','utf8','-u','-']:['--input-type='+ (extension==='.mjs'?'module':'commonjs'),'-'];
      child=launch(runtime.path,args,{cwd:workDir,env,platform});
    }catch(error){return finish('failed',String(error.message).slice(0,1000));}
    signal.addEventListener('abort',onAbort,{once:true});
    child.once('spawn',()=>{
      if(stopReason)signalChild('SIGTERM');
      else child.stdin.end(source);
    });
    child.once('error',error=>{
      if(!child.pid)finish(stopReason?.status??'failed',stopReason?.error??String(error.message).slice(0,1000));
      else terminate('failed','无法运行脚本：'+String(error.message).slice(0,1000));
    });
    child.stdin.on('error',error=>{
      if(error.code!=='EPIPE'&&!exited)terminate('failed','写入脚本失败。');
    });
    child.stdout.on('data',stdout.append);child.stderr.on('data',stderr.append);
    child.once('exit',code=>{
      exited=true;clearTimeout(timeout);clearTimeout(hardKill);clearTimeout(deadline);
      if(platform!=='win32')cleanup=signalChild('SIGKILL');
      drain=setTimeout(()=>complete(code),500);
    });
    child.once('close',code=>complete(code));
    timeout=setTimeout(()=>terminate('timed_out','脚本运行超时；已停止进程，执行结果不会自动撤销。'),timeoutMs);
    if(signal.aborted)onAbort();
  });
}
