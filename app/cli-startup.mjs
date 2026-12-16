const preferenceKey='cli:startup';
export function cliStartsWithWorkbench(settings){
  const saved=settings.getSetting(preferenceKey);
  return saved===undefined||saved==='on';
}
export function rememberCliStartup(settings,enabled){
  if(typeof enabled!=='boolean')throw Error('无效的 CLI 启动选项');
  settings.setSetting(preferenceKey,enabled?'on':'off');
}
export async function initializeCliBridge(settings,bridge){
  if(cliStartsWithWorkbench(settings))await bridge.start();
  else await bridge.clearStale();
  return bridge.enabled;
}
