import {field,fmtError,h} from './chat-dom.js';
import {icon} from './icons.js';

const modes={
  off:['不访问文件','不读取或写入项目文件。'],
  read:['只读','可以浏览和预览项目文件。只会在你明确引用并发送时把预览文本发给模型。'],
  'read-create':['读取并新建','可以浏览、引用，并在你确认后保存新的文本或源码文件。不能覆盖、删除或执行文件。']
};
const leafName=/^[^/\\:\x00-\x1f\x7f]+$/u;
const makePreview=(label,text)=>{const node=h('pre','chat-reference-preview project-file-preview',text);node.tabIndex=0;node.setAttribute('aria-label',label);return node;};

export function createProjectFiles({api,modal,dialog,control,alive,getConversation,onAttach,notify=()=>{}}){
  const currentId=()=>{const value=getConversation();return value?.id??value;};
  async function open(origin,initialDraft=null){
    const id=currentId();
    if(!id||!alive()||dialog.open)return;
    const {body,footer,dismiss}=modal('项目文件','仅在当前项目已绑定的文件夹内访问，本轮内容由你决定是否发给模型。',origin);
    const modeBar=h('div','project-file-modes'),main=h('div','project-file-area'),status=h('p','meta project-file-status','正在读取项目状态…');
    status.setAttribute('role','status');
    body.append(modeBar,main,status);
    const done=control('关闭',()=>dialog.close());
    footer.append(done);
    const active=()=>alive()&&dialog.open&&body.isConnected&&currentId()===id;
    let state=null,dir='',busy=false,epoch=0;
    const guard=event=>{if(busy)event.preventDefault();};
    dialog.addEventListener('cancel',guard);
    dialog.addEventListener('close',()=>dialog.removeEventListener('cancel',guard),{once:true});
    function disabled(value){for(const item of [...body.querySelectorAll('button,input,textarea,select'),...footer.querySelectorAll('button'),dismiss])item.disabled=value;}
    async function waitFor(action){
      if(busy||!active())return;
      busy=true;disabled(true);
      try{await action();}
      catch(e){if(active())status.textContent=fmtError(e);}
      finally{busy=false;if(active())disabled(false);}
    }
    function trail(){
      const nav=h('nav','project-file-trail');nav.setAttribute('aria-label','项目文件路径');
      const parts=dir?dir.split('/'):[],segments=[['',state.projectName||'项目根目录']];
      for(let i=0;i<parts.length;i++)segments.push([parts.slice(0,i+1).join('/'),parts[i]]);
      for(const [path,name] of segments){
        if(nav.childNodes.length)nav.append(h('span','project-file-divider','/'));
        if(path===dir){const here=h('strong','',name);here.setAttribute('aria-current','location');nav.append(here);}
        else nav.append(control(name,()=>browse(path)));
      }
      return nav;
    }
    function paintPermissions(){
      modeBar.replaceChildren();main.replaceChildren();footer.replaceChildren(done);
      if(!state.bound){
        status.textContent='';
        main.append(h('p','project-file-empty','当前对话没有可用的项目文件夹。请先将对话加入项目，再从项目菜单绑定文件夹。'));
        return;
      }
      for(const [mode,[title,detail]] of Object.entries(modes)){
        const button=control(title,()=>waitFor(async()=>{
          if(state.mode===mode)return;
          ++epoch;
          const updated=await api('project-files-mode',id,mode);
          if(!active())return;
          if(updated)state=updated;
          dir='';await refresh();
        }));
        button.title=detail;button.setAttribute('aria-pressed',String(state.mode===mode));modeBar.append(button);
      }
      modeBar.setAttribute('role','group');modeBar.setAttribute('aria-label','访问模式');
      status.textContent=modes[state.mode]?.[1]??'未授予文件访问权限。';
      if(state.mode==='off')main.append(h('p','project-file-empty','权限默认关闭。如需访问，选择「只读」或「读取并新建」，再确认系统提示。'));
    }
    async function refresh(){
      if(!active())return;
      paintPermissions();
      if(state.bound&&state.mode!=='off')await browse(dir);
    }
    async function browse(nextDir){
      if(!active()||!state?.bound||state.mode==='off')return;
      const ticket=++epoch;dir=nextDir;
      const top=h('div','project-file-header'),list=h('div','project-file-list');
      top.append(trail());
      if(state.mode==='read-create')top.append(control(initialDraft?'把草稿保存为新文件':'新建文件',()=>editNew(initialDraft??{}),'project-file-new'));
      main.replaceChildren(top,list);footer.replaceChildren(done);
      status.textContent='正在读取此目录…';
      try{
        const entries=await api('project-files-list',id,dir);
        if(!active()||ticket!==epoch)return;
        for(const row of entries){
          const button=control('',()=>row.kind==='directory'?browse(row.path):preview(row.path),'project-file-row');
          button.append(icon(row.kind==='directory'?'local':'file'),h('span','',row.name));
          button.setAttribute('aria-label',(row.kind==='directory'?'打开文件夹：':'预览文件：')+row.name);list.append(button);
        }
        if(!entries.length)list.append(h('p','project-file-empty','这个目录没有可访问的文件。'));
        status.textContent=modes[state.mode][1];
      }catch(e){if(active()&&ticket===epoch)status.textContent=fmtError(e);}
    }
    async function preview(path){
      if(!active()||busy)return;
      const ticket=++epoch;
      const back=control('返回目录',()=>browse(dir));
      main.replaceChildren(trail());
      footer.replaceChildren(back);status.textContent='正在读取文件预览…';
      try{
        const value=await api('project-files-preview',id,path);
        if(!active()||ticket!==epoch)return;
        main.append(h('h3','',value.name),makePreview('本轮将发送的文件文本',value.text));
        status.textContent='添加会替换本轮附件。只有你按发送，这段文本才会发给模型。';
        const attach=control('添加引用',()=>waitFor(async()=>{
          const accepted=await api('project-files-use',id,value.token);
          if(!accepted)return;
          if(!active()||accepted.name!==value.name||accepted.text!==value.text){
            await api('detach',id,accepted.token).catch(()=>{});
            if(active())status.textContent='文件内容已发生变化，请返回目录并重新预览。';
            return;
          }
          dialog.close();
          try{await onAttach({...accepted,id});}
          catch(e){await api('detach',id,accepted.token).catch(()=>{});if(alive())notify(fmtError(e));}
        }),'primary');
        footer.append(attach);
      }catch(e){if(active()&&ticket===epoch)status.textContent=fmtError(e);}
    }
    function editNew(prior={}){
      if(!active()||busy||state.mode!=='read-create')return;
      ++epoch;
      const name=h('input'),input=h('textarea');
      name.maxLength=120;name.placeholder='例如：订单处理.md';name.value=prior.name??'';
      input.rows=8;input.maxLength=6000;input.placeholder='输入要保存的文本或源码';input.value=prior.text??'';
      main.replaceChildren(trail(),h('h3','','新建文本文件'),field('文件名',name),field('文件内容',input),
        h('p','meta','正文最多 6,000 字。不能覆盖已有文件，也不会执行源码。'));
      const back=control('取消新建',()=>browse(dir));
      const review=control('预览新文件',()=>{
        const leaf=name.value.trim(),text=input.value;
        if(!leafName.test(leaf)||leaf==='.'||leaf==='..'||!text.trim()){status.textContent='请输入此目录内的新文件名和非空正文。文件名不能含有路径分隔符。';return;}
        const path=dir?dir+'/'+leaf:leaf;
        main.replaceChildren(trail(),h('h3','','确认新文件'),h('p','project-file-path',path),makePreview('将写入项目文件的文本',text));
        status.textContent='保存前会出现系统确认；同名文件不会被覆盖。';
        const revise=control('返回编辑',()=>editNew({name:leaf,text}));
        const save=control('请求保存',()=>waitFor(async()=>{
          const result=await api('project-files-create',id,{path,text});
          if(!active())return;
          if(!result?.created){status.textContent='已取消保存，文件未创建。';return;}
          await browse(dir);
          if(active())notify('已在项目文件夹中创建新文件。');
        }),'primary');
        footer.replaceChildren(revise,save);revise.focus();
      },'primary');
      footer.replaceChildren(back,review);status.textContent='写入目录：'+(dir||'项目根目录');name.focus();
    }
    try{
      state=await api('project-files-state',id);
      if(active())await refresh();
    }catch(e){if(active())status.textContent=fmtError(e);}
  }
  return {open};
}
