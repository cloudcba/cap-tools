const el=id=>document.getElementById(id);
const source=el('source'),convert=el('convert'),reveal=el('reveal');
const active=new Set(['queued','starting','running','stopping']);
let resultId, busy=false;
const sample={columns:['订单号（文本）','名称','数量','备注'],rows:[
  ['000123','插头, 青色',2,'首行\r\n下一行'],
  ['20261129000000001','带 "引号"',0,null],
  ['000125','温度计',-2,'=1+1']
]};
function note(message,failed=false){
  el('status').textContent=message;
  el('status').className=failed?'error':'';
}
function refresh(){
  convert.disabled=busy||!source.value.trim();
  reveal.disabled=busy||!resultId;
  source.readOnly=busy;el('example').disabled=busy;
}
function failure(error){note(String(error.message??error).replace(/^Error invoking remote method '[^']+': Error: /,''),true);}
source.oninput=()=>{
  if(resultId){resultId=null;note('源数据已修改。生成后才能定位新结果。');}
  refresh();
};
el('example').onclick=()=>{source.value=JSON.stringify(sample,null,2);source.oninput();source.focus();};
reveal.onclick=async()=>{try{await capTools.reveal(resultId);}catch(e){failure(e);}};
convert.onclick=async()=>{
  if(busy)return;
  resultId=null;busy=true;refresh();note('正在生成…');
  try{
    let input;
    try{input=JSON.parse(source.value);}catch{throw Error('请输入有效的 JSON。');}
    const id=await capTools.start('export-csv',input);
    for(;;){
      const run=await capTools.result(id);
      if(!run)throw Error('找不到本次运行。');
      if(!active.has(run.status)){
        if(run.status!=='succeeded')throw Error(run.failure_summary??run.error??'未生成 CSV。');
        resultId=id;
        note(run.result.csvFile+' · '+run.result.rows+' 行 × '+run.result.columns+' 列');
        break;
      }
      await new Promise(res=>setTimeout(res,220));
    }
  }catch(e){failure(e);}
  finally{busy=false;refresh();}
};
refresh();
