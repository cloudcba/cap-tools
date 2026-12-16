export const MAX_INPUT=3*1024*1024;
const MAX_EXPORT=8*1024*1024, MAX_REPORT=120_000;
const MAX_ROWS=20_000,MAX_COLUMNS=64,MAX_FIELD=2048,MAX_HEADER=120;
export function parse(text) {
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text))throw Error('CSV 含不受支持的控制字符。');
  const table=[];
  let row=[], field='', inQuote=false, closed=false;
  const push=()=>{
    row.push(field);
    if(row.length>MAX_COLUMNS)throw Error('最多支持 64 列。');
    field='';closed=false;
  };
  const end=()=>{
    push();
    table.push(row);
    if(table.length>MAX_ROWS+1)throw Error('最多支持 20,000 行明细。');
    row=[];
  };
  for(let i=text.startsWith('\uFEFF')?1:0;i<text.length;i++){
    const char=text[i];
    if(inQuote){
      if(char!=='"')field+=char;
      else if(text[i+1]==='"'){field+='"';i++;}
      else{closed=true;inQuote=false;}
    }else if(char===',')push();
    else if(char==='\r'||char==='\n'){end();if(char==='\r'&&text[i+1]==='\n')i++;}
    else if(char==='"'&&!closed&&!field)inQuote=true;
    else if(char==='"'||closed)throw Error(`CSV 第 ${table.length+1} 条记录引号用法不合法。`);
    else if(char==='\x00')throw Error('CSV 含空字符，无法安全读取。');
    else field+=char;
    if(field.length>MAX_FIELD)throw Error('单元格最多支持 2048 字符。');
  }
  if(inQuote)throw Error('CSV 中的引号未闭合。');
  if(row.length||field||closed)end();
  if(!table.length)throw Error('文件没有表头。');
  const headers=table.shift().map(x=>x.trim());
  if(headers.some(x=>!x||x.length>MAX_HEADER||/[\x00-\x1f]/.test(x))||new Set(headers).size!==headers.length)
    throw Error('表头不能为空、有重名或控制字符，每列最多 120 字符。');
  const rows=table.map((record,i)=>{
    if(record.some(cell=>cell.includes('\x00')))throw Error('CSV 含空字符，无法安全读取。');
    if(record.length===1&&!record[0].trim()&&headers.length>1)return Array(headers.length).fill('');
    if(record.length!==headers.length)throw Error(`第 ${i+2} 条记录与表头列数不符。`);
    return record;
  });
  return {headers,rows};
}
export function cleanTable({headers,rows},{trim=true,removeBlank=true,dedupe=false}={}){
  let blankRows=0,duplicates=0,trimmedCells=0;
  const result=[],seen=new Set();
  for(const row of rows){
    const cells=trim?row.map(value=>{
      const after=value.trim();
      if(value!==after)trimmedCells++;
      return after;
    }):row;
    if(removeBlank&&cells.every(x=>!x.trim())){blankRows++;continue;}
    if(dedupe){
      const identity=JSON.stringify(cells);
      if(seen.has(identity)){duplicates++;continue;}
      seen.add(identity);
    }
    result.push(cells);
  }
  return {headers,rows:result,inputRows:rows.length,blankRows,duplicates,trimmedCells};
}
function index(table,key,label){
  const col=table.headers.indexOf(key);
  if(col<0)throw Error(`${label}缺少主键列：${key}。`);
  const indexed=new Map();
  for(const [i,row] of table.rows.entries()){
    if(row.every(x=>!x.trim()))continue;
    const id=row[col].trim();
    if(!id)throw Error(`${label}第 ${i+2} 条记录主键为空。`);
    if(indexed.has(id))throw Error(`${label}存在重复主键（第 ${indexed.get(id).i+2}、${i+2} 条记录）。请选唯一列或先整理数据。`);
    indexed.set(id,{row,i});
  }
  return indexed;
}
export function diffTables(first,second,key){
  if(!key)throw Error('请选择两张表都有的唯一主键列。');
  const before=index(first,key,'基准表'),after=index(second,key,'对照表');
  const counts={added:0,removed:0,changed:0,unchanged:0};
  const records=[],preview=[],seenPreview={added:0,removed:0,changed:0,unchanged:0};
  const oldHeaders=new Map(first.headers.map((h,i)=>[h,i])),newHeaders=new Map(second.headers.map((h,i)=>[h,i]));
  const addedHeaders=second.headers.filter(h=>!oldHeaders.has(h));
  const removedHeaders=first.headers.filter(h=>!newHeaders.has(h));
  const fields=[...first.headers,...addedHeaders].filter(h=>h!==key);
  let estimatedBytes=0;
  const labels={added:'新增',removed:'缺失',changed:'变更',unchanged:'相同'};
  const append=(status,id,field,oldValue,newValue,include=true)=>{
    if(include){
      const report=[labels[status],id,field,oldValue,newValue];
      estimatedBytes+=Buffer.byteLength(encodeLine(report).line);
      if(records.length>=MAX_REPORT||estimatedBytes>MAX_EXPORT-256)throw Error('差异报告超过 8 MiB 或 120,000 条差异，请将输入拆成多批。');
      records.push(report);
    }
    if(seenPreview[status]<25){
      preview.push([status,id,field,oldValue,newValue]);
      seenPreview[status]++;
    }
  };
  for(const [id,{row}] of before){
    if(!after.has(id)){counts.removed++;append('removed',id,'','','');continue;}
    const newRow=after.get(id).row;
    let changed=false;
    for(const field of fields){
      const oldValue=row[oldHeaders.get(field)]??'',newValue=newRow[newHeaders.get(field)]??'';
      if(oldValue!==newValue){changed=true;append('changed',id,field,oldValue,newValue);}
    }
    if(changed)counts.changed++;
    else {counts.unchanged++;append('unchanged',id,'','','',false);}
  }
  for(const [id] of after)if(!before.has(id)){counts.added++;append('added',id,'','','');}
  return {counts,report:records,preview,addedHeaders,removedHeaders};
}

