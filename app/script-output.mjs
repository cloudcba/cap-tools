const utf8=new TextDecoder('utf-8',{fatal:true});
const clean=text=>text.replace(/\r\n?/g,'\n').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'');
const attempt=(decoder,bytes)=>{try{return decoder.decode(bytes);}catch{return null;}};
function trimPartialUTF8(bytes){
  let i=bytes.length-1;
  while(i>=0&&bytes.length-i<=3&&(bytes[i]&0xc0)===0x80)i--;
  const lead=bytes[i],width=lead>=0xc2&&lead<=0xdf?2:lead>=0xe0&&lead<=0xef?3:lead>=0xf0&&lead<=0xf4?4:0;
  return width>bytes.length-i?bytes.subarray(0,i):bytes;
}
export function decodeScriptOutput(bytes,{windows=false,truncated=false}={}){
  if(!bytes.length)return '';
  if(bytes[0]===0xff&&bytes[1]===0xfe||bytes[0]===0xfe&&bytes[1]===0xff){
    return clean(new TextDecoder(bytes[0]===0xff?'utf-16le':'utf-16be').decode(bytes.subarray(0,truncated?bytes.length&~1:bytes.length)));
  }
  const strict=attempt(utf8,bytes);
  if(strict!==null)return clean(strict);
  if(truncated){
    const clipped=trimPartialUTF8(bytes),initial=attempt(utf8,clipped);
    if(initial!==null)return clean(initial);
  }
  if(!windows)return clean(bytes.toString('utf8'));
  // Python subprocesses can inherit the legacy Windows Chinese code page,
  // even when Python's own streams are in UTF-8. Keep valid UTF-8 lines as-is.
  let legacy;try{legacy=new TextDecoder('gb18030',{fatal:true});}catch{return clean(bytes.toString('utf8'));}
  const output=[];
  for(let start=0;start<bytes.length;){
    let end=bytes.indexOf(0x0a,start);
    if(end===-1)end=bytes.length;else end++;
    const line=bytes.subarray(start,end);
    const lineUTF8=attempt(utf8,truncated&&end===bytes.length?trimPartialUTF8(line):line);
    output.push(lineUTF8??attempt(legacy,line)??line.toString('utf8'));
    start=end;
  }
  return clean(output.join(''));
}

export function scriptOutputCapture(limit,windows){
  const chunks=[];let size=0,truncated=false;
  return {
    append(chunk){
      if(size>=limit){if(chunk.length)truncated=true;return;}
      const bytes=Buffer.from(chunk),remaining=limit-size;
      if(bytes.length>remaining)truncated=true;
      if(remaining>0&&bytes.length){
        const kept=bytes.subarray(0,remaining);chunks.push(kept);size+=kept.length;
      }
    },
    finish(){
      const text=decodeScriptOutput(Buffer.concat(chunks,size),{windows,truncated});
      return text+(truncated?(text&&!text.endsWith('\n')?'\n':'')+'[输出已截断]':'');
    }
  };
}
