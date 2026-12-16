import {loadSnapshot,loadPortableSnapshot,MAX_SNAPSHOT_BYTES} from './snapshot.mjs';
import {MAX_BYTES, currencies, digits, moneyText, countText, fromCsv, layout, dataset, filterRows, group, summarize, demo} from './model.mjs';

const $=id=>document.getElementById(id);
const fields={id:'订单号',date:'订单日期',store:'店铺',channel:'渠道',product:'商品',sales:'销售额',refund:'退款额（选填）'};
const dimensions={store:'店铺',channel:'渠道',product:'商品'};
const filterKeys=['from','to',...Object.keys(dimensions)];
const pageSize=15;
const samples=demo();
let data=samples,pending=null,day='',page=0,theme='light',reading=false;
let trend,ranking,renderedTrend,renderedRank,visibleRows=[];
const feedback=(message='',isError=false)=>{
  const el=$('feedback');el.hidden=!message;el.textContent=message;el.classList.toggle('error',isError);
};
const displayMoney=value=>value===null?'不可用':moneyText(value,data.currency);
const option=(value,label)=>new Option(label,value);
const selection=()=>({...Object.fromEntries(filterKeys.map(key=>[key,$(key).value])),day});
const adjustDates=()=>{
  const [from,to]=data.range;
  for(const key of ['from','to']){$(key).min=from;$(key).max=to;}
};
function reset(redraw=true){
  adjustDates();
  for(const key of filterKeys)$(key).value='';
  day='';page=0;
  if(redraw)render();
}
function install(record,name,snapshot=false){
  data=record;
  $('source-name').textContent=name;
  $('source-name').title=name;
  $('source-badge').textContent=data===samples?'模拟数据':snapshot==='portable'?'快照文件':snapshot?'运行快照':'本地导入';
  $('source-range').textContent=data.range.join(' → ')+' · '+data.currency;
  $('demo').hidden=data===samples;
  const names=Object.fromEntries(Object.keys(dimensions).map(k=>[k,new Set()]));
  for(const r of data.rows)for(const k of Object.keys(dimensions))names[k].add(r[k]);
  for(const [key,label] of Object.entries(dimensions)){
    $(key).replaceChildren(option('', '全部'+label));
    const items=[...names[key]].sort((a,b)=>a.localeCompare(b,'zh-CN'));
    const fragment=document.createDocumentFragment();
    for(const v of items)fragment.append(option(v,v));
    $(key).append(fragment);
  }
  reset();
}
function displayTable(){
  const body=$('lines');body.replaceChildren();
  const pageCount=Math.max(1,Math.ceil(visibleRows.length/pageSize));
  page=Math.min(page,pageCount-1);
  const rows=visibleRows.slice(page*pageSize,(page+1)*pageSize);
  for(const r of rows){
    const tr=document.createElement('tr');
    for(const v of [r.id,r.date,r.store,r.channel,r.product,displayMoney(r.sales),displayMoney(r.refund)]){
      const td=document.createElement('td');td.textContent=v;td.title=v;tr.append(td);
    }
    body.append(tr);
  }
  if(!rows.length){
    const tr=body.insertRow(),td=tr.insertCell();td.colSpan=7;td.textContent='没有匹配的订单明细。';
  }
  $('pages').textContent=visibleRows.length?`第 ${page+1} / ${pageCount} 页 · ${countText(visibleRows.length)} 行`:'0 行';
  $('prev').disabled=page===0;$('next').disabled=page>=pageCount-1;
}
const compact=new Intl.NumberFormat('zh-CN',{notation:'compact',maximumFractionDigits:1});
function formatAxis(value){
  return compact.format(value);
}
function drawCharts(rows){
  if(!trend||!ranking)return;
  const style=getComputedStyle(document.documentElement);
  const color=name=>style.getPropertyValue(name).trim();
  const graph=color('--chart'), label=color('--muted'), stroke=color('--edge'), paper=color('--paper');
  const scale=10**digits(data.currency);
  for(const chart of [trend,ranking]){
    const el=chart.getDom();
    el.hidden=!rows.length; el.nextElementSibling.hidden=!!rows.length;
    if(!rows.length)chart.clear();
  }
  if(!rows.length)return;
  const reductions=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const defaults={
    useUTC:true,aria:{enabled:true},animation:!reductions,animationDuration:350,animationDurationUpdate:180,
    textStyle:{fontFamily:getComputedStyle(document.body).fontFamily},
    tooltip:{renderMode:'richText',backgroundColor:paper,borderColor:stroke,textStyle:{color:color('--ink')}},
  };
  const valueFormat=v=>displayMoney(Math.round((Array.isArray(v)?v[1]:v)*scale));
  const valueAxis={type:'value',axisLabel:{color:label,formatter:formatAxis},splitLine:{lineStyle:{color:stroke,type:'dashed'}}};
  const axisLabel={color:label,hideOverlap:true};
  renderedTrend=group(rows,'date').sort(([a],[b])=>a.localeCompare(b));
  const time=iso=>Date.parse(iso+'T00:00:00Z');
  const single=renderedTrend.length===1?time(renderedTrend[0][0]):null;
  trend.resize();
  trend.setOption({...defaults,grid:{top:13,right:12,bottom:27,left:44},
    tooltip:{...defaults.tooltip,trigger:'axis',valueFormatter:valueFormat},
    xAxis:{type:'time',minInterval:86_400_000,...(single===null?{}:{min:single-86_400_000,max:single+86_400_000}),
      axisTick:{show:false},axisLine:{lineStyle:{color:stroke}},
      axisLabel:{...axisLabel,formatter:v=>new Date(v).toISOString().slice(5,10).replace('-','/')}},
    yAxis:valueAxis,
    series:[{type:'line',name:'销售额',smooth:false,data:renderedTrend.map(([day,v])=>[time(day),v/scale]),symbolSize:renderedTrend.length>92?4:7,showSymbol:true,
      lineStyle:{width:2.5,color:graph},itemStyle:{color:graph},areaStyle:{color:graph,opacity:.14}}]
  },{notMerge:true});
  const dimension=$('dimension').value;
  renderedRank=group(rows,dimension).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'zh-CN')).slice(0,6);
  ranking.resize();
  ranking.setOption({...defaults,grid:{top:9,right:12,left:98,bottom:25},
    tooltip:{...defaults.tooltip,trigger:'item',valueFormatter:valueFormat},
    xAxis:valueAxis,yAxis:{type:'category',inverse:true,data:renderedRank.map(([k])=>k),
      axisLine:{show:false},axisTick:{show:false},axisLabel:{...axisLabel,width:87,overflow:'truncate'}},
    series:[{type:'bar',name:'销售额',barMaxWidth:20,data:renderedRank.map(([,v])=>v/scale),
      itemStyle:{color:graph,borderRadius:[0,4,4,0]}}]
  },{notMerge:true});
}
function render(){
  const f=selection();
  if((f.from&&f.to&&f.from>f.to)||['from','to'].some(key=>$(key).validity.rangeUnderflow||$(key).validity.rangeOverflow)){
    feedback('日期范围无效，请在源数据日期内选择，并保证起始日不晚于结束日。',true);return;
  }
  const rows=filterRows(data.rows,f);
  const {sales,orders,refund,net}=summarize(rows,data.refundKnown);
  $('sales').textContent=displayMoney(sales);$('orders').textContent=countText(orders);
  $('refund').textContent=displayMoney(refund);$('net').textContent=displayMoney(net);
  $('refund-note').textContent=data.refundKnown?'当前范围 · 原始退款金额之和':'未映射退款列，不按 0 计算';
  $('scope').textContent=countText(rows.length)+' / '+countText(data.rows.length)+' 行';
  $('unit').textContent=data.currency;
  $('active-day').hidden=!day;$('clear-day').textContent=day+' × 清除日筛选';
  const scope=['store','channel','product'].filter(k=>f[k]).map(k=>dimensions[k]+'：'+f[k]);
  if(day)scope.unshift('日期：'+day);
  $('detail-note').textContent=scope.length?scope.join(' · '):'随上方筛选同步';
  visibleRows=rows;
  drawCharts(rows);
  displayTable();
}
function bindCharts(){
  if(!globalThis.echarts){feedback('图表组件未加载，仍可筛选并查看订单明细。',true);return;}
  trend=echarts.init($('trend'),null,{renderer:'canvas'});
  ranking=echarts.init($('ranking'),null,{renderer:'canvas'});
  trend.on('click','series',e=>{
    if(!renderedTrend?.[e.dataIndex])return;
    const date=renderedTrend[e.dataIndex][0];
    day=day===date?'':date;page=0;render();
  });
  ranking.on('click','series',e=>{
    if(!renderedRank?.[e.dataIndex])return;
    const v=renderedRank[e.dataIndex][0],el=$($('dimension').value);
    el.value=el.value===v?'':v;page=0;render();
  });
  const observe=new ResizeObserver(()=>{for(const chart of [trend,ranking])if(!chart.getDom().hidden)chart.resize();});
  observe.observe($('trend')); observe.observe($('ranking'));
}
for(const key of filterKeys)$(key).addEventListener('change',()=>{
  if(key==='from'||key==='to')day='';
  page=0;feedback();render();
});
$('clear-day').onclick=()=>{day='';page=0;feedback();render();};
$('reset').onclick=()=>{feedback();reset();};
$('dimension').onchange=render;
$('prev').onclick=()=>{page--;displayTable();};
$('next').onclick=()=>{page++;displayTable();};
$('demo').onclick=()=>{install(samples,'示例订单集');feedback('已切回模拟数据，导入内容已从本页面移除。');};
$('theme').onclick=()=>{
  theme=theme==='light'?'dark':'light';
  document.documentElement.dataset.theme=theme;
  $('theme').textContent=theme==='dark'?'浅色模式':'深色模式';
  $('theme').setAttribute('aria-pressed',String(theme==='dark'));
  render();
};
$('import').onclick=()=>$('file').click();
function prepareMapping(table,name,format){
  const {headers,mapping}=layout(table);
  pending={table,name};
  $('mapping-source').textContent=name+(format==='xlsx'?' · 第一个工作表':' · UTF-8 / CSV');
  $('mappings').replaceChildren();
  for(const [key,label] of Object.entries(fields)){
    const box=document.createElement('label'),el=document.createElement('select');
    el.id='map-'+key; if(key!=='refund')el.required=true;
    el.append(option('',key==='refund'?'无退款列':'请选择'));
    headers.forEach((h,i)=>{if(h)el.append(option(String(i),h));});
    if(mapping[key]>=0)el.value=String(mapping[key]);
    box.append(label,el);$('mappings').append(box);
  }
  const box=document.createElement('label'),el=document.createElement('select');
  el.id='map-currency';el.required=true;
  el.append(option('','请选择币种'),...currencies.map(c=>option(c,c)));
  box.append('金额币种',el);$('mappings').append(box);
  $('mapping-error').hidden=true;$('mapping').showModal();
}
$('file').onchange=async()=>{
  const file=$('file').files[0];$('file').value='';
  if(!file||reading)return;
  reading=true;$('import').disabled=true;feedback('正在读取本地文件…');
  try{
    if(file.size>MAX_BYTES)throw Error('请选择不超过 5 MiB 的订单文件。');
    const extension=file.name.split('.').at(-1).toLowerCase();
    if(!['csv','xlsx'].includes(extension))throw Error('请使用 UTF-8 CSV 或 XLSX 文件。');
    const bytes=new Uint8Array(await file.arrayBuffer());
    let table;
    if(extension==='csv'){
      let content;try{content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
      catch{throw Error('此 CSV 不是 UTF-8，请另存为「CSV UTF-8」。');}
      table=fromCsv(content);
    }else{
      const {readFirstSheet}=await import('./vendor/xlsx.mjs');
      table=await readFirstSheet(bytes);
    }
    feedback();prepareMapping(table,file.name,extension);
  }catch(error){feedback('未导入：'+error.message,true);}
  finally{reading=false;$('import').disabled=false;}
};
$('cancel-map').onclick=()=>$('mapping').close();
$('mapping').addEventListener('close',()=>{pending=null;$('import').focus();});
$('mapping-form').onsubmit=e=>{
  e.preventDefault();if(!pending)return;
  try{
    const mapping=Object.fromEntries(Object.keys(fields).map(k=>[k,$('map-'+k).value===''?-1:Number($('map-'+k).value)]));
    const record=dataset(pending.table,mapping,$('map-currency').value);
    install(record,pending.name);
    $('mapping').close();
    feedback('已导入 '+countText(record.rows.length)+' 行，数据仅在本页面使用。');
  }catch(error){const el=$('mapping-error');el.textContent=error.message;el.hidden=false;}
};
const portable=$('portable-picker'),portableFile=$('portable-file'),portableReceipt=$('portable-receipt'),
  portableStatus=$('portable-feedback'),portableSubmit=$('portable-submit');
$('open-portable').onclick=()=>{
  if(reading||portable.open)return;
  $('portable-form').reset();portableStatus.textContent='';portable.showModal();
};
$('portable-cancel').onclick=()=>portable.close();
portable.addEventListener('close',()=>$('open-portable').focus());
$('portable-form').onsubmit=async event=>{
  event.preventDefault();
  const file=portableFile.files[0];
  if(!file||reading)return;
  reading=true;portableFile.disabled=portableReceipt.disabled=portableSubmit.disabled=true;
  portableStatus.textContent='正在校验快照…';
  try{
    if(!/\.json$/i.test(file.name)||file.size>MAX_SNAPSHOT_BYTES)throw Error('请选择不超过 8 MiB 的 JSON 快照文件。');
    const verified=await loadPortableSnapshot(new Uint8Array(await file.arrayBuffer()),portableReceipt.value);
    if(!portable.open)return;
    install(verified.record,file.name,'portable');
    portable.close();
    const evidence=verified.receiptMatched?'文件与所填回执一致，指标已复核。':'指标与明细一致，未与 CLI 回执比对。';
    feedback(evidence+' 清洗文件摘要 '+verified.cleanedSha256.slice(0,12)+'。');
  }catch(e){if(portable.open)portableStatus.textContent=e.message;}
  finally{reading=false;portableFile.disabled=portableReceipt.disabled=portableSubmit.disabled=false;}
};
const snapshotAPI=globalThis.capTools;
if(typeof snapshotAPI?.artifactText==='function'&&typeof snapshotAPI?.records==='function'){
  const modal=$('snapshot-picker'),select=$('snapshot-runs'),load=$('snapshot-load'),error=$('snapshot-error');
  const times=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const prefix=value=>String(value??'').replace(/^Error invoking remote method '[^']+': Error: /,'');
  $('snapshots').hidden=false;
  $('snapshots').onclick=async()=>{
    if(reading||modal.open)return;
    error.textContent='正在读取本地运行记录…';select.replaceChildren();load.disabled=true;modal.showModal();
    try{
      const runs=(await snapshotAPI.records()).filter(r=>r.command==='snapshot-csv'&&r.status==='succeeded'&&r.managedFile);
      if(!modal.open)return;
      for(const r of runs.slice(0,30)){
        const ms=Date.parse(r.started);select.append(option(r.id,(Number.isFinite(ms)?times.format(ms)+' · ':'')+r.id.slice(0,8)+' · '+countText(r.result.rows)+' 行'));
      }
      error.textContent=runs.length?'':'还没有成功的经营快照。请先运行已绑定 CSV 的订单流程。';
      load.disabled=!runs.length;
    }catch(e){if(modal.open)error.textContent=prefix(e.message);}
  };
  $('snapshot-cancel').onclick=()=>modal.close();
  load.onclick=async()=>{
    if(!select.value||reading)return;
    reading=true;load.disabled=true;error.textContent='正在读取和复核…';
    const id=select.value;
    try{
      const {record,cleanedSha256}=loadSnapshot(await snapshotAPI.artifactText(id,'commerce.snapshot',1));
      if(!modal.open)return;
      install(record,'运行 '+id.slice(0,8),true);modal.close();
      feedback('已复核指标。清洗文件摘要 '+cleanedSha256.slice(0,12)+'。');
    }catch(e){if(modal.open)error.textContent=prefix(e.message);}
    finally{reading=false;load.disabled=!select.value;}
  };
}
bindCharts();
install(samples,'示例订单集');
