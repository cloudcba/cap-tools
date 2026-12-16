import { open, lstat, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { constants } from 'node:fs';
import { parse, cleanTable, diffTables, encodeExport, MAX_INPUT } from './table.mjs';

const MAX_PATH=4096;
async function readCsv(path) {
  if (typeof path!=='string' || path.length>MAX_PATH || !/\.csv$/i.test(path)) throw Error('请选择扩展名为 .csv 的 UTF-8 文件。');
  const info=await lstat(path);
  if (!info.isFile()) throw Error('请选择实际的 CSV 文件。');
  if (info.size>MAX_INPUT) throw Error('单个 CSV 最大 3 MiB，请先拆分文件。');
  const fd=await open(path,constants.O_RDONLY | (constants.O_NOFOLLOW??0));
  try {
    const opened=await fd.stat();
    if(!opened.isFile()||opened.dev!==info.dev||opened.ino!==info.ino)throw Error('CSV 文件已变更，请重新选择。');
    const buffer=Buffer.alloc(MAX_INPUT+1);
    let length=0;
    while (length<buffer.length){
      const {bytesRead}=await fd.read(buffer,length,buffer.length-length,null);
      if(!bytesRead)break;
      length+=bytesRead;
    }
    if(length>MAX_INPUT)throw Error('单个 CSV 最大 3 MiB，请先拆分文件。');
    let text;
    try {text=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,length));}
    catch {throw Error('文件不是 UTF-8 文本。请先另存为 UTF-8 CSV。');}
    return parse(text);
  } finally {await fd.close();}
}
const counts=table=>({headers:table.headers,rows:table.rows.length});
export async function run(input,ctx) {
  switch(input.mode){
    case 'inspect': return counts(await readCsv(input.first));
    case 'clean':
    case 'clean-managed': {
      const managed=input.mode==='clean-managed';
      let source=input.first;
      if(managed){
        if(typeof input.csvFile!=='string'||!/^[\p{L}\p{N}_. -]{1,100}\.csv$/iu.test(input.csvFile)
          ||input.csvFile.includes('..'))throw Error('仅接受本次流程交接的托管 CSV 文件名。');
        source=join(ctx.workDir,input.csvFile);
        if(await realpath(source)!==join(await realpath(ctx.workDir),input.csvFile))throw Error('CSV 不在本次托管目录。');
      }
      const revised=cleanTable(await readCsv(source),input);
      const {text,protectedCells}=encodeExport(revised.headers,revised.rows,{preserveText:managed});
      const csvFile='cleaned-orders.csv', destination=join(ctx.workDir,csvFile);
      if(managed&&input.csvFile===csvFile)throw Error('输入占用了输出文件名。');
      await writeFile(destination,text,{encoding:'utf8',flag:'wx'});
      const summary={inputRows:revised.inputRows,rows:revised.rows.length,blankRows:revised.blankRows,duplicates:revised.duplicates,trimmedCells:revised.trimmedCells,protectedCells};
      return managed ? {csvFile,...summary} : {outputFile:destination,...summary,headers:revised.headers,preview:revised.rows.slice(0,25).map(r=>r.map(x=>short(x,140)))};
    }
    case 'compare': {
      const first=await readCsv(input.first),second=await readCsv(input.second);
      const result=diffTables(first,second,input.key);
      const {text,protectedCells}=encodeExport(['变更类型','主键','字段','基准值','对照值'],result.report);
      const destination=join(ctx.workDir,'table-differences.csv');
      await writeFile(destination,text,{encoding:'utf8',flag:'wx'});
      return {outputFile:destination,protectedCells,firstRows:first.rows.length,secondRows:second.rows.length,
        counts:result.counts,addedHeaders:result.addedHeaders,removedHeaders:result.removedHeaders,
        reportRows:result.report.length,preview:result.preview.map(item=>item.map(x=>short(x,180)))};
    }
    default: throw Error('无法识别的表格操作。');
  }
}

function short(value,length){return value.length>length?value.slice(0,length-1)+'…':value;}
