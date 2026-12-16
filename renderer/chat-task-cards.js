import {h} from './chat-dom.js';
import {icon} from './icons.js';

const states={unavailable:'授权已失效',review:'待核对',enabled:'已启用定时',manual:'仅手动',paused:'已保存 · 未启用'};
const status={queued:'排队',running:'运行中',stopping:'正在停止',succeeded:'成功',failed:'失败',
  timed_out:'超时',cancelled:'已停止',interrupted:'已中断',skipped:'已跳过'};
const when=value=>value&&Number.isFinite(+new Date(value))?new Date(value).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
export function createChatTaskCard({proposal,timing,target,control,openReview,openTask,run,openResult}){
  const card=h('section','chat-artifact-card chat-task-card'),mark=h('div','chat-artifact-icon'),copy=h('div','chat-artifact-copy');
  const title=h('strong','chat-artifact-title',proposal.name),state=h('span','chat-task-state', '正在创建');
  const summary=h('span','meta');
  mark.append(icon('schedules'));copy.append(title,state,summary);
  const actions=h('div','chat-task-actions');
  const review=control('重试创建',openReview,'chat-artifact-button');
  const latest=h('div','chat-task-latest');
  const history=h('details','chat-task-history'),header=h('summary','','执行时间线'),rows=h('ol','');
  history.append(header,rows);
  card.append(mark,copy,actions,latest,history);
  let stamp=null,pending=false,current=null;
  const manage=control('查看任务',()=>current&&openTask(current),'chat-artifact-button');
  const runOnce=control('运行一次',async()=>{
    if(!current||pending)return;
    const task=current;
    pending=true;runOnce.disabled=true;
    try{await run(task);}
    finally{pending=false;runOnce.disabled=!current?.canRun;}
  },'chat-artifact-button');
  function update(task){
    const key=JSON.stringify(task??null);
    current=task;
    if(key===stamp)return;
    stamp=key;
    title.textContent=task?.name??proposal.name;
    if(!task){
      state.textContent='正在创建或创建未成功';
      summary.textContent='触发：'+timing+' · '+target;
      actions.replaceChildren(review);latest.hidden=history.hidden=true;rows.replaceChildren();return;
    }
    const first=task.runs[0];
    state.textContent=states[task.state]??'已保存';
    summary.textContent='触发：'+task.timing+' · '+(proposal.path??task.target);
    if(manage.parentElement!==actions)actions.replaceChildren(manage,runOnce);
    runOnce.disabled=pending||!task.canRun;
    runOnce.textContent=task.state==='review'?'核对并运行':first&&['failed','timed_out','cancelled'].includes(first.status)?'再次运行':'运行一次';
    latest.hidden=false;
    latest.replaceChildren(h('span','meta',first?'最近一次：'+(status[first.status]??'未知状态')+' · '+when(first.startedAt):'尚未运行。'));
    if(first?.resultReady)latest.append(control('打开结果',()=>openResult(task,first),'chat-artifact-button chat-task-result'));
    history.hidden=!task.runs.length;rows.replaceChildren();
    for(const record of task.runs){
      const row=h('li','chat-task-run');
      row.append(h('strong','',status[record.status]??'未知状态'),
        h('span','meta',(record.trigger==='manual'?'手动':'定时')+' · '+when(record.startedAt)));
      if(record.note)row.append(h('span','meta chat-task-run-note',record.note));
      if(record.resultReady)row.append(control('查看结果',()=>openResult(task,record),'chat-artifact-button'));
      rows.append(row);
    }
  }
  update(null);
  return {element:card,update};
}
