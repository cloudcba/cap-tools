import {icon} from './icons.js';

const names=new Map([
  ['request','已提交消息'],['codex_handshake','已连接 Codex App Server'],
  ['catalog_ready','已验证模型与推理设置'],['thread_ready','已创建本轮临时会话'],
  ['turn_ready','Codex 已接受本轮请求'],['http_ok','模型服务已响应'],
  ['agent_enabled','开始项目内自主处理'],['agent_read','已读取项目文件或目录'],
  ['agent_running','正在运行隔离脚本'],['agent_executed','已取得脚本运行结果'],['agent_created','已新建项目文件'],
  ['first_text','收到首段回复'],['stop_requested','已请求停止'],
  ['completed','回复完成'],['stopped','回复已停止'],['timed_out','等待回复超时'],
  ['incomplete','回复未完成'],['failed','请求失败'],['storage_failed','本机保存失败']
]);
const outcomes=new Map([['complete','已完成'],['loading','进行中'],['incomplete','未完成'],['stopped','已停止'],['failed','失败']]);
const elapsed=ms=>ms<1000?ms+' 毫秒':Number((ms/1000).toFixed(1))+' 秒';

export function createChatActivity(){
  const details=document.createElement('details');details.className='chat-activity';details.hidden=true;
  const summary=document.createElement('summary'),heading=document.createElement('span'),state=document.createElement('span'),list=document.createElement('ol');
  heading.textContent='运行日志';state.className='chat-activity-state';
  summary.append(icon('chevron'),heading,state);details.append(summary,list);
  let key='';
  return {element:details,update(message){
    const events=(message.activity??[]).filter(event=>names.has(event.step));
    details.hidden=!events.length;
    if(details.hidden)return;
    const signature=JSON.stringify([events,message.status]);
    if(signature===key)return;key=signature;
    const last=events.at(-1);
    state.textContent=message.status==='loading'?names.get(last.step):(outcomes.get(message.status)??'');
    if(message.status!=='loading'&&last.step!=='request')state.textContent+=' · '+elapsed(last.ms);
    details.dataset.status=message.status;
    list.replaceChildren(...events.map(event=>{
      const li=document.createElement('li'),label=document.createElement('span'),time=document.createElement('span');
      label.textContent=names.get(event.step);time.textContent='+'+elapsed(event.ms);li.append(label,time);return li;
    }));
  }};
}
