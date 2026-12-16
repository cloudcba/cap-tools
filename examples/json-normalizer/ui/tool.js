// Theme is a page decision. Older hosts fall back to the CSS media query.
function followHostAppearance(host){
  if(!host?.appearance||!host?.onAppearanceChanged)return;
  const apply=({theme})=>{document.documentElement.dataset.theme=theme;};
  let receivedChange=false;
  const unsubscribe=host.onAppearanceChanged(value=>{receivedChange=true;apply(value);});
  window.addEventListener('pagehide',unsubscribe,{once:true});
  void host.appearance().then(value=>{if(!receivedChange)apply(value);}).catch(()=>{});
}
followHostAppearance(window.capTools);

const $=id=>document.getElementById(id);
const source=$('source'),output=$('output'),indent=$('indent');
const active=new Set(['queued','starting','running','stopping']);
let busy=false, current;
function notice(message,failed=false) {
  $('status').textContent=message;$('status').className=failed?'error':'';
}
function refresh() {
  $('count').textContent=source.value.length+' 字符';
  $('format').disabled=busy||!source.value.trim();
  $('example').disabled=busy;indent.disabled=busy;source.readOnly=busy;
  $('cancel').hidden=!current;$('select').disabled=!output.value;
}
function simpleError(e) {return String(e.message??e).replace(/^Error invoking remote method '[^']+': Error: /,'');}
$('example').onclick=()=>{source.value='{"订单":"SO-1001","数量":[2,5],"完成":false}';refresh();source.focus();};
source.oninput=refresh;
$('select').onclick=()=>{output.focus();output.select();notice('已选中结果，用系统快捷键复制。');};
$('cancel').onclick=()=>capTools.cancel(current).catch(e=>notice(simpleError(e),true));
async function monitor(id){
  current=id;refresh();
  for(;;){
    const row=await capTools.result(id);
    if(!row)throw Error('找不到本次运行');
    if(!active.has(row.status)){
      if(row.status!=='succeeded')throw Error(row.error??'未完成格式化');
      output.value=row.result.formatted;
      notice('格式化完成 · '+output.value.length+' 字符');return;
    }
    notice({queued:'等待执行…',starting:'正在校验…',running:'正在格式化…',stopping:'正在停止…'}[row.status]);
    await new Promise(r=>setTimeout(r,160));
  }
}
async function withRun(operation){
  busy=true;refresh();
  try {await operation();}
  catch(e){notice(simpleError(e),true);}
  finally{current=null;busy=false;refresh();}
}
$('format').onclick=()=>{
  output.value='';notice('正在提交…');
  return withRun(async()=>{
    const n=Number(indent.value);
    await capTools.prefs({indent:n});
    await monitor(await capTools.start('format',{text:source.value,indent:n}));
  });
};
try {
  const info=await capTools.info();
  $('name').textContent=info.name;document.title=info.name;
  indent.value=String((await capTools.prefs()).indent===4?4:2);
  const pending=(await capTools.records()).find(r=>r.command==='format'&&active.has(r.status));
  if(pending)await withRun(()=>monitor(pending.id));
}catch(e){notice(simpleError(e),true);}
refresh();
