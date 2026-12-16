const $=id=>document.getElementById(id);
const sample=[
 {订单:'SO-1001',渠道:'官网',数量:4,备注:'已复核',已发货:true},
 {订单:'SO-1002',渠道:'线下',数量:2,已发货:false},
 {订单:'SO-1003',渠道:'官网',数量:5,备注:null,已发货:true},
 {订单:'SO-1004',渠道:'直播',数量:1,备注:'加急',已发货:false},
 {订单:'SO-1005',渠道:'',数量:3,备注:'',已发货:true},
 {订单:'SO-1006',渠道:'官网',数量:2,备注:'已复核',已发货:true},
 {订单:'SO-1007',渠道:'直播',数量:7,已发货:false},
 {订单:'SO-1008',渠道:'线下',数量:6,备注:'周五配送',已发货:true},
 ['外部批次引用','B-09'], '导入备注', null
];
const zh={object:'对象',array:'数组',string:'文本',number:'数值',boolean:'布尔',null:'空值'};
function text(tag,value,cls){const n=document.createElement(tag);n.textContent=value;if(cls)n.className=cls;return n;}
function graph(value,cl=''){
  const ns='http://www.w3.org/2000/svg',s=document.createElementNS(ns,'svg');
  s.setAttribute('viewBox','0 0 100 6');s.setAttribute('preserveAspectRatio','none');s.setAttribute('aria-hidden','true');s.setAttribute('class','bar '+cl);
  for(const [width,kind] of [[100,'track'],[Math.max(0,Math.min(100,value)),'fill']]){
    const r=document.createElementNS(ns,'rect');r.setAttribute('width',width);r.setAttribute('height','6');r.setAttribute('rx','2');r.setAttribute('class',kind);s.append(r);
  }return s;
}
function render(r,preview=false){
  for(const [id,val] of Object.entries({count:r.count,fields:r.fields,complete:r.allFields,missing:r.missing}))$(id).textContent=Number(val).toLocaleString('zh-CN');
  $('root').textContent='根节点 · '+zh[r.root];$('root').hidden=false;
  $('types').replaceChildren(...(r.distribution.length?r.distribution.map(item=>{
    const row=text('div','','type-row');
    row.append(text('span',zh[item.kind]),graph(item.count/r.count*100),text('b',item.count));return row;
  }):[text('p','空数组，没有顶层项。','footnote')]));
  latest=r;
  $('field-query').value='';$('missing-only').checked=false;
  renderFields();
  $('limitation').textContent=(r.truncated?'仅展示缺失最多的 40 个字段；字段过多时统计最多纳入 1,800 个。 ':'')+'缺失包括字段不存在、null 和空白文本；0 或 false 不算缺失。';
  $('placeholder').hidden=true;$('report').hidden=false;
  $('status').textContent=(preview?'草稿试跑结果。':'已完成。')+'字段覆盖以 '+r.records+' 个对象为基准。';
}
let latest=null,baseInput=null,themeEpoch=0;
function renderFields(){
  const r=latest;if(!r)return;
  const query=$('field-query').value.trim().toLocaleLowerCase();
  const missingOnly=$('missing-only').checked;
  const filtered=r.rows.filter(row=>(!missingOnly||row.empty>0)&&String(row.field).toLocaleLowerCase().includes(query));
  $('field-count').textContent=filtered.length+' / '+r.rows.length+' 个已展示字段';
  $('rows').replaceChildren(...(filtered.length?filtered.map(item=>{
    const pct=r.records?Math.round(item.filled/r.records*100):0,row=document.createElement('tr');
    const meter=document.createElement('td');meter.className='meter-cell';meter.append(text('span',pct+'%'),graph(pct,pct<75?'attention':''));
    const f=text('th',item.field);f.scope='row';f.title=item.field;
    row.append(f,meter,text('td',item.empty),text('td',item.types.map(x=>zh[x]).join(' / ')||'—'));return row;
  }):[(()=>{const row=document.createElement('tr'),cell=text('td',r.rows.length?'没有符合筛选条件的字段。':'没有对象字段可检查。','footnote');cell.colSpan=4;row.append(cell);return row;})()]));
}
function markStale(){
  $('stale').hidden=$('report').hidden||baseInput===null||$('text').value.trim()===baseInput;
}
$('field-query').addEventListener('input',renderFields);
$('missing-only').addEventListener('change',renderFields);
$('text').addEventListener('input',markStale);
function reportError(e){$('status').textContent=String(e.message).replace(/^Error invoking remote method '[^']+': Error: /,'');$('status').classList.add('failure');}
const bridge=globalThis.capTools;
let busy=false;
async function watch(id,raw){
  for(;;){
    const r=await bridge.result(id);
    if(r?.status==='succeeded'){baseInput=raw;render(r.result);markStale();return;}
    if(!r||!['queued','starting','running','stopping'].includes(r.status))throw Error(r?.error||'未生成报告');
    await new Promise(resolve=>setTimeout(resolve,180));
  }
}
async function run(){
  if(busy||!bridge||$('run').disabled)return;
  $('report').hidden=true;$('placeholder').hidden=false;
  const raw=$('text').value.trim();
  if(!raw){reportError(Error('请先粘贴 JSON，或填入样例。'));$('text').focus();return;}
  busy=true;$('report').setAttribute('aria-busy','true');$('sample').disabled=true;$('status').classList.remove('failure');$('status').textContent='正在检查 JSON 数据…';$('run').disabled=true;
  try{await watch(await bridge.start('profile',{text:raw}),raw);}
  catch(e){reportError(e);}
  finally{busy=false;$('report').removeAttribute('aria-busy');$('run').disabled=false;$('sample').disabled=false;}
}
if(bridge){
  const apply=value=>{if(['light','dark'].includes(value?.theme))document.documentElement.dataset.theme=value.theme;};
  bridge.onAppearanceChanged?.(v=>{themeEpoch++;apply(v);});
  const initial=themeEpoch;
  Promise.resolve().then(()=>bridge.appearance?.()).then(v=>{if(themeEpoch===initial)apply(v);}).catch(()=>{});
}
if(bridge&&typeof bridge.start==='function'&&typeof bridge.records==='function'){
  $('host-required').hidden=true;
  $('sample').disabled=false;$('run').disabled=false;
  $('sample').onclick=()=>{if(busy)return;$('report').hidden=true;$('placeholder').hidden=false;$('status').classList.remove('failure');$('status').textContent='样例已填入，等待生成报告。';$('text').value=JSON.stringify(sample,null,2);$('text').focus();};
  $('run').onclick=run;
  $('text').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing&&(e.metaKey||e.ctrlKey)){e.preventDefault();void run();}});
  if(bridge.preview===true)try{
    const sampleResult=(await bridge.records()).find(r=>r.id==='draft-sample'&&r.status==='succeeded');
    if(sampleResult&&!busy){$('sample').disabled=true;$('run').disabled=true;render(sampleResult.result,true);}
  }catch{}
}
