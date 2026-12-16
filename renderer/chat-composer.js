export function mentionAnchor(value,start,end,event){
  if(event?.isComposing||event?.inputType!=='insertText'||event?.data!=='@'||start!==end||!Number.isInteger(start)||start<1||start>value.length)return null;
  const marker=start-1;
  return value[marker]==='@'&&(marker===0||/\s/.test(value[marker-1]))?marker:null;
}

export function findReferences(entries,query,kind){
  const key=value=>value.normalize('NFKC').trim().toLowerCase();
  const words=key(query).split(/\s+/).filter(Boolean);
  return entries.filter(entry=>(!kind||entry.kind===kind)&&words.every(word=>
    key(entry.name+' '+entry.version+' '+(entry.kind==='draft'?'草稿':'已安装插件')).includes(word)));
}
