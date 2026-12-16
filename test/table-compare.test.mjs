import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, mkdir, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {inspect} from '../app/catalog.mjs';
import {execute} from '../app/runner.mjs';
import {matchHandoff,automationPorts} from '../app/plugin-contract.mjs';
import {parse,cleanTable,diffTables,encodeExport} from '../examples/table-compare/table.mjs';
import {run} from '../examples/table-compare/main.mjs';

const root=fileURLToPath(new URL('../examples/table-compare/',import.meta.url));
const wrapper=fileURLToPath(new URL('../app/js-wrapper.cjs',import.meta.url));

test('CSV preserves textual keys, quoted commas, escaped quotes and embedded newlines',()=>{
  const table=parse('\uFEFF编号,备注,金额\r\n0001,"买家,\n""加急""",-12.50\r\n\r\n');
  assert.deepEqual(table,{headers:['编号','备注','金额'],rows:[['0001','买家,\n"加急"','-12.50'],['','','']]});
  assert.throws(()=>parse('a,b\n1,"unfinished'),/未闭合/);
  assert.throws(()=>parse('a,b\n1,x"'),/引号/);
  assert.throws(()=>parse('a,b\n1,x,y'),/列数/);
  assert.throws(()=>parse('a,a\n1,2'),/重名/);
  assert.throws(()=>parse('a,b\n1,hi\x01'),/控制字符/);
});
test('cleaning options are independent; duplicates retain first occurrence',()=>{
  const table=parse('order_id,amount\n 0001,12\n0001,12\n,\n0002,4\n');
  const result=cleanTable(table,{dedupe:true});
  assert.deepEqual(result,{headers:['order_id','amount'],rows:[['0001','12'],['0002','4']],inputRows:4,blankRows:1,duplicates:1,trimmedCells:1});
  assert.equal(cleanTable(table,{trim:false,dedupe:true}).rows.length,3);
  assert.equal(cleanTable(table,{removeBlank:false}).rows.length,4);
});
test('diff aligns by header name, records schema differences and batches fields without overcounting keys',()=>{
  const first=parse('编号,名称,数量,旧列\n0001,A,2,old\n0002,B,3,\n0003,C,4,\n');
  const second=parse('数量,名称,编号,新列\n5,A2,0001,\n3,B,0002,\n8,D,0004,\n');
  const result=diffTables(first,second,'编号');
  assert.deepEqual(result.counts,{added:1,removed:1,changed:1,unchanged:1});
  assert.deepEqual(result.addedHeaders,['新列']);
  assert.deepEqual(result.removedHeaders,['旧列']);
  assert.deepEqual(result.report,[
    ['变更','0001','名称','A','A2'],['变更','0001','数量','2','5'],['变更','0001','旧列','old',''],
    ['缺失','0003','','',''],['新增','0004','','','']
  ]);
  assert.throws(()=>diffTables(first,parse('编号,名称\n0002,B\n 0002,C\n'),'编号'),/重复主键/);
  assert.throws(()=>diffTables(first,parse('编号,名称\n ,B\n'),'编号'),/主键为空/);
});
test('CSV output protects formula-like text without changing literal negative decimals',()=>{
  const output = encodeExport(['列1','列2','列3'],[ ['=1+2','-123.45',' \uFF20cmd'],['0001','A,B','She said "Hi"'] ]);
  assert.equal(output.protectedCells,2);
  assert.deepEqual(parse(output.text).rows,[["'=1+2",'-123.45',"' \uFF20cmd"],['0001','A,B','She said "Hi"']]);
  assert.throws(()=>encodeExport(['订单号'],[['+A01'],["'+A01"]],{preserveText:true}),/第 2 条记录第 1 列.*改写/);
  assert.throws(()=>encodeExport(['=名称'],[['0001']],{preserveText:true}),/第 1 条记录第 1 列.*改写/);
  assert.deepEqual(parse(encodeExport(['订单号','金额'],[["'+A01",'-12.50']],{preserveText:true}).text).rows,[["'+A01",'-12.50']]);
  assert.throws(()=>encodeExport(['=x',"'=x"],[]),/重名/);
});
test('real runner validates command inputs, generates files and checks the managed CSV handoff',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cap-table-compare-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const first=join(dir,'first.csv'),second=join(dir,'second.csv');
  await writeFile(first,'order_id,数量\n0001,1\n0002,3\n');
  await writeFile(second,'order_id,数量\n0001,2\n0002,3\n0003,4\n');
  const bundle=await inspect(root);
  const structured=await inspect(fileURLToPath(new URL('../examples/structured-csv/',import.meta.url)));
  assert.equal(matchHandoff(automationPorts(structured.commands.get('export-csv').automation),
    automationPorts(bundle.commands.get('clean-managed').automation)).tag,'file:tabular.csv@1');
  async function command(id,input,workDir){
    const {inputValidator,outputValidator}=bundle.commands.get(id);
    assert.equal(inputValidator(input),true);
    const result=await execute({runtime:bundle.manifest.runtime,entry:join(root,'main.mjs'),wrapper,input,workDir,timeout:10000});
    assert.equal(result.status,'succeeded',result.error);
    assert.equal(outputValidator(result.data),true,JSON.stringify(outputValidator.errors));
    return result.data;
  }
  const scanned=await command('inspect',{first},dir);
  assert.deepEqual(scanned,{headers:['order_id','数量'],rows:2});
  const diff=await command('compare',{first,second,key:'order_id'},dir);
  assert.deepEqual(diff.counts,{added:1,removed:0,changed:1,unchanged:1});
  assert.equal(diff.outputFile,join(dir,'table-differences.csv'));
  assert.match(await readFile(diff.outputFile,'utf8'),/变更,0001,数量,1,2/);
  const clean=await command('clean',{first},dir);
  assert.deepEqual(clean.preview,[['0001','1'],['0002','3']]);
  assert.equal(await readFile(first,'utf8'),'order_id,数量\n0001,1\n0002,3\n');
  const managed=join(dir,'managed');
  await mkdir(managed);
  await writeFile(join(managed,'records.csv'),'order_id,数量\n 0001, 7\n 0001, 7\n');
  const result=await command('clean-managed',{csvFile:'records.csv',dedupe:true},managed);
  assert.equal(result.csvFile,'cleaned-orders.csv');
  assert.equal(result.rows,1);
  assert.equal(result.duplicates,1);
  assert.match(await readFile(join(managed,result.csvFile),'utf8'),/\r\n0001,7\r\n/);
  await writeFile(join(managed,'unsafe.csv'),"order_id,amount\n+A01,10\n'+A01,15");
  await rm(join(managed,'cleaned-orders.csv'));
  await assert.rejects(run({mode:'clean-managed',csvFile:'unsafe.csv'},{workDir:managed}),/不会|未生成交接文件/);
  await assert.rejects(readFile(join(managed,'cleaned-orders.csv')), {code:'ENOENT'});
  await assert.rejects(run({mode:'clean-managed',csvFile:'../first.csv'},{workDir:managed}),/托管/);
  if(process.platform!=='win32'){
    await symlink(first,join(managed,'link.csv'));
    await assert.rejects(run({mode:'clean-managed',csvFile:'link.csv'},{workDir:managed}),/托管目录/);
  }
});
