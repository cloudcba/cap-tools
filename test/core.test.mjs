import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, cp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Catalog, inspect, safePath } from '../app/catalog.mjs';
import { execute, pythonStatus } from '../app/runner.mjs';
import { RunQueue, rejectedOutput } from '../app/queue.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const repo=resolve(import.meta.dirname,'..');
const sample=kind=>join(repo,'examples',kind);
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'cap-tools-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}
function js({entry,input,workDir,timeout=9000,control={}}) {
  return execute({runtime:{type:'javascript'},wrapper:join(repo,'app','js-wrapper.cjs'),entry,input,workDir,timeout,control,onLog:()=>{},onProgress:()=>{}});
}

test('directory import requires an independent page; SQLite retains versions, flags and history', async t=>{
  const root=await fixture(t),data=join(root,'appdata'),copy=join(root,'third');
  await cp(sample('file-rename'),copy,{recursive:true});
  const edit=async overrides=>{const m=JSON.parse(await readFile(join(copy,'plugin.json'),'utf8'));await writeFile(join(copy,'plugin.json'),JSON.stringify({...m,...overrides}));};
  await edit({id:'test.third-tool',name:'Third tool',version:'1.0.0'});
  let store=await new Catalog(data).open();t.after(()=>{if(store.db.isOpen)store.db.close();});
  assert.equal(await store.import(copy,{confirm:async()=>false}),null);
  assert.equal(store.list().length,0);
  const p=await store.import(copy);
  assert.equal(p.manifest.ui.entry,'ui/index.html');
  assert.equal((await store.import(copy)).id,p.id);
  await writeFile(join(copy,'ui','extra.js'),'export const changed = true;');
  await assert.rejects(()=>store.import(copy),/相同版本/);
  await edit({version:'1.1.0'});
  assert.equal((await store.import(copy)).active,'1.1.0');
  assert.equal(store.activate(p.id,'1.0.0').active,'1.0.0');
  const {commands}=JSON.parse(await readFile(join(copy,'plugin.json'),'utf8'));
  await edit({version:'2.0.0',storage:{sqlite:true,schemaVersion:1},commands:commands.map(({automation,...command})=>command)});
  await assert.rejects(()=>store.import(copy),/SQLite/);
  store.setFlag(p.id,'favorite',true);store.setSetting('plugin-prefs:'+p.id,'{"prefix":"A-"}');
  const run=store.begin(p,'preview');store.starting(run);store.running(run);
  assert.equal(store.record(run,'other'),null);
  store.db.close();store=await new Catalog(data).open();
  assert.equal(store.get(p.id).favorite,true);
  assert.equal(store.record(run,p.id).status,'interrupted');
  assert.equal(store.versions(p.id).length,2);
  assert.deepEqual(JSON.parse(store.getSetting('plugin-prefs:'+p.id)),{prefix:'A-'});
  await rm(join(copy,'ui','index.html'));await assert.rejects(()=>inspect(copy),/独立 HTML/);
});
test('plugin paths reject traversal and reserved or case-conflicting file names', async t=>{
  const root=await fixture(t);
  for(const n of ['../out','ui/CON.txt','ui/a:stream','ui/B.','ui\\bad','/absolute','ui//x'])assert.throws(()=>safePath(root,n));
  if(process.platform!=='win32'){
    const copy=join(root,'plugin');await cp(sample('file-rename'),copy,{recursive:true});
    await symlink(join(copy,'main.mjs'),join(copy,'link.mjs'));
    await assert.rejects(()=>inspect(copy),/链接/);
  }
});
test('targeted update rejects a different plugin and preserves staged versions',async t=>{
  const root=await fixture(t),copy=join(root,'plugin'),store=await new Catalog(join(root,'data')).open();
  await cp(sample('file-rename'),copy,{recursive:true});
  try{
  const path=join(copy,'plugin.json'),manifest=JSON.parse(await readFile(path,'utf8'));
  await store.import(copy);
  await assert.rejects(()=>store.import(sample('json-formatter'),{expectedId:manifest.id}),/不匹配/);
  await assert.rejects(()=>store.import(copy,{expectedId:manifest.id}),/当前版本/);
  await writeFile(path,JSON.stringify({...manifest,version:'9.0.0'}));
  assert.equal((await store.import(copy,{expectedId:manifest.id})).active,'9.0.0');
  store.activate(manifest.id,manifest.version);
  const existing=await store.import(copy,{expectedId:manifest.id});
  assert.equal(existing.active,manifest.version);assert.equal(existing.stagedVersion,'9.0.0');
  }finally{store.db.close();}
});
test('safe ZIP import and rejection of entries outside plugin root',async t=>{
  const python=await pythonStatus(); if(!python.ok){t.skip(python.error);return;}
  const root=await fixture(t), archive=join(root,'sample.zip'), bad=join(root,'bad.zip');
  execFileSync(python.path,['-I','-c',`import sys,zipfile,pathlib
root=pathlib.Path(sys.argv[1])
with zipfile.ZipFile(sys.argv[2],"w") as z:
 for p in root.rglob("*"):
  if p.is_file(): z.write(p,p.relative_to(root).as_posix())
with zipfile.ZipFile(sys.argv[3],"w") as z: z.writestr("../outside.txt","bad")
`,sample('file-rename'),archive,bad]);
  const cat=await new Catalog(join(root,'data')).open();t.after(()=>cat.db.close());
  assert.equal((await cat.import(archive)).id,'local.file-rename');
  await assert.rejects(()=>cat.import(bad));
  await assert.rejects(()=>readFile(join(root,'outside.txt')));
});
test('renamer uses a real isolated JS run, refuses stale previews and never overwrites',async t=>{
  const root=await fixture(t),entry=join(sample('file-rename'),'main.mjs');
  const input={directory:root,prefix:'new-'},run=more=>js({entry,workDir:root,input:{...input,...more}});
  await writeFile(join(root,'订单.txt'),'original');
  const first=await run({});assert.equal(first.status,'succeeded',first.error);assert.equal(first.data.count,1);
  assert.deepEqual(await readdir(root),['订单.txt']);
  await writeFile(join(root,'new-订单.txt'),'existing');
  const stale=await run({proof:first.data.proof});assert.equal(stale.status,'failed');
  assert.equal(await readFile(join(root,'new-订单.txt'),'utf8'),'existing');
  await rm(join(root,'new-订单.txt'));
  const after=await run({});const result=await run({proof:after.data.proof});
  assert.equal(result.status,'succeeded',result.error);assert.equal(result.data.renamed,1);
  assert.equal(await readFile(join(root,'new-订单.txt'),'utf8'),'original');
  await assert.rejects(()=>readFile(join(root,'订单.txt')));
});
test('runner distinguishes cancel and timeout from success', async t=>{
  const root=await fixture(t),entry=join(root,'slow.mjs');
  await writeFile(entry,'export async function run(){return new Promise(r=>setTimeout(()=>r({ok:true}),3000))}');
  const time=await js({entry,workDir:root,input:{},timeout:100});
  assert.equal(time.status,'timed_out');
  const control={}; const started=js({entry,workDir:root,input:{},control});control.cancel();assert.equal((await started).status,'cancelled');
});
test('Excel tool transforms a real workbook, retains blank values and persists its own SQLite data',async t=>{
  const python=await pythonStatus(['openpyxl']); if(!python.ok){t.skip(python.error);return;}
  const root=await fixture(t), inputFile=join(root,'原件.xlsx'),dbPath=join(root,'plugin.sqlite');
  execFileSync(python.path,['-I','-c',`from openpyxl import Workbook
import sys
w=Workbook();s=w.active;s.append(["订单","数量"]);s.append(["A","7.9"]);s.append([None,None]);s.append(["B",None]);s.append(["C","错误"]);w.save(sys.argv[1])`,inputFile]);
  const before=await readFile(inputFile);
  const out=await execute({runtime:{type:'python',path:python.path},wrapper:join(repo,'app','py-wrapper.py'),entry:join(sample('excel-cleaner'),'main.py'),input:{inputFile,sheetName:'',columns:'数量',dropEmpty:true},workDir:root,dbPath,timeout:15000,control:{},onLog:()=>{},onProgress:()=>{}});
  assert.equal(out.status,'succeeded',out.error);
  assert.deepEqual(out.data.rows,[['A','7'],['B',''],['C','错误']]);
  assert.equal(out.data.invalid,1);assert.equal(out.data.removedRows,1);
  assert.deepEqual(await readFile(inputFile),before);
  assert.equal(execFileSync(python.path,['-I','-c','import sys; from openpyxl import load_workbook; print(load_workbook(sys.argv[1]).active["B2"].value)',out.data.outputFile],{encoding:'utf8'}).trim(),'7');
  const db=new DatabaseSync(dbPath);try{assert.equal(db.prepare('SELECT COUNT(*) count FROM cleaning_summary').get().count,1);}finally{db.close();}
});

