// Rebuild see docs/commerce-dashboard.md. This entry is bundled for isolated browser use.
import {unzipSync} from 'fflate';
import parseXml from 'read-excel-file-internals/xml/parseXml.js';
import parseSheet from 'read-excel-file-internals/export/parseSheet.js';

const xmlLimit=12*1024*1024;
function guardXml(xml,state,onOpen,onClose,onText,onProgress){
  if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw Error('XLSX 包含不支持的 XML 声明。');
  let cells=0, rows=0;
  const address=value=>{
    const match=/^([A-Z]{1,2})([1-9]\d{0,4})$/.exec(value??'');
    let col=0;
    for(const letter of match?.[1]??'')col=col*26+letter.charCodeAt(0)-64;
    if(!match||col>64||Number(match[2])>20_001)throw Error('XLSX 工作表须位于前 64 列和前 20,001 行。');
  };
  return parseXml(xml,state,(tag,a,s)=>{
    if(tag==='dimension'&&a.ref)for(const value of a.ref.split(':'))address(value);
    if(tag==='row' && (++rows>20_001 || a.r!==undefined && (!/^[1-9]\d*$/.test(a.r)||Number(a.r)>20_001)))
      throw Error('XLSX 工作表超出行数限制。');
    if(tag==='c'){if(++cells>300_000)throw Error('XLSX 工作表超过 30 万个单元格。');address(a.r);}
    // Calculated/cached values might be stale. Do not silently treat them as raw source values.
    if(tag==='f')throw Error('工作表含公式。请先导出 CSV 或复制粘贴为值。');
    if(tag==='c'&&a.t==='e')throw Error('工作表含错误单元格，请修正后重新导入。');
    // OOXML booleans allow "true" or "1"; the bundled reader recognizes only "1".
    const attrs=tag==='workbookPr'&&a?.date1904==='true'?{...a,date1904:'1'}:a;
    onOpen?.(tag,attrs,s);
  },onClose,onText,onProgress);
}
export async function readFirstSheet(bytes){
  if(bytes.length<22||bytes[0]!==80||bytes[1]!==75||bytes[2]!==3||bytes[3]!==4)throw Error('不是有效的 XLSX 文件。');
  let count=0,budget=0;
  const seen=new Map();
  const entries=unzipSync(bytes,{filter(entry){
    if(++count>1000)throw Error('XLSX 文件条目过多。');
    if(!/^(?:\[Content_Types\]\.xml|_rels\/\.rels|xl\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:xml|rels))$/.test(entry.name))return false;
    if(entry.name.split('/').some(p=>p==='.'||p==='..')||seen.has(entry.name))throw Error('XLSX 含无效或重复的文件条目。');
    if(entry.size>bytes.length||(budget+=entry.originalSize)>xmlLimit||
      (entry.compression===0&&entry.originalSize!==entry.size))throw Error('XLSX 解包数据过大或不完整（上限 12 MiB）。');
    seen.set(entry.name,entry.originalSize);return true;
  }});
  for(const [name,size] of seen)if(entries[name]?.length!==size)throw Error('XLSX 条目不完整。');
  return parseSheet(undefined,guardXml,entries,1,{parseNumber:String});
}
