const el=id=>document.getElementById(id);
let resultId,busy=false;
function failure(error){el('status').textContent=String(error.message??error).replace(/^Error invoking remote method '[^']+': Error: /,'');}
async function refresh(){
  if(busy)return;
  busy=true;resultId=null;el('reveal').disabled=true;el('reload').disabled=true;
  try{
    const rows=await capTools.records();
    const job=rows.find(x=>x.command==='convert');
    if(!job){el('status').textContent='还没有转换记录。';return;}
    if(job.status!=='succeeded'){
      el('status').textContent=job.failure_summary??job.error??'本次转换尚未完成：'+job.status;
      return;
    }
    const result=job.result??(await capTools.result(job.id))?.result;
    if(!result?.xlsxFile){el('status').textContent='本次转换未返回 XLSX 文件。';return;}
    resultId=job.id;el('reveal').disabled=false;
    el('status').textContent=result.xlsxFile+' · '+result.rows+' 行 × '+result.columns+' 列';
  }catch(e){failure(e);}
  finally{busy=false;el('reload').disabled=false;}
}
el('reload').onclick=refresh;
el('reveal').onclick=async()=>{try{await capTools.reveal(resultId);}catch(e){failure(e);}};
await refresh();
