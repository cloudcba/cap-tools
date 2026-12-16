import {icon} from './icons.js';

const node=(tag,cls,text)=>{
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=text;
  return el;
};
const button=(label,onClick,cls='chat-project-mini',glyph)=>{
  const el=node('button',cls,glyph?null:label);
  el.type='button';el.title=label;el.setAttribute('aria-label',label);
  if(glyph)el.append(icon(glyph));el.onclick=onClick;
  return el;
};

function choose({title,label,value='',options,description,approve='保存'}){
  return new Promise(resolve=>{
    const dialog=node('dialog','chat-project-dialog');
    dialog.setAttribute('aria-label',title);
    const form=node('form');form.method='dialog';
    form.append(node('h3','',title));
    if(description)form.append(node('p','',description));
    let field;
    if(label){
      const row=node('label','',label);
      field=node(options?'select':'input');
      if(options){for(const item of options){
        const option=node('option','',item.label);option.value=item.value;field.append(option);
      }}else{field.maxLength=80;field.required=true;}
      field.value=value;row.append(field);form.append(row);
    }
    const actions=node('div','chat-project-dialog-actions');
    actions.append(button('取消',()=>dialog.close('cancel'),'chat-project-dialog-cancel'));
    const submit=node('button','chat-project-dialog-submit primary',approve);submit.value='ok';
    actions.append(submit);form.append(actions);dialog.append(form);document.body.append(dialog);
    dialog.addEventListener('close',()=>{
      const selection=dialog.returnValue==='ok'?(field?.value??true):null;
      dialog.remove();resolve(selection);
    },{once:true});
    dialog.showModal();
    if(field){field.focus();if(!options)field.select();}
  });
}

export function createChatProjects({safe,host,changed,open}){
  const collapsed=new Set();
  let projects=[];
  const refresh=async()=>{projects=await host('chat-project-list');};
  const run=fn=>()=>safe(fn);
  const mutate=async(name,...args)=>{await host(name,...args);await refresh();await changed(true);};
  const create=async()=>{
    const name=await choose({title:'新建项目',label:'项目名称',description:'整理同一项目的对话。文件夹可在项目建好后绑定。',approve:'创建'});
    if(name!=null)await mutate('chat-project-create',name);
  };
  const rename=async project=>{
    const name=await choose({title:'重命名项目',label:'项目名称',value:project.name});
    if(name!=null&&name.trim()!==project.name)await mutate('chat-project-rename',project.id,name);
  };
  const remove=async project=>{
    if(await choose({title:'移除项目',description:'对话会移回未分组，项目专属记忆将被删除。文件夹和其中的文件不会被删除。',approve:'移除'}))
      await mutate('chat-project-remove',project.id);
  };
  const move=async entry=>{
    const id=await choose({title:'移动对话',label:'目标项目',value:entry.projectId??'',options:[
      {value:'',label:'未分组'},...projects.map(project=>({value:project.id,label:project.name}))
    ],approve:'移动'});
    if(id!==null&&(id||null)!==(entry.projectId??null))await mutate('chat-project-assign',entry.id,id||null);
  };
  const start=async project=>{
    const id=await host('chat-create','新对话',project.id);
    collapsed.delete(project.id);
    await changed(true);
    await open(id);
  };
  function menu(project){
    const details=node('details','chat-project-menu');
    const summary=node('summary','chat-project-mini','⋯');
    summary.title='项目操作';summary.setAttribute('aria-label','项目操作：'+project.name);
    const list=node('div','chat-project-menu-items');
    const entry=(label,action)=>button(label,()=>{details.open=false;return safe(action);},'chat-project-choice');
    list.append(entry('重命名',()=>rename(project)),
      entry(project.folderPath?'更换文件夹':'绑定文件夹',()=>mutate('chat-project-bind',project.id)));
    if(project.folderPath)list.append(entry('解除文件夹绑定',()=>mutate('chat-project-unbind',project.id)));
    list.append(entry('移除项目',()=>remove(project)));
    details.append(summary,list);
    details.onkeydown=event=>{
      if(event.key==='Escape'&&details.open){event.stopPropagation();details.open=false;summary.focus();}
    };
    return details;
  }
  return {
    refresh,
    signature:()=>[projects,[...collapsed]],
    render(entries,makeRow,term){
      const result=[],unsorted=[];
      if(!term){
        const head=node('div','chat-projects-heading','项目');
        head.append(button('新建项目',run(create),'chat-project-mini','plus'));
        result.push(head);
      }
      const byId=new Map(projects.map(project=>[project.id,[]]));
      for(const entry of entries)(byId.get(entry.projectId)??unsorted).push(entry);
      const renderEntry=entry=>{
        const row=node('div','chat-project-thread');
        row.append(makeRow(entry));
        if(projects.length)row.append(button('移动对话：'+entry.title,run(()=>move(entry)),'chat-project-mini chat-project-move','arrow'));
        return row;
      };
      for(const project of projects){
        const children=byId.get(project.id);
        if(term&&!children.length)continue;
        const section=node('section','chat-project');
        const header=node('div','chat-project-head');
        const closed=collapsed.has(project.id)&&!term;
        const title=button(project.name,()=>{
          if(closed)collapsed.delete(project.id);else collapsed.add(project.id);
          changed();
        },'chat-project-name');
        const label=node('span','',project.name);
        title.replaceChildren(icon('chevron'),label);title.setAttribute('aria-expanded',String(!closed));
        title.dataset.chatProject=project.id;
        if(project.folderPath)title.title=project.folderPath;
        header.append(title,button('项目内新对话：'+project.name,run(()=>start(project)),'chat-project-mini','compose'),menu(project));
        section.append(header);
        if(!closed){
          if(!term) {
            // Show the directory name, not its full path, in compact navigation.
            const folderName=project.folderPath?.split(/[\\/]/).filter(Boolean).at(-1)??project.folderPath;
            const folder=node('div','chat-project-folder',folderName??'未绑定文件夹');
            if(project.folderPath)folder.title=project.folderPath;
            section.append(folder);
          }
          const rows=node('div','chat-project-threads');
          rows.append(...children.map(renderEntry));
          section.append(rows);
        }
        result.push(section);
      }
      if(unsorted.length&&projects.length&&!term)result.push(node('div','chat-projects-heading','未分组'));
      result.push(...unsorted.map(renderEntry));
      return result;
    }
  };
}