test('Excel detects cross-sheet formula shift and flags loss of formula values in numeric-only copy',async t=>{
  const python=await pythonStatus(['openpyxl']);if(!python.ok){t.skip(python.error);return;}
  const root=await fixture(t), inputFile=join(root,'公式原件.xlsx'),dbPath=join(root,'plugin.sqlite');
  execFileSync(python.path,['-I','-c',`from openpyxl import Workbook
from zipfile import ZipFile
from io import BytesIO
import sys
w=Workbook();s=w.active;s.title="Orders";s.append(["订单","数量"]);s.append(["A",7.9]);s["A4"]="B";s["B4"]=13
w.create_sheet("Summary")["B2"]="=Orders!B2*2"
raw=BytesIO();w.save(raw)
with ZipFile(raw) as src, ZipFile(sys.argv[1],"w") as dst:
 for p in src.infolist():
  b=src.read(p)
  if p.filename=="xl/worksheets/sheet2.xml":
   b=b.replace(b"<f>Orders!B2*2</f><v></v>",b"<f>Orders!B2*2</f><v>15.8</v>")
  dst.writestr(p,b)
`,inputFile]);
  const before=await readFile(inputFile);
  const run=dropEmpty=>execute({runtime:{type:'python',path:python.path},wrapper:join(repo,'app','py-wrapper.py'),entry:join(sample('excel-cleaner'),'main.py'),input:{inputFile,sheetName:'Orders',columns:'数量',dropEmpty},workDir:root,dbPath,timeout:15000,control:{},onLog:()=>{},onProgress:()=>{}});
  const blocked=await run(true);assert.equal(blocked.status,'failed');assert.match(blocked.error,/关闭「删除全空行」/);
  const out=await run(false);assert.equal(out.status,'succeeded',out.error);assert.equal(out.data.requiresRecalculation,true);
  execFileSync(python.path,['-I','-c',`import sys
from openpyxl import load_workbook
assert load_workbook(sys.argv[1],data_only=True)["Summary"]["B2"].value==15.8
w=load_workbook(sys.argv[2]);assert w["Orders"]["B2"].value==7 and w["Orders"]["B4"].value==13
assert w["Summary"]["B2"].value=="=Orders!B2*2"
assert load_workbook(sys.argv[2],data_only=True)["Summary"]["B2"].value is None
`,inputFile,out.data.outputFile]);
  assert.deepEqual(await readFile(inputFile),before);
});


