export const h=(tag,cls,content)=>{
  const el=document.createElement(tag);if(cls)el.className=cls;if(content!==undefined)el.textContent=content;return el;
};
export const makeOption=(id,label)=>Object.assign(h('option','',label),{value:id});
const effortNames=new Map(Object.entries({none:'不启用',minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'很高',max:'最高',ultra:'超高'}));
export const effortName=id=>effortNames.get(id)??id;
export const field=(text,control)=>{const label=h('label','chat-field');label.append(h('span','',text),control);return label;};
export const set=(el,text)=>{if(el.textContent!==text)el.textContent=text;};
export const fmtError=e=>String(e?.message??e??'连接测试失败').replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'').slice(0,250);
