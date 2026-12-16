import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {execute,pythonStatus} from '../app/runner.mjs';
import {RunQueue} from '../app/queue.mjs';
import {launchWorker,signalManaged,windowsQuote} from '../app/process-lifecycle.mjs';

const app=resolve(import.meta.dirname,'../app');
const noWrite=(path)=>assert.rejects(readFile(path),{code:'ENOENT'});
async function awaitFile(path){
  for(let i=0;i<180;i++){
    try{await readFile(path);return;}catch(e){if(e.code!=='ENOENT')throw e;}
    await delay(20);
  }
  assert.fail('grandchild did not start');
}
async function fixture(t,mode,kind){
  const workDir=await mkdtemp(join(tmpdir(),'cap-process-'));
  t.after(()=>rm(workDir,{force:true,recursive:true}));
  const armed=join(workDir,'armed'),late=join(workDir,'late'), middle=join(workDir,'middle.cjs'),grand=join(workDir,'grand.cjs');
  await writeFile(grand,`const fs=require('node:fs');if(process.platform!=='win32')process.on('SIGTERM',()=>{});
fs.writeFileSync(${JSON.stringify(armed)},'running');
setTimeout(()=>fs.writeFileSync(${JSON.stringify(late)},'side effect'),1700);`);
  await writeFile(middle,`const c=require('node:child_process').spawn(process.execPath,[${JSON.stringify(grand)}],{stdio:'ignore',windowsHide:true});
c.unref();`);
  const entry=join(workDir,kind==='python'?'entry.py':'entry.mjs');
  if(kind==='python')await writeFile(entry,`import os, subprocess, time
def run(data,ctx):
    subprocess.Popen([${JSON.stringify(process.execPath)}, ${JSON.stringify(middle)}], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=dict(os.environ,ELECTRON_RUN_AS_NODE='1'))
    time.sleep(6)
    return {'ok': True}
`);
  else await writeFile(entry,`import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
export async function run(){
  console.log('log does not corrupt JSON');
  const c=spawn(process.execPath,[${JSON.stringify(middle)}],{stdio:'ignore',windowsHide:true});c.unref();
  while(!existsSync(${JSON.stringify(armed)}))await delay(15);
  ${mode==='success'?'return {ok:true};':'await delay(6000);return {ok:true};'}
}`);
  return {workDir,entry,armed,late};
}
const run=(f,runtime,control,timeout)=>execute({runtime,wrapper:join(app,runtime.type==='python'?'py-wrapper.py':'js-wrapper.cjs'),
  entry:f.entry,input:{},workDir:f.workDir,timeout,control});
for(const [mode,kind] of [['cancel','javascript'],['timeout','python'],['success','javascript']]){
  test('actual '+kind+' grandchild does not survive '+mode,async t=>{
    const py=kind==='python'?await pythonStatus():{};
    if(kind==='python'&&!py.ok){t.skip(py.error);return;}
    const f=await fixture(t,mode,kind),control={};
    const result=run(f,{type:kind,path:py.path},control,mode==='timeout'?1000:6000);
    await awaitFile(f.armed);
    if(mode==='cancel')assert.equal(control.cancel(),true);
    const out=await result;
    assert.equal(out.status,{cancel:'cancelled',timeout:'timed_out',success:'succeeded'}[mode]);
    await delay(1850);
    await noWrite(f.late);
  });
}

test('when exit cannot be confirmed, there is a bounded interrupted outcome',async()=>{
  const child=new EventEmitter();
  Object.assign(child,{pid:87654,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),unref(){}});
  const control={};
  const promise=execute({runtime:{type:'javascript'},wrapper:'/fake',workDir:'/fake',timeout:500,control,
    termGrace:5,stopDeadline:25,launch:()=>child,sendSignal:()=>false});
  assert.equal(control.cancel(),true);
  const out=await promise;
  assert.equal(out.status,'interrupted');assert.equal(out.reason,'cleanup-unconfirmed');
  assert.match(out.error,/未确认.*不会|未确认.*不自动/);
});
test('Windows worker uses system PowerShell and fixed Job script, with literal quoted arguments',()=>{
  assert.equal(windowsQuote('x y'),'"x y"');
  assert.equal(windowsQuote('one"two'),String.raw`"one\"two"`);
  assert.equal(windowsQuote('C:\\name\\'),String.raw`"C:\name\\"`);
  let call;
  launchWorker('C:\\Program Files\\Cap Tools\\Cap Tools.exe',['C:\\a folder\\app\\worker.cjs'],{platform:'win32',cwd:'C:\\work',
    env:{SystemRoot:'C:\\Windows'},spawnImpl:(...a)=>{call=a;}});
  const [exe,args,options]=call;
  assert.match(exe,/System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
  assert.equal(options.shell,false);
  assert.equal(options.env.CAP_JOB_COMMAND,'"C:\\Program Files\\Cap Tools\\Cap Tools.exe" "C:\\a folder\\app\\worker.cjs"');
  const program=Buffer.from(args.at(-1),'base64').toString('utf16le');
  assert.match(program,/KILL_ON_JOB_CLOSE/);
  assert.ok(program.indexOf('if (!AssignProcessToJobObject')<program.indexOf('if (!CreateProcessW'));
});
test('POSIX signals are scoped to the worker group ID and never fall back to a PID scan',()=>{
  const calls=[];
  assert.equal(signalManaged({pid:2437},'SIGKILL','linux',(...a)=>calls.push(a)),true);
  assert.deepEqual(calls,[[-2437,'SIGKILL']]);
  assert.equal(signalManaged({pid:2437},'SIGKILL','linux',()=>{throw Object.assign(Error(),{code:'ESRCH'});}),true);
  assert.equal(signalManaged({pid:2437},'SIGKILL','linux',()=>{throw Object.assign(Error(),{code:'EPERM'});}),false);
});
test('uncertain cancellation stays interrupted; queued siblings do not start',async()=>{
  const rows=new Map(),starts=[];let seq=0,release;
  const queue=new RunQueue({store:{
    begin(){const id=String(++seq);rows.set(id,'queued');return id;}, starting(){},running(){},stopping(){},
    finish(id,status){rows.set(id,status);}
  },run:async({value},job)=>{
    starts.push(value);job.running();
    if(value==='unsafe'){
      job.control.cancel=()=>true;await new Promise(r=>{release=r;});
      return {status:'interrupted',reason:'cleanup-unconfirmed',error:'未确认'};
    }
    return {status:'succeeded',data:{}};
  }});
  const p={id:'x'},a=queue.enqueue(p,'run',{value:'unsafe'}),b=queue.enqueue(p,'run',{value:'skip'}),c=queue.enqueue({id:'y'},'run',{value:'ok'});
  await delay(0);assert.equal(queue.cancel(a),true);release();
  await delay(15);
  assert.deepEqual(starts,['unsafe','ok']);
  assert.equal(rows.get(a),'interrupted');assert.equal(rows.get(b),'interrupted');assert.equal(rows.get(c),'succeeded');
  assert.throws(()=>queue.enqueue(p,'run',{}),/未确认/);
});
