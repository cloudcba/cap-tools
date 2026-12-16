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
export async function run({text,indent=2}) {
  if(typeof text!=='string'||!text.trim()||text.length>64000)throw Error('请输入不超过 64,000 字符的 JSON');
  if(![2,4].includes(indent))throw Error('缩进只能选择 2 或 4 个空格');
  try {JSON.parse(text);} catch(error) {
    throw Error('JSON 格式无效'+errorLocation(error,text)+'。请检查引号、逗号和括号。');
  }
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