test('rejected result warns before retry and does not imply real plugin SQLite was rolled back',async t=>{
  const root=await fixture(t), catalog=await new Catalog(join(root,'data')).open();
  t.after(()=>catalog.db.close());
  const dbPath=join(root,'business.sqlite'), py=await pythonStatus();
  const modules={
    javascript:`export function run(input,{db}){db.exec('CREATE TABLE IF NOT EXISTS ledger(id TEXT PRIMARY KEY)');db.prepare('INSERT INTO ledger VALUES(?)').run(input.id);return {count:input.count};}`,
    python:`def run(input,ctx):
    ctx.db.execute('CREATE TABLE IF NOT EXISTS ledger(id TEXT PRIMARY KEY)')
    ctx.db.execute('INSERT INTO ledger VALUES(?)',(input['id'],))
    return {'count':input['count']}
`
  };
  const queue=new RunQueue({store:catalog,run:async({kind,entry,input},job)=>{
    if(input.id==='not-started')throw Error('准备失败');
    job.running();
    const r=await execute({runtime:{type:kind,path:py.path},wrapper:join(repo,'app',kind==='python'?'py-wrapper.py':'js-wrapper.cjs'),
      entry,input,workDir:root,dbPath,timeout:5000,control:job.control,onProgress:()=>{},onLog:()=>{}});
    return r.status==='succeeded'&&typeof r.data.count!=='number'?rejectedOutput(true):r;
  }});
  const plugin={id:'test.ledger',active:'1.0.0'};
  for(const kind of ['javascript','python']){
    await t.test(kind,async t=>{
      if(kind==='python'&&!py.ok){t.skip(py.error);return;}
      const entry=join(root,kind==='python'?'ledger.py':'ledger.mjs');
      await writeFile(entry,modules[kind]);
      const submit=(id,count)=>queue.enqueue(plugin,'run',{kind,entry,input:{id,count}});
      const invalid=submit(kind+'-bad','bad'),valid=submit(kind+'-ok',1),before=submit('not-started',1);
      for(let i=0;queue.size&&i<160;i++)await delay(25);
      assert.equal(queue.size,0);
      assert.equal(catalog.record(invalid).status,'failed');
      assert.match(catalog.record(invalid).error,/数据库或文件可能已改变.*再运行/);
      assert.equal(catalog.record(valid).status,'succeeded');
      assert.match(catalog.record(before).error,/准备失败/);
      const db=new DatabaseSync(dbPath,{readOnly:true});try{
        const ids=db.prepare('SELECT id FROM ledger').all().map(x=>x.id);
        assert.ok(ids.includes(kind+'-bad'));assert.ok(ids.includes(kind+'-ok'));assert.ok(!ids.includes('not-started'));
      }finally{db.close();}
    });
  }
});

