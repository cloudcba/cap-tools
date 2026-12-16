import { reviewedText } from './plugin-review.mjs';

const idPattern=/^[a-z0-9][a-z0-9.-]{0,42}$/;
const fixture='acceptance.json';
const own=(o,k)=>Object.hasOwn(o,k);
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
const standard=Object.freeze({
  'local.json-health':[
    {id:'missing-rules',command:'profile',input:{text:'[{"数量":0,"已发货":false,"备注":null},{"数量":4,"已发货":true,"备注":"已复核"}]'},expect:{count:2,records:2,fields:3,missing:1,allFields:2}},
    {id:'mixed-root',command:'profile',input:{text:'[{"a":1},["x"],null]'},expect:{count:3,records:1,fields:1,missing:0}},
    {id:'invalid-json',command:'profile',input:{text:'{'},reject:true}
  ]
});
function cases(value){
  if(!object(value)||Object.keys(value).some(k=>k!=='cases')||!Array.isArray(value.cases)||!value.cases.length||value.cases.length>6)
    throw Error('样例验收文件须声明 1–6 条用例');
  const ids=new Set();
  return value.cases.map(x=>{
    if(!object(x)||Object.keys(x).some(k=>!['id','command','input','expect','reject'].includes(k))||
      typeof x.id!=='string'||!idPattern.test(x.id)||ids.has(x.id)||typeof x.command!=='string'||!idPattern.test(x.command)||
      !object(x.input)||Buffer.byteLength(JSON.stringify(x.input))>36_000||
      (x.reject===true?own(x,'expect'):!object(x.expect)||!Object.keys(x.expect).length||own(x,'reject')))
      throw Error('样例验收规则缺少合法的 ID、指令、参数或预期');
    if(x.expect&&Object.values(x.expect).some(v=>v!==null&&!['boolean','string','number'].includes(typeof v)))throw Error('样例预期仅支持顶层标量');
    ids.add(x.id);return x;
  });
}
async function readCases(source){
  if(!source?.bundle.fingerprints[fixture])return [];
  const raw=await reviewedText(source.root,fixture,source.bundle.fingerprints[fixture],48_000);
  if(raw===null)throw Error('样例验收文件不是受支持的 UTF-8 JSON');
  let parsed;try{parsed=JSON.parse(raw);}catch{throw Error('样例验收文件不是有效 JSON');}
  return cases(parsed);
}
const signature=x=>JSON.stringify(normalize(x));
function normalize(x){
  if(Array.isArray(x))return x.map(normalize);
  if(object(x))return Object.fromEntries(Object.keys(x).sort().map(k=>[k,normalize(x[k])]));
  return x;
}
export async function removedBaselineCases(candidate,baseline){
  const before=await readCases(baseline);
  if(!before.length)return [];
  const current=new Set((await readCases(candidate)).map(signature));
  return before.filter(c=>!current.has(signature(c))).map(c=>c.id);
}
export async function acceptancePlan(candidate,baseline){
  // Known host fixtures and original-release fixtures remain in scope even
  // if a proposed upgrade edits or deletes its candidate test definitions.
  const key=candidate.bundle.manifest.id;
  const builtin=Object.hasOwn(standard,key)?standard[key]:[];
  const base=await readCases(baseline), ownCases=await readCases(candidate);
  const seen=new Set();
  return [[builtin,'内置'],[base,'原版本'],[ownCases,'草稿']].flatMap(([list,origin])=>list.flatMap(x=>{
    const key=signature(x);if(seen.has(key))return [];seen.add(key);
    return [{...x,key:origin+' / '+x.id}];
  }));
}
export async function runAcceptance(plan,snapshot,commands,runner){
  const rows=[];
  for(const c of plan){
    const cmd=commands.find(d=>d.id===c.command);
    if(!cmd){rows.push({key:c.key,command:c.command,passed:false,code:'command-unavailable'});continue;}
    const input=structuredClone(c.input);
    if(!cmd.inputValidator(input)){rows.push({key:c.key,command:c.command,passed:false,code:'input-schema'});continue;}
    let result;
    try{result=await runner(snapshot,cmd,input);}catch(e){
      if(c.reject===true&&e?.name==='CapToolsSampleRejected')result={status:'failed',reason:'script'};
      else{rows.push({key:c.key,command:c.command,passed:false,code:'runner-error'});continue;}
    }
    const comparisons=c.reject?[]:Object.entries(c.expect).map(([field,expected])=>{
      const actual=result?.data?.[field];
      const clean=actual===null||['number','boolean'].includes(typeof actual)?actual:typeof actual==='string'?actual.slice(0,180):null;
      return {field,expected:typeof expected==='string'?expected.slice(0,180):expected,actual:clean,present:actual!==undefined,passed:actual===expected};
    });
    const shape=result?.status==='succeeded'&&cmd.outputValidator(result.data);
    const passed=c.reject?result?.status==='failed'&&result.reason==='script':shape&&comparisons.every(x=>x.passed);
    rows.push({key:c.key,command:c.command,passed,code:passed?'passed':result?.status==='succeeded'&&!shape?'output-schema':
      result?.status!=='succeeded'?'runtime-failure':'assertion',comparisons});
  }
  return {passed:rows.length>0&&rows.every(x=>x.passed),rows};
}
