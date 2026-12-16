const choices=[
  ['system','跟随系统','随设备外观变化自动切换'],
  ['light','浅色','保持明亮界面'],
  ['dark','深色','减少暗光环境中的亮度']
];
function element(tag,className,text){
  const el=document.createElement(tag);if(className)el.className=className;
  if(text!==undefined)el.textContent=text;return el;
}
export async function renderAppearance(panel,api,safe){
  const card=element('div','surface appearance');
  const h=element('h2','','界面主题');
  const hint=element('p','sub','更改后立即生效，只影响这台设备上的 Cap Tools。');
  const group=element('fieldset','appearance-choices');group.append(element('legend','appearance-sr','主题模式'));
  const status=element('p','muted appearance-status','正在读取外观设置…');status.setAttribute('role','status');
  card.append(h,hint,group,status);panel.append(card);
  const inputs=new Map();
  for(const [mode,title,note] of choices){
    const label=element('label','appearance-choice');
    const input=element('input');input.type='radio';input.name='appearance';input.value=mode;input.disabled=true;inputs.set(mode,input);
    const sample=element('span','appearance-sample appearance-'+mode);sample.setAttribute('aria-hidden','true');
    sample.append(element('i'),element('i'),element('i'));
    label.append(input,sample,element('strong','',title),element('small','muted',note));group.append(label);
  }
  const select=value=>{for(const [mode,input] of inputs)input.checked=mode===value;};
  let stored=await api.get();
  if(!card.isConnected)return;
  select(stored);status.textContent='';
  for(const input of inputs.values()){
    input.disabled=false;
    input.onchange=()=>safe(async()=>{
      if(!input.checked)return;
      const next=input.value;
      for(const field of inputs.values())field.disabled=true;
      try{stored=await api.set(next);status.textContent='主题已保存。';}
      finally{
        for(const field of inputs.values())field.disabled=false;
        select(stored);
      }
    });
  }
}
