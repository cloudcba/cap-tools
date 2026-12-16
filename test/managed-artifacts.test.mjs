import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,link,mkdir,mkdtemp,readFile,rm,symlink,truncate,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {managedFileName,readManagedFile,stageManagedInput,managedRunDir,MAX_MANAGED_FILE} from '../app/managed-artifacts.mjs';
import {Automation} from '../app/automation.mjs';
import {AutomationBridge} from '../app/automation-bridge.mjs';
import {Catalog,inspect} from '../app/catalog.mjs';
import {RunQueue} from '../app/queue.mjs';
import {execute,pythonStatus} from '../app/runner.mjs';

const repo=resolve(import.meta.dirname,'..');
const delay=()=>new Promise(resolve=>setTimeout(resolve,20));
const input={columns:['订单','状态','数量'],rows:[['SO-1','=1+1',4],['SO-2','含有,逗号',0]]};
const csv='local.structured-csv',xlsx='local.csv-to-xlsx';
const runId='12345678-1234-1234-1234-123456789abc';

test('file handoff only accepts bounded ordinary basenames, stages fresh bytes and ignores paths supplied by a caller',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cap-managed-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const one=join(root,'runs',runId),two=join(root,'next');await mkdir(one,{recursive:true});await mkdir(two);
  for(const name of ['/tmp/a.csv','../a.csv','C:\\Temp\\a.csv','a.csv:ads','nested/a.csv','CON.csv','x.'])
    assert.throws(()=>managedFileName(name),/安全文件名/);
  await assert.rejects(managedRunDir(root,'../not-a-run'),/无效/);assert.equal(await managedRunDir(root,runId),one);
  await writeFile(join(one,'report.csv'),'field\r\n你好\r\n');
  const {bytes,name}=await readManagedFile(one,'report.csv');
  const command={automation:{inputContract:{field:'csvFile',transport:'file'}}};
  await assert.rejects(stageManagedInput(command,{csvFile:name},null,two),/只接受/);
  await assert.rejects(stageManagedInput(command,{csvFile:'other.csv'},{bytes,name},two),/只接受/);
  await stageManagedInput(command,{csvFile:name},{bytes,name},two);
  await assert.rejects(stageManagedInput(command,{csvFile:name},{bytes,name},two),{code:'EEXIST'});
  await writeFile(join(one,'report.csv'),'changed at source');
  assert.equal(await readFile(join(two,'report.csv'),'utf8'),'field\r\n你好\r\n');
  if(process.platform!=='win32'){
    await symlink(join(one,'report.csv'),join(one,'symbolic.csv'));
    await assert.rejects(readManagedFile(one,'symbolic.csv'),/单链接/);
    await link(join(one,'report.csv'),join(one,'hard.csv'));
    await assert.rejects(readManagedFile(one,'hard.csv'),/单链接/);
  }
  await writeFile(join(one,'huge.csv'),'');await truncate(join(one,'huge.csv'),MAX_MANAGED_FILE+1);
  await assert.rejects(readManagedFile(one,'huge.csv'),/8 MiB/);
});