test('Python runner drains inherited pipes and escalates when a direct worker ignores SIGTERM',async t=>{
  if(process.platform==='win32'){t.skip('POSIX signal and inherited descriptor test');return;}
  const py=await pythonStatus();if(!py.ok){t.skip(py.error);return;}
  const root=await fixture(t),entry=join(root,'child.py'),wrapper=join(repo,'app','py-wrapper.py');
  const run=timeout=>execute({runtime:{type:'python',path:py.path},entry,wrapper,input:{},workDir:root,timeout,control:{},onLog:()=>{},onProgress:()=>{}});
  await writeFile(entry,`import subprocess,sys
def run(input,ctx):
    subprocess.Popen([sys.executable,'-c','import time; time.sleep(4)'])
    return {'ok':True}
`);
  let begun=Date.now();
  assert.deepEqual(await run(2500),{status:'succeeded',data:{ok:true}});
  assert.ok(Date.now()-begun<3300,'must not wait for an unrelated inherited pipe');
  await writeFile(entry,`import signal,time
def run(input,ctx):
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    time.sleep(4)
    return {'ok':True}
`);
  begun=Date.now();
  assert.equal((await run(250)).status,'timed_out');
  assert.ok(Date.now()-begun<3300,'must not wait for the unresponsive direct worker');
});
