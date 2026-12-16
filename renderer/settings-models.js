import {createModelConnections} from './model-connections.js';
import {h,set} from './chat-dom.js';

export async function renderModelSettings(panel,{safe,notify}){
  const api=(name,...args)=>globalThis.host['chat-'+name](...args);
  const section=h('section','row settings-models');
  section.append(h('h1','','模型连接'),h('p','sub','在这里配置和测试本机应用使用的模型。对话中仍可选择本轮使用的连接。'));
  const summary=h('p','meta','正在读取连接…');
  summary.setAttribute('role','status');
  const dialog=h('dialog','chat-dialog');dialog.setAttribute('aria-labelledby','cap-settings-model-title');
  let data,testing=false,serial=0;
  const control=(text,action,style)=>{
    const button=h('button',style,text);button.type='button';button.onclick=()=>safe(action);return button;
  };
  const edit=control('管理模型连接',async()=>{
    edit.disabled=true;
    try{await refresh();if(section.isConnected)editor.showConnections();}
    finally{edit.disabled=false;}
  },'primary');
  edit.disabled=true;section.append(summary,edit,dialog);panel.append(section);
  dialog.addEventListener('cancel',event=>{if(testing)event.preventDefault();});
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;dialog.replaceChildren();if(section.isConnected)edit.focus();
  });
  const modal=(title,description)=>{
    const header=h('div','chat-dialog-head'),caption=h('div'),name=h('h2','',title);
    name.id='cap-settings-model-title';caption.append(name,h('p','meta',description));
    const dismiss=control('×',()=>dialog.close(),'chat-dialog-close');
    dismiss.setAttribute('aria-label','关闭弹窗');header.append(caption,dismiss);
    const body=h('div','chat-dialog-body'),footer=h('div','chat-dialog-foot');
    dialog.replaceChildren(header,body,footer);
    if(!dialog.open)dialog.showModal();
    return {body,footer,dismiss};
  };
  async function refresh(){
    const n=++serial,current=await api('state',null);
    if(n!==serial||!section.isConnected)return;
    data=current;
    set(summary,data.profiles.length?'已配置 '+data.profiles.length+' 个连接。':'还没有模型连接，可添加新的连接。');
  }
  const editor=createModelConnections({
    getData:()=>data,api,modal,dialog,control,notify,isBusy:()=>Boolean(data?.active),refresh,
    onTesting:value=>{testing=value;}
  });
  try{await refresh();if(section.isConnected)edit.disabled=false;}
  catch(e){set(summary,'无法读取模型连接。请重新打开此页重试。');throw e;}
}
