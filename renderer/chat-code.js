// Recognize one standalone, closed Markdown code fence. Do not guess the
// runtime from arbitrary prose, unlabeled blocks, or competing snippets.
function closedBlock(text){
  if(typeof text!=='string'||text.length>32000)return null;
  const fence=/^[ \t]{0,3}(\x60{3,}|~{3,})([^\r\n]*)$/gm;
  const markers=[...text.matchAll(fence)];
  if(markers.length!==2)return null;
  const [head,tail]=markers;
  if(head[1][0]!==tail[1][0]||head[1].length>tail[1].length||tail[2].trim())return null;
  const language=head[2].trim().toLowerCase();
  const source=text.slice(head.index+head[0].length,tail.index).replace(/^\r?\n/,'');
  return source.trim()?{language,source}:null;
}
export function getScriptDraft(text){
  const block=closedBlock(text);
  if(!block)return null;
  const {language,source}=block;
  const kind=['javascript','js'].includes(language)?'javascript':['python','py'].includes(language)?'python':null;
  return kind?{kind,source}:null;
}
export function getSqlDraft(text){
  const block=closedBlock(text);
  return block?.language==='sql'?block.source:null;
}
