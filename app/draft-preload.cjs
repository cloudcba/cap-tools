const {contextBridge,ipcRenderer}=require('electron');
const forbidden=()=>Promise.reject(Error('这是只读草稿预览。请回到插件工坊进行授权试跑。'));
contextBridge.exposeInMainWorld('capTools',{
  preview:true,
  appearance:()=>ipcRenderer.invoke('draft:appearance'),
  onAppearanceChanged:listener=>{
    if(typeof listener!=='function')throw TypeError('预期传入外观变化回调');
    const receive=(_event,value)=>listener(value);
    ipcRenderer.on('draft:appearance-changed',receive);
    return ()=>{ipcRenderer.removeListener('draft:appearance-changed',receive);};
  },
  info:()=>ipcRenderer.invoke('draft:info'),
  records:()=>ipcRenderer.invoke('draft:records'),
  result:()=>forbidden(),
  status:async()=>({ok:false,error:'只读草稿预览，不执行插件脚本'}),
  prefs:(...args)=>args.length?forbidden():Promise.resolve({}),
  choose:forbidden,start:forbidden,cancel:forbidden,reveal:forbidden
});
