// Versioned handoffs carry structured JSON. Legacy text media are isolated
// from versioned contracts even when their names happen to match.
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const fieldId=/^[a-zA-Z][a-zA-Z0-9_]{0,45}$/;
const contractType=/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
const legacyMedia=/^[a-z][a-z0-9-]{0,30}$/;
const rejected=()=>Error('自动化指令必须是无外部文件路径、无交互权限的 JS 或已支持的 Python 插件，并声明有效的产物字段和协议');

function endpoint(value,schema,role){
  if(!object(value)||Object.keys(value).some(k=>!['field','type','version','transport'].includes(k))||
    (Object.hasOwn(value,'transport')&&!['json','file'].includes(value.transport))||
    !['field','type','version'].every(k=>Object.hasOwn(value,k))||
    typeof value.field!=='string'||!fieldId.test(value.field)||
    typeof value.type!=='string'||value.type.length>64||!contractType.test(value.type)||
    !Number.isSafeInteger(value.version)||value.version<1||value.version>65535)throw rejected();
  if(!Object.hasOwn(schema.properties??{},value.field))throw rejected();
  const shape=schema.properties[value.field].type;
  if(!(value.transport==='file'?shape==='string':['object','array'].includes(shape))||!schema.required?.includes(value.field)||
    (role==='input'&&schema.required.length!==1))throw rejected();
  return shape;
}

export function validateAutomation(a,input,output,eligible){
  if(!eligible||!object(a))throw rejected();
  const typed=Object.hasOwn(a,'inputContract')||Object.hasOwn(a,'outputContract');
  if(typed){
    if(Object.keys(a).some(k=>!['inputContract','outputContract'].includes(k)))throw rejected();
    for(const [role,schema] of [['input',input],['output',output]])
      if(Object.hasOwn(a,role+'Contract'))endpoint(a[role+'Contract'],schema,role);
    return;
  }
  const field=(schema,k)=>typeof k==='string'&&fieldId.test(k)&&Object.hasOwn(schema.properties??{},k)&&schema.properties[k].type==='string';
  if(Object.keys(a).some(k=>!['input','output','media'].includes(k))||
    (a.media!==undefined&&(typeof a.media!=='string'||!legacyMedia.test(a.media)))||
    ((a.input!==undefined||a.output!==undefined)&&typeof a.media!=='string')||
    (a.input!==undefined&&(!field(input,a.input)||input.required?.length!==1||input.required[0]!==a.input))||
    (a.output!==undefined&&!field(output,a.output)))throw rejected();
}

export function automationPorts(a){
  if(!a?.inputContract&&!a?.outputContract)return a;
  return {
    ...(a.inputContract?{input:a.inputContract.field,inputContract:a.inputContract}:{}),
    ...(a.outputContract?{output:a.outputContract.field,outputContract:a.outputContract}:{})
  };
}

export function matchHandoff(producer,consumer,{hostCsv=false}={}){
  if(hostCsv&&!acceptsHostCsv(producer))throw Error('已选指令必须声明 tabular.csv@1 文件输入和产物输出');
  if((producer?.input&&!hostCsv)||!producer?.output||!consumer?.input)throw Error('需要一个可独立运行的产出指令，以及一个接收产物的指令');
  const output=producer.outputContract,input=consumer.inputContract;
  if(output||input){
    if(!output||!input)throw Error('结构化协议不能与旧文本产物混接');
    if(output.type!==input.type||output.version!==input.version)
      throw Error('产物协议不匹配：'+output.type+'@'+output.version+' → '+input.type+'@'+input.version);
    const kind=output.transport??'json';
    if(kind!==(input.transport??'json'))throw Error('产物传输方式不匹配：文件与结构化 JSON 不能互接');
    return {kind,type:output.type,version:output.version,from:output.field,to:input.field,tag:kind+':'+output.type+'@'+output.version};
  }
  if(producer.media!==consumer.media)throw Error('前一步输出与后一步输入的文本类型不匹配');
  return {kind:'text',media:producer.media,from:producer.output,to:consumer.input,tag:producer.media};
}

export function verifyPortShape(link,outputSchema,inputSchema){
  if(link.kind==='json'&&outputSchema.properties[link.from].type!==inputSchema.properties[link.to].type)
    throw Error('产物协议结构不匹配：'+link.from+' → '+link.to+'（对象与数组不可互接）');
}

// Existing Python dependency delivery is either a verified per-release
// environment or an explicitly dependency-free standard-library package.
export function automationRuntime(manifest,managedPython=false){
  const r=manifest.runtime;
  return r.type==='javascript'||(r.type==='python'&&(!r.dependencyFile&&!r.modules?.length||managedPython));
}

export function acceptsHostCsv(io){
  const input=io?.inputContract;
  return input?.transport==='file'&&input.type==='tabular.csv'&&input.version===1&&Boolean(io.outputContract);
}
