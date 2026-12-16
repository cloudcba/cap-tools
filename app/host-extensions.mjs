// Host-owned capability registration. An extension never receives a renderer,
// raw IPC registration function, credential store, or a wildcard route.
const namePattern=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export function hostExtensions(definitions){
  const namespaces=new Set(),channels=new Map(),closeHooks=[];
  for(const unit of definitions){
    if(unit?.apiVersion!==1||typeof unit.id!=='string'||!namePattern.test(unit.id)||namespaces.has(unit.id)||
      !unit.actions||Object.getPrototypeOf(unit.actions)!==Object.prototype||
      (unit.close!==undefined&&typeof unit.close!=='function'))throw Error('无效或重复的宿主扩展注册');
    namespaces.add(unit.id);
    for(const [action,handler] of Object.entries(unit.actions)){
      const channel=unit.id+'-'+action;
      if(!namePattern.test(action)||typeof handler!=='function'||channels.has(channel))
        throw Error('无效或重复的宿主扩展操作：'+channel);
      channels.set(channel,handler);
    }
    if(unit.close)closeHooks.push(unit.close);
  }
  let registered=false,closed=false;
  return Object.freeze({
    endpoints:()=>[...channels.keys()],
    bind(register){
      if(registered||closed)throw Error('宿主扩展已经绑定或关闭');
      registered=true;
      for(const [channel,handler] of channels)register(channel,(...args)=>{
        if(closed)throw Error('宿主扩展正在关闭');
        return handler(...args);
      });
    },
    close(){
      if(closed)return;
      closed=true;
      for(const stop of closeHooks.slice().reverse()){
        try{stop();}catch{ /* One transport must not prevent other transports shutting down. */ }
      }
    }
  });
}
