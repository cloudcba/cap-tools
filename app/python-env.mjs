import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {lstat,mkdir,mkdtemp,readFile,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {devNull} from 'node:os';
import {basename,delimiter,join} from 'node:path';
import {promisify} from 'node:util';
import {pythonStatus} from './runner.mjs';
import {generationOwner,inspectPythonStorage,removePythonCandidates} from './python-env-storage.mjs';

const call=promisify(execFile);
const hash=buffer=>createHash('sha256').update(buffer).digest('hex');
const dirName=/^env-[A-Za-z0-9]{6,20}$/;
const missing=e=>e.code==='ENOENT';
const now=()=>new Date().toISOString();
const stat=async p=>lstat(p).catch(e=>{if(missing(e))return null;throw e;});
async function directory(p,create=false){
  if(create)await mkdir(p,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
  const info=await stat(p);
  if(!info)return false;
  if(!info.isDirectory())throw Error('Python 环境目录异常');
  return true;
}
function envFor(bin){
  const entries=Object.entries(process.env).filter(([k])=>!/^(PYTHON|PIP_|UV_|VIRTUAL_ENV|__PYVENV_LAUNCHER__)/i.test(k));
  const env=Object.fromEntries(entries);
  const path=Object.keys(env).find(k=>k.toLowerCase()==='path')??'PATH';
  if(bin)env[path]=bin+delimiter+(env[path]??'');
  return {...env,PIP_CONFIG_FILE:devNull};
}
function runtimePath(root){return join(root,process.platform==='win32'?'Scripts':'bin',process.platform==='win32'?'python.exe':'python');}
const stdio={timeout:25000,maxBuffer:256*1024,windowsHide:true};
const verifyScript=`import importlib.util, importlib.metadata, json, sys
modules,pins=json.loads(sys.argv[1])
versions={}
for name,wanted in pins:
    try: versions[name]=importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError: versions[name]=None
print(json.dumps({"version":list(sys.version_info[:3]),"isolated":sys.prefix!=sys.base_prefix,
  "prefix":sys.prefix,"missing":[m for m in modules if importlib.util.find_spec(m) is None],"versions":versions}))`;
async function verify(root,bundle){
  const cfg=join(root,'pyvenv.cfg'), meta=await stat(cfg);
  if(!meta?.isFile()||meta.size>8192||!/^include-system-site-packages\s*=\s*false\s*$/mi.test(await readFile(cfg,'utf8')))throw Error('独立环境配置无效');
  const path=runtimePath(root),bin=join(root,process.platform==='win32'?'Scripts':'bin');
  const env=envFor(bin), runtime=bundle.manifest.runtime;
  const {stdout}=await call(path,['-I','-c',verifyScript,JSON.stringify([runtime.modules??[],bundle.python.pins])],{...stdio,env,timeout:6000});
  const x=JSON.parse(stdout);
  if(!x.isolated||(await realpath(x.prefix))!==(await realpath(root))||x.version[0]!==3||x.version[1]<10||
    runtime.pythonMinor!==undefined&&x.version[1]!==runtime.pythonMinor)throw Error('独立环境版本或路径不符合声明');
  if(x.missing.length)throw problem('MODULE_MISSING','离线环境缺少声明模块');
  if(bundle.python.pins.some(([key,value])=>x.versions[key]!==value))throw problem('PIN_MISMATCH','离线环境依赖版本与锁文件不一致');
  return {ok:true,managed:true,path,version:x.version.join('.'),env};
}
const platform=()=>process.platform+'/'+process.arch;
const pythonRequirement=bundle=>bundle.manifest.runtime.pythonMinor===undefined?'Python 3.10+':'Python 3.'+bundle.manifest.runtime.pythonMinor;
function problem(code,message){
  return Object.assign(Error(message),{code});
}
export function explainPythonFailure(stage,e,bundle){
  const detail=String(e?.stderr??'').slice(0,20000);
  if(e?.killed||e?.code==='ETIMEDOUT')return {code:'TIMEOUT',message:'操作超时。请检查磁盘空间和系统负载，再重试。'};
  if(e?.code==='ENOSPC'||/no space left on device|disk full/i.test(detail))return {code:'DISK_FULL',message:'磁盘空间不足。请释放空间后重试。'};
  if(e?.code==='EACCES'||e?.code==='EPERM'||/permission denied|access is denied/i.test(detail))return {code:'ACCESS_DENIED',message:'应用无法访问环境目录或解释器。请检查本机文件权限和安全软件。'};
  switch(stage){
    case '检查解释器': return {code:'BASE_PYTHON_UNAVAILABLE',message:'请在「运行环境」选择可用的 '+pythonRequirement(bundle)+' 解释器，再准备离线环境。'};
    case '验证随包依赖': return {code:'BUNDLE_INTEGRITY',message:'随包锁文件或 wheel 不完整或已改变。请重新导入可信的原始插件包。'};
    case '建立虚拟环境': return {code:'VENV_UNAVAILABLE',message:'基础解释器无法创建虚拟环境。请安装包含 venv / ensurepip 的 '+pythonRequirement(bundle)+' 或切换解释器。'};
    case '安装随包 wheel':
      if(/hashes|hash mismatch|do not match the hashes/i.test(detail))return {code:'WHEEL_HASH_MISMATCH',message:'wheel 与锁文件的 SHA-256 不一致。请从可信来源重新打包或导入。'};
      if(/no matching distribution|could not find a version|not a supported wheel/i.test(detail))return {code:'WHEEL_INCOMPATIBLE',message:'离线包没有可用的锁定 wheel。请提供适用于 '+platform()+' 和 '+pythonRequirement(bundle)+' 的对应版本 wheel。'};
      return {code:'WHEEL_INSTALL_FAILED',message:'随包 wheel 安装失败。请核对系统、架构、Python 版本及锁文件摘要。'};
    case '检查依赖和解释器':
      return {code:e?.code==='MODULE_MISSING'?'MODULE_MISSING':e?.code==='PIN_MISMATCH'?'PIN_MISMATCH':'DEPENDENCY_CHECK_FAILED',
        message:e?.code==='MODULE_MISSING'?'环境缺少插件声明的模块。请检查清单模块名，并将提供这些模块的 wheel 随包发布。':e?.code==='PIN_MISMATCH'?'环境依赖版本与锁文件不一致。请重新准备或重新打包。':'请核对锁文件是否包含全部间接依赖，并重新准备独立环境。'};
    default: return {code:'ENV_WRITE_FAILED',message:'无法登记独立环境。请检查磁盘和文件权限，再重试。'};
  }
}
export class PythonEnvironments {
  #pending=new Set();
  #cleaning=false;
  constructor(root){this.root=root;}
  async #location(bundle,create=false){
    const {id,version}=bundle.manifest;
    if(!/^[a-z][a-z0-9.-]{0,62}$/.test(id)||!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version)||
      !/^[a-f0-9]{64}$/.test(bundle.digest)||!bundle.python)throw Error('Python 环境标识无效');
    // The full digest includes plugin ID and release. Keep the physical path short
    // for Win32 Python and use a full-digest owner record to guard the prefix.
    const base=join(await realpath(this.root),'pyenv'),release=join(base,bundle.digest.slice(0,28));
    for(const p of [base,release])if(!await directory(p,create))return null;
    if(create){
      const owner=join(release,'owner');
      await writeFile(owner,bundle.digest,{flag:'wx',mode:0o600}).catch(e=>{if(e.code!=='EEXIST')throw e;});
    }
    const owner=await stat(join(release,'owner'));
    if(!owner?.isFile()||owner.size!==64||(await readFile(join(release,'owner'),'utf8'))!==bundle.digest)
      throw Error('Python 环境目录与当前内容摘要不匹配');
    return release;
  }
  async environmentsInventory(protectedDigests){
    const {candidates,...inventory}=await inspectPythonStorage(this.root,new Set([...protectedDigests,...this.#pending]));
    return inventory;
  }
  async cleanupUnusedEnvironments(protectedDigests,{confirmed=false,candidateIds}={}){
    if(confirmed!==true||!Array.isArray(candidateIds))throw Error('清理前必须确认预览中的环境');
    if(this.#cleaning||this.#pending.size)throw Error('Python 环境正在维护，请稍后再试');
    this.#cleaning=true;
    try{
      const {candidates}=await inspectPythonStorage(this.root,protectedDigests);
      return await removePythonCandidates(candidates,new Set(candidateIds));
    }finally{this.#cleaning=false;}
  }
  async status(bundle){
    const notReady={ok:false,managed:true,code:'NOT_PREPARED',error:'此插件版本尚未准备独立环境。请到「插件管理 → ···」准备。'};
    try{
      const directoryPath=await this.#location(bundle);
      if(!directoryPath)return notReady;
      const ready=join(directoryPath,'ready.json'),info=await stat(ready);
      if(!info)return notReady;
      if(!info.isFile()||info.size>1024)throw Error('就绪记录无效');
      const m=JSON.parse(await readFile(ready,'utf8'));
      if(m.digest!==bundle.digest||!dirName.test(m.env))throw Error('环境与当前插件版本不匹配');
      const root=join(directoryPath,m.env);
      if(!await directory(root))throw Error('环境文件已丢失');
      return await verify(root,bundle);
    }catch(e){
      if(e?.code==='MODULE_MISSING'||e?.code==='PIN_MISMATCH'){
        const {code,message}=explainPythonFailure('检查依赖和解释器',e,bundle);
        return {...notReady,code,error:message};
      }
      return {...notReady,code:'ENV_INVALID',error:'独立环境文件、就绪记录或基础解释器不可用。请检查已选的 '+pythonRequirement(bundle)+'，并在插件管理重新准备。'};
    }
  }
  async prepare(bundle,pluginRoot,preferred){
    if(this.#cleaning)throw Error('Python 环境正在清理，请稍后重试');
    if(this.#pending.has(bundle.digest))throw Error('同一版本的 Python 环境正在准备');
    this.#pending.add(bundle.digest);
    let root,marker,stage,stageName='检查解释器';
    try{
      const existing=await this.status(bundle);if(existing.ok)return existing;
      const base=await pythonStatus([],bundle.manifest.runtime.pythonMinor,preferred);
      if(!base.ok)throw Error(base.error);
      const release=await this.#location(bundle,true);
      stageName='验证随包依赖';
      stage=await mkdtemp(join(release,'stage-'));
      await writeFile(generationOwner(stage),bundle.digest,{flag:'wx',mode:0o600});
      const wheels=join(stage,'wheels');await mkdir(wheels);
      const lock=await readFile(join(pluginRoot,bundle.manifest.runtime.dependencyFile));
      if(hash(lock)!==bundle.python.lockDigest)throw Error('锁文件已改变');
      await writeFile(join(stage,'requirements.lock'),lock,{flag:'wx',mode:0o600});
      for(const wheel of bundle.python.wheels){
        const source=join(pluginRoot,wheel.path),info=await stat(source);
        if(!info?.isFile()||info.size>32*1024*1024)throw Error('wheel 不存在或异常');
        const content=await readFile(source);
        if(hash(content)!==wheel.digest)throw Error('wheel 内容已变化');
        await writeFile(join(wheels,basename(source)),content,{flag:'wx',mode:0o600});
      }
      root=await mkdtemp(join(release,'env-')); // never move a venv: its launchers may embed this path
      await writeFile(generationOwner(root),bundle.digest,{flag:'wx',mode:0o600});
      stageName='建立虚拟环境';
      await call(base.path,['-I','-m','venv',root],{...stdio,env:envFor(),cwd:stage,timeout:45000});
      stageName='安装随包 wheel';
      const options={...stdio,env:envFor(),cwd:stage,timeout:90000};
      const pip=['-I','-m','pip','--isolated','--disable-pip-version-check','--no-cache-dir'];
      await call(runtimePath(root),[...pip,'install','--no-index','--no-deps','--only-binary=:all:','--require-hashes',
        '--find-links',wheels,'-r',join(stage,'requirements.lock')],options);
      stageName='检查依赖和解释器';
      await call(runtimePath(root),[...pip,'check'],options);
      const result=await verify(root,bundle);
      stageName='登记就绪环境';
      marker=join(stage,'ready.json');
      await writeFile(marker,JSON.stringify({digest:bundle.digest,env:basename(root),updated:now()}),{flag:'wx',mode:0o600});
      await rename(marker,join(release,'ready.json'));root=null;
      return result;
    }catch(e){
      const {code,message}=explainPythonFailure(stageName,e,bundle);
      throw problem(code,'Python 环境准备失败（'+stageName+'）：'+message);
    }finally{
      if(root)await rm(root,{recursive:true,force:true}).catch(()=>{});
      if(stage)await rm(stage,{recursive:true,force:true}).catch(()=>{});
      this.#pending.delete(bundle.digest);
    }
  }
}
