import {dataset,fromCsv,layout,summarize,MAX_BYTES} from './model.mjs';

const format='cap.commerce.snapshot@1';
const snapshotFields=['format','currency','cleanedSha256','csv','summary'];
const digest=/^[a-f0-9]{64}$/;
const artifactType='commerce.snapshot';
export const MAX_SNAPSHOT_BYTES=8*1024*1024;
const bytesOf=text=>new TextEncoder().encode(text).length;
function view(csv,currency){
  const table=fromCsv(csv),{mapping}=layout(table);
  if(currency!=='CNY'||mapping.refund===-1)throw Error('快照仅支持人民币和明确的退款额列（未退款填 0）。');
  const record=dataset(table,mapping,currency), {sales,refund,net,orders}=summarize(record.rows,true);
  return {record,summary:{rows:record.rows.length,orders,salesMinor:sales,refundMinor:refund,netMinor:net,currency}};
}
export function buildSnapshot(csv,cleanedSha256){
  if(typeof cleanedSha256!=='string'||!digest.test(cleanedSha256))throw Error('清洗文件摘要无效。');
  const {record,summary}=view(csv,'CNY');
  // Preserve only dimensions and measures used by the dashboard. The input
  // digest refers to the complete cleaned file, not this reporting projection.
  const quote=value=>'"'+String(value).replaceAll('"','""')+'"';
  const amount=n=>Math.floor(n/100)+'.'+String(n%100).padStart(2,'0');
  const rows=[['订单号','订单日期','店铺','渠道','商品','销售额','退款额'],
    ...record.rows.map(r=>[r.id,r.date,r.store,r.channel,r.product,amount(r.sales),amount(r.refund)])];
  const csvProjection=rows.map(r=>r.map(quote).join(',')).join('\n');
  if(bytesOf(csvProjection)>MAX_BYTES)throw Error('看板明细超出可重新打开的大小限制，请缩小输入范围。');
  return {format,currency:'CNY',cleanedSha256,csv:csvProjection,summary};
}
export function loadSnapshot(raw){
  if(typeof raw!=='string'||raw.length>MAX_SNAPSHOT_BYTES||bytesOf(raw)>MAX_SNAPSHOT_BYTES)throw Error('快照大小无效。');
  const s=JSON.parse(raw);
  if(!s||typeof s!=='object'||Object.keys(s).length!==snapshotFields.length||
    !snapshotFields.every(k=>Object.hasOwn(s,k))||s.format!==format||
    typeof s.cleanedSha256!=='string'||!digest.test(s.cleanedSha256)||typeof s.csv!=='string'||bytesOf(s.csv)>MAX_BYTES)
    throw Error('不支持的经营快照格式。');
  const {record,summary}=view(s.csv,s.currency);
  if(!s.summary||Object.keys(s.summary).length!==Object.keys(summary).length||
    !Object.entries(summary).every(([k,v])=>s.summary[k]===v))
    throw Error('经营指标和快照明细无法对上。');
  return {record,cleanedSha256:s.cleanedSha256};
}

export function snapshotReceiptDigest(value=''){
  const text=typeof value==='string'?value.trim():'';
  if(typeof value!=='string'||text.length>8192)throw Error('回执内容无效或太长。');
  if(!text)return null;
  const hex=text.toLowerCase();
  if(digest.test(hex))return hex;
  let receipt;
  try{receipt=JSON.parse(text);}catch{throw Error('请粘贴 CLI 回执 JSON 或 64 位 SHA-256。');}
  const file=receipt?.fileArtifact??receipt;
  if(file?.type!==artifactType||file.version!==1||typeof file.sha256!=='string'||!digest.test(file.sha256))
    throw Error('回执不是 commerce.snapshot@1，或没有有效的文件摘要。');
  return file.sha256;
}

export async function loadPortableSnapshot(bytes,receipt='',subtle=globalThis.crypto?.subtle){
  if(!(bytes instanceof Uint8Array)||bytes.length<1||bytes.length>MAX_SNAPSHOT_BYTES)throw Error('请选择不超过 8 MiB 的快照文件。');
  const expected=snapshotReceiptDigest(receipt);
  if(expected&&!subtle)throw Error('此运行环境无法核对文件摘要，请在 Cap Tools 内打开。');
  // Freeze the same bytes for hashing and parsing, even if the caller reused its buffer.
  const file=Uint8Array.from(bytes);
  const sha256=subtle?Array.from(new Uint8Array(await subtle.digest('SHA-256',file)),v=>v.toString(16).padStart(2,'0')).join(''):null;
  if(expected!==null&&sha256!==expected)throw Error('文件与所填回执摘要不一致，未打开快照。');
  let raw;
  try{raw=new TextDecoder('utf-8',{fatal:true}).decode(file);}catch{throw Error('快照不是有效的 UTF-8 文件。');}
  return {...loadSnapshot(raw),sha256,receiptMatched:expected!==null};
}
