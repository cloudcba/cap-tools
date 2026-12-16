const {contextBridge,ipcRenderer}=require('electron');
const names=['info','choose','status','start','records','artifactText','modelChat','prefs','result','reveal','cancel'];
contextBridge.exposeInMainWorld('capTools',{
  ...Object.fromEntries(names.map(n=>[n,(...args)=>ipcRenderer.invoke('plugin:'+n,...args)])),
  appearance:()=>ipcRenderer.invoke('plugin:appearance'),
  onAppearanceChanged:listener=>{
    if(typeof listener!=='function')throw TypeError('预期传入外观变化回调');
    const receive=(_event,value)=>listener(value);
    ipcRenderer.on('plugin:appearance-changed',receive);
    return ()=>{ipcRenderer.removeListener('plugin:appearance-changed',receive);};
  }
});
