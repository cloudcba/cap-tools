// An optional capability, not a stylesheet or permission grant.
export function readPluginAppearance(nativeTheme,readLocale){
  return {theme:nativeTheme.shouldUseDarkColors?'dark':'light',locale:readLocale()||'zh-CN'};
}

export function bindPluginAppearance(contents,nativeTheme,readLocale,{draft=false}={}){
  let last=readPluginAppearance(nativeTheme,readLocale);
  const changed=()=>{
    if(contents.isDestroyed())return;
    const next=readPluginAppearance(nativeTheme,readLocale);
    if(last.theme===next.theme&&last.locale===next.locale)return;
    last=next;
    contents.send(draft?'draft:appearance-changed':'plugin:appearance-changed',next);
  };
  nativeTheme.on('updated',changed);
  contents.once('destroyed',()=>nativeTheme.removeListener('updated',changed));
}
