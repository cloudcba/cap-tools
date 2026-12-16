import {createHash} from 'node:crypto';
import {open,realpath,lstat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {MAX_BYTES,fromCsv,dataset,layout,filterRows,summarize,isoDate} from './ui/model.mjs';

import {buildSnapshot,MAX_SNAPSHOT_BYTES} from './ui/snapshot.mjs';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

async function readCsv(csvFile,workDir){
  if(typeof csvFile!=='string'||!csvFile||csvFile.length>120||/[\\/:\x00-\x1f]/.test(csvFile)||!csvFile.toLowerCase().endsWith('.csv'))
    throw Error('仅接受流程交接的托管 CSV 文件，不读取外部路径。');
  const source=join(workDir,csvFile);
  if(!(await lstat(source)).isFile()||await realpath(source)!==join(await realpath(workDir),csvFile))throw Error('CSV 不在本次托管目录。');
  const fd=await open(source,'r');
  const buffer=Buffer.alloc(MAX_BYTES+1); let length=0;
  try{
    while(length<buffer.length){
      const {bytesRead}=await fd.read(buffer,length,buffer.length-length,null);
      if(!bytesRead)break;length+=bytesRead;
    }
  }finally{await fd.close();}
  if(length>MAX_BYTES)throw Error('CSV 超过 5 MiB。');
  return buffer.subarray(0,length);
}

export async function run(input,ctx){
  const {csvFile,currency='CNY',from,to,snapshot}=input;
  if((from&&isoDate(from)!==from)||(to&&isoDate(to)!==to)||(from&&to&&from>to))throw Error('日期范围无效。');
  const bytes=await readCsv(csvFile,ctx.workDir);
  const csv=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  if(snapshot===true){
    const cleanedSha256=sha(bytes), report=buildSnapshot(csv,cleanedSha256);
    const encoded=Buffer.from(JSON.stringify(report),'utf8'),snapshotFile='commerce-snapshot.json';
    if(encoded.length>MAX_SNAPSHOT_BYTES)throw Error('生成快照超过 8 MiB。');
    await writeFile(join(ctx.workDir,snapshotFile),encoded,{flag:'wx',mode:0o600});
    return {snapshotFile,snapshotSha256:sha(encoded),cleanedSha256,...report.summary};
  }
  const table=fromCsv(csv);
  const {mapping}=layout(table);
  // The typed summary requires refund/net to be known, not guessed.
  if(mapping.refund===-1)throw Error('经营摘要需要明确的退款额列，未退款填 0。');
  const data=dataset(table,mapping,currency),rows=filterRows(data.rows,{from,to});
  const {sales,refund,net,orders}=summarize(rows,true);
  return {summary:{currency,sourceRows:data.rows.length,matchedRows:rows.length,salesMinor:sales,refundMinor:refund,netMinor:net,orders,range:data.range,from:from??'',to:to??''}};
}
