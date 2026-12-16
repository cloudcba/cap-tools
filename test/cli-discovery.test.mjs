import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,mkdir,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {spawn} from 'node:child_process';import {AutomationBridge} from '../app/automation-bridge.mjs';
const cli=resolve(import.meta.dirname,'../cli/cap-tools.mjs');
function call(args,env){return new Promise((resolve,reject)=>{const p=spawn(process.execPath,[cli,...args],{env:{...process.env,...env,CAP_TOOLS_DATA_DIR:''},stdio:['ignore','pipe','pipe']});let out='',err='';p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);p.on('error',reject);p.on('close',code=>resolve({code,out,err}));});}
test('CLI locates the installed cap-tools directory and reports ambiguous active workspaces',async t=>{
 if(process.platform==='darwin')return t.skip('uses the macOS user home');
 const root=await mkdtemp(join(tmpdir(),'cap-cli-discovery-')),dir=join(root,'cap-tools'),other=join(root,'Cap Tools');await mkdir(dir);await mkdir(other);
 const dispatch=async req=>req.op==='capabilities'?{protocol:2,runReceipt:{version:1}}:[];
 const a=new AutomationBridge(dir,dispatch),b=new AutomationBridge(other,dispatch);
 t.after(async()=>{await a.stop();await b.stop();await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 const env=process.platform==='win32'?{APPDATA:root}:{XDG_CONFIG_HOME:root};await a.start();
 let r=await call(['doctor','--json'],env);assert.equal(r.code,0);assert.equal(JSON.parse(r.out).connected,true);
 await b.start();r=await call(['doctor','--json'],env);assert.equal(r.code,2);assert.equal(JSON.parse(r.out).error.code,'AMBIGUOUS_DATA_DIR');
 r=await call(['--data-dir',dir,'doctor','--json'],env);assert.equal(r.code,0);assert.equal(JSON.parse(r.out).ok,true);
 r=await call(['--version'],env);assert.equal(r.code,0);assert.match(r.out,/^\d+\.\d+\.\d+/);
});
test('doctor distinguishes authorized CSV consumers from missing grants',async t=>{
 const root=await mkdtemp(join(tmpdir(),'cap-cli-doctor-'));
 let commands=[{cliRunnable:false,desktopCsvSource:true}];
 const bridge=new AutomationBridge(root,async req=>req.op==='capabilities'?{protocol:2,runReceipt:{version:1}}:commands);
 t.after(async()=>{await bridge.stop();await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 await bridge.start();
 let r=await call(['--data-dir',root,'doctor','--json'],{});
 assert.equal(JSON.parse(r.out).next,'DESKTOP_CSV_REQUIRED');
 assert.equal(JSON.parse(r.out).authorization.csvConsumers,1);
 commands=[{cliRunnable:false,desktopCsvSource:false}];
 r=await call(['--data-dir',root,'doctor','--json'],{});
 assert.equal(JSON.parse(r.out).next,'WORKFLOW_REQUIRED');
});
