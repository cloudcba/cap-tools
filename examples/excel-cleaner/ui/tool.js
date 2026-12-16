const $=id=>document.getElementById(id);
const clean=e=>String(e.message).replace(/^Error invoking remote method '[^']+': Error: /,'');
const basename=p=>String(p??'').split(/[\\/]/).at(-1);
const phases={queued:'排队中',starting:'准备中',running:'清洗中',stopping:'停止中',succeeded:'已完成',failed:'失败',cancelled:'已停止',timed_out:'超时',interrupted:'已中断'};
const busy=new Set(['queued','starting','running','stopping']);
const messages={queued:'已加入队列，等待可用执行位。',starting:'正在检查插件及文件。',running:'正在清洗工作簿。',stopping:'正在停止，请稍候。'};
let file,ready=false,id,submitting=false,picking=false,initializing=true;
const status=(t,error=false)=>{if($('status').textContent!==t)$('status').textContent=t;$('status').className=error?'error':'muted';};
const phase=(key)=>{const b=$('result-badge');b.textContent=phases[key]??'未运行';b.dataset.state=key;};
function controls(){
  const running=!!id||submitting||initializing;
  $('run').disabled=!file||!ready||running||picking;
  $('pick').disabled=running||picking;
  for(const input of ['sheet','columns','drop'])$(input).disabled=running;
  $('cancel').hidden=!id;
}
function clearResult(){
  for(const element of ['metrics','preview','result-file','log-details','empty'])$(element).hidden=true;
  $('log-details').open=false;$('output').onclick=null;
}
function showLogs(logs){
  if(!Array.isArray(logs)||!logs.length)return;
  $('logs').textContent=logs.join('\n');$('log-details').hidden=false;
}
function display(result,runId){
  const tr=(cells,tag)=>{
    const row=document.createElement('tr');
    for(const x of cells){const td=document.createElement(tag);td.textContent=x;td.title=x;if(tag==='th')td.scope='col';row.append(td);}
    return row;
  };
  const {inputRows,outputRows,removedRows,converted,invalid}=result;
  for(const [metric,value] of Object.entries({input:inputRows,output:outputRows,removed:removedRows,invalid}))$(metric+'-count').textContent=String(value);
  $('metrics').hidden=false;
  $('table').tHead.replaceChildren(tr(result.headers,'th'));
  $('table').tBodies[0].replaceChildren(...result.rows.map(row=>tr(row,'td')));
  $('preview').hidden=false;
  phase('succeeded');status('已完成。转换 '+converted+' 个值，保留 '+invalid+' 个异常值。'+(result.requiresRecalculation?' 输出含公式，交给其他程序前请用 Excel 重算并保存。':''));
  if(result.outputFile){
    $('output-name').textContent=basename(result.outputFile);
    $('result-file').hidden=false;
    $('output').onclick=()=>capTools.reveal(runId).catch(e=>status(clean(e),true));
  }
}
function finish(r){
  clearResult();
  if(r.status==='succeeded'&&r.result)display(r.result,r.id);
  else{phase(r.status);status(r.error??phases[r.status]??'未完成运行。',r.status!=='cancelled');}
  showLogs(r.logs);
}
$('pick').onclick=async()=>{
  picking=true;controls();
  try{
    const chosen=await capTools.choose('file');
    if(chosen){file=chosen;$('selected').textContent=basename(file);$('selected').title=file;}
  }catch(e){status(clean(e),true);}
  finally{picking=false;controls();}
};
$('cancel').onclick=async()=>{
  if(!id||$('cancel').disabled)return;
  $('cancel').disabled=true;
  try{if(!await capTools.cancel(id))$('cancel').disabled=false;}
  catch(e){$('cancel').disabled=false;status(clean(e),true);}
};
async function monitor(runId){
  id=runId;clearResult();controls();$('progress').hidden=false;$('progress').removeAttribute('value');$('cancel').disabled=false;
  try{
    for(;;){
      const r=await capTools.result(runId);
      if(!r?.status)throw Error('找不到运行记录');
      if(Number.isFinite(r.progress))$('progress').value=Math.max(0,Math.min(1,r.progress));
      if(busy.has(r.status)){
        phase(r.status);status(messages[r.status]);
        if(r.status==='stopping')$('cancel').disabled=true;
        await new Promise(resolve=>setTimeout(resolve,240));continue;
      }
      finish(r);break;
    }
  }catch(e){phase('failed');status(clean(e),true);}
  finally{id=null;controls();$('progress').hidden=true;}
}
$('run').onclick=async()=>{
  if(!file||!ready||id||submitting||picking||initializing)return;
  submitting=true;controls();clearResult();phase('starting');status('正在提交清洗任务。');
  try{
    const prefs={sheetName:$('sheet').value,columns:$('columns').value,dropEmpty:$('drop').checked};
    await capTools.prefs(prefs);await monitor(await capTools.start('clean',{inputFile:file,...prefs}));
  }catch(e){phase('failed');status(clean(e),true);}
  finally{submitting=false;controls();}
};
controls();
try{
  const prefs=await capTools.prefs();
  $('sheet').value=prefs.sheetName??'';$('columns').value=prefs.columns??'';$('drop').checked=prefs.dropEmpty??false;
  const state=await capTools.status();
  ready=state.ok;$('runtime').textContent=state.ok?'Python '+state.version+' · 依赖可用':state.error+'。请在工作台「运行环境」中检查对应解释器和依赖。';
  $('runtime-badge').textContent=state.ok?'已就绪':'需配置';$('runtime-details').open=!state.ok;
  controls();
  const history=await capTools.records(),last=history.find(x=>x.command==='clean');
  initializing=false;
  if(last&&busy.has(last.status))await monitor(last.id);else if(last)finish(last);
}catch(e){status(clean(e),true);}
finally{initializing=false;controls();}
