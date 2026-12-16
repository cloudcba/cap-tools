const $=id=>document.getElementById(id);
const host=globalThis.capTools;
const active=new Set(['queued','starting','running','stopping']);
const statusLabels={added:'新增',removed:'缺失',changed:'变更',unchanged:'相同'};
const phaseLabels={queued:'任务排队中…',starting:'正在校验文件…',running:'正在处理表格…',stopping:'正在停止…'};
const format=new Intl.NumberFormat('zh-CN');
const fileName=path=>path.split(/[\\/]/).at(-1);
let mode='clean',first,second,output,busy=false,runId,filter='all';

function status(message,isError=false){$('status').textContent=message;$('status').classList.toggle('error',isError);}
function node(tag,content){const n=document.createElement(tag);if(content!==undefined)n.textContent=content;return n;}
function controls(){
  const compare=mode==='compare';
  $('pick-clean').setAttribute('aria-pressed',String(!compare));
  $('pick-compare').setAttribute('aria-pressed',String(compare));
  for(const id of ['pick-clean','pick-compare','first','second','rules','key'])$(id).disabled=busy||!host;
  $('second').hidden=!compare;
  $('rules').hidden=compare;
  $('key-box').hidden=!compare;
  $('run').textContent=compare?'开始比对':'开始清洗';
  $('run').disabled=!host||busy||!first||(compare&&(!second||!$('key').value));
  $('cancel').hidden=!runId;
}
function clearResult(){
  output=null;filter='all';
  $('content').hidden=$('export').hidden=true;
  $('empty').hidden=false;
}
function intersect(){
  const key=$('key'), previous=key.value;
  const other=new Set(second?.headers??[]);
  const columns=(first?.headers??[]).filter(h=>other.has(h));
  const placeholder=!first||!second?'先选取两张表':columns.length?'选择唯一主键':'没有同名列';
  const placeholderOption=node('option',placeholder);placeholderOption.value='';
  key.replaceChildren(placeholderOption,...columns.map(h=>{const opt=node('option',h);opt.value=h;return opt;}));
  const heuristic=columns.find(h=>['order_id','订单号','订单编号','sku','货品编号','ID','id'].includes(h));
  key.value=columns.includes(previous)?previous:heuristic??'';
}
function renderMode(next) {
  if(mode!==next)clearResult();
  mode=next;
  const compare=mode==='compare';
  $('setup-title').textContent=compare?'选取基准表与对照表':'选择待清洗的表';
  $('setup-note').textContent='UTF-8 CSV · 单文件最大 3 MiB · 第一行为表头';
  $('first-role').textContent=compare?'基准表 / 旧版本':'源表';
  $('out-title').textContent=compare?'比对结果':'清洗结果';
  status(compare?'选取两张 CSV，指定用于匹配行的唯一主键。':'选取一个 CSV 后开始。');
  controls();
}
async function monitor(id) {
  runId=id;controls();
  for(;;){
    const job=await host.result(id);
    if(!job)throw Error('没有找到运行记录。');
    if(!active.has(job.status)){
      if(job.status!=='succeeded')throw Error(job.status==='cancelled'?'已取消处理。':job.error??'此项操作未完成。');
      return job.result;
    }
    status(phaseLabels[job.status]);
    await new Promise(resolve=>setTimeout(resolve,200));
  }
}
const message=error=>String(error?.message??error).replace(/^Error invoking remote method '[^']+': Error: /,'');
async function task(operation){
  busy=true;controls();
  try{await operation();}
  catch(e){const detail=message(e);status(detail,detail!=='已取消处理。');}
  finally{busy=false;runId=null;controls();}
}
function pick(slot){
  task(async()=>{
    const path=await host.choose('file');
    if(!path)return;
    const data=await monitor(await host.start('inspect',{first:path}));
    clearResult();
    const file={path,headers:data.headers,rows:data.rows};
    if(slot==='first')first=file;else second=file;
    $(slot+'-name').textContent=fileName(path);
    $(slot+'-name').title=fileName(path);
    $(slot+'-meta').textContent=format.format(data.rows)+' 行 · '+data.headers.length+' 列 · 点击替换';
    intersect();
    status(mode==='clean'?'源表已就绪。':first&&second&&$('key').options.length===1?'两张表没有同名列，无法比对。':'已读取文件，可核对所选表及主键。');
  });
}

