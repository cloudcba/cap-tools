import {h} from './chat-dom.js';

const shortcuts=[
  ['发送消息','Enter'],['换行','Shift + Enter'],['备用发送快捷键','Ctrl / ⌘ + Enter'],
  ['引用草稿或插件','在输入框空白处输入 @'],['关闭已聚焦的弹层或草稿右栏','Esc']
];

export function renderHelpPage(panel,{page,open,button,version,saveDiagnostics}){
  const leaf=h('section','row help-content');
  const add=(title,description)=>{
    leaf.append(h('h1','',title),h('p','sub',description));panel.append(leaf);
  };
  if(page==='shortcuts'){
    add('快捷键','在编辑器或对话对应区域内使用。中文输入法选词时，回车不会发送。');
    const list=h('dl','help-shortcuts');
    for(const [action,key] of shortcuts){
      const row=h('div');const keys=h('dd');keys.append(h('kbd','',key));
      row.append(h('dt','',action),keys);list.append(row);
    }
    leaf.append(list);return;
  }
  if(page==='about'){
    add('关于 Cap Tools','个人工具台。用独立插件完成本地工作，并让外部 Agent 调用你授权的指令。');
    leaf.append(h('p','meta',version?'当前版本 '+version:'版本信息暂不可用。'));return;
  }
  add('故障排查','先看失败阶段，再决定修复或重跑。系统不会在这里自动安装依赖或重跑任务。');
  for(const [title,description,destination,label] of [
    ['Python 或依赖未就绪','检查本机解释器。需要独立环境的插件，请回到插件管理按版本准备。','environment','检查运行环境'],
    ['插件或定时任务失败','到运行记录核对错误和已发生的业务操作，再决定是否重试。','history','查看运行记录'],
    ['外部 Codex 无法连接','确认桌面应用和 CLI 位于同一台设备、同一系统账户，且已启用本地 CLI。','automation','打开 开放 CLI']
  ]){
    const item=h('section','help-topic');
    item.append(h('h2','',title),h('p','meta',description),button(label,()=>open(destination)));
    leaf.append(item);
  }
  leaf.append(button('导出系统诊断…',saveDiagnostics));
}
