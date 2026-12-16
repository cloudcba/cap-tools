// A detail link may outlive the installed version. It never broadens into a
// grant for another command/version; the host still independently checks IDs.
export function selectGrantCommands(commands,{target=null,ready=false,showAll=false}={}){
  if(!target)return {commands:ready&&!showAll?commands.filter(x=>x.allowed):commands,stale:false,exact:null};
  const scoped=commands.filter(x=>x.plugin===target.pluginId);
  const exact=target.commandId?scoped.find(x=>x.command===target.commandId&&x.version===target.version)??null:null;
  const stale=!!target.commandId&&!exact;
  return {commands:stale?[]:scoped,stale,exact};
}