function metrics(values){
  $('metrics').replaceChildren(...values.map(([label,value])=>{
    const tile=node('div');tile.className='metric';tile.append(node('span',label),node('strong',format.format(value)));return tile;
  }));
}
function renderTable(headers,rows){
  const header=node('tr');
  for(const title of headers){const th=node('th',title);th.scope='col';header.append(th);}
  $('headers').replaceChildren(header);
  if(!rows.length){
    const row=node('tr'),td=node('td','没有符合条件的记录。');
    td.colSpan=headers.length;row.append(td);$('rows').replaceChildren(row);return;
  }
  $('rows').replaceChildren(...rows.map(({values,type})=>{
    const row=node('tr');if(type)row.dataset.status=type;
    for(const cell of values){const td=node('td',cell||'—');row.append(td);}
    return row;
  }));
}
function renderOutput(){
  if(!output)return;
  const result=output.result;
  $('content').hidden=$('export').hidden=false;
  $('empty').hidden=true;
  $('protection').hidden=!result.protectedCells;
  $('protection').textContent=result.protectedCells?'为防止表格软件执行公式，导出文件将 '+format.format(result.protectedCells)+' 个形似公式的值标记为文本。':'';
  if(mode==='clean'){
    metrics([['保留行',result.rows],['删除空行',result.blankRows],['删除重复',result.duplicates],['修剪单元格',result.trimmedCells]]);
    $('details').textContent='源数据 '+format.format(result.inputRows)+' 行 · 输出 '+format.format(result.rows)+' 行 · CSV 已生成';
    $('result-filters').hidden=true;
    $('preview-note').textContent='清洗后预览 · '+result.preview.length+' / '+format.format(result.rows)+' 行；完整结果见 CSV。';
    renderTable(result.headers,result.preview.map(values=>({values})));
  }else{
    metrics(Object.entries(statusLabels).map(([key,label])=>[label,result.counts[key]]));
    const schemaNotes=[result.addedHeaders.length?'新增列：'+result.addedHeaders.join('、'):'',result.removedHeaders.length?'缺失列：'+result.removedHeaders.join('、'):''].filter(Boolean);
    $('details').textContent='基准表 '+format.format(result.firstRows)+' 行 · 对照表 '+format.format(result.secondRows)+' 行 · 差异报告 '+format.format(result.reportRows)+' 条'+(schemaNotes.length?' · '+schemaNotes.join('；'):'');
    $('result-filters').hidden=false;
    for(const button of $('result-filters').querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.dataset.filter===filter));
    const rows=result.preview.filter(x=>filter==='all'||x[0]===filter).map(([type,...parts])=>({type,values:[statusLabels[type],...parts]}));
    $('preview-note').textContent='明细预览 · 每种状态最多 25 条。变更按字段逐条列出；完整差异请查看 CSV，相同记录不导出。';
    renderTable(['状态','主键','字段','基准值','对照值'],rows);
  }
}

$('pick-clean').onclick=()=>renderMode('clean');
$('pick-compare').onclick=()=>renderMode('compare');
$('first').onclick=()=>pick('first');
$('second').onclick=()=>pick('second');
$('key').onchange=()=>{clearResult();controls();};
for(const id of ['trim','remove-blank','dedupe'])$(id).onchange=clearResult;
$('result-filters').onclick=e=>{
  const choice=e.target.closest('button[data-filter]');
  if(!choice)return;
  filter=choice.dataset.filter;renderOutput();
};
$('run').onclick=()=>{
  clearResult();status('正在提交…');
  task(async()=>{
    const input=mode==='clean'?{first:first.path,trim:$('trim').checked,removeBlank:$('remove-blank').checked,dedupe:$('dedupe').checked}:
      {first:first.path,second:second.path,key:$('key').value};
    const id=await host.start(mode,input),result=await monitor(id);
    output={id,result};renderOutput();status('处理完成，已生成 CSV。');
  });
};
$('cancel').onclick=async()=>{
  if(!runId)return;
  try{await host.cancel(runId);}catch(e){status(message(e),true);}
};
$('export').onclick=async()=>{
  if(!output)return;
  try{await host.reveal(output.id);}catch(e){status(message(e),true);}
};
renderMode('clean');
if(!host)status('此工具需在 Cap Tools 中打开，才能选择文件与保存结果。',true);
