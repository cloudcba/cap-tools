const $=id=>document.getElementById(id);
const log=$('log'),input=$('text'),send=$('send'),clear=$('clear'),status=$('status');
let history=[];
function add(role,content){
  const row=document.createElement('article'),label=document.createElement('strong'),text=document.createElement('p');
  row.className='turn '+role;label.textContent=role==='user'?'你':'模型';text.textContent=content;
  row.append(label,text);log.append(row);
}
clear.onclick=()=>{history=[];log.replaceChildren();status.textContent='';input.focus();};
document.querySelector('form').onsubmit=async event=>{
  event.preventDefault();
  if(send.disabled||!input.value.trim())return;
  const content=input.value.trim(),last=history.slice(-2),encode=v=>new TextEncoder().encode(v).length;
  const context=[...last,{role:'user',content}];
  const exceeds=parts=>parts.reduce((n,x)=>n+encode(x.content),0)>3800||parts.reduce((n,x)=>n+x.content.split('\n').length,0)>22;
  send.disabled=clear.disabled=input.disabled=true;status.textContent='等待宿主确认或回复…';
  try{
    if(!globalThis.capTools?.modelChat)throw Error('请使用支持模型桥接的 Cap Tools 安装正式插件。');
    const request=exceeds(context)?context.slice(-1):context;
    const result=await capTools.modelChat(request);
    if(result.status==='cancelled'){status.textContent='已取消，本轮未发送。';return;}
    add('user',content);add('assistant',result.text);
    history=[{role:'user',content},{role:'assistant',content:result.text}];input.value='';
    status.textContent=request.length===1&&last.length?'上一轮过长，本次未附带。':'';
  }catch(error){status.textContent=String(error?.message||'模型调用失败');}
  finally{send.disabled=clear.disabled=input.disabled=false;input.focus();}
};
