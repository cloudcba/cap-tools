// Parse for validation only, then work on text tokens. Serializing the parsed
// value would change some numbers, duplicate keys and key order.
const token = /"(?:[^"\\]|\\[\s\S])*"|[{}\[\],:]|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
const MAX_DEPTH=80;
const MAX_OUTPUT=160000;

function errorLocation(error,input) {
  const exact = error.message.match(/\(line (\d+) column (\d+)\)\s*$/);
  if(exact)return '（第 '+exact[1]+' 行，第 '+exact[2]+' 列）';
  const offset=error.message.match(/\bat position (\d+)(?:\s|$)/);
  if(!offset)return '';
  const lines=input.slice(0,Number(offset[1])).split(/\r\n|\r|\n/);
  return '（第 '+lines.length+' 行，第 '+(lines.at(-1).length+1)+' 列）';
}
function parse(text,reviver) {
  try{return JSON.parse(text,reviver);}catch(error){
    if(!(error instanceof SyntaxError))throw error;
    throw Error('JSON 格式无效'+errorLocation(error,text)+'。请检查引号、逗号和括号。');
  }
}
function recordsFrom(source) {
  if(typeof source!=='string'||!source.trim()||source.length>64000)throw Error('请输入不超过 64,000 字符的 JSON');
  const tokens=source.match(token)??[];
  // Reject duplicate decoded names before producing a structured result,
  // and cap depth before using JSON.parse's reviver.
  const scopes=[];
  for(let i=0;i<tokens.length;i++){
    const t=tokens[i];
    if(t==='{'||t==='['){
      scopes.push(t==='{'?new Set():null);
      if(scopes.length>MAX_DEPTH)throw Error('JSON 嵌套太深，最多支持 80 层');
    }else if(t==='}'||t===']')scopes.pop();
    else if(t.startsWith('"')&&tokens[i+1]===':'&&scopes.at(-1)){
      const key=JSON.parse(t), names=scopes.at(-1);
      if(names.has(key))throw Error('结构化模式不接受重复的对象字段，请使用文本格式化保留原文。');
      names.add(key);
    }
  }
  const records=parse(source,(_k,value)=>{
    if(typeof value==='number'&&(!Number.isFinite(value)||(Number.isInteger(value)&&!Number.isSafeInteger(value))))
      throw Error('结构化模式不接受超过 JavaScript 安全范围的数字，请使用文本格式化保留原值。');
    return value;
  });
  if(!Array.isArray(records)||records.length>12000||records.some(x=>!x||typeof x!=='object'||Array.isArray(x)))
    throw Error('请输入不超过 12,000 项的 JSON 对象数组。');
  return {records,count:records.length};
}
export async function run(input) {
  if(Object.hasOwn(input,'source'))return recordsFrom(input.source);
  const {text,indent=2}=input;
  if(typeof text!=='string'||!text.trim()||text.length>64000)throw Error('请输入不超过 64,000 字符的 JSON');
  if(![2,4].includes(indent))throw Error('缩进只能选择 2 或 4 个空格');
  parse(text);
  const tokens=text.match(token);
  let depth=0,size=0,parts=[];
  const put=part=>{size+=part.length;if(size>MAX_OUTPUT)throw Error('格式化输出过大，请拆分输入');parts.push(part);};
  const gap=()=>put('\n'+' '.repeat(depth*indent));
  for(let i=0;i<tokens.length;i++){
    const t=tokens[i];
    put(t);
    if(t==='{'||t==='['){
      const close=t==='{'?'}':']';
      if(tokens[i+1]===close){put(close);i++;continue;}
      if(++depth>MAX_DEPTH)throw Error('JSON 嵌套太深，最多支持 80 层');
      gap();
    } else if (t===',') gap();
    else if (t===':') put(' ');
    else if(t==='}'||t===']'){
      // Reposition the closing delimiter without changing the source token.
      parts.pop();size-=t.length;depth--;gap();put(t);
    }
  }
  const formatted=parts.join('');
  // Cap the host message, including escaped characters and UTF-8 byte size.
  if(Buffer.byteLength(JSON.stringify(formatted))>750000)throw Error('格式化输出过大，请拆分输入');
  return {formatted};
}
