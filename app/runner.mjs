import { execFile } from 'node:child_process';
import { isAbsolute, join, delimiter } from 'node:path';
import { existsSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';

import {launchWorker, signalManaged} from './process-lifecycle.mjs';

const call=promisify(execFile);
export async function findPython({candidates,configured,required,minor,probe}){
  let incomplete;
  for(const path of new Set(candidates)){
    try{
      const {version,missing}=await probe(path,required);
      if(!Array.isArray(version)||version[0]!==3||version[1]<10||(minor!==undefined&&version[1]!==minor)||!Array.isArray(missing))continue;
      const result={ok:!missing.length,path,version:version.join('.'),missing,error:missing.length?'Python 依赖缺失：'+missing.join('、'):null};
      if(result.ok||configured)return result;
      incomplete??=result;
    }catch{}
  }
  return incomplete??{ok:false,error:configured?'已指定的解释器不可用或版本不符合插件要求。':'未找到受支持的 Python 解释器，请在运行环境中选择 Python 3.10+。'};
}
export async function pythonStatus(required=[],minor,preferred){
  // Never launch an interpreter from a relative directory or a plugin cwd.
  const configured=process.env.CAP_TOOLS_PYTHON||preferred;
  if(configured&&!isAbsolute(configured))return{ok:false,error:'Python 解释器必须是绝对路径'};
  const names=process.platform==='win32'?['python.exe']:['python3','python'];
  const candidates=(configured?[configured]:(process.env.PATH??'').split(delimiter).filter(isAbsolute).flatMap(dir=>names.map(name=>join(dir,name))).filter(p=>!p.toLowerCase().includes('windowsapps'))).filter(existsSync);
  return findPython({candidates,configured,required,minor,probe:async(path,modules)=>{
    const {stdout}=await call(path,['-I','-c','import sys, json, importlib.util; print(json.dumps({"version": list(sys.version_info[:3]), "missing": [x for x in sys.argv[1:] if importlib.util.find_spec(x) is None]}))',...modules],{timeout:4500,windowsHide:true,maxBuffer:4096});
    return JSON.parse(stdout);
  }});
}
const MAX_MESSAGE=1024*1024;
export function execute({runtime,wrapper,entry,input,workDir,dbPath,timeout,workerEnv,onLog=()=>{},onProgress=()=>{},control={},
  launch=launchWorker,sendSignal=signalManaged,platform=process.platform,termGrace=750,stopDeadline=3500,pipeGrace=500}){
  const python=runtime.type==='python';
  return new Promise((done,no)=>{
    let child;
    try{
      child=launch(python?runtime.path:process.execPath,python?['-I',wrapper]:[wrapper],{
        cwd:workDir,platform,env:python?(workerEnv??process.env):{...process.env,ELECTRON_RUN_AS_NODE:'1'}
      });
    }catch(e){no(e);return;}
    let timer,finishTimer,killTimer,deadline,drain,ready=false,terminal,stop,problem,exited=false,settled=false,groupSignalOk=true,buffer='';
    const decoder=new StringDecoder('utf8');
    const log=line=>onLog(String(line).trim().slice(0,3000));
    function signal(name){try{return sendSignal(child,name,platform);}catch{return false;}}
    function detachPipes(){child.stdout?.destroy();child.stderr?.destroy();child.stdin?.destroy();}
    function finish(code,{uncertain=false}={}){
      if(settled)return;
      settled=true;
      for(const t of [timer,finishTimer,killTimer,deadline,drain])clearTimeout(t);
      control.cancel=null;
      if(uncertain||!groupSignalOk){
        detachPipes();child.unref?.();
        return done({status:'interrupted',reason:'cleanup-unconfirmed',
          error:'未确认关联进程已停止；本次不自动重试。请核对本机进程及业务结果。'});
      }
      if(stop==='cancelled'||stop==='timed_out')return done({status:stop,error:stop==='timed_out'?
        '运行超时，已结束受管理的进程；已发生的文件或业务操作不会自动撤销。':'已停止受管理的进程；已发生的文件或业务操作不会自动撤销。'});
      if(platform==='win32'&&code===125&&!ready){
        return done({status:'failed',reason:'runner',error:'无法建立 Windows 进程组管理；插件未启动。请检查系统 PowerShell 和 Job Object 支持。'});
      }
      if(problem||!terminal||terminal.type==='error'||code!==0)return done({status:'failed',reason:!problem&&terminal?.type==='error'?'script':'runner',
        error:problem??terminal?.message??'运行器未产生有效结果'});
      done({status:'succeeded',data:terminal.data});
    }
    function terminate(reason){
      if(settled||stop)return false;
      stop=reason;clearTimeout(timer);clearTimeout(finishTimer);
      if(exited)return true;
      if(child.pid)signal('SIGTERM'); // spawn may not have happened yet
      killTimer=setTimeout(()=>{if(!exited)signal('SIGKILL');},termGrace);
      deadline=setTimeout(()=>{if(!exited)finish(null,{uncertain:true});},stopDeadline);
      return true;
    }
    function fail(e){
      if(settled)return;
      problem??=String(e?.message??e).slice(0,3000);
      terminate('failed');
    }
    function accept(m){
      if(settled||stop)return;
      if(!m||typeof m!=='object'||!['ready','result','error','log','progress'].includes(m.type))return fail('无效的运行器消息');
      if(m.type==='ready'){
        if(ready)return fail('运行器重复握手');
        ready=true;clearTimeout(timer);timer=setTimeout(()=>terminate('timed_out'),timeout);
        try{child.stdin.end(JSON.stringify({entry,input,workDir,dbPath})+'\n');}catch(e){fail(e);}
        return;
      }
      if(!ready||terminal)return fail('运行器消息顺序错误');
      if(m.type==='log'){log(m.message);return;}
      if(m.type==='progress'){if(typeof m.value==='number'&&m.value>=0&&m.value<=1)onProgress(m.value);return;}
      terminal=m;clearTimeout(timer);
      finishTimer=setTimeout(()=>fail('运行器未正常退出'),2000);
    }
    timer=setTimeout(()=>fail('运行器握手超时'),platform==='win32'?20000:10000);
    control.cancel=()=>terminate('cancelled');
    child.once('spawn',()=>{if(stop&&!exited&&!settled)signal('SIGTERM');});
    child.on('error',e=>{fail(e);if(!child.pid)finish(null);});
    child.stdin.on('error',e=>{if(!stop&&!terminal&&!exited)fail(e);});
    child.stderr.on('data',log);
    child.stdout.on('data',chunk=>{
      if(settled||stop)return;
      buffer+=decoder.write(chunk);
      let i;
      while((i=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,i);buffer=buffer.slice(i+1);
        if(Buffer.byteLength(line)>MAX_MESSAGE){fail('运行器消息过长');return;}
        try{accept(JSON.parse(line));}catch(e){fail(e);return;}
      }
      if(Buffer.byteLength(buffer)>MAX_MESSAGE)fail('运行器消息过长');
    });
    child.once('exit',code=>{
      if(settled)return;
      exited=true;
      for(const t of [timer,finishTimer,killTimer,deadline])clearTimeout(t);
      // POSIX retains the group as long as any members are present. Do not
      // scan by name or enumerate unrelated processes. Windows Job handles
      // close with the supervisor, including on natural worker exit.
      if(platform!=='win32')groupSignalOk=signal('SIGKILL');
      drain=setTimeout(()=>{detachPipes();finish(code);},pipeGrace);
    });
    child.once('close',code=>{
      if(settled)return;
      finish(code,{uncertain:!exited&&Boolean(child.pid)});
    });
  });
}