// Protect formula-like legacy spreadsheet input. Exact negative decimal literals
// are safe to keep as numbers so the output still feeds analytical tools.
function needsSpreadsheetEscape(value){
  return /^\s*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value)&&
    !/^-(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value);
}
function encodeLine(row){
  let protectedCells=0;
  const line=row.map(value=>{
    const text=needsSpreadsheetEscape(value)?(protectedCells++, "'"+value):value;
    return /[",\r\n]/u.test(text)?'"'+text.replaceAll('"','""')+'"':text;
  }).join(',')+'\r\n';
  return {line,protectedCells};
}
export function encodeExport(headers,rows,{preserveText=false}={}){
  let bytes=3,protectedCells=0;
  const chunks=['\uFEFF'];
  function add(cells){
    const next=encodeLine(cells);
    protectedCells+=next.protectedCells;
    bytes+=Buffer.byteLength(next.line);
    if(bytes>MAX_EXPORT)throw Error('输出超过 8 MiB，请将输入拆成多批。');
    chunks.push(next.line);
  }
  const safeHeaders=headers.map(x=>encodeLine([x]).line);
  if(new Set(safeHeaders).size!==safeHeaders.length)throw Error('防公式处理后出现重名列，请在源表修改列名。');
  function addRow(row,number){
    if(preserveText){
      const column=row.findIndex(needsSpreadsheetEscape);
      if(column!==-1)throw Error(`托管 CSV 第 ${number} 条记录第 ${column+1} 列会被电子表格防公式处理改写。为避免改变下游数据，未生成交接文件；请保留原文件并使用直接导入。`);
    }
    add(row);
  }
  addRow(headers,1);
  for(const [i,row] of rows.entries())addRow(row,i+2);
  return {text:chunks.join(''),protectedCells};
}
