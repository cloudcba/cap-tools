const kinds=['object','array','string','number','boolean','null'];
const type=value=>value===null?'null':Array.isArray(value)?'array':typeof value;
const countLimit=12000, fieldLimit=1800;
export async function run(input){
  let raw;
  if(Object.hasOwn(input,'documents'))raw=input.documents;
  else{
    try{raw=JSON.parse(input.text);}catch{throw Error('JSON 无法解析，请检查引号、括号与逗号。');}
  }
  const root=type(raw), sample=root==='array'?raw:[raw];
  if(sample.length>countLimit)throw Error('数组超过 12,000 项，请按批分析。');
  const counts=new Map(kinds.map(k=>[k,0])), fields=new Map();let records=0,limited=false;
  for(const item of sample){
    const kind=type(item);counts.set(kind,counts.get(kind)+1);
    if(kind!=='object')continue;
    records++;
    for(const k of Object.keys(item)){
      let row=fields.get(k);
      if(!row){
        if(fields.size>=fieldLimit){limited=true;continue;}
        row={filled:0,types:new Set()};fields.set(k,row);
      }
      const v=item[k];
      if(v===null||(typeof v==='string'&&!v.trim()))continue;
      row.filled++;row.types.add(type(v));
    }
  }
  const result=[...fields].map(([k,v])=>({field:k.slice(0,100)||'（空字段名）',filled:v.filled,empty:records-v.filled,types:[...v.types].sort()}));
  const sort=(a,b)=>b.empty-a.empty||(a.field<b.field?-1:a.field>b.field?1:0);
  return {root,count:sample.length,records,fields:result.length,missing:result.reduce((a,r)=>a+r.empty,0),allFields:result.filter(r=>r.empty===0).length,
    distribution:[...counts].filter(([,count])=>count>0).map(([kind,count])=>({kind,count})),
    rows:result.sort(sort).slice(0,40),truncated:limited||result.length>40};
}
