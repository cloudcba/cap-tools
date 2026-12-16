import {execFile,spawn} from 'node:child_process';
import {access,realpath,stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {basename,isAbsolute} from 'node:path';
import {homedir} from 'node:os';

const BRANDS=new Set(['feishu','lark']);
const validId=/^cli_[a-zA-Z0-9]{4,80}$/;
const allowedEnv=new Set(['PATH','SYSTEMROOT','WINDIR','SYSTEMDRIVE','USERPROFILE','HOME','HOMEDRIVE','HOMEPATH','APPDATA','LOCALAPPDATA','TMPDIR','TEMP','TMP','LANG','LC_ALL','LC_CTYPE','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS','HTTPS_PROXY','HTTP_PROXY','NO_PROXY']);
export function larkCliEnvironment(env=process.env){
  return Object.fromEntries(Object.entries(env).filter(([k])=>allowedEnv.has(k.toUpperCase())));
}
export async function larkCliExecutable(file,platform=process.platform){
  const label=platform==='win32'?'lark-cli.exe':'lark-cli';
  if(typeof file!=='string'||file.length>1300||/[\x00-\x1f\x7f]/.test(file)||!isAbsolute(file)||basename(file).toLowerCase()!==label)
    throw Error('请选择官方 '+label+' 的绝对路径，不使用 Shell 或 .cmd 启动器');
  try{
    const resolved=await realpath(file);
    const item=await stat(resolved);
    // Follow official installer symlinks but never run a batch file through a shell.
    if(!item.isFile()||(platform==='win32'&&!/\.exe$/i.test(resolved)))throw Error();
    await access(resolved,constants.X_OK);
    return {path:resolved,identity:[item.dev,item.ino,item.size,item.mtimeMs,item.ctimeMs].join(':')};
  }catch{throw Error('找不到可执行的官方 '+label+'，请检查路径或重新安装');}
}

export function larkCliExec(path,args,{stdin,signal,configDir}={}){
  return new Promise((resolve,reject)=>{
    const child=execFile(path,args,{
      shell:false,windowsHide:true,cwd:homedir(),env:cliEnv(configDir),signal,
      encoding:'utf8',timeout:18000,maxBuffer:96*1024,killSignal:'SIGKILL'
    },(error,out)=>{
      if(error){reject(Error(error.killed||error.name==='AbortError'?'Lark CLI 命令中断或超时':'Lark CLI 命令失败，请检查官方 CLI 配置及应用权限'));return;}
      try{resolve(JSON.parse(out));}catch{reject(Error('Lark CLI 未返回可识别的结构化结果，请更新官方 CLI'));}
    });
    child.stdin?.on('error',()=>{}); // A failed child can close its input before consuming it.
    child.stdin?.end(stdin,'utf8');
  });
}
const cliEnv=configDir=>({...larkCliEnvironment(),...(configDir?{LARKSUITE_CLI_CONFIG_DIR:configDir}:{})});

export async function larkCliStatus(launch,executable,signal,configDir){
  const raw=await launch(executable.path,['auth','status','--json'],{signal,configDir});
  if(!validId.test(raw?.appId??'')||!BRANDS.has(raw?.brand))throw Error('未识别到 Lark CLI 应用，请先在本机运行 lark-cli config init');
  const botReady=raw?.identities?.bot?.available===true||raw?.identities?.bot?.status==='ready'||raw?.identity==='bot';
  return {appId:raw.appId,brand:raw.brand,botReady};
}

const AUTH_HOSTS=new Set(['open.feishu.cn','open.larksuite.com']);
export function larkCliAuthUrl(line){
  if(typeof line!=='string'||line.length>4096)return null;
  const candidate=line.trim();
  // In pinned lark-cli config init, the full verification URL is printed on its own line.
  if(!/^https:\/\/[^\s<>"'\\]+$/.test(candidate))return null;
  try{
    const url=new URL(candidate);
    if(url.protocol!=='https:'||!AUTH_HOSTS.has(url.hostname)||url.port||url.username||url.password)return null;
    if(url.pathname!=='/page/cli'||url.hash||!url.searchParams.get('user_code'))return null;
    return candidate;
  }catch{return null;}
}
export function larkCliSetup(path,brand,{signal,configDir,onLink}){
  if(!BRANDS.has(brand)||!configDir)return Promise.reject(Error('无法启动独立的 Lark CLI 认证'));
  return new Promise((resolve,reject)=>{
    const child=spawn(path,['config','init','--new','--brand',brand],{
      shell:false,windowsHide:true,cwd:homedir(),env:cliEnv(configDir),signal,killSignal:'SIGKILL',
      stdio:['ignore','ignore','pipe']
    });
    child.stderr.setEncoding('utf8');
    let chunkBuffer='',seen=0,linkShown=false;
    const timeout=setTimeout(()=>child.kill('SIGKILL'),10*60*1000);timeout.unref?.();
    child.stderr.on('data',chunk=>{
      seen+=Buffer.byteLength(chunk);
      if(seen>128*1024){child.kill('SIGKILL');return;}
      if(linkShown)return;
      chunkBuffer+=chunk;
      const lines=chunkBuffer.split('\n');chunkBuffer=lines.pop()??'';
      for(const line of lines){
        const url=larkCliAuthUrl(line);
        if(url){onLink(url);linkShown=true;chunkBuffer='';break;}
      }
    });
    child.once('error',()=>{clearTimeout(timeout);reject(Error('未完成 Lark CLI 认证'));});
    child.once('close',code=>{
      clearTimeout(timeout);
      if(code===0)resolve();
      else reject(Error('Lark CLI 认证未完成，或链接已过期'));
    });
  });
}
