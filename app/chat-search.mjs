// Match plain substrings, including Chinese, without treating SQL wildcards or Markdown as syntax.
const display=value=>value.normalize('NFKC').replace(/\s+/gu,' ').trim();
export const foldChatSearch=value=>display(value).toLowerCase();

export function chatSearchSnippet(source,query){
  const shown=display(source);
  const folded=shown.toLowerCase();
  let start=folded.indexOf(query),end=start+query.length;
  if(start<0)return null;
  if(shown.length!==folded.length){
    // Some case mappings expand (e.g. İ). Map the folded interval back to intact characters.
    let from=0,to=0,left=null,right=null;
    for(const char of shown){
      const next=to+char.toLowerCase().length;
      if(left===null&&start<next)left=from;
      from+=char.length;to=next;
      if(end<=to){right=from;break;}
    }
    start=left;end=right;
  }
  // Slice by code points around the hit so a preview never splits an emoji surrogate pair.
  const head=Array.from(shown.slice(0,start)),tail=Array.from(shown.slice(end));
  return {
    before:(head.length>14?'…':'')+head.slice(-14).join(''),
    match:shown.slice(start,end),
    after:tail.slice(0,42).join('')+(tail.length>42?'…':'')
  };
}
