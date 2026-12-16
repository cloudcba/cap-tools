import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {win32} from 'node:path';

let windowsCode;
export const windowsQuote=value=>'"'+String(value).replace(/(\\*)"/g,(_m,b)=>b+b+'\\"').replace(/\\+$/g,m=>m+m)+'"';

export function launchWorker(executable,args,{cwd,env=process.env,platform=process.platform,spawnImpl=spawn}={}){
  const common={cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true,shell:false};
  if(platform!=='win32')return spawnImpl(executable,args,{...common,detached:true});
  const root=env.SystemRoot||env.SYSTEMROOT||env.WINDIR;
  if(!root||!win32.isAbsolute(root))throw Error('无法定位 Windows 系统运行器');
  const powershell=win32.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
  windowsCode??=Buffer.from(readFileSync(new URL('./windows-job.ps1',import.meta.url),'utf8'),'utf16le').toString('base64');
  return spawnImpl(powershell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',windowsCode],{
    ...common,env:{...env,CAP_JOB_EXE:executable,CAP_JOB_COMMAND:[executable,...args].map(windowsQuote).join(' ')}
  });
}

export function signalManaged(child,signal,platform=process.platform,signalImpl=process.kill){
  if(!Number.isSafeInteger(child.pid)||child.pid<2)return false;
  try{
    if(platform==='win32'){
      return child.kill(signal)||child.exitCode!==null||child.signalCode!==null;
    }
    signalImpl(-child.pid,signal);
    return true;
  }catch(error){
    // No PID scan, no taskkill by image name, no fallback outside this group.
    return error?.code==='ESRCH';
  }
}
