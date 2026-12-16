import {agentCliCommand,quickstartPlugin} from './agent-quickstart.js';
import {selectGrantCommands} from './agent-command-route.js';
import {buildScheduleRunDetails} from './schedule-logs.js';
const names={desktop:'桌面',schedule:'间隔计划','local-cli':'本地 CLI'};
const phases={queued:'排队',running:'执行中',stopping:'停止中',succeeded:'成功',failed:'失败',interrupted:'已中断',cancelled:'已停止',timed_out:'超时',skipped:'已跳过'};
const sample={text:'[{"订单":"SO-1001","渠道":"官网","数量":4},{"订单":"SO-1002","渠道":null,"数量":7}]'};
const fmt=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
function element(tag,className,content){const n=document.createElement(tag);if(className)n.className=className;if(content!==undefined)n.textContent=content;return n;}
const option=(v,label)=>{const o=element('option','',label);o.value=v;return o;};
const labeled=(name,control)=>{const l=element('label','auto-label');l.append(element('span','',name),control);return l;};
function card(tag,title,note){
  const s=element('section','auto-card'),h=element('div','auto-card-head');
  h.append(element('span','auto-index',tag),element('h2','',title));s.append(h,element('p','sub',note));return s;
}
export async function renderAutomation(panel,{safe,notify,openPlugin,pluginId,pluginName,commandId,version,returnToPlugin}){
  const title=element('div','auto-title');
  title.append(element('div','auto-index','OPEN CLI'),element('h1','','开放 CLI'),
    element('p','sub','将已开放的本机插件命令提供给外部 AI 或脚本调用。运行不依赖模型。'));
  panel.append(title);
  const bridge=card('01','连接外部 Agent','用同机 CLI 把已开放的 Cap Tools 插件交给 Codex 等 Agent。无需配置内置模型。');
  bridge.classList.add('agent-bridge-card');
  const bridgeHead=bridge.querySelector('.auto-card-head'),bridgeStatus=element('span','agent-bridge-state','正在检查');
  bridgeHead.classList.add('agent-bridge-title');
  bridgeHead.append(bridgeStatus);bridgeStatus.setAttribute('role','status');
  const requests=card('03','Agent 任务审阅','任务提议 10 分钟内有效。确认前不写入流程或计划；确认后的计划默认暂停。');
  const grant=card('02','指令授权','合格命令默认可由本机 CLI 调用；这里单独管理流程和计划使用的版本授权。');
  const flow=card('04','两步流程','两个命令通过声明的协议交接本次产物。旧文本可继续使用，不新增流程步骤。');
  const plan=card('05','间隔调度','仅在工作台打开时运行。关闭、休眠或重叠造成的错过会记为跳过，不补跑。');
  const record=card('06','运行记录','从这里查看调用来源、步骤和异常；已产出的报告保留在工作台「运行记录」。');
  const grid=element('div','auto-grid');grid.append(bridge,grant,requests);
  const advanced=element('details','agent-flow-advanced'),advancedGrid=element('div','auto-grid');
  advancedGrid.append(flow,plan);advanced.append(element('summary','','两步流程与间隔调度'),advancedGrid);
  panel.append(grid,advanced,record);
  const target=el=>{const box=element('div','auto-body');el.append(box);return box;};
  const B=target(bridge),A=target(requests),G=target(grant),F=target(flow),P=target(plan),R=target(record);
  const form=element('div','auto-form');
  const flowName=element('input','field');flowName.placeholder='例如：订单 JSON 体检';flowName.maxLength=70;
  const first=element('select','field'),second=element('select','field');
  const csvMode=element('select','field');
  csvMode.append(option('snapshot','固定快照（默认）'),option('live','每次读取同一个文件'));
  const csvModeRow=labeled('CSV 来源模式',csvMode);
  const csvModeNote=element('small','muted','跟踪模式只读取原文件的就地更新。如果导出软件替换文件，需要重新授权。');
  const flowChoice=element('select','field'),planChoice=element('select','field');
  const text=element('textarea','field');text.placeholder='{"text":"[{…}]"}';text.rows=4;text.setAttribute('aria-label','第一步参数');
  const minutes=element('input','field');minutes.type='number';minutes.min='1';minutes.max='10080';minutes.value='60';
  const flowRows=element('div','auto-items'),scheduleRows=element('div','auto-items'),manualActions=element('div','row-actions');
  let state,refreshing=false,polling=false,flowSectionInitialized=false,filterToPlugin=!!pluginId,showAll=false,focusCommand=true;
  const btn=(caption,handler,kind)=>{const b=element('button',kind,caption);b.type='button';b.onclick=()=>safe(async()=>{
    if(b.disabled)return;b.disabled=true;try{await handler();}finally{b.disabled=false;}
  });return b;};
  function readParams(){try{const x=JSON.parse(text.value);if(!x||typeof x!=='object'||Array.isArray(x))throw Error();return x;}catch{throw Error('请输入有效的 JSON 参数对象');}}
  async function refresh(){
    if(refreshing)return;refreshing=true;
    try{
      const fresh=await host['auto-state']();
      if(panel.contains(title)){state=fresh;paint();}
    }finally{refreshing=false;}
  }
  function select(s,items,hint){
    const saved=s.value;s.replaceChildren(option('',hint),...items.map(([v,l])=>option(v,l)));
    if(items.some(([v])=>v===saved))s.value=saved;
  }
  const saveFlow=btn('保存两步流程',async()=>{await host['auto-flow-add'](flowName.value,first.value,second.value);flowName.value='';await refresh();notify('两步流程已保存。');},'primary');
  const bindCsv=btn('选订单 CSV 并保存流程',async()=>{
    if(!flowName.value.trim()||!first.value||!second.value)throw Error('请填写名称并选择两条已授权指令');
    const mode=csvMode.value;
    const result=await host['auto-flow-bind-csv'](flowName.value,first.value,second.value,mode);
    if(!result)return;
    flowName.value='';text.value='{}';await refresh();flowChoice.value=result.id;planChoice.value=result.id;
    notify(mode==='live'?'已授权工作台手动和定时读取同一个 CSV。':'CSV 已复制并保存，不跟踪原文件变化。');
  },'primary');
  const sampleButton=btn('填入合成样例',()=>{const current=state?.flows.find(f=>f.id===flowChoice.value),first=current?.first;
    if(current?.source){text.value='{}';return;}
    const payload=first==='local.json-normalizer/format-structured'?{source:sample.text}:
      first==='local.structured-csv/export-csv'?{columns:['订单','数量'],rows:[['SO-1001','4'],['SO-1002','7']]}:sample;
    text.value=JSON.stringify(payload,null,2);});
  const runFlow=btn('运行一次',async()=>{await host['auto-flow-run'](flowChoice.value,readParams());await refresh();notify('已提交，本次运行会出现在下方。');});
  const addPlan=btn('启用间隔计划',async()=>{
    const result=await host['auto-plan-add'](planChoice.value,Number(minutes.value),readParams());
    if(result){await refresh();notify('计划已启用。');}
  },'primary');
  function changeFirst(){
    const source=state?.commands.find(c=>c.plugin+'/'+c.command===first.value)?.desktopCsvSource;
    saveFlow.hidden=Boolean(source);bindCsv.hidden=!source;csvModeRow.hidden=!source;csvModeNote.hidden=!source;
  }
  first.addEventListener('change',changeFirst);
  flowChoice.addEventListener('change',()=>{if(state?.flows.find(f=>f.id===flowChoice.value)?.source)text.value='{}';});
  form.append(labeled('流程名称',flowName),labeled('第一步 · 产出或清洗',first),labeled('第二步 · 接收',second),csvModeRow,csvModeNote,saveFlow,bindCsv);
  F.append(form,flowRows,labeled('选择流程',flowChoice),labeled('第一步参数',text),manualActions);
  manualActions.append(sampleButton,runFlow);
  P.append(labeled('计划使用的流程',planChoice),labeled('间隔（分钟）',minutes),
    element('p','muted','计划参数取自「两步流程」中的第一步参数，并保存在本机。请勿填入密钥或隐私数据。'),addPlan,scheduleRows);
  function paint(){
    bridgeStatus.textContent=state.enabled?'本机 CLI 已开启':state.startFailed?'自动开启失败':'本机 CLI 未开启';
    bridgeStatus.dataset.connected=String(state.enabled);
    if(!flowSectionInitialized){
      advanced.open=Boolean(state.flows.length||state.schedules.length);
      flowSectionInitialized=true;
    }
    const snippetOpen=Boolean(B.querySelector('.agent-cli-snippet')?.open);
    const workshopOpen=Boolean(B.querySelector('.agent-workshop-settings')?.open);
    const allowed=state.commands.filter(c=>c.allowed),local=state.localCommands??allowed,runnable=local.filter(c=>c.cliRunnable||c.cliCsvSource);
    const steps=element('ol','agent-onboard');
    const step=(index,title,detail)=>{
      const row=element('li','agent-onboard-step'),mark=element('span','agent-onboard-index',index),body=element('div','');
      body.append(element('strong','',title),element('p','muted',detail));row.append(mark,body);steps.append(row);return body;
    };
    const connect=step('1','本机连接',state.enabled?'工作台启动时自动开启。退出后连接停止。':state.startFailed?'未能自动开启，可手动重试。':'已关闭；下次启动保持关闭。只限本机同一账户使用。');
    connect.append(btn(state.enabled?'关闭 CLI':'启用 CLI',async()=>{await host['auto-bridge'](!state.enabled);await refresh();},state.enabled?'':'primary'));
    const grantStep=step('2','发现可调用的工具',!state.commands.length?'没有可用命令时，可先安装演示插件。':
      runnable.length?'已有 '+runnable.length+' 个可独立运行的命令。':'到插件管理检查插件是否启用，以及 CLI 是否明确关闭。');
    if(state.commands.length&&!runnable.length)grantStep.append(element('p','muted','在插件详情的「CLI 与授权」查看命令能力。'));
    if(!state.commands.length)grantStep.append(btn('安装演示插件',async()=>{if(await host['auto-samples']())await refresh();}));
    const sampleState=state.quickstartSample?.state;
    const sampleTips={
      missing:'缺少内置示例。可在桌面安装演示插件后再试。',
      disabled:'示例插件已停用。请在插件管理检查启用状态。',
      'plugin-cli-off':'示例插件的 CLI 已关闭。当前仍可诊断，不会改动授权。',
      'desktop-only':'当前版本没有可独立运行的示例命令。',
      'bridge-off':'本机 CLI 未连接。启用后可重新复制。',
      'cli-denied':'示例命令的 CLI 已关闭。当前只提供诊断。',
      'not-authorized':'当前版本未获 CLI 授权。请在插件详情检查。',
      protected:'示例插件有待处理的运行保护，请在桌面查看。'
    };
    const sampleTip=sampleTips[sampleState]??'示例：JSON 数据体检。复制时会核验是否为随附版本。';
    const verify=step('3','交给 Agent 验证',sampleTip),verification=element('div','agent-onboard-verification');
    if(state.enabled&&sampleState==='missing'&&state.commands.length)verification.append(btn('安装演示插件',async()=>{if(await host['auto-samples']())await refresh();}));
    if(state.cliPath&&state.dataDir){
      const snippet=element('details','agent-cli-snippet');snippet.open=snippetOpen;
      snippet.append(element('summary','','查看本机验证命令'),element('pre','',(!state.cliRuntimePath?'node --version\n':'')+[agentCliCommand(state),agentCliCommand(state,['--json','list']),agentCliCommand(state,['--json','discover',quickstartPlugin])].join('\n')));
      verification.append(snippet);
    }
    const buttons=element('div','agent-onboard-actions');
    if(typeof host['agent-quickstart-copy']==='function')buttons.append(btn('复制 Agent 接入指令',async()=>{
      if(await host['agent-quickstart-copy']())notify('已复制本机接入说明。可粘贴给 Codex 等 Agent。');
    },'primary'));
    if(typeof host['cli-package-save']==='function')buttons.append(btn('下载 CLI 脚本包',async()=>{
      if(await host['cli-package-save']())notify('CLI 脚本包已保存。独立脚本包需要 Node.js 22.13+；安装版可直接复制接入命令。');
    }));
    verify.append(verification,buttons);
    const ready=state.enabled&&runnable.length>0;
    if(ready){
      const compact=element('div','agent-connected-strip');
      compact.append(element('span','meta','已开放 '+local.length+' 条 · '+runnable.length+' 条可独立调用'),
        btn('关闭 CLI',async()=>{await host['auto-bridge'](false);await refresh();}),buttons);
      B.replaceChildren(compact,element('p','muted',sampleTip),verification);
    }else B.replaceChildren(steps);
    if(state.enabled&&typeof host['auto-workshop']==='function'){
      const details=element('details','agent-advanced agent-workshop-settings');details.open=workshopOpen;details.append(element('summary','','高级：CLI 插件开发'),
        element('p','muted',state.workshopEnabled?'已开启。允许创建草稿和发起本机发布；试跑及发布由你在桌面确认。':'默认关闭，与命令调用权限分开。'),
        btn(state.workshopEnabled?'关闭 CLI 插件开发':'启用 CLI 插件开发',async()=>{await host['auto-workshop'](!state.workshopEnabled);await refresh();}));
      B.append(details);
    }
    paintTasks();
    G.replaceChildren();
    if(filterToPlugin){
      const header=element('div','agent-command-route');
      header.append(element('strong','',pluginName??'所选插件'),btn('显示全部',()=>{filterToPlugin=false;showAll=true;paint();},'text-action'));
      if(returnToPlugin)header.append(btn('返回插件详情',returnToPlugin,'text-action'));
      G.append(header);
    }else if(ready){
      G.append(btn(showAll?'只看已开放':'查看全部可授权命令',()=>{showAll=!showAll;paint();},'text-action'));
    }
    const {commands:filtered,stale:staleTarget,exact}=selectGrantCommands(state.commands,{
      target:filterToPlugin?{pluginId,commandId,version}:null,ready,showAll
    });
    if(staleTarget)G.append(element('p','muted','原命令或版本已变化。请在插件管理核对当前版本后，再选择新的授权目标。'));
    else if(!filtered.length)G.append(element('p','muted',filterToPlugin?'当前版本没有可授权的命令。':'尚无支持自动化的插件。'));
    const contractHint=(port)=>port?' · '+port.type+'@'+port.version+(port.transport==='file'?' · 文件':''):'';
    for(const x of filtered){
      const row=element('div','auto-line'),label=element('div','');
      const match=x===exact;
      if(match)row.dataset.commandTarget='true';
      label.append(element('strong','',x.name+' · '+x.title),element('small','muted','v'+x.version+(x.localDirect?' · 本机直调':x.cliRunnable?' · CLI / 可单独定时':' · 仅流程产物')+contractHint(x.io.inputContract??x.io.outputContract)+(x.runtime==='python'?' · Python':'')));
      const grantAction=btn(x.allowed?'撤回':'授权',async()=>{
        await host['auto-grant'](x.plugin,x.command,x.version,x.digest,!x.allowed);
        if(match)focusCommand=true;
        await refresh();
      });
      grantAction.setAttribute('aria-label',(x.allowed?'撤回访问 ':'授权 ')+x.title+' · '+x.command);
      row.append(label,grantAction);
      if(x.canDirect&&!x.allowed&&!local.some(c=>c.plugin===x.plugin&&c.command===x.command)){
        const directAction=btn('开启本机直调',async()=>{
          await host['auto-grant'](x.plugin,x.command,x.version,x.digest,true,'local-direct');
          await refresh();
        });
        directAction.setAttribute('aria-label','开启本机直调 '+x.title+' · '+x.command);
        row.append(directAction);
      }
      G.append(row);
      if(match&&focusCommand){
        focusCommand=false;
        row.scrollIntoView?.({block:'nearest'});
        grantAction.focus({preventScroll:true});
      }
    }
    if(!filterToPlugin)G.append(btn('安装或更新演示插件',async()=>{if(await host['auto-samples']()){await refresh();notify('示例已安装；流程和计划可按需授权。');}}));
    const permitted=state.commands.filter(c=>c.allowed&&!c.localDirect);
    select(first,permitted.filter(c=>c.io.output&&(!c.io.input||c.desktopCsvSource)).map(c=>[c.plugin+'/'+c.command,c.name+' · '+c.title+contractHint(c.io.outputContract)]),'选择产出指令');
    select(second,permitted.filter(c=>c.io.input).map(c=>[c.plugin+'/'+c.command,c.name+' · '+c.title+contractHint(c.io.inputContract)]),'选择接收指令');
    changeFirst();
    const versioned=state.flows.filter(f=>f.available).map(f=>[f.id,f.name]);
    select(flowChoice,versioned,'选择已授权流程');select(planChoice,versioned,'选择已授权流程');
    flowRows.replaceChildren(...state.flows.map(f=>{
      const row=element('div','auto-line'),l=element('div','');
      l.append(element('strong','',f.name),element('small','muted',f.available?(f.source?(f.source.mode==='live'?'每次读取 · 授权时 ':'固定快照 · ')+f.source.digest.slice(0,12):'可运行'):'授权已变化，需重新保存流程'));
      row.append(l,btn('移除',async()=>{await host['auto-flow-remove'](f.id);await refresh();}));return row;
    }));
    scheduleRows.replaceChildren(...state.schedules.map(p=>{
      const row=element('div','auto-line'),l=element('div',''),actions=element('div','row-actions');
      l.append(element('strong','',p.name+' · 每 '+p.minutes+' 分钟'),element('small','muted',p.note??(p.enabled?'下次 '+fmt.format(p.next):'已暂停')));
      const toggle=btn(p.enabled?'暂停':'启用',async()=>{await host['auto-plan-enabled'](p.id,!p.enabled);await refresh();});
      if(p.sourceRejected){
        toggle.disabled=true;toggle.title='原文件不可用，重新绑定后从新流程恢复调度';
        l.append(element('small','muted','重新绑定 CSV 后，可复制间隔和参数，原计划保持暂停。'));
      }
      actions.append(toggle,btn('移除',async()=>{await host['auto-plan-remove'](p.id);await refresh();}));
      const previous=state.flows.find(f=>f.id===p.flow);
      if(!p.enabled&&(p.sourceRejected||!previous?.available)&&versioned.length){
        const target=element('select','field');target.setAttribute('aria-label','选择已重新授权的新流程');
        const matching=state.flows.filter(f=>f.id!==p.flow&&f.available&&f.first===previous?.first&&f.second===previous?.second);
        if(matching.length){
          select(target,matching.map(f=>[f.id,f.name+(f.source?.mode==='live'?' · 每次读取':f.source?' · 固定快照':'')]),'选择新流程');
          const copy=btn('复制为暂停计划',async()=>{
            if(!target.value)return;
            await host['auto-plan-copy'](p.id,target.value);await refresh();notify('已复制为暂停计划，建议手动试跑新流程后再启用。');
          });
          copy.disabled=!target.value;
          target.onchange=()=>{copy.disabled=!target.value;};
          actions.append(target,copy);
        }
      }
      row.append(l,actions);return row;
    }));
    paintRuns();
  }
  function paintTasks(){
    A.replaceChildren();
    if(!state.proposals.length){
      A.append(element('p','muted',state.enabled?'还没有待审阅的任务。':'开启本地 CLI 后可接收任务提议。'));
      return;
    }
    for(const p of state.proposals){
      const group=element('details','auto-items agent-task');
      const steps=[p.first,p.second].map(x=>x.plugin+'/'+x.command+' · v'+x.version);
      const meta='有效至 '+fmt.format(new Date(p.expires))+' · '+(p.schedule?'每 '+p.schedule.minutes+' 分钟（默认暂停）':'仅保存两步流程');
      group.append(element('summary','',p.name),element('p','muted',meta),element('small','muted','请求 ID：'+p.id),
        element('pre','',steps.map((step,i)=>(i+1)+'. '+step).join('\n')));
      if(p.schedule)group.append(element('small','muted','参数会保存在本机。请勿保存密钥。'),element('pre','agent-task-params',JSON.stringify(p.schedule.input,null,2)));
      const actions=element('div','row-actions');
      const decide=action=>async()=>{
        const receipt=await host['auto-task-review'](p.id,action);
        if(!receipt)return;
        await refresh();
        if(receipt.flow){
          flowChoice.value=receipt.flow;
          if(p.schedule)text.value=JSON.stringify(p.schedule.input,null,2);
        }
        notify(receipt.status==='rejected'?'已拒绝任务。':receipt.schedule?'已保存流程与暂停计划。':'已保存流程。');
      };
      actions.append(btn('拒绝',decide('reject')),btn(p.schedule?'确认保存与暂停计划':'确认保存流程',decide('approve'),'primary'));
      group.append(actions);A.append(group);
    }
  }
  function paintRuns(){
    const open=new Set([...R.querySelectorAll('details[open]')].map(x=>x.dataset.id));
    R.replaceChildren(...state.runs.map(r=>{
      const row=element('div','auto-line'),group=element('div','');
      group.append(element('strong','',r.target),element('small','muted',[names[r.source],fmt.format(new Date(r.started)),r.step?'第 '+r.step+' 步':null,r.csv_digest?'CSV '+r.csv_digest.slice(0,12):null,Number.isFinite(r.progress)?Math.round(r.progress*100)+'%':null,r.note].filter(Boolean).join(' · ')));
      row.append(group,element('span','pill',phases[r.status]??r.status));
      if(['running','queued','stopping'].includes(r.status))row.append(btn('停止',async()=>{await host['auto-run-cancel'](r.id);await refresh();}));
      if(r.source==='schedule'&&r.flow){
        const wrapper=element('div',''),kind='flow';
        const details=buildScheduleRunDetails(document,{id:r.id,kind,trigger:'schedule',status:r.status,
          scheduledFor:r.scheduledFor,scheduleReason:r.scheduleReason,startedAt:r.started,finishedAt:r.ended,
          failureCode:r.failure_code,error:r.note,step:r.step},{
          initiallyOpen:open.has(JSON.stringify([kind,r.id])),receipt:r.flowReceipt,
          copy:globalThis.navigator?.clipboard?.writeText?raw=>globalThis.navigator.clipboard.writeText(raw):null,notify
        });
        wrapper.append(row);
        if(details)wrapper.append(details);
        return wrapper;
      }
      return row;
    }));
    if(!state.runs.length)R.append(element('p','muted','还没有自动化运行。'));
    R.append(btn('打开 JSON 数据体检',()=>openPlugin('local.json-health')),btn('刷新运行记录',refresh));
  }
  await refresh();
  if(!panel.contains(title))return;
  const digest=x=>JSON.stringify(x);
  const timer=setInterval(()=>{if(!panel.contains(title)){clearInterval(timer);return;}
    if(document.hidden||refreshing||polling)return;
    polling=true;
    void safe(async()=>{
      try{
        const fresh=await host['auto-live']();
        if(!panel.contains(title)||refreshing)return;
        const focus=document.activeElement;
        const reviewing=A.contains(focus)||A.querySelector('details[open]');
        const nextTasks=digest(fresh.taskIds) !== digest(state.proposals.map(x=>x.id));
        if((!reviewing&&nextTasks)||
          (digest(fresh.schedules)!==digest(state.schedules)&&!scheduleRows.contains(focus)&&!flowRows.contains(focus)&&!reviewing)){
          await refresh();
        }else if(digest(fresh.runs)!==digest(state.runs)&&!R.contains(focus)){
          state.runs=fresh.runs;paintRuns();
        }
      }finally{polling=false;}
    });
  },1600);
}
