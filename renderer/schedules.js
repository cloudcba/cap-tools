import {parseCron,nextCronTime} from './cron-expression.js';
import {icon} from './icons.js';
import {buildScheduleRunDetails,scheduleRunDuration,scheduleRunKey} from './schedule-logs.js';

const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const timeDisplay={month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'};
const upcoming=t=>new Date(t).toLocaleString('zh-CN',{weekday:'short',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
const when=t=>t!=null&&Number.isFinite(+new Date(t))?new Date(t).toLocaleString('zh-CN',timeDisplay):'—';
const labels={queued:'待运行',running:'运行中',succeeded:'成功',failed:'失败',timed_out:'超时',cancelled:'已停止',interrupted:'已中断',skipped:'已跳过',stopping:'停止中'};
const waiting=new Set(['queued','running','stopping']);
const groupLabel=runtime=>runtime==='python'?'Python':'JavaScript';
const days=['日','一','二','三','四','五','六'];
const weekdays=[1,2,3,4,5,6,0];
const modeOf=calendar=>!calendar?'interval':calendar.cron?'cron':calendar.weekdays.length===7?'daily':'weekly';
const describeTiming=task=>task.manualOnly?'仅手动':task.calendar?.cron?'Cron '+task.calendar.cron+'（本机）':task.calendar
  ? (modeOf(task.calendar)==='daily'?'每天':'每周'+weekdays.filter(day=>task.calendar.weekdays.includes(day)).map(day=>days[day]).join('、'))+' '+task.calendar.time+'（本机）'
  :'每 '+task.intervalMinutes+' 分钟';


export async function renderSchedules(panel,{safe,notify,origin,openChat,listContainer,openList,onChoose}){
  const api=(name,...args)=>globalThis.host[name](...args);
  const root=el('section','schedule-view');
  const action=(caption,fn,cls='')=>{
    const b=el('button',cls,caption);b.type='button';
    b.onclick=()=>safe(fn);return b;
  };
  const top=el('div','schedule-top');
  const title=el('div');title.append(el('div','schedule-eyebrow','LOCAL TASKS'),el('h1','','任务'),
    el('p','schedule-description','本地脚本和已授权的插件命令支持手动运行，也可按计划触发。执行不调用模型。'));
  const topActions=el('div','schedule-actions schedule-top-actions');
  const showList=action('任务列表',()=>openList?.());
  const newButton=action('＋ 新建任务',()=>openForm(),'primary');
  topActions.append(showList,newButton);top.append(title,topActions);
  if(!openList)showList.hidden=true;
  const left=el('section','schedule-index'),right=el('dialog','schedule-dialog chat-dialog');
  right.setAttribute('aria-labelledby','cap-schedule-form-title');
  const listHeader=el('div','schedule-index-head'),search=el('input','field');
  search.type='search';search.placeholder='搜索任务';search.setAttribute('aria-label','搜索任务');
  listHeader.append(el('strong','','任务'),action('＋ 新建任务',()=>{onChoose?.();openForm();}));
  const list=el('div','schedule-index-list');left.append(listHeader,search,list);
  const taskSelect=el('select','field');taskSelect.setAttribute('aria-label','切换当前任务');
  const detail=el('section','schedule-panel schedule-detail');
  let tasks=[],records=[],currentId=null,lastPaint='',formOrigin=origin??null,generated=null;
  search.oninput=()=>paintList();
  taskSelect.onchange=()=>chooseTask(taskSelect.value);
  const closeForm=action('',()=>{if(!busy)right.close();},'schedule-dialog-close');
  closeForm.append(icon('close'));closeForm.setAttribute('aria-label','关闭任务窗口');
  const formHeader=el('div','schedule-dialog-header'),formTitle=el('h2','', '新建任务'),formLead=el('p','schedule-description');
  formTitle.id='cap-schedule-form-title';
  const formCopy=el('div','schedule-dialog-copy');formCopy.append(formTitle,formLead);
  formHeader.append(formCopy,closeForm);
  let returnFocus;
  const form=el('div','schedule-fields');
  const label=(text,control)=>{const field=el('label','schedule-field');field.append(el('span','',text),control);return field;};
  const section=(number,title,content)=>{const b=el('section','schedule-form-section'),heading=el('h3','schedule-form-heading');heading.append(el('span','schedule-form-number',number),el('span','',title));b.append(heading,...content);return b;};
  const name=el('input','field');name.maxLength=80;name.placeholder='例如：每周库存报告';name.setAttribute('aria-label','任务名称');

  const sourceBox=el('div','schedule-picker'),sourceInfo=el('p','schedule-description','尚未选择脚本');
  let selected=null,inFlight=false,dirty=false,busy=false,commands=[],editingTask=null;
  const option=(value,label)=>{const node=el('option','',label);node.value=value;return node;};
  function timingControl(task={},draft){
    const node=el('div','schedule-timing');
    let activeMode=draft?.mode??(task.manualOnly?'manual':modeOf(task.calendar));
    const segments=el('div','schedule-segments');segments.setAttribute('role','group');segments.setAttribute('aria-label','触发方式');
    const switches=[['manual','仅手动'],['daily','每天'],['weekly','每周'],['interval','间隔'],['cron','Cron']].map(([value,name])=>{
      const button=action(name,()=>{
        activeMode=value;paint();if(draft)Object.assign(draft,snapshot());onMode?.();
      },'schedule-segment');
      button.dataset.mode=value;segments.append(button);return button;
    });
    let onMode;
    const interval=el('input','field');interval.type='number';interval.min='1';interval.max='10080';interval.step='1';
    interval.value=draft?.minutes??task.intervalMinutes??60;
    const clock=el('input','field');clock.type='time';clock.required=true;
    clock.value=draft?.time??task.calendar?.time??'09:00';
    const cron=el('input','field');cron.maxLength=160;cron.placeholder='*/15 9-18 * * MON-FRI';
    cron.value=draft?.expression??task.calendar?.cron??'';
    cron.spellcheck=false;
    const preview=el('p','schedule-timing-preview');preview.setAttribute('role','status');
    const cronBox=el('div','schedule-cron');cronBox.append(label('Cron 表达式（分 时 日 月 星期）',cron));
    const minutesField=label('间隔（分钟）',interval),timeField=label('时间（本机时区）',clock);
    const selection=el('fieldset','schedule-weekday-field');
    const checks=el('div','schedule-weekdays');
    selection.append(el('legend','','星期'),checks);
    const preset=draft?.weekdays??(modeOf(task.calendar)==='weekly'?task.calendar.weekdays:[1,2,3,4,5]);
    const inputs=weekdays.map(day=>{
      const check=el('input');check.type='checkbox';check.checked=preset.includes(day);
      const chip=el('label','schedule-day');check.setAttribute('aria-label','星期'+days[day]);chip.append(check,el('span','',days[day]));checks.append(chip);
      return [day,check];
    });
    function snapshot(){
      return {mode:activeMode,expression:cron.value,minutes:interval.value,time:clock.value,weekdays:inputs.filter(([,check])=>check.checked).map(([day])=>day)};
    }
    function paint(){
      for(const b of switches)b.setAttribute('aria-pressed',String(b.dataset.mode===activeMode));
      minutesField.hidden=activeMode!=='interval';timeField.hidden=!['daily','weekly'].includes(activeMode);
      clock.required=!timeField.hidden;selection.hidden=activeMode!=='weekly';cronBox.hidden=activeMode!=='cron';
      const value=snapshot();let hint='',error='';
      try{
        if(activeMode==='manual')hint='只在点击「运行一次」时执行。';
        else if(activeMode==='interval'){
          const n=Number(value.minutes);
          if(!Number.isInteger(n)||n<1||n>10080)throw Error('请填写 1–10080 分钟的运行间隔。');
          hint='启用后每 '+n+' 分钟运行一次。首次运行在一个间隔后。';
        }else if(activeMode==='cron'&&!value.expression.trim())hint='例如 */15 9-18 * * MON-FRI，表示工作日 9–18 时每 15 分钟。';
        else{
          let expression=value.expression;
          if(activeMode!=='cron'){
            if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.time))throw Error('请选择有效的本机时间。');
            if(activeMode==='weekly'&&!value.weekdays.length)throw Error('请至少选择一个运行日。');
            const [hour,minute]=value.time.split(':').map(Number);
            expression=minute+' '+hour+' * * '+(activeMode==='daily'?'*':value.weekdays.join(','));
          }
          const first=nextCronTime(expression,Date.now()),second=nextCronTime(expression,first);
          hint='运行时间预览（本机）：'+upcoming(first)+'、'+upcoming(second);
        }
      }catch(e){error=e.message;}
      preview.textContent=error||hint;preview.classList.toggle('schedule-alert',!!error);
      cron.setAttribute('aria-invalid',String(activeMode==='cron'&&!!error));
    }
    node.oninput=node.onchange=()=>{paint();if(draft)Object.assign(draft,snapshot());onMode?.();};
    paint();const timingFields=el('div','schedule-timing-fields');timingFields.append(minutesField,timeField,selection,cronBox);
    node.append(segments,timingFields,preview);
    return {node,onChange:fn=>{onMode=fn;},manual:()=>activeMode==='manual',set(value={}){
        activeMode=value.mode??'manual';interval.value=value.minutes??60;clock.value=value.time??'09:00';cron.value=value.expression??'';
        for(const [day,check] of inputs)check.checked=(value.weekdays??[1,2,3,4,5]).includes(day);
        paint();
      },disable(value){for(const control of [...switches,interval,clock,cron,...inputs.map(([,check])=>check)])control.disabled=value;},
      read(kind){
        const value=snapshot();
        if(value.mode==='cron'){
          const {expression}=parseCron(value.expression);nextCronTime(expression,Date.now());
          return {calendar:{cron:expression}};
        }
        if(value.mode==='manual')return {manualOnly:true};
        if(value.mode==='interval'){
          const minutes=Number(value.minutes);
          if(!Number.isInteger(minutes)||minutes<1||minutes>10080)throw Error('请填写 1–10080 分钟的运行间隔');
          return kind==='plugin'?{minutes}:{intervalMinutes:minutes};
        }
        if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.time))throw Error('请选择有效的本机时间');
        if(value.mode==='weekly'&&!value.weekdays.length)throw Error('请至少选择一个运行日');
        return {calendar:{time:value.time,weekdays:value.mode==='daily'?weekdays:value.weekdays}};
      }};
  }
  const timing=timingControl();
  const timingDrafts=new Map();

  const kind=el('select','field');kind.append(option('script','本地脚本'),option('plugin','插件命令'));
  const command=el('select','field');command.append(option('','请选择命令'));
  const args=el('textarea','field');args.rows=4;args.spellcheck=false;args.value='{}';args.placeholder='例如：{"text":"[]"}';
  const commandInfo=el('p','schedule-description','可从「开放 CLI」按命令授权。只列出允许独立执行的命令。');
  const generatedReview=el('div','schedule-picker');
  const code=el('pre','schedule-proposal-code'),acceptScript=el('input');acceptScript.type='checkbox';acceptScript.onchange=()=>updateForm();
  generatedReview.append(el('strong','','模型生成的脚本 · 未执行'),code,label('我已审阅这段脚本',acceptScript));
  const paramsHelp=el('p','schedule-description','参数保存在本机，请勿填入密钥。使用 CLI describe 查看输入定义。');
  const scriptHint=el('p','schedule-description','支持单文件 .mjs / .js / .cjs / .py。保存时登记副本，不执行代码；修改原文件不会更新已保存计划。');
  const pluginFields=el('div','schedule-picker');pluginFields.append(label('已授权命令',command),commandInfo,label('输入参数（JSON）',args),paramsHelp);
  const commandKey=c=>c.plugin+'/'+c.command;
  kind.onchange=command.onchange=()=>{updateForm();};
  const pick=action('选择脚本文件…',async()=>{
    const value=await api('script-pick');
    if(value){selected=value;generated=null;updateForm();}
  });
  sourceBox.append(pick,sourceInfo);
  const create=action('保存为暂停计划',async()=>{
    if(busy)return;
    feedback.hidden=true;
    try{
      const value=name.value.trim(),trigger=timing.read(kind.value);
      if(!value)throw Error('请填写任务名');
      if(kind.value==='script'&&generated&&!acceptScript.checked)throw Error('请先审阅模型生成的脚本');
      busy=true;updateForm();
      const association=formOrigin?.conversationId?{originConversationId:formOrigin.conversationId,
        ...(formOrigin.messageId?{originMessageId:formOrigin.messageId}:{})}:{};
      if(kind.value==='plugin'){
        const active=commands.find(c=>commandKey(c)===command.value);
        if(!active)throw Error('请选择已授权的命令');
        let input;
        try{input=JSON.parse(args.value);if(!input||typeof input!=='object'||Array.isArray(input))throw Error();}catch{throw Error('请输入有效的 JSON 参数对象');}
        if(editingTask){await api('command-plan-update',editingTask.id,{name:value,plugin:active.plugin,command:active.command,...trigger,input});currentId=editingTask.id;}
        else currentId=await api('command-plan-create',{name:value,plugin:active.plugin,command:active.command,...trigger,input,...association});
        args.value='{}';
      }else{
        if(!selected)throw Error('请选择脚本文件');
        const saved=editingTask?await api('script-update',editingTask.id,{name:value,...(selected.id?{sourceId:selected.id}:{}),...trigger}):await api('script-create',{name:value,sourceId:selected.id,...trigger,...association});currentId=saved.id;
      }
      const edited=!!editingTask;right.close();selected=null;generated=null;editingTask=null;name.value='';await refresh();
      notify(edited?'任务修改已保存。':trigger.manualOnly?'手动任务已保存。点击「运行一次」即可触发。':'已保存暂停计划，建议先运行一次再启用。');
      if(!edited&&association.originMessageId&&openChat)await openChat(association.originConversationId,association.originMessageId);
    }catch(error){
      if(!right.open)throw error;
      feedback.textContent=error?.message??'保存任务失败。';feedback.hidden=false;
      feedback.scrollIntoView?.({block:'nearest'});
    }finally{busy=false;updateForm();}
  },'primary');
  const feedback=el('p','schedule-form-feedback');feedback.setAttribute('role','alert');feedback.hidden=true;
  const cancel=action('取消',()=>{if(!busy)right.close();});
  timing.onChange(()=>{feedback.hidden=true;updateForm();});
  function updateForm(){
    create.textContent=busy?'正在保存…':editingTask?'保存修改':timing.manual()?'保存手动任务':'保存为暂停计划';
    sourceInfo.textContent=selected?selected.name+' · '+groupLabel(selected.runtime)+' · '+selected.sha256.slice(0,12):'尚未选择脚本';
    const usePlugin=kind.value==='plugin';
    sourceBox.hidden=scriptHint.hidden=usePlugin;pluginFields.hidden=!usePlugin;
    const active=commands.find(c=>commandKey(c)===command.value);
    commandInfo.textContent=active?'版本 '+active.version+' · 保存后请先试跑。':'可从「开放 CLI」按命令授权。只列出允许独立执行的命令。';
    generatedReview.hidden=usePlugin||!generated;
    create.disabled=busy||!name.value.trim()||!(usePlugin?active:selected&&(!generated||acceptScript.checked));
    closeForm.disabled=cancel.disabled=pick.disabled=command.disabled=acceptScript.disabled=busy;name.readOnly=args.readOnly=busy;kind.disabled=busy||!!editingTask||!!formOrigin?.messageId;timing.disable(busy);
  }
  name.oninput=updateForm;updateForm();
  const originLink=action('查看关联对话',()=>openChat?.(formOrigin?.conversationId),'schedule-text');
  const footer=el('div','schedule-dialog-footer'),footerNote=el('p','schedule-description','保存不会执行任务。');
  const footerButtons=el('div','schedule-actions');footerButtons.append(cancel,create);footer.append(footerNote,footerButtons);
  form.append(section('01','任务名称',[name,originLink]),
    section('02','执行内容',[label('任务类型',kind),sourceBox,scriptHint,generatedReview,pluginFields]),
    section('03','触发方式',[timing.node]),feedback);
  right.append(formHeader,form,footer);
  form.addEventListener('input',()=>{if(!busy)feedback.hidden=true;});
  right.addEventListener('close',()=>{if(returnFocus?.isConnected)returnFocus.focus();});
  right.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  const history=el('section','schedule-history'),historyTitle=el('div','schedule-panel-title');
  historyTitle.append(el('h2','','最近运行'),el('span','schedule-description','手动、定时和跳过记录'));
  const runs=el('div','schedule-list');history.append(historyTitle,runs);
  const body=el('div','schedule-detail-body');detail.append(body,history);
  root.append(top,taskSelect,detail,right,el('p','schedule-footer','仅在 Cap Tools 运行时调度。关闭、错过或重叠不会自动补跑；执行不调用模型。'));
  panel.replaceChildren(root);
  if(listContainer)listContainer.replaceChildren(left);else root.prepend(left);

  function openForm(link=null){
    editingTask=null;formOrigin=link;const proposal=link?.proposal;
    returnFocus=document.activeElement===document.body?newButton:document.activeElement;
    formTitle.textContent=proposal?'审核任务候选':'新建任务';
    formLead.textContent=proposal?'核对执行内容与触发方式。保存后不会自动运行。':'选择在本机执行的内容，以及它何时运行。';
    feedback.hidden=true;form.scrollTop=0;
    kind.value=proposal?.kind??'script';name.value=(proposal?.name??link?.title??'').slice(0,80);
    timing.set(proposal?.timing);selected=proposal?.staged??null;generated=proposal?.source??null;
    code.textContent=generated??'';acceptScript.checked=false;
    command.value=proposal?.kind==='plugin'?proposal.plugin+'/'+proposal.command:'';
    args.value=proposal?.kind==='plugin'?JSON.stringify(proposal.input,null,2):'{}';
    originLink.hidden=!link?.conversationId||!openChat;
    updateForm();
    if(!right.open)right.showModal();
    name.focus();
  }
  async function editTask(task){
    const params=task.kind==='plugin'?await api('command-plan-input',task.id):null;
    editingTask=task;formOrigin=null;returnFocus=document.activeElement;
    formTitle.textContent='编辑任务';formLead.textContent='修改名称、执行内容或触发方式。已启用的定时任务保存后继续按新规则运行。';
    feedback.hidden=true;form.scrollTop=0;kind.value=task.kind;name.value=task.name;
    const mode=task.manualOnly?'manual':modeOf(task.calendar);
    timing.set(mode==='interval'?{mode,minutes:task.intervalMinutes}:mode==='cron'?{mode,expression:task.calendar.cron}:mode==='manual'?{mode}:{mode,time:task.calendar.time,weekdays:task.calendar.weekdays});
    selected=task.kind==='script'?{id:null,name:task.sourceName,runtime:task.runtime,sha256:task.sha256}:null;
    generated=null;acceptScript.checked=false;command.value=task.kind==='plugin'?task.plugin+'/'+task.command:'';
    args.value=task.kind==='plugin'?JSON.stringify(params,null,2):'{}';originLink.hidden=true;
    updateForm();if(!right.open)right.showModal();name.focus();
  }
  function planState(task){
    return task.kind==='plugin'&&!task.available?'授权失效':task.reviewRequired?'待核对':task.manualOnly?'仅手动':task.enabled?'已启用':task.kind==='plugin'&&!task.trialPassed?'待试跑':'已暂停';
  }
  function paintList(){
    const q=search.value.trim().toLowerCase();
    const filtered=tasks.filter(t=>(t.name+' '+(t.sourceName??t.plugin??'')).toLowerCase().includes(q));
    const buttons=filtered.map(t=>{
      const row=action('',()=>{chooseTask(t.id);onChoose?.();},'schedule-index-row');
      row.dataset.scheduleId=t.id;
      if(t.id===currentId)row.setAttribute('aria-current','true');
      row.append(el('strong','',t.name),el('span','schedule-description',planState(t)+(t.enabled?' · 下次 '+when(t.nextRunAt):'')));
      const latest=records.find(r=>r.scheduleId===t.id)??t.latestRun;
      if(latest&&['failed','interrupted','timed_out','skipped'].includes(latest.status))
        row.append(el('span','schedule-alert','上次：'+labels[latest.status]));
      return row;
    });
    const focused=document.activeElement?.dataset.scheduleId;
    list.replaceChildren(...(buttons.length?buttons:[el('p','schedule-description',q?'没有匹配的任务。':'还没有计划。')]));
    if(focused)buttons.find(b=>b.dataset.scheduleId===focused)?.focus({preventScroll:true});
  }
  function chooseTask(id){
    if(!tasks.some(t=>t.id===id))return;
    currentId=id;lastPaint='';renderTasks(tasks,records);void safe(refresh);
  }
  function renderTasks(nextTasks,nextRecords){
    tasks=nextTasks;records=nextRecords;
    if(!tasks.some(t=>t.id===currentId))currentId=tasks[0]?.id??null;
    const stamp=JSON.stringify([tasks,records,currentId]);
    if(stamp===lastPaint)return;lastPaint=stamp;
    paintList();
    taskSelect.replaceChildren(...tasks.map(t=>option(t.id,t.name)));taskSelect.value=currentId??'';taskSelect.hidden=!tasks.length;
    body.replaceChildren();
    const byId=new Map(tasks.map(t=>[t.id,t]));
    const selectedTasks=tasks.filter(t=>t.id===currentId);
    history.hidden=!selectedTasks.length;
    if(!selectedTasks.length){
      const empty=el('div','schedule-empty');empty.append(icon('clock'),el('h3','','还没有任务'),el('p','schedule-description','新建手动任务，或为需要反复执行的任务设定计划。'));
      body.append(empty);
    }
    for(const task of selectedTasks){
      const row=el('article','schedule-task'),header=el('div','schedule-task-head'),summary=el('div','schedule-row-copy'),right=el('div','schedule-actions');
      const plugin=task.kind==='plugin';
      const current=records.find(r=>r.scheduleId===task.id&&waiting.has(r.status)),badge=el('span','schedule-pill',planState(task));
      badge.dataset.status=plugin&&!task.available||task.reviewRequired?'interrupted':task.enabled?'succeeded':'';
      const source=plugin?task.plugin+'/'+task.command+' · v'+task.version:task.sourceName+' · '+groupLabel(task.runtime);
      const taskName=el('div','schedule-task-name');
      taskName.append(el('h2','',task.name),badge);
      summary.append(el('p','schedule-eyebrow',plugin?'插件命令':'本地脚本'),taskName,el('span','schedule-description',source));
      if(task.note)summary.append(el('span','schedule-description',task.note));
      const latest=records.find(r=>r.scheduleId===task.id)??task.latestRun;
      const facts=el('dl','schedule-facts');
      for(const [label,value,description] of [
        ['触发方式',describeTiming(task),''],
        ['下次运行',task.manualOnly?'不定时':task.enabled?when(task.nextRunAt):'启用后调度',
          task.lastScheduledSuccess?'上次定时成功 '+when(task.lastScheduledSuccess):''],
        ['最近运行',latest?(labels[latest.status]??'未知'):'尚未运行',latest?when(latest.startedAt):'']
      ]){
        const f=el('div','schedule-fact');f.append(el('dt','',label),el('dd','',value));
        if(description)f.append(el('dd','schedule-description',description));facts.append(f);
      }
      if(plugin&&task.overlapSkips>=2)summary.append(el('span','schedule-description','已连续因冲突跳过 '+task.overlapSkips+' 次。可暂停后错开启用时间。'));
      const run=action(task.manualOnly&&task.reviewRequired?'核对并运行':plugin&&!task.manualOnly?'试跑':'运行一次',async()=>{await api(plugin?'command-plan-run':'script-run',task.id);await refresh();});
      run.disabled=!!current||!!task.reviewRequired&&!task.manualOnly||(plugin&&!task.available);
      const enable=action(task.enabled?'暂停':task.reviewRequired?'核对并启用':'启用',async()=>{
        await api(plugin?'command-plan-enable':'script-enable',task.id,!task.enabled);await refresh();
      });
      enable.disabled=plugin&&!task.enabled&&(!task.trialPassed||!task.available||!!current);
      right.append(run);if(!task.manualOnly)right.append(enable);
      const secondary=el('div','schedule-actions schedule-detail-actions');let timingEditor;
      const editTaskButton=action('编辑',()=>editTask(task),'schedule-text');editTaskButton.disabled=!!current;secondary.append(editTaskButton);
      if(!task.enabled&&!current){
        let draft=timingDrafts.get(task.id);
        if(!draft){draft={};timingDrafts.set(task.id,draft);}
        const edit=el('details','schedule-edit'),sum=el('summary','','编辑触发方式'),fields=timingControl(task,draft);
        edit.open=!!draft.open;
        edit.ontoggle=()=>{draft.open=edit.open;};
        edit.append(sum,fields.node,action('保存触发方式',async()=>{
          await api(plugin?'command-plan-timing':'script-timing',task.id,fields.read(plugin?'plugin':'script'));
          timingDrafts.delete(task.id);await refresh();notify(fields.manual()?'已改为仅手动触发。':'已保存新触发方式，计划仍暂停。');
        }));
        timingEditor=edit;
      }else timingDrafts.delete(task.id);
      if(plugin&&task.canCopy&&typeof globalThis.host['command-plan-copy']==='function')secondary.append(action(task.manualOnly?'复制手动任务':'复制为暂停计划',async()=>{
        currentId=await api('command-plan-copy',task.id);await refresh();notify(task.manualOnly?'已复制手动任务。':'已复制规则和参数。新计划仍暂停，需要重新试跑。');
      }));
      if(task.originConversationId&&openChat)secondary.append(action('对话',()=>openChat(task.originConversationId,task.originMessageId),'schedule-text'));
      const remove=action('删除',async()=>{if(await api(plugin?'command-plan-remove':'script-remove',task.id)){timingDrafts.delete(task.id);await refresh();}},'schedule-text');
      remove.disabled=!!current;secondary.append(remove);
      header.append(summary,right);
      row.append(header,facts);
      if(latest?.error){
        const diagnostic=el('div','schedule-diagnostic');
        diagnostic.append(el('strong','','最近运行信息'),el('p','',latest.error));row.append(diagnostic);
      }
      row.append(secondary);if(timingEditor)row.append(timingEditor);body.append(row);
    }
    const openDetail=new Set([...runs.querySelectorAll('details[open]')].map(d=>d.dataset.id));
    const activeLog=runs.contains(document.activeElement)?document.activeElement:null;
    const activeDetails=activeLog?.closest('details');
    const activeRun=activeDetails?.dataset.id;
    const activePart=activeLog?.dataset.logFocus;
    const activeScroll=activeLog?.scrollTop;
    runs.replaceChildren();
    const relevant=records.filter(r=>r.scheduleId===currentId);
    if(!relevant.length)runs.append(el('p','schedule-description schedule-history-empty','尚未运行任何任务。'));
    for(const r of relevant){
      const row=el('article','schedule-run'),heading=el('div','schedule-row');
      const text=el('div','schedule-row-copy');text.append(el('strong','',byId.get(r.scheduleId)?.name??r.scheduleName??'已移除任务'));
      const duration=r.status==='skipped'?null:scheduleRunDuration(r.startedAt,r.finishedAt);
      text.append(el('span','schedule-description',[r.scheduledFor?'计划 '+when(r.scheduledFor):when(r.startedAt),r.trigger==='schedule'?'定时':['manual','user'].includes(r.trigger)?'手动':'触发未记录',duration&&((r.kind==='plugin'?'入队至结束 ':'耗时 ')+duration)].filter(Boolean).join(' · ')));
      const status=el('div','schedule-actions'),runBadge=el('span','schedule-pill',labels[r.status]??'未知');runBadge.dataset.status=r.status;status.append(runBadge);
      if(waiting.has(r.status))status.append(action('停止',async()=>{await api(r.kind==='plugin'?'command-plan-cancel':'script-cancel',r.id);await refresh();}));
      heading.append(text,status);row.append(heading);
      const key=scheduleRunKey(r);
      const details=buildScheduleRunDetails(document,r,{
        initiallyOpen:openDetail.has(key),
        loadResult:typeof globalThis.host['command-plan-result']==='function'?id=>api('command-plan-result',id):null,
        copy:globalThis.navigator?.clipboard?.writeText?raw=>globalThis.navigator.clipboard.writeText(raw):null,
        notify
      });
      if(details)row.append(details);
      runs.append(row);
      if(details&&key===activeRun&&activePart){
        const target=[...details.querySelectorAll('[data-log-focus]')].find(node=>node.dataset.logFocus===activePart);
        (target??details.querySelector('summary')).focus({preventScroll:true});
        if(target&&activeScroll)target.scrollTop=activeScroll;
      }
    }
  }

  async function refresh(){
    if(!root.isConnected)return;
    if(inFlight){dirty=true;return;}
    inFlight=true;
    try{
      const state=await api('scripts-state');
      const task=state.tasks.find(t=>t.id===currentId)??state.tasks[0];
      if(task&&root.isConnected&&typeof globalThis.host['schedule-history']==='function'){
        currentId=task.id;
        const history=await api('schedule-history',task.kind??'script',task.id);
        if(task.id===currentId)state.runs=[...history,...state.runs.filter(r=>r.scheduleId!==task.id)];
      }
      if(root.isConnected){
        if(JSON.stringify(commands)!==JSON.stringify(state.commands??[])){
          const old=command.value;commands=state.commands??[];
          command.replaceChildren(option('','请选择命令'),...commands.map(c=>option(commandKey(c),c.name+' · '+c.title)));
          if(commands.some(c=>commandKey(c)===old))command.value=old;
        }
        updateForm();renderTasks(state.tasks,state.runs);
      }
    }finally{
      inFlight=false;
      if(dirty){dirty=false;queueMicrotask(()=>safe(refresh));}
    }
  }
  const unlisten=globalThis.host.onScriptScheduleChange?.(()=>void safe(refresh));
  const observer=new MutationObserver(()=>{
    if(!root.isConnected){observer.disconnect();unlisten?.();}
  });
  observer.observe(panel,{childList:true});
  if(origin?.taskId)currentId=origin.taskId;
  await refresh();
  if(origin&&!origin.taskId&&root.isConnected)openForm(origin);
}