function cli(root,args,data){
  return new Promise((yes,no)=>{
    const child=spawn(process.execPath,[join(repo,'cli','cap-tools.mjs'),'--data-dir',root,...args],{stdio:['pipe','pipe','pipe']});
    let out='',err='';child.stdout.on('data',x=>out+=x);child.stderr.on('data',x=>err+=x);
    child.stdin.on('error',()=>{});child.stdin.end(data===undefined?'':JSON.stringify(data));
    child.on('error',no);child.on('close',code=>code?no(Error(err)):yes(JSON.parse(out)));
  });
}
async function end(auto,id){
  for(let i=0;i<600;i++){
    const r=auto.status(id,null,{result:true});if(!['queued','running','stopping'].includes(r.status))return r;
    await delay();
  }
  throw Error('运行没有按期完成');
}
test('real CLI, processes and SQLite pass managed JS CSV to a Python XLSX plugin; standalone Python commands also schedule',async t=>{
  const py=await pythonStatus();if(!py.ok){t.skip('需要 Python 3.10+');return;}
  const root=await mkdtemp(join(tmpdir(),'cap-tabular-'));
  const catalog=await new Catalog(join(root,'catalog')).open();
  let bridge;
  t.after(async()=>{await bridge?.stop();catalog.db.close();await rm(root,{recursive:true,force:true});});
  const started=[];
  const queue=new RunQueue({store:catalog,async run({p,command,data,check,managed},job){
    check();
    const r=p.bundle.manifest.runtime, workDir=await managedRunDir(catalog.root,job.id,{create:true});
    await stageManagedInput(command,data,managed,workDir);
    assert.equal(job.running(),true);started.push({id:job.id,plugin:p.id,managed:managed?.name});
    const result=await execute({runtime:{type:r.type,path:py.path},entry:join(p.root,r.entry),input:data,workDir,
      wrapper:join(repo,'app',r.type==='python'?'py-wrapper.py':'js-wrapper.cjs'),timeout:12000,control:job.control});
    if(result.status==='succeeded'){
      assert.ok(command.outputValidator(result.data));
      const o=command.automation?.outputContract;
      if(o?.transport==='file')await readManagedFile(workDir,result.data[o.field]);
    }
    return result;
  }});
  let now=Date.UTC(2026,0,1);const auto=new Automation(catalog,queue,{clock:()=>now,wait:delay});
  bridge=new AutomationBridge(catalog.root,x=>auto.dispatch(x));await bridge.start();
  for(const n of ['structured-csv','csv-to-xlsx'])await catalog.import(join(repo,'examples',n));

  const fixture=join(root,'standalone-python');
  await cp(join(repo,'examples','json-normalizer'),fixture,{recursive:true});
  const f=join(fixture,'plugin.json'),m=JSON.parse(await readFile(f,'utf8'));
  m.id='local.python-fixture';m.runtime={type:'python',entry:'simple.py',export:'run'};m.commands=m.commands.slice(0,1);m.commands[0].automation={};
  await writeFile(f,JSON.stringify(m));await writeFile(join(fixture,'simple.py'),"def run(args, ctx):\n    return {'formatted': args['text']}\n");
  await catalog.import(fixture);
  // A Python package with unmanaged declared dependencies is still not eligible.
  await writeFile(f,JSON.stringify({...m,runtime:{...m.runtime,modules:['unknown_external_dependency']}}));
  await assert.rejects(inspect(fixture),/标准库或已锁定/);

  for(const x of auto.commands())auto.grant(x.plugin,x.command,x.version,x.digest,true);
  const desc=await cli(catalog.root,['describe',xlsx,'convert']);
  assert.equal(desc.runtime,'python');assert.equal(desc.cliRunnable,false);assert.equal(desc.cliCsvSource,true);
  const link=await cli(catalog.root,['check-link',csv+'/export-csv',xlsx+'/convert']);
  assert.equal(link.kind,'file');assert.equal(link.type,'tabular.csv');
  await assert.rejects(cli(catalog.root,['run',xlsx,'convert'],{csvFile:'anything.csv'}),/需要托管 CSV.*--csv-file/);
  const flow=await auto.createVerifiedFlow('生成 Excel',csv+'/export-csv',xlsx+'/convert');
  const {id}=await cli(catalog.root,['flow',flow],input);
  const result=await end(auto,id);assert.equal(result.status,'succeeded',result.note);
  assert.deepEqual(started.slice(0,2).map(x=>x.plugin),[csv,xlsx]);
  assert.ok(started[1].managed?.endsWith('.csv'));
  const xlsxName=result.result.xlsxFile;
  assert.ok(xlsxName?.endsWith('.xlsx'));
  const workbook=(await readManagedFile(await managedRunDir(catalog.root,started[1].id),xlsxName)).path;
  const check=await promisify(execFile)(py.path,['-I','-c',`
import sys, zipfile
import xml.etree.ElementTree as E
with zipfile.ZipFile(sys.argv[1]) as f:
    assert f.testzip() is None
    assert {'[Content_Types].xml','xl/workbook.xml','xl/worksheets/sheet1.xml'} <= set(f.namelist())
    root = E.fromstring(f.read('xl/worksheets/sheet1.xml'))
    ns = {'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
    assert "'=1+1" in [n.text for n in root.findall('.//s:t', ns)]
    assert len(root.findall('.//s:row', ns)) == 3
    assert not root.findall('.//s:f', ns)
`,workbook]);
  assert.equal(check.stderr,'');
  assert.equal(catalog.records(xlsx)[0].managedFile,xlsxName);

  const inbound=join(root,'测试 转换.csv');
  await writeFile(inbound,'订单,数量\n0001,2\n','utf8');
  auto.setPluginCliEnabled(xlsx,false);
  await assert.rejects(cli(catalog.root,['run',xlsx,'convert','--csv-file',inbound],{}),/CLI 调用已关闭/);
  auto.setPluginCliEnabled(xlsx,true);
  const conversion=await cli(catalog.root,['run',xlsx,'convert','--csv-file',inbound],{});
  const converted=await end(auto,conversion.id);
  assert.equal(converted.status,'succeeded',converted.note);
  assert.match(converted.result.xlsxFile,/\.xlsx$/);

  const script='local.python-fixture',args={text:'[1,2]'};
  const standalone=await cli(catalog.root,['run',script,'format'],args);
  assert.equal((await end(auto,standalone.id)).result.formatted,args.text);
  const plan=await auto.createCommandPlan({name:'Python 插件预约',plugin:script,command:'format',minutes:1,input:args});
  assert.equal((await end(auto,auto.runCommandPlan(plan))).status,'succeeded');
  auto.enableCommandPlan(plan,true);now+=60000;auto.tick();
  const timed=auto.commandPlanRuns().find(x=>x.schedule===plan&&x.source==='schedule');
  assert.ok(timed);assert.equal((await end(auto,timed.id)).result.formatted,args.text);
});
