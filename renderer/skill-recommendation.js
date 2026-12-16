const chinese=/\p{Script=Han}/u;
const ignored=new Set(['需要','进行','支持','使用','帮助','能够','如何','什么','一下','一个','请问','请帮','可以',
  '当前','根据','用于','适合','内容','用户','任务','输出','结果','工作','处理','工作方式','使得',
  'about','could','please','would','should','want','what','with','this','that','from','have','need','when','into','some','your','also','help','show']);
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});

export const normalizeSkillText=value=>typeof value==='string'?value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' '):'';
function words(value){
  return new Set([...segmenter.segment(value)].filter(part=>part.isWordLike).map(part=>part.segment)
    .filter(word=>word.length>=(chinese.test(word)?2:4)&&!ignored.has(word)));
}
function phraseIn(draft,phrase){
  if(!phrase||ignored.has(phrase)||phrase.length<(chinese.test(phrase)?2:3))return false;
  if(chinese.test(phrase))return draft.includes(phrase);
  // Use word boundaries for Latin tags (e.g. CSV should not match csvimport).
  const escaped=phrase.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  return new RegExp('(?:^|[^\\p{L}\\p{N}])'+escaped+'(?=$|[^\\p{L}\\p{N}])','u').test(draft);
}

export function skillMatchesSearch(row,query){
  return !query||[row.id,row.name,row.description,...(row.keywords??[])].some(s=>normalizeSkillText(s).includes(query));
}

// Metadata only: no model, connector, file loading or draft persistence.
export function recommendSkills(rows,draft){
  const current=normalizeSkillText(typeof draft==='string'?draft.slice(0,1500):'');
  if(current.length<2)return [];
  const terms=words(current),results=[];
  for(const row of rows){
    if(!row.enabled)continue;
    const name=normalizeSkillText(row.name),id=normalizeSkillText(row.id);
    const exact=[name,id].find(phrase=>phraseIn(current,phrase));
    const tags=(row.keywords??[]).map(normalizeSkillText).filter(phrase=>phraseIn(current,phrase));
    const description=[...words(normalizeSkillText(row.description??'').slice(0,1024))].filter(word=>terms.has(word));
    if(!exact&&!tags.length&&description.length<2)continue;
    results.push({id:row.id,score:(exact?10:0)+Math.min(3,tags.length)*6+Math.min(4,description.length)*2,
      reason:exact?'名称匹配':tags.length?'关键词：'+tags.slice(0,2).join('、'):'描述匹配'});
  }
  return results.sort((a,b)=>b.score-a.score||(a.id<b.id?-1:a.id>b.id?1:0)).slice(0,3);
}
