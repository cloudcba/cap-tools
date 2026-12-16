const key='ui:window-close';
export function getClosePreference(catalog){
  const mode=catalog.getSetting(key);
  return ['quit','minimize'].includes(mode)?mode:'ask';
}
export function setClosePreference(catalog,mode){
  if(!['ask','quit','minimize'].includes(mode))throw Error('无效的关闭窗口设置');
  catalog.setSetting(key,mode);
  return mode;
}
export async function decideClose(catalog,pick){
  const remembered=getClosePreference(catalog);
  if(remembered!=='ask')return remembered;
  const {response,checkboxChecked}=await pick();
  const mode=response===0?'quit':response===1?'minimize':'cancel';
  if(checkboxChecked&&mode!=='cancel')setClosePreference(catalog,mode);
  return mode;
}
