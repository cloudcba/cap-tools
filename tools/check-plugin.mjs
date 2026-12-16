#!/usr/bin/env node
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {acceptancePlan,runAcceptance} from '../app/acceptance.mjs';
import {execute} from '../app/runner.mjs';
import {Catalog,inspect} from '../app/catalog.mjs';
import {PythonEnvironments} from '../app/python-env.mjs';

const options={strict:false,verifyRuntime:false,runFixtures:false,python:null,source:null};
const help='用法：npm run check:plugin -- <插件 ZIP 或目录> [--strict] [--verify-runtime] [--run-fixtures] [--python <解释器绝对路径>]。默认只验收导入与离线包，不执行插件；--verify-runtime 仅对可信插件使用，会在临时目录准备随包 wheel。--run-fixtures 仅用于已审阅的可信包，会以当前账户运行满足条件的 JS 合成样例，不是沙箱。';
let dir,catalog;
try{
  const args=process.argv.slice(2);
  if(args.length===1&&args[0]==='--help')console.log(help);
  else{
    for(let i=0;i<args.length;i++){
      const arg=args[i];
      if(arg==='--strict')options.strict=true;
      else if(arg==='--verify-runtime')options.verifyRuntime=true;
      else if(arg==='--run-fixtures')options.runFixtures=true;
      else if(arg==='--python'){
        options.python=args[++i];if(!options.python||!isAbsolute(options.python))throw Error('请填写解释器绝对路径');
      }else if(!arg.startsWith('--')&&!options.source)options.source=arg;
      else throw Error(help);
    }
    if(!options.source||options.python&&!options.verifyRuntime)throw Error(help);
    dir=await mkdtemp(join(tmpdir(),'cap-check-plugin-'));
    catalog=await new Catalog(dir).open();
    const p=await catalog.import(resolve(options.source)),root=catalog.entry(p.id,p.active);
    const b=await inspect(root),m=b.manifest, r=m.runtime;
    const legacy=r.type==='python'&&!b.python&&Boolean(r.dependencyFile||r.modules?.length);
    const warnings=legacy?['插件声明外部依赖但未随包提供锁定 wheel，收件人需另配环境。']:[];
    let details={verified:false,scope:'host-import-only'};
    if(options.verifyRuntime&&b.python){
      if(options.python&&process.env.CAP_TOOLS_PYTHON)throw Error('--python 和 CAP_TOOLS_PYTHON 同时指定时请保留一个');
      const result=await new PythonEnvironments(dir).prepare(b,root,options.python);
      details={verified:true,scope:'offline-python-current-platform',version:result.version};
    }else if(options.verifyRuntime&&legacy)throw Error('无法离线自检：未提供锁定 wheel');
    let executed=false;
    let fixtureCheck={status:'not-requested',passed:null,rows:[]};
    if(options.runFixtures){
      const plan=await acceptancePlan({bundle:b,root});
      const eligible=[], unavailable=[];
      for(const c of plan){
        const cmd=b.commands.get(c.command);
        const code=!cmd?'command-unavailable':r.type!=='javascript'||m.storage?.sqlite||cmd.confirm||
          Object.keys(cmd.paths??{}).length?'manual-required':null;
        if(code)unavailable.push({key:c.key,command:c.command,passed:false,code});
        else eligible.push(c);
      }
      const wrapper=join(dirname(fileURLToPath(import.meta.url)),'../app/js-wrapper.cjs');
      let cleanupUnconfirmed=false;
      const report=await runAcceptance(eligible,null,[...b.commands.values()],async(_,cmd,input)=>{
        if(cleanupUnconfirmed)throw Error('关联进程未确认停止；不执行其余样例');
        const workDir=await mkdtemp(join(dir,'fixture-'));
        executed=true;
        const outcome=await execute({runtime:{type:'javascript'},wrapper,entry:join(root,r.entry),input,workDir,
          timeout:Math.min(cmd.timeoutMs??8000,8000)});
        cleanupUnconfirmed=outcome.status==='interrupted';
        return outcome;
      });
      fixtureCheck={status:!plan.length?'not-configured':report.passed&&!unavailable.length?'passed':
        !eligible.length&&unavailable.every(x=>x.code==='manual-required')?'manual-required':'failed',
        passed:report.passed&&!unavailable.length,
        rows:[...report.rows.map(({key,command,passed,code})=>({key,command,passed,code})),...unavailable]};
    }
    const ok=(!options.strict||!legacy)&&(!options.runFixtures||fixtureCheck.passed);
    console.log(JSON.stringify({
      ok,id:p.id,version:p.active,digest:b.digest,runtime:r.type,modules:r.modules??[],
      ui:m.ui.entry,manifestVersion:m.manifestVersion,hostApi:m.hostApi,uiApiVersion:m.ui.apiVersion,
      platforms:m.platforms??[],checkedPlatform:process.platform,checkedArchitecture:process.arch,
      dependencyMode:b.python?'offline-wheels':legacy?'external':'none',wheelCount:b.python?.wheels.length??0,
      ioContracts:[...b.commands.values()].filter(c=>c.automation?.inputContract||c.automation?.outputContract)
        .map(c=>({command:c.id,input:c.automation.inputContract??null,output:c.automation.outputContract??null})),
      importCheck:{status:'passed',scope:'temporary-host-catalog'},runtimeCheck:details,fixtureCheck,warnings,executed,nativeAppVerified:false
    },null,2));
    if(!ok)process.exitCode=1;
  }
}catch(e){console.error('插件交付检查未通过：'+e.message);process.exitCode=1;}
finally{catalog?.db.close();if(dir)await rm(dir,{recursive:true,force:true});}
