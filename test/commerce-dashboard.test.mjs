import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {inspect} from '../app/catalog.mjs';
import {execute} from '../app/runner.mjs';
import {pluginZip} from '../app/plugin-zip.mjs';
import {automationPorts,matchHandoff} from '../app/plugin-contract.mjs';
import {MAX_BYTES,dataset,filterRows,fromCsv,group,layout,summarize,demo} from '../examples/commerce-dashboard/ui/model.mjs';
import {buildSnapshot,loadPortableSnapshot,snapshotReceiptDigest,MAX_SNAPSHOT_BYTES} from '../examples/commerce-dashboard/ui/snapshot.mjs';
import {readFirstSheet} from '../examples/commerce-dashboard/ui/vendor/xlsx.mjs';

const example=fileURLToPath(new URL('../examples/commerce-dashboard/',import.meta.url));
const fixture=`订单号,订单日期,店铺,渠道,商品,销售额,退款额
0001,2026-11-26,A,SHEIN,A001,10.00,0
0001,2026-11-27,A,SHEIN,A002,15.00,5
0002,2026-11-26,A,SHEIN,A001,20.00,0
0001,2026-11-27,B,SHEIN,B001,60.00,0`;
function csv(text,currency='CNY'){
  const table=fromCsv(text);return dataset(table,layout(table).mapping,currency);
}
test('commerce dashboard sums exact minor units and applies the same scoped rows to drilldown and rankings',()=>{
  const data=csv(fixture);
  assert.deepEqual(summarize(data.rows,true),{sales:10500,refund:500,net:10000,orders:3});
  const selected=filterRows(data.rows,{store:'A'});
  assert.deepEqual(group(selected,'product'),[['A001',3000],['A002',1500]]);
  assert.deepEqual(summarize(selected,true),{sales:4500,refund:500,net:4000,orders:2});
  const focused=filterRows(data.rows,{store:'A',product:'A001',day:'2026-11-26'});
  assert.deepEqual(focused.map(r=>r.id),['0001','0002']);
  assert.deepEqual(summarize(focused,true),{sales:3000,refund:0,net:3000,orders:2});
  assert.deepEqual(filterRows(data.rows,{store:'A',product:'A002',day:'2026-11-26'}),[]);
  assert.deepEqual(demo(),demo());
});
test('commerce data rejects invalid dates and money; unmapped refund is not assumed to be zero',()=>{
  const noRefund=fixture.replace(/,退款额|,\d+$/gm,'');
  assert.deepEqual(summarize(csv(noRefund).rows,false),{sales:10500,refund:null,net:null,orders:3});
  assert.throws(()=>csv(fixture.replace('2026-11-26','2026-11-31')),/日期/);
  assert.throws(()=>csv(fixture.replace('10.00','-10.00')),/金额无效/);
  assert.throws(()=>csv(fixture.replace('10.00','10.23'),'JPY'),/金额无效/);
  assert.throws(()=>csv(fixture.replace('0\n','\n')),/金额无效/);
  assert.deepEqual(fromCsv('\uFEFFa,b\r\n"x,y","a""b\n3"'),[['a','b'],['x,y','a"b\n3']]);
  assert.throws(()=>fromCsv('a,"b'),/未闭合/);
  assert.throws(()=>fromCsv('a,"b"x'),/无效/);
});
test('commerce checks source currency before grouping or date filtering; legacy no-column files still work',()=>{
  const source=(a,b)=>`order_id,order_date,store,channel,product,sales,refund,币种
X1,2026-11-29,A,Demo,SKU,100,5,${a}
X2,2026-11-30,B,Demo,SKU,100,0,${b}`;
  const build=text=>buildSnapshot(text,'1'.repeat(64));
  assert.throws(()=>build(source('USD','EUR')),/币种.*不一致/);
  assert.throws(()=>csv(source('USD','EUR'),'USD'),/第 3 条记录.*币种.*不一致/);
  assert.throws(()=>build(source('CNY','')),/币种为空/);
  assert.throws(()=>build(source('CNY','CNY').replace('币种','币种,currency_code')),/多列币种/);
  assert.equal(build(source(' cny ','CNY')).summary.netMinor,19500);
  assert.equal(build(source('CNY','CNY').replace(/,币种|,CNY/g,'')).summary.netMinor,19500);
  const oneUsd=source('USD','EUR').split('\n').slice(0,2).join('\n');
  assert.equal(summarize(csv(oneUsd,'USD').rows,true).net,9500);
  assert.throws(()=>csv(oneUsd,'CNY'),/币种.*不一致/);
});
test('commerce XLSX reader handles inline text and rejects sparse oversized, error and formula cells before normalization',async()=>{
  const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const rns='http://schemas.openxmlformats.org/package/2006/relationships';
  const workbook=(inner,flag)=>pluginZip(Object.entries({
    '_rels/.rels':`<Relationships xmlns="${rns}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml':`<workbook xmlns="${ns}" xmlns:r="${rel}">${flag===undefined?'':`<workbookPr date1904="${flag}"/>`}<sheets><sheet name="订单" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':`<Relationships xmlns="${rns}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml':`<styleSheet xmlns="${ns}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="22"/></cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml':`<worksheet xmlns="${ns}"><sheetData>${inner}</sheetData></worksheet>`
  }).map(([path,xml])=>[path,Buffer.from(xml)]));
  assert.deepEqual(await readFirstSheet(workbook('<row r="1"><c r="A1" t="inlineStr"><is><t>订单号</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>0001</t></is></c></row>')),
    [['订单号'],['0001']]);
  for(const flag of ['1','true','0','false',undefined]){
    const serial=flag==='1'||flag==='true'?44838.78673611111:46300.78673611111;
    const rows=await readFirstSheet(workbook(`<row r="1"><c r="A1" s="1"><v>${serial}</v></c></row>`,flag));
    assert.equal(rows[0][0].toISOString(),'2026-10-05T18:52:54.000Z',String(flag));
    const table=[['订单号','订单日期','店铺','渠道','商品','销售额'],['0001',rows[0][0],'A','SHEIN','SKU','10.25']];
    const parsed=dataset(table,layout(table).mapping,'CNY');
    assert.equal(summarize(filterRows(parsed.rows,{day:'2026-10-05'}),false).sales,1025,String(flag));
  }
  await assert.rejects(readFirstSheet(workbook('<row r="999999999"/>')),/超出行数/);
  await assert.rejects(readFirstSheet(workbook('<row r="1"><c r="XFD1"/></row>')),/64 列/);
  await assert.rejects(readFirstSheet(workbook('<row r="1"><c r="A1"><f>1+1</f><v>2</v></c></row>')),/含公式/);
  await assert.rejects(readFirstSheet(workbook('<row r="1"><c r="A1" t="e"><v>#N\/A</v></c></row>')),/错误单元格/);
});
test('commerce summary runs through Cap Tools JS wrapper and declares compatible typed input',async t=>{
  const workDir=await mkdtemp(join(tmpdir(),'cap-commerce-test-'));
  t.after(()=>rm(workDir,{recursive:true,force:true}));
  await writeFile(join(workDir,'orders.csv'),fixture);
  const {commands}=await inspect(example);
  const c=commands.get('summarize-csv');
  const producer=(await inspect(fileURLToPath(new URL('../examples/structured-csv/',import.meta.url)))).commands.get('export-csv');
  assert.equal(matchHandoff(automationPorts(producer.automation),automationPorts(c.automation)).tag,'file:tabular.csv@1');
  const run=input=>execute({runtime:{type:'javascript'},wrapper:fileURLToPath(new URL('../app/js-wrapper.cjs',import.meta.url)),
    entry:join(example,'main.mjs'),input,workDir,timeout:8000});
  const input={csvFile:'orders.csv',from:'2026-11-26',to:'2026-11-26'};
  assert.ok(c.inputValidator(input));
  const good=await run(input);
  assert.equal(good.status,'succeeded',good.error);assert.ok(c.outputValidator(good.data));
  assert.deepEqual(good.data.summary,{currency:'CNY',sourceRows:4,matchedRows:2,salesMinor:3000,refundMinor:0,netMinor:3000,orders:2,
    range:['2026-11-26','2026-11-27'],from:'2026-11-26',to:'2026-11-26'});
  await writeFile(join(workDir,'mixed.csv'),`order_id,order_date,store,channel,product,sales,refund,currency
X1,2026-11-26,A,SHEIN,SKU,100,5,USD
X2,2026-11-27,A,SHEIN,SKU,100,0,EUR`);
  assert.match((await run({csvFile:'mixed.csv',currency:'USD',from:'2026-11-26',to:'2026-11-26'})).error,/币种.*不一致/);
  assert.match((await run({csvFile:'../orders.csv'})).error,/仅接受流程交接/);
  assert.match((await run({csvFile:'orders.csv',from:'2026-11-27',to:'2026-11-26'})).error,/日期范围无效/);
});

test('portable snapshot distinguishes same-file proof from local consistency and rejects tampering',async()=>{
  const sourceDigest='a'.repeat(64),original=buildSnapshot(fixture,sourceDigest),bytes=Buffer.from(JSON.stringify(original));
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const expected=JSON.stringify({fileArtifact:{type:'commerce.snapshot',version:1,sha256}});
  assert.equal(snapshotReceiptDigest(sha256.toUpperCase()),sha256);
  assert.equal((await loadPortableSnapshot(bytes,expected)).receiptMatched,true);
  assert.equal((await loadPortableSnapshot(bytes)).receiptMatched,false);
  assert.equal((await loadPortableSnapshot(bytes,'',null)).sha256,null);
  const changed=Buffer.from(JSON.stringify({...original,cleanedSha256:'b'.repeat(64)}));
  assert.equal((await loadPortableSnapshot(changed)).receiptMatched,false);
  await assert.rejects(loadPortableSnapshot(changed,expected),/回执摘要不一致/);
  await assert.rejects(loadPortableSnapshot(bytes,expected,null),/无法核对/);
  await assert.rejects(loadPortableSnapshot(bytes,JSON.stringify({type:'tabular.csv',version:1,sha256})),/不是 commerce/);
  await assert.rejects(loadPortableSnapshot(Buffer.alloc(MAX_SNAPSHOT_BYTES+1)),/8 MiB/);
  await assert.rejects(loadPortableSnapshot(Buffer.from(JSON.stringify({...original,cleanedSha256:[sourceDigest]}))),/不支持/);
  await assert.rejects(loadPortableSnapshot(Buffer.from(JSON.stringify({...original,summary:{...original.summary,orders:100}}))),/无法对上/);
});

test('producer rejects a projection too large for the reader, even when the input itself fits',()=>{
  const head='订单号,订单日期,店铺,渠道,商品,销售额,退款额\n';
  const row='a,2026-1-1,s,c,'+'货'.repeat(160)+',1,0\n';
  const input=head+row.repeat(Math.floor((MAX_BYTES-Buffer.byteLength(head))/Buffer.byteLength(row)));
  assert.ok(Buffer.byteLength(input)<=MAX_BYTES);
  assert.throws(()=>buildSnapshot(input,'0'.repeat(64)),/可重新打开的大小限制/);
});
