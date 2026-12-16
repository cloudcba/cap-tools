import {field,fmtError,h,makeOption} from './chat-dom.js';
import {icon} from './icons.js';
import {normalizeSkillText as fold,recommendSkills,skillMatchesSearch as matches} from './skill-recommendation.js';

const originName=origin=>origin==='builtin'?'内置':'本地导入';
const primary='primary';
const revision=row=>[row.version&&'版本 '+row.version,'快照 '+row.digest.slice(0,8)].filter(Boolean).join(' · ');
function status(text){const el=h('p','meta skill-status',text);el.setAttribute('role','status');return el;}
function previewText(label){
  const el=h('pre','chat-reference-preview skill-preview-text');el.tabIndex=0;el.setAttribute('aria-label',label);
  return el;
}

export async function renderSkillsLibrary(panel,{safe,notify=()=>{}}){
  const api=(name,...args)=>globalThis.host['skill-'+name](...args);
  const wrap=h('div','skills-library'),head=h('header','skills-library-head');
  const heading=h('div','skills-library-heading');
  heading.append(h('h1','','技能'),h('p','sub','导入 SKILL.md 或技能 ZIP，按需在对话中引用方法和资料。'));
  const action=(label,fn,cls)=>{
    const btn=h('button',cls,label);btn.type='button';btn.onclick=()=>safe(fn);return btn;
  };
  const searchable=h('input','field');searchable.type='search';searchable.placeholder='搜索名称、描述或关键词';searchable.maxLength=100;
  const searchLabel=h('label','skills-library-search');searchable.setAttribute('aria-label','搜索技能');
  searchLabel.append(icon('search'),searchable);
  const bar=h('div','skills-library-bar'),filters=h('div','skills-library-filters');
  let installedOnly=false;
  const all=action('全部',()=>setFilter(false),'skill-view'),installed=action('已安装',()=>setFilter(true),'skill-view');
  installed.title='显示已启用的内置技能和已导入的本地技能';
  filters.append(all,installed);
  const note=status('正在加载技能…'),list=h('div','skills-library-list');
  const dialog=h('dialog','chat-dialog skill-preview-dialog');dialog.setAttribute('aria-label','技能详情');
  const reviewDialog=h('dialog','chat-dialog skill-preview-dialog skill-review-dialog');reviewDialog.setAttribute('aria-label','技能版本确认');
  let entries=[],busy=false,loaded=false;
  const add=action('添加技能',()=>mutate(async()=>{
    const candidate=await api('import');
    if(!candidate)return;
    if(!wrap.isConnected){if(candidate.token)await api('import-cancel',candidate.token);return;}
    if(candidate.identical){notify('此技能包与当前版本一致，没有变更。');return;}
    showReview(candidate,{commit:()=>api('import-confirm',candidate.token),
      abort:()=>api('import-cancel',candidate.token),title:candidate.current?'确认技能更新':'确认导入技能',
      button:candidate.current?'确认更新':'确认导入',complete:candidate.current?'技能已更新，上一版仍可恢复。':'技能已导入。'});
  }),primary);
  add.hidden=typeof globalThis.host['skill-import']!=='function';
  add.classList.add('skills-library-add');add.prepend(icon('plus'));
  head.append(heading,add);bar.append(filters,searchLabel);wrap.append(head,bar,note,list,dialog,reviewDialog);panel.append(wrap);
  function setFilter(only){
    installedOnly=only;all.setAttribute('aria-pressed',String(!only));installed.setAttribute('aria-pressed',String(only));paint();
  }
  setFilter(false);
  function paint(){
    list.replaceChildren();
    if(!loaded)return;
    const query=fold(searchable.value),filtered=entries.filter(row=>(!installedOnly||row.origin==='local'||row.enabled)&&matches(row,query));
    if(!filtered.length){
      note.textContent=query?'没有匹配的技能。':installedOnly?'还没有已安装的技能。可启用内置技能或添加本地技能。':'还没有技能。可以添加本地 SKILL.md 或技能 ZIP。';
      return;
    }
    note.textContent='显示 '+filtered.length+' 项技能';
    for(const origin of ['builtin','local']){
      const rows=filtered.filter(row=>row.origin===origin);
      if(!rows.length)continue;
      const section=h('section','skills-library-group'),groupTitle=h('h2','',originName(origin)+'技能');
      const grid=h('div','skills-library-grid');
      section.append(groupTitle,grid);
      for(const row of rows){
        const item=h('article','skills-library-row'),body=h('div','skills-library-copy');
        const top=h('div','skills-library-row-heading'),badge=h('span','skill-card-icon');
        badge.dataset.origin=origin;badge.append(icon(origin==='builtin'?'automation':'file'));
        const names=h('div','skills-library-names'),title=h('h3','',row.name);title.title=row.name;
        names.append(title,h('span','meta',row.enabled?'已启用':origin==='builtin'?'未启用':'已停用'));top.append(badge,names);
        const description=h('p','skills-library-description',row.description||'暂无说明');description.title=description.textContent;
        const metadata=h('p','meta',[revision(row),row.resources?.length?row.resources.length+' 项资料':null].filter(Boolean).join(' · '));
        body.append(top,description,metadata);
        const buttons=h('div','skills-library-actions');
        const view=action('详情',()=>show(row),'skill-detail');view.setAttribute('aria-label','查看技能：'+row.name);
        const toggle=action(row.enabled?'停用':'启用',()=>mutate(async()=>{
          entries=await api('enable',row.id,!row.enabled);notify(row.enabled?'技能已停用。':'技能已启用。');
        }),row.enabled?'':'skill-enable');
        toggle.disabled=busy;toggle.setAttribute('aria-label',(row.enabled?'停用技能：':'启用技能：')+row.name);
        buttons.append(view,toggle);
        if(typeof globalThis.host['skill-export']==='function'){
          const exportZip=action('导出 ZIP',()=>mutate(async()=>{
            if(await api('export',row.id,row.digest))notify('技能 ZIP 已保存。');
          }));
          exportZip.disabled=busy;exportZip.setAttribute('aria-label','导出技能 ZIP：'+row.name);
          buttons.append(exportZip);
        }
        if(origin==='local'&&typeof globalThis.host['skill-remove']==='function'){
          const remove=action('移除',()=>mutate(async()=>{
            const updated=await api('remove',row.id);
            if(updated){entries=updated;notify('本地技能已移除。');}
          }));
          remove.disabled=busy;remove.setAttribute('aria-label','移除技能：'+row.name);buttons.append(remove);
        }
        item.append(body,buttons);grid.append(item);
      }
      list.append(section);
    }
  }
  async function mutate(fn){
    if(busy||!loaded||!wrap.isConnected)return;
    busy=true;add.disabled=true;paint();
    try{await fn();}
    catch(e){if(wrap.isConnected){notify(fmtError(e));}}
    finally{busy=false;if(wrap.isConnected){add.disabled=false;paint();}}
  }
  function showReview(candidate,{commit,abort,title,button,complete,closeDetails=false}){
    const opener=document.activeElement,head=h('header','chat-dialog-head'),content=h('div','chat-dialog-body skill-review-body');
    const labels=h('div');labels.append(h('h2','',title),h('p','meta',candidate.id));head.append(labels);
    const note=status(candidate.current?'切换只影响后续引用，保留技能启停状态。':'文件会保存在本机；不会运行脚本、读取包外文件或打开链接。');
    const versions=h('div','skill-review-versions');
    const card=(name,info)=>{
      const section=h('section','skill-review-version');
      const text=previewText(name+' SKILL.md');text.textContent=info.text;
      section.append(h('h3','',name),h('p','meta',revision(info)),text);
      return section;
    };
    if(candidate.current)versions.append(card('当前版本',candidate.current));
    versions.append(card(candidate.current?'候选版本':'导入版本',candidate.next));
    const changed=h('section','skill-review-files');changed.append(h('h3','','包内资料变更'));
    const list=h('ul','skill-review-file-list');
    for(const [id,label] of [['added','新增'],['changed','修改'],['removed','移除']]){
      for(const path of candidate.changes[id]){const row=h('li');row.append(h('strong','',label),h('span','',path));list.append(row);}
    }
    if(list.childElementCount)changed.append(list);else changed.append(h('p','meta','没有资料文件变化。'));
    const textState=candidate.current?(candidate.current.text===candidate.next.text?'SKILL.md 未改变。':'SKILL.md 有变化，请对照下方两个版本。'):'请检查下方的 SKILL.md 与资料。';
    content.append(note,h('p','meta',textState),versions,changed);
    let committing=false,completed=false;
    const footer=h('footer','chat-dialog-foot');
    const cancel=action('取消',()=>reviewDialog.close());
    const confirm=action(button,async()=>{
      if(committing||!reviewDialog.open)return;
      committing=true;confirm.disabled=cancel.disabled=true;
      try{
        entries=await commit();completed=true;
        if(reviewDialog.open)reviewDialog.close();
        if(closeDetails&&dialog.open)dialog.close();
        if(wrap.isConnected){paint();notify(complete);}
      }catch(e){
        if(reviewDialog.open){note.textContent=fmtError(e);cancel.disabled=false;}
      }finally{committing=false;}
    },primary);
    const prevent=event=>{if(committing)event.preventDefault();};
    reviewDialog.addEventListener('cancel',prevent);
    reviewDialog.addEventListener('close',()=>{
      reviewDialog.removeEventListener('cancel',prevent);
      if(!completed&&abort)void abort().catch(()=>{});
      if(opener?.isConnected)opener.focus();
    },{once:true});
    footer.append(cancel,confirm);reviewDialog.replaceChildren(head,content,footer);reviewDialog.showModal();cancel.focus();
  }
  let previewTicket=0;
  async function show(row){
    if(dialog.open||!wrap.isConnected)return;
    const ticket=++previewTicket,origin=document.activeElement;
    const title=h('h2','',row.name),name=h('div');
    name.append(title,h('p','meta',originName(row.origin)+' · '+row.id+' · '+revision(row)));
    const close=action('关闭',()=>dialog.close()),head=h('header','chat-dialog-head'),content=h('div','chat-dialog-body');
    const message=status('正在读取技能正文…');
    content.append(message);head.append(name);const foot=h('footer','chat-dialog-foot');foot.append(close);
    dialog.replaceChildren(head,content,foot);dialog.showModal();
    dialog.addEventListener('close',()=>{if(origin?.isConnected)origin.focus();},{once:true});
    try{
      const detail=await api('read',row.id,row.digest);
      if(ticket!==previewTicket||!wrap.isConnected||!dialog.open)return;
      const text=previewText('技能的 Markdown 正文');text.textContent=detail.text;
      content.replaceChildren(h('p','sub',detail.description||'暂无说明'),text);
      if(detail.previous&&typeof globalThis.host['skill-restore-preview']==='function'){
        const history=h('div','skill-history');
        const earlier=action('查看上一版',async()=>{
          if(earlier.disabled||reviewDialog.open||!dialog.open)return;
          earlier.disabled=true;
          try{
            const candidate=await api('restore-preview',row.id,row.digest,detail.previous.digest);
            if(ticket!==previewTicket||!wrap.isConnected||!dialog.open||reviewDialog.open)return;
            showReview(candidate,{title:'恢复上一版技能',button:'确认恢复',closeDetails:true,complete:'已恢复上一版。刚才的版本仍可恢复。',
              commit:()=>api('restore',row.id,row.digest,detail.previous.digest)});
          }catch(e){if(wrap.isConnected)notify(fmtError(e));}
          finally{earlier.disabled=false;}
        });
        history.append(h('p','meta','保留上一版 · '+detail.previous.digest.slice(0,8)),earlier);
        content.append(history);
      }
      if(!detail.resources?.length)return;
      const choices=h('select'),preview=previewText('所选技能资料');
      choices.append(makeOption('','选择一项资料…'),...detail.resources.map(r=>makeOption(r.path,r.path)));
      const resourceStatus=status('只在选择时读取文本资料；图片可通过 ZIP 导出。');
      preview.hidden=true;
      const fieldRow=field('包内资料',choices),version=detail.digest;
      let resourceTicket=0;
      choices.onchange=async()=>{
        const selected=detail.resources.find(r=>r.path===choices.value),request=++resourceTicket;
        preview.hidden=true;preview.textContent='';
        if(!selected){resourceStatus.textContent='请选择资料。';return;}
        if(selected.kind==='image'){resourceStatus.textContent='图片已保存于技能包；请导出 ZIP 查看原图。';return;}
        resourceStatus.textContent='正在读取资料…';
        try{
          const r=await api('read',row.id,version,selected.path);
          if(request!==resourceTicket||ticket!==previewTicket||!dialog.open||!wrap.isConnected)return;
          preview.textContent=r.text;preview.hidden=false;
          resourceStatus.textContent=selected.usableInChat?'可在对话中显式引用。':'超过 8 KiB，仅可在此预览和导出。';
        }catch(e){if(request===resourceTicket&&ticket===previewTicket&&dialog.open)resourceStatus.textContent=fmtError(e);}
      };
      content.append(fieldRow,resourceStatus,preview);
    }catch(e){if(ticket===previewTicket&&dialog.open)message.textContent=fmtError(e);}
  }
  searchable.oninput=paint;
  try{entries=await api('list');if(wrap.isConnected){loaded=true;paint();}}
  catch(e){if(wrap.isConnected){note.textContent=fmtError(e);add.disabled=true;}}
}

