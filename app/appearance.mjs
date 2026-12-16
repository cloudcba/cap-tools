const key='shell:theme';
const modes=['system','light','dark'];
export function readTheme(catalog){
  const value=catalog.getSetting(key);
  return modes.includes(value)?value:'system';
}
export function saveTheme(catalog,value){
  if(!modes.includes(value))throw Error('不支持的主题选项');
  catalog.setSetting(key,value);
  return value;
}
