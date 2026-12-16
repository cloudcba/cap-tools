const changes={added:'新增',removed:'删除',modified:'修改'};
const date=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
const node=(tag,klass,copy)=>{const n=document.createElement(tag);if(klass)n.className=klass;if(copy!==undefined)n.textContent=copy;return n;};
const opt=(value,text)=>{const o=node('option','',text);o.value=value;return o;};
const label=(text,el)=>{const l=node('label','auto-label');l.append(node('span','',text),el);return l;};
export async function renderWorkshop(panel,{safe,notify,items,initial,source,selectDraft,preview,openGuide,resume,openChat}){
  const hero=node('div','workshop-hero');
  const info=node('div','');
  info.append(node('h1','','插件工坊'),
    node('p','sub','开发和试跑都在草稿中进行，不会影响已安装的插件。'));
  const heroActions=node('div','workshop-hero-actions');
  hero.append(info,heroActions);panel.append(hero);
  const grid=node('div','workshop-grid'),left=node('div','workshop-side'),right=node('div','workshop-right');grid.append(left,right);
  panel.append(grid);
  let rows=[],active=initial,checked=null,report=null,creationOpen=!!source,ticket=0,probeSlot=null,dev=null,probing=null;
  let stage='develop',manual={command:'',input:''};
  const action=(text,fn,css)=>{
    const b=node('button',css,text);b.type='button';b.onclick=()=>safe(async()=>{
      if(b.disabled)return;b.disabled=true;try{await fn();}finally{b.disabled=false;}
    });return b;
  };
  if(openGuide)heroActions.append(action('开发指南',openGuide,'text-action'));
  const newDraft=action('＋ 新建草稿',()=>{creationOpen=true;if(!createMode)selectMode('cli');paint();choiceTitle.focus();},'primary');
  const closeCreate=action('返回草稿',()=>{creationOpen=false;selectMode('');paint();right.querySelector('h2')?.focus();},'text-action');
  heroActions.append(closeCreate,newDraft);
  const heading=(title,desc,classes='')=>{
    const box=node('section','workshop-card '+classes);
    box.append(node('h2','',title));if(desc)box.append(node('p','sub',desc));return box;
  };
  const version=node('input','field'),pid=node('input','field'),name=node('input','field'),base=node('select','field');
  pid.placeholder='local.my-tool';pid.maxLength=63;pid.spellcheck=false;
  name.placeholder='例如：订单清洗';name.maxLength=72;
  version.value='1.0.0';version.maxLength=20;
  base.append(opt('','选择已安装插件'),...items.map(p=>opt(p.id,p.manifest.name+' · v'+p.active)));
  let createMode='',form;
  const chooseExisting=()=>{
    const p=items.find(x=>x.id===base.value);
    pid.value=p?.id??'';name.value=p?.manifest.name??'';
    const [a,b,c]=(p?.active??'1.0.0').split('.').map(Number);
    version.value=p?[a,b,c+1].join('.'):'1.0.0';
    return p;
  };
  const start=action('创建草稿',async()=>{
    const p=createMode==='upgrade'?items.find(x=>x.id===base.value):null;
    if(!createMode||(createMode==='upgrade'&&!p))throw Error('请先选择草稿起点和已安装插件');
    const id=await host['draft-create']({plugin:pid.value.trim(),name:name.value,version:version.value.trim(),base:p?.active??null,...(!p?{template:createMode}:{})});
    pick(id);creationOpen=false;await reload();notify('草稿已创建，未改动已安装插件。');
    selectMode('');right.querySelector('h2')?.focus();
  },'primary');
  base.onchange=()=>{start.disabled=!chooseExisting();};
  const create=heading('从哪里开始？','选择适合的起点，再填写插件信息。','draft-create');
  const choiceTitle=create.querySelector('h2');choiceTitle.tabIndex=-1;
  const choices=node('div','draft-start-choices');
  const pathOptions=[
    ['cli','01','新建插件','桌面用户和本机 Agent 可以调用同一套功能。','推荐 · 默认支持 CLI'],
    ['ui','02','仅界面插件','仅用于需要页面交互、文件选择或系统授权的场景。','不开放 CLI'],
    ['upgrade','03','从已有插件升级','以已安装版本为起点，复制到独立草稿后再修改。','保留正式版']
  ];
  const optionButtons=new Map();
  form=node('div','draft-create-form');form.hidden=true;
  const formTitle=node('h3','','插件信息'),baseField=label('基于已安装插件',base);
  const fields=node('div','draft-create-fields'),advanced=node('details','draft-advanced');
  fields.append(label('插件 ID',pid),label('目标版本',version));
  advanced.append(node('summary','','插件 ID 和版本'),fields);
  const controls=node('div','draft-create-actions');controls.append(start);
  form.append(formTitle,baseField,label('显示名称',name),advanced,controls);
  let defaultId='',customId=false;
  name.addEventListener('input',()=>{
    if(createMode==='upgrade'||customId)return;
    const slug=name.value.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,45);
    const suggested=slug?'local.'+slug:'';
    pid.value=suggested&&!items.some(p=>p.id===suggested)&&!rows.some(d=>d.plugin===suggested)?suggested:defaultId;
  });
  pid.addEventListener('input',()=>{customId=true;});
  function selectMode(mode,focus=false){
    if(mode!==createMode){
      defaultId='local.tool-'+crypto.randomUUID().slice(0,8);customId=false;
      pid.value=mode==='upgrade'?'':defaultId;name.value='';version.value='1.0.0';base.value='';
      advanced.open=mode==='upgrade';
    }
    createMode=mode;form.hidden=!mode;baseField.hidden=mode!=='upgrade';
    pid.readOnly=mode==='upgrade';start.disabled=mode==='upgrade'&&!base.value;
    for(const [value,b] of optionButtons)b.setAttribute('aria-pressed',String(value===mode));
    if(focus)(mode==='upgrade'?base:name).focus();
  }
  for(const [mode,no,title,desc,flag] of pathOptions){
    const b=action('',()=>selectMode(mode,true),'draft-start-option');
    b.setAttribute('aria-pressed','false');
    b.append(node('span','draft-start-number',no),node('strong','',title),
      node('span','draft-start-copy',desc),node('span','draft-start-flag',flag));
    b.disabled=mode==='upgrade'&&!items.length;
    if(b.disabled)b.title='尚无已安装插件';
    optionButtons.set(mode,b);choices.append(b);
  }
  create.append(choices,form);
  if(source&&items.some(p=>p.id===source)){selectMode('upgrade');base.value=source;base.onchange();}
  if(typeof host['draft-ui-reference']==='function'){
    const ideas=node('details','agent-advanced');
    ideas.append(node('summary','','界面参考（可选）'),
      node('p','workshop-note','参考按用途选，不会安装模板或改变草稿。需要时把本地页面资源复制到自己的插件再编辑。'));
    let loaded=false;
    ideas.ontoggle=()=>{
      if(!ideas.open||loaded)return;
      loaded=true;
      void safe(async()=>{
        const references=await host['draft-ui-reference']().catch(error=>{loaded=false;throw error;});
        for(const {id,title,example,note} of references){
          ideas.append(node('p','workshop-note',title+' · '+example+'：'+note),
            action('打开'+example+'的参考资源',()=>host['draft-ui-reference'](id)));
        }
      });
    };
    create.append(ideas);
  }
  function pick(id){active=id;checked=null;report=null;dev=null;probeSlot=null;stage='develop';manual={command:'',input:''};ticket++;selectDraft(id);}
  async function probe(){
    if(!active||!probeSlot||!hero.isConnected||probing===ticket)return;
    const chosen=active,t=ticket;probing=t;
    try{
      const result=await host['draft-dev-status'](chosen);
      if(active!==chosen||t!==ticket||!hero.isConnected)return;
      const current=checked;
      dev=result;
      if(current&&result.digest!==current.digest){checked=null;report=null;stage='develop';paint();return;}
      if(probeSlot)paintDev(probeSlot);
    }finally{if(probing===t)probing=null;}
  }
  function paintDev(slot){
    const candidate=rows.find(r=>r.id===active);
    const state=!candidate?.published&&candidate?.submitted_digest&&dev?
      (candidate.submitted_digest===dev.digest?'候选 '+candidate.submitted_digest.slice(0,12)+' 已提交，等待桌面审核。':'提交后草稿已变化，不能把当前内容视为原候选。请重新自检并提交。'):'';
    slot.textContent=state||(!dev?'从外部编辑器返回时会检查改动，也可以手动检测。':
      dev.state==='invalid'?'开发区有无效改动，请回到 Codex 修复插件清单和文件。':
      dev.state==='changed'?(dev.release?'开发区有改动，正式版未变。生成下一版本后再发布。':'开发区有未校验的改动，请重新校验。'):
      dev.release?'开发内容与正式版一致。可以继续编辑，或直接生成下一版本。':'未检测到相对上次校验的改动。');
  }
  const onFocus=()=>void safe(async()=>{
    const next=await host['draft-list']();
    if(!hero.isConnected)return;
    if(JSON.stringify(next)!==JSON.stringify(rows)){
      rows=next;
      if(!rows.some(r=>r.id===active))pick(rows[0]?.id??null);
      paint();
    }
    await probe();
  });
  window.addEventListener('focus',onFocus);
  const life=new MutationObserver(()=>{if(!hero.isConnected){window.removeEventListener('focus',onFocus);life.disconnect();}});
  life.observe(panel,{childList:true});
  async function reload(){rows=await host['draft-list']();if(!rows.some(r=>r.id===active))pick(rows[0]?.id??null);paint();void safe(probe);}
  function renderList(){
    left.hidden=!rows.length;grid.classList.toggle('workshop-first-run',!rows.length);
    newDraft.hidden=creationOpen||!rows.length;closeCreate.hidden=!creationOpen||!rows.length;
    if(!rows.length){left.replaceChildren();return;}
    const card=heading('开发草稿',null,'draft-rail');
    card.firstChild.append(node('span','draft-count',String(rows.length)));
    const list=node('div','draft-list');
    for(const r of rows){
      const b=action('',()=>{
        pick(r.id);creationOpen=false;selectMode('');paint();right.querySelector('h2')?.focus();void safe(probe);
      },'draft-row');
      const desc=node('span','');
      desc.append(node('strong','',r.name),node('small','muted','v'+r.version+' · '+(r.published?'已发布':r.submitted_at?'待审':'开发中')));
      b.append(desc,node('span','draft-arrow','›'));if(!creationOpen&&r.id===active)b.setAttribute('aria-current','true');list.append(b);
    }
    card.append(list);left.replaceChildren(card);
  }
  function workspace(card,verify,release){
    const nav=node('nav','draft-stages');nav.setAttribute('aria-label','草稿开发阶段');
    const region=node('div','draft-stage-content');
    const entries=[
      ['develop','01','开发','目录和校验',[card]],
      ['verify','02','预览与验收','差异、只读界面和试跑',verify],
      ['release','03','交付','影响、导出和发布',release]
    ];
    const buttons=new Map();
    for(const [key,num,label,description,content] of entries){
      const button=action('',()=>{stage=key;show();},'draft-stage');
      button.disabled=!content;
      button.append(node('span','draft-stage-number',num),node('span','draft-stage-label',label),
        node('small','',description));
      buttons.set(key,button);nav.append(button);
    }
    function show(){
      for(const [key] of entries){
        const b=buttons.get(key);
        if(stage===key)b.setAttribute('aria-current','step');else b.removeAttribute('aria-current');
      }
      const selected=entries.find(row=>row[0]===stage)?.[4]??[card];
      region.replaceChildren(...selected);
    }
    show();right.replaceChildren(nav,region);
  }
  function paint(){
    renderList();probeSlot=null;
    if(creationOpen||!active){right.replaceChildren(create);return;}
    const r=rows.find(x=>x.id===active);
    if(!r){right.replaceChildren(create);return;}
    const card=heading(r.name,r.plugin+' · v'+r.version+(r.base_version?' · 基于 v'+r.base_version:' · 从模板创建'),'draft-detail');
    card.querySelector('h2').tabIndex=-1;
    const tracker=node('span','pill',r.published?'已发布到本机':checked?'当前内容已校验':'待校验');
    const env=node('div','draft-environments');
    env.append(tracker,
      node('span','pill',r.published?'已发布基线 · v'+r.version:r.base_version?'正式版基线 · v'+r.base_version:'正式版 · 尚未安装'));
    card.append(env);
    const develop=node('div','draft-develop-options');
    function route(title,desc,button){
      const option=node('div','draft-develop-option');
      option.append(node('h3','',title),node('p','',desc),button);return option;
    }
    if(openChat)develop.append(route('在 Cap Tools 对话中开发','为这份草稿打开专用对话，说明需求后再发送。文件权限需单独开启。',
      action('打开开发对话',()=>openChat(r.id))));
    develop.append(route('交给外部 Agent','打开草稿目录并复制交接说明，交给 Codex 或其他编辑器继续。',
      action('打开目录并复制说明',async()=>{
        await host['draft-copy'](r.id);await host['draft-folder'](r.id);
        notify('草稿目录已打开，交接说明已复制。');
      })));
    card.append(develop);
    const actions=node('div','row-actions');
    actions.append(
      action('校验并进入验收',async()=>{
        const v=ticket,s=await host['draft-check'](r.id);
        if(v!==ticket)return;
        checked=s;report=null;stage='verify';
        rows=await host['draft-list']();if(v===ticket){paint();notify('校验通过。');}
      },r.published||r.submitted_digest?'':'primary'));
    if(r.submitted_digest&&!r.published)actions.append(action('审核已提交候选',async()=>{
      const v=ticket,s=await host['draft-check'](r.id);
      if(v!==ticket)return;
      if(s.digest!==r.submitted_digest){await reload();notify('提交后内容已变化，请让 Agent 重新自检并提交。');return;}
      checked=s;report=null;stage='verify';paint();void safe(probe);
      notify('已核对候选摘要，可查看差异并在桌面验收。');
    },'primary'));
    actions.append(action('检测开发改动',probe),
      action('导出诊断',async()=>{if(await host.diagnostics('draft',r.id))notify('诊断报告已保存，不含源代码、参数或完整日志。');}));
    if(r.published)actions.append(action('带改动生成下一版本',async()=>{
      const id=await host['draft-next'](r.id);pick(id);creationOpen=false;await reload();
      notify('已复制开发改动到新版本，正式版未切换。');
    },'primary'));
    probeSlot=node('p','workshop-note');paintDev(probeSlot);
    card.append(actions,probeSlot);
    if(!checked){
      workspace(card);return;
    }
    const c=checked,summary=heading('校验结果','入口 '+c.entry+' · '+c.runtime+' · 摘要 '+c.digest.slice(0,12));
    const files=node('div','draft-files'),diff=node('div','review-diff');
    let reviewRequest=0;
    function showDiff(value){
      diff.replaceChildren(node('h3','',value.path));
      if(value.kind!=='text'){diff.append(node('p','muted',value.reason));return;}
      diff.append(node('p','muted','新增 '+value.added+' 行，删除 '+value.removed+' 行'+(value.lineEndingsChanged?'；行尾换行或换行符格式有变化。':'。')));
      const table=node('div','diff-lines');
      for(const line of value.rows){
        if(line.t==='gap'){table.append(node('div','diff-gap','省略 '+line.count+' 行未变化内容'));continue;}
        const row=node('div','diff-line diff-'+line.t);
        row.append(node('span','diff-numbers',[line.old??'',line.next??''].join(' · ')),
          node('code','',(line.t==='add'?'+ ':line.t==='delete'?'- ':'  ')+line.text));
        table.append(row);
      }
      diff.append(table);
    }
    if(!c.changeCount)files.append(node('p','muted','内容与初始草稿一致。'));
    else for(const f of c.change){
      const line=node('div','draft-file');
      line.append(node('code','',f.path),node('div','review-file-actions'));
      line.lastChild.append(node('span','pill',changes[f.status]),action('查看差异',async()=>{
        const u=++reviewRequest, view=await host['draft-review'](r.id,c.digest,f.path);
        if(u===reviewRequest&&diff.isConnected)showDiff(view);
      },'text-action'));files.append(line);
    }
    summary.append(node('p','muted','相对草稿基线 '+c.changeCount+' 个文件变化'+(c.changeCount>c.change.length?'，仅展示前 '+c.change.length+' 项。':'。')),files);
    summary.append(diff);
    const impact=heading('升级影响','此处只评估变化。未确认发布前，不会切换版本或改动调度。');
    if(c.impact){
      const im=c.impact;
      impact.append(node('p','muted','v'+im.before+' → v'+im.after+' · '+im.grants+' 项旧授权 · '+im.flows.length+' 条流程 · '+im.schedules.length+' 项间隔计划'));
      for(const issue of im.issues)impact.append(node('p',issue.blocking?'error':'meta',issue.label));
      for(const f of im.flows.slice(0,12))impact.append(node('p','meta','需重新确认流程：'+f.name));
      for(const p of im.schedules.slice(0,12))impact.append(node('p','meta','受影响计划：'+p.name+' · '+p.minutes+' 分钟'+(p.enabled?' · 已启用':'')));
      if(!im.issues.length)impact.append(node('p','muted','未检测到命令、参数、依赖或业务库结构变化。'));
    }else impact.append(node('p','muted','这是新插件，没有正式版本需要替换。'));
    const accept=heading('样例验收','结果只对当前包摘要有效。外部修改任一文件后，必须重新校验再运行。');
    const a=c.acceptance;
    const autoCases=a.cases.filter(x=>!x.mode||x.mode==='automatic'), manualCases=a.cases.filter(x=>x.mode==='manual');
    const missingCase=a.cases.some(x=>x.mode==='missing');
    const canRelease=!missingCase&&(!autoCases.length||a.report?.passed)&&(!manualCases.length||a.manual);
    if(a.cases.length){
      if(autoCases.length){
        const count=a.report?.rows.filter(x=>x.passed).length??0;
        accept.append(node('p',a.report&&!a.report.passed?'error':'meta',
          a.report?.stale?'草稿已修改，旧自动验收不再有效。':count+' / '+autoCases.length+' 项自动验收通过'));
      }
      for(const item of a.cases){
        const result=a.report?.rows.find(x=>x.key===item.key);
        const row=node('div','draft-file');row.append(node('span','meta',item.key),node('span','pill',
          item.reason?(item.mode==='missing'?'阻止发布：':'人工：')+item.reason:
          result?(result.passed?'通过':'失败：'+result.code):'待自动运行'));accept.append(row);
        if(result?.comparisons?.length){
          const d=node('details','');d.append(node('summary','','预期和实际'),node('pre','',JSON.stringify(result.comparisons,null,2)));accept.append(d);
        }
      }
      if(autoCases.length)accept.append(action('运行样例验收',async()=>{
        const n=ticket,result=await host['draft-accept'](r.id,c.digest);
        if(result&&n===ticket){checked={...c,acceptance:{...c.acceptance,report:result}};paint();void safe(probe);notify(result.passed?'自动验收通过。':'验收未通过，已保留失败项。');}
      },'primary'));
      if(manualCases.length&&!missingCase){
        accept.append(node('p','meta',a.manual?'当前摘要的人工验收已确认。':'请对同一候选包在隔离环境完成检查，再记录结果。'));
        const manualNote=node('textarea','field');manualNote.rows=2;manualNote.maxLength=300;
        manualNote.placeholder='简述验证平台、合成用例和结果（不含账号或业务数据）';
        if(!a.manual)accept.append(label('人工验收摘要',manualNote),action('确认人工验收…',async()=>{
          const n=ticket,result=await host['draft-manual'](r.id,c.digest,manualNote.value);
          if(result&&n===ticket){checked={...c,acceptance:{...c.acceptance,manual:result}};paint();notify('已保存当前摘要的人工验收。');}
        }));
      }
    }else accept.append(node('p','muted','没有验收用例。可添加 acceptance.json，或在下面用合成参数试跑。'));
    if(c.tested)summary.append(node('p','workshop-note','当前内容上次试跑：'+(c.tested.status==='succeeded'?'通过':c.tested.status)+' · '+date.format(new Date(c.tested.at))));
    if(c.commands.length){
      const form=heading('用样例试跑','仅限不需要文件路径和插件数据库的 JS 指令。试跑不会安装插件。');
      const selector=node('select','field'),input=node('textarea','field');input.rows=4;input.placeholder='粘贴合成样例 JSON 对象';
      selector.append(...c.commands.map(x=>opt(x.id,x.title)));const schema=node('pre','','');
      function update(){const cmd=c.commands.find(x=>x.id===selector.value);schema.textContent=JSON.stringify(cmd.input,null,2);input.value='';}
      selector.onchange=()=>{manual.command=selector.value;manual.input='';update();};update();
      if(c.commands.some(x=>x.id===manual.command)){selector.value=manual.command;update();}
      input.value=manual.input;input.oninput=()=>{manual.command=selector.value;manual.input=input.value;};
      const schemaDetails=node('details','');schemaDetails.append(node('summary','','输入约定'),schema);
      const slot=node('div','draft-sample-result');
      if(report)slot.append(node('pre','',JSON.stringify(report,null,2).slice(0,8000)));
      form.append(label('指令',selector),schemaDetails,label('样例参数',input),action('确认前先检查参数',async()=>{
        let body;try{body=JSON.parse(input.value);}catch{throw Error('请输入有效 JSON');}
        const selected=ticket,result=await host['draft-sample'](r.id,c.digest,selector.value,body);
        if(result&&selected===ticket){report=result;slot.replaceChildren(node('pre','',JSON.stringify(result,null,2).slice(0,8000)));notify(result.status==='succeeded'?'试跑通过。可预览本轮结果。':'试跑未完成。');}
      }),slot);
      summary.append(form);
    }
    const publish=heading('交付候选版本','导出不安装。发布到本机需要确认，不会上传；符合条件的命令遵循本机 CLI 设置。');
    const controls=node('div','row-actions');
    controls.append(action('导出候选 ZIP',async()=>{if(await host['draft-export'](r.id,c.digest)){await reload();notify('已导出候选 ZIP。');}}));
    if(!r.published&&!c.impact?.blocking&&canRelease)controls.append(action('发布到本机…',async()=>{const result=await host['draft-publish'](r.id,c.digest);if(result){await reload();notify(result.stagedVersion?'新版本已登记。请在插件管理切换并确认数据迁移。':'已发布到本机，可在插件管理打开。');}},'primary'));
    if(!r.published&&(c.impact?.blocking||!canRelease))
      publish.append(node('p','error',c.impact?.blocking?'发现不兼容变化，发布已阻拦。请检查「升级影响」。':'请完成当前摘要的验收，并确保样例指令存在。'));
    const previewCard=heading('预览界面','查看当前草稿的实际页面，不执行插件命令。');
    previewCard.append(action('打开只读预览',()=>preview(r.id,c.digest,r.name,{checked:c})));
    publish.append(controls);
    workspace(card,[previewCard,summary,accept],[impact,publish]);
  }
  await reload();
  if(resume?.checked&&active===initial&&probeSlot){
    const t=ticket,id=active;
    const latest=await host['draft-dev-status'](id).catch(()=>null);
    if(t===ticket&&active===id&&hero.isConnected&&latest?.digest===resume.checked.digest){
      checked=resume.checked;stage='verify';paint();
    }
  }
}