export function createChatSkillPicker({api,modal,dialog,control,alive,onSelect,getDraft=()=>''}){
  return async function pickSkill(origin){
    if(!alive()||dialog.open)return;
    const draft=getDraft();
    const {body,footer}=modal('引用技能','预览真实 Markdown 正文。添加只是在输入框标记本轮技能，不会自动发送或运行。',origin);
    const search=h('input');search.type='search';search.maxLength=100;search.placeholder='搜索名称、描述或关键词';
    const picker=h('select'),placeholder=makeOption('','选择一项技能…');
    const preview=previewText('本轮选择的 Markdown 技能');
    const tip=status('正在读取已启用技能…');
    const resources=h('select'),resourceLabel=field('附带一项资料（可选）',resources);
    resourceLabel.hidden=true;
    const cancel=control('取消',()=>dialog.close());
    const select=control('添加技能',async()=>{
      if(!chosen||select.disabled||!ready())return;
      const {id,name,digest}=chosen;
      select.disabled=true;
      try{
        await onSelect({id,name,digest,...(resources.value?{referencePath:resources.value}:{})});
        if(ready())dialog.close();
      }catch(e){
        if(ready())tip.textContent=fmtError(e);
      }finally{if(ready())select.disabled=!chosen;}
    },primary);
    let entries=[],recommended=[],chosen=null,ticket=0;
    const ready=()=>alive()&&dialog.open&&body.isConnected;
    picker.append(placeholder);
    search.disabled=picker.disabled=select.disabled=true;preview.hidden=true;
    body.append(field('搜索技能',search),field('已启用技能',picker),tip,preview,resourceLabel);footer.append(cancel,select);
    function clear(){
      chosen=null;ticket++;preview.hidden=true;preview.textContent='';select.disabled=true;resourceLabel.hidden=true;resources.replaceChildren();
    }
    function filter(){
      clear();picker.replaceChildren(placeholder);
      const query=fold(search.value);
      const suggestions=query?[]:recommended;
      if(suggestions.length){
        const group=h('optgroup');group.label='根据当前输入推荐';
        for(const item of suggestions){
          const row=entries.find(r=>r.id===item.id);
          group.append(makeOption(row.id,row.name+' · '+item.reason));
        }
        picker.append(group);
      }
      const shown=new Set(suggestions.map(r=>r.id));
      for(const origin of ['builtin','local']){
        const group=h('optgroup');group.label=originName(origin);
        for(const row of entries)if(row.origin===origin&&!shown.has(row.id)&&matches(row,query))group.append(makeOption(row.id,row.name));
        if(group.children.length)picker.append(group);
      }
      picker.value='';picker.disabled=picker.options.length<=1;
      tip.textContent=picker.disabled?(query?'没有匹配的已启用技能。':'当前没有已启用技能，请在技能库中启用。'):suggestions.length?'在本机根据当前输入推荐。选择后才读取正文，不会自动添加。':'选择后可查看用于本轮对话的技能正文。';
    }
    search.oninput=filter;
    search.onkeydown=event=>{
      if((event.key==='ArrowDown'||event.key==='Enter')&&!event.isComposing&&event.keyCode!==229&&!picker.disabled){
        event.preventDefault();picker.focus();
      }
    };
    picker.onchange=async()=>{
      clear();
      const row=entries.find(item=>item.id===picker.value),request=ticket;
      if(!row){tip.textContent='请先选择一项技能。';return;}
      tip.textContent='正在核对技能版本…';
      try{
        const loaded=await api('skill-read',row.id,row.digest);
        if(!ready()||ticket!==request)return;
        if(!loaded.enabled||loaded.digest!==row.digest){tip.textContent='技能已变化或停用，请重新打开选择。';return;}
        preview.textContent=loaded.text;preview.hidden=false;chosen=row;select.disabled=false;
        const attachable=(loaded.resources??[]).filter(r=>r.usableInChat);
        resources.replaceChildren(makeOption('','不附带资料'),...attachable.map(r=>makeOption(r.path,r.path)));
        resourceLabel.hidden=!attachable.length;
        tip.textContent=revision(loaded)+'。发送后才用于本轮'+(attachable.length?'；资料必须显式选择。':'。');
      }catch(e){if(ready()&&ticket===request)tip.textContent=fmtError(e);}
    };
    try{
      const found=await api('skill-list');
      if(!ready())return;
      entries=found.filter(row=>row.enabled);recommended=recommendSkills(entries,draft);search.disabled=false;filter();search.focus();
    }catch(e){if(ready())tip.textContent=fmtError(e);}
  };
}
