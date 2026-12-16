const $=id=>document.getElementById(id);
const clean=e=>String(e.message).replace(/^Error invoking remote method '[^']+': Error: /,'');
let directory, proof, active, busy=false;
const status=(t,error=false)=>{$('status').textContent=t;$('status').className=error?'error':'muted';};
function buttons(){
  $('preview').disabled=busy||!directory||!$('prefix').value.trim();$('apply').disabled=busy||!proof;$('pick').disabled=busy;$('prefix').disabled=busy;
}
function changed(){proof=null;buttons();$('table').hidden=true;}
$('pick').onclick=async()=>{try{const v=await capTools.choose('directory');if(v){directory=v;$('selected').textContent=v;changed();}}catch(e){status(clean(e),true);}};
$('prefix').oninput=changed;
$('cancel').onclick=()=>{if(active)capTools.cancel(active).catch(e=>status(clean(e),true));};
function display(result){
  proof=result.count>0&&!result.rows.some(x=>x.conflict)?result.proof:null;
  $('table').tBodies[0].replaceChildren(...result.rows.map(item=>{
    const tr=document.createElement('tr');
    for(const s of [item.fromName,item.toName,item.conflict?'冲突':'可改名']){const td=document.createElement('td');td.textContent=s;td.title=s;tr.append(td);}return tr;
  }));
  $('table').hidden=!result.count;status(result.count?(proof?'已预览 '+result.count+' 个文件，尚未修改。':'存在冲突，不可执行。'):'没有需要改名的文件。',result.count>0&&!proof);
}
async function monitor(command,runId){
  active=runId;$('cancel').hidden=false;$('progress').hidden=false;
  for(;;){
    const row=await capTools.result(runId);
    if(!row?.status)throw Error('找不到运行记录');
    if(row.progress!=null)$('progress').value=row.progress;
    if(row.status==='queued')status('等待执行…');
    if(row.status==='starting')status('检查目录和插件…');
    if(row.status==='running')status(command==='preview'?'正在扫描文件…':'正在执行改名…');
    if(row.status==='stopping')status('正在停止…');
    if(['queued','starting','running','stopping'].includes(row.status)){await new Promise(r=>setTimeout(r,240));continue;}
    if(row.status!=='succeeded')throw Error(row.error??row.status);
    if(command==='preview'&&directory)display(row.result);
    else if(command==='apply'){changed();status('已改名 '+row.result.renamed+' 个文件。');}
    else status('上次预览已完成，请重新选择目录。');
    return;
  }
}
async function run(cmd){
  busy=true;buttons();status(cmd==='preview'?'正在扫描文件…':'等待确认或正在改名…');
  try{const input={directory,prefix:$('prefix').value};if(cmd==='apply')input.proof=proof;else {proof=null;await capTools.prefs({prefix:input.prefix});}await monitor(cmd,await capTools.start(cmd,input));}
  catch(e){changed();status(clean(e),true);}
  finally{busy=false;active=null;$('cancel').hidden=true;$('progress').hidden=true;buttons();}
}
$('preview').onclick=()=>run('preview');$('apply').onclick=()=>run('apply');
$('prefix').value=(await capTools.prefs()).prefix??'';
const previous=(await capTools.records()).find(r=>['queued','starting','running','stopping'].includes(r.status));
if(previous){busy=true;buttons();try{await monitor(previous.command,previous.id);}catch(e){status(clean(e),true);}finally{busy=false;$('cancel').hidden=true;$('progress').hidden=true;}}
buttons();
