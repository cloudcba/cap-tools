import {join} from 'node:path';

const references=Object.freeze([
  Object.freeze({id:'json-normalizer',title:'实用工具',example:'JSON 整理',note:'双栏输入与结果，主动跟随宿主主题。'}),
  Object.freeze({id:'commerce-dashboard',title:'数据看板',example:'经营看板',note:'指标、筛选器和图表，自带独立深浅主题。'}),
  Object.freeze({id:'product-art-studio',title:'设计画布',example:'商品图设计台',note:'主画布与属性工具区，按需复制布局。'})
]);

export const pluginUiReferences=()=>references;
export function pluginUiReferencePath(examples,id){
  const reference=references.find(entry=>entry.id===id);
  if(!reference)throw Error('未知的界面参考');
  return join(examples,reference.id,'ui');
}
