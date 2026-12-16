// Renderer never gets the integration token. All routes are from AI Insight Open API v1.
const API='/api/open/v1', MAX_BYTES=1_200_000, MAX_ROWS=50, MAX_COLUMNS=120;
const mapKey=(...parts)=>JSON.stringify(parts);
const string=(x,n)=>typeof x==='string'&&x.length>0&&x.length<=n&&!/[\p{Cc}\p{Cf}]/u.test(x);
const clip=(value,n=256)=>typeof value==='string'?value.replace(/[\p{Cc}\p{Cf}]/gu,'').slice(0,n):'';
function urlOf(raw){
  let u;
  try{u=new URL(typeof raw==='string'?raw.trim():'');}catch{throw Error('请输入 AI Insight 服务地址');}
  const loop=['localhost','127.0.0.1','[::1]'].includes(u.hostname);
  if(u.username||u.password||u.search||u.hash||(u.protocol!=='https:'&&!(u.protocol==='http:'&&loop)))
    throw Error('仅支持 HTTPS 或本机回环 HTTP，地址不能带凭据、查询参数或片段');
  if(u.pathname!=='/'&&!/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\/?$/.test(u.pathname))throw Error('服务路径不支持');
  return u.href.replace(/\/$/,'');
}
function segment(id){
  if(!string(id,120)||!/^[A-Za-z0-9_-]+$/.test(id))throw Error('数据资源标识无效');
  return id;
}
const asList=(v,n=200)=>{if(!Array.isArray(v))throw Error('AI Insight 返回了无效的目录');return v.slice(0,n);};
const quote=name=>'"'+name.replaceAll('"','""')+'"';
const abortReason=()=>Error('AI Insight 连接已变化，请重新选择数据源');
async function readJson(response){
  const len=Number(response.headers?.get('content-length')??0);
  if(len>MAX_BYTES)throw Error('AI Insight 返回数据超出上限');
  if(!response.body?.getReader)throw Error('AI Insight 返回空响应');
  const reader=response.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
  let size=0,text='';
  try{
    for(;;){
      const r=await reader.read();if(r.done)break;
      size+=r.value.byteLength;if(size>MAX_BYTES)throw Error('AI Insight 返回数据超出上限');
      text+=decoder.decode(r.value,{stream:true});
    }
    text+=decoder.decode();
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  try{return JSON.parse(text,(_key,value,context)=>typeof value==='number'&&!Number.isSafeInteger(value)&&
    /^-?\d+$/.test(context?.source??'')?context.source:value);}catch{throw Error('AI Insight 返回了无效的 JSON');}
}

export function normalizeReadSql(value){
  if(typeof value!=='string'||value.length>6000)throw Error('请填写不超过 6,000 字符的只读 SQL');
  const sql=value.trim();
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(sql))
    throw Error('SQL 含不可见控制字符');
  let exposed='', active=null;
  for(let i=0;i<sql.length;i++){
    const c=sql[i], next=sql[i+1];
    if(active){
      if(c===active){
        if(next===active&&active!==']')i++;
        else{active=null;exposed+=' ';}
      }
      continue;
    }
    if(/['"`\[]/.test(c)){active=c==='['?']':c;exposed+=' ';continue;}
    if((c==='-'&&next==='-')||(c==='/'&&next==='*'))throw Error('请移除 SQL 注释再执行');
    exposed+=c;
  }
  if(active||!/^\s*(SELECT|WITH)\b/i.test(exposed)||exposed.trim().replace(/;$/,'').includes(';')||
      /\b(?:INSERT|DELETE|UPDATE|CREATE|ALTER|DROP|REPLACE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|BEGIN|COMMIT|ROLLBACK|LOAD_EXTENSION|READFILE|WRITEFILE|EVAL)\b/i.test(exposed))
    throw Error('仅支持单条只读 SELECT 或 WITH 查询');
  return sql;
}

function cleanResult(raw,limit){
  if(raw?.status!=='succeeded'||raw.read_only!==true||raw.persisted!==false||
    !Array.isArray(raw.columns)||raw.columns.length>MAX_COLUMNS||!Array.isArray(raw.rows)||raw.rows.length>limit||
    raw.row_count!==raw.rows.length||typeof raw.truncated!=='boolean')throw Error('AI Insight 未返回可确认的只读结果');
  const columns=raw.columns.map(c=>clip(c)||'未命名字段');
  const rows=raw.rows.map(row=>{
    if(!Array.isArray(row)||row.length!==columns.length)throw Error('AI Insight 返回的列数量不一致');
    return row.map(v=>typeof v==='string'?clip(v,4000):v===null||typeof v==='boolean'||typeof v==='number'?v:
      Number.isSafeInteger(v?.binary_bytes)&&v.binary_bytes>=0?'BLOB ('+v.binary_bytes+' 字节)':null);
  });
  return {columns,rows,rowCount:rows.length,truncated:raw.truncated};
}

export class InsightData{
  #current=null;#sequence=0;#projects=new Map();#sources=new Map();#tables=new Map();#schemas=new Map();#drafts=new Map();#acting=false;
  constructor({fetchImpl=fetch,timeout=9000}={}){this.fetch=fetchImpl;this.timeout=timeout;}
  #session(){if(!this.#current?.cap)throw Error('请先连接 AI Insight');return this.#current;}
  #clear(){
    this.#current?.controller.abort(abortReason());this.#current=null;++this.#sequence;
    this.#projects.clear();this.#sources.clear();this.#tables.clear();this.#schemas.clear();this.#drafts.clear();
  }
  disconnect(){this.#clear();return this.state();}
  state(){
    const s=this.#current;
    return {connected:!!s?.cap,url:s?.cap?s.url:'',query:!!s?.cap?.query,queryMaxRows:s?.cap?.query?Math.min(MAX_ROWS,s.cap.maxRows):0,scopes:s?.cap?.scopes??[],epoch:s?.cap?s.epoch:null};
  }
  async #request(s,path,body){
    const signal=AbortSignal.any([s.controller.signal,AbortSignal.timeout(this.timeout)]);
    let res;
    try{
      res=await this.fetch(s.url+API+path,{method:body?'POST':'GET',headers:{
        Accept:'application/json',Authorization:'Bearer '+s.token,...(body?{'Content-Type':'application/json'}:{})
      },...(body?{body:JSON.stringify(body)}:{}),signal,redirect:'error',cache:'no-store'});
    }catch{
      if(this.#current!==s)throw abortReason();
      throw Error(signal.aborted?'AI Insight 连接或查询超时':'无法连接 AI Insight，未跟随重定向');
    }
    if(this.#current!==s){await res.body?.cancel().catch(()=>{});throw abortReason();}
    if(!res.ok){
      await res.body?.cancel().catch(()=>{});
      const msg={401:'集成令牌无效或已过期，请重新连接',403:'缺少当前资源或 sql:read 权限',404:'资源不可访问，或此服务未部署 Open API v1',
        413:'请求超过 AI Insight 限额',422:'AI Insight 拒绝了查询，请检查是否为授权表上的只读 SQL',429:'服务繁忙，请稍后重试',501:'当前数据源不支持 Open API 只读查询'}[res.status];
      if(res.status===401)this.#clear();
      throw Error(msg??'AI Insight 请求失败（HTTP '+res.status+'）');
    }
    let raw;
    try{raw=await readJson(res);}catch(e){if(signal.aborted)throw Error('AI Insight 读取响应超时');throw e;}
    if(this.#current!==s)throw abortReason();return raw;
  }
  async connect({url,token}={}){
    const addr=urlOf(url);
    if(typeof token!=='string'||!/^[A-Za-z0-9_.~-]{16,8192}$/.test(token.trim()))throw Error('请输入 AI Insight Open API 的集成令牌');
    this.#clear();
    const s={url:addr,token:token.trim(),epoch:this.#sequence,controller:new AbortController(),cap:null};
    this.#current=s;
    try{
      const r=await this.#request(s,'/capabilities');
      if(r?.api_version!=='v1'||!Array.isArray(r.scopes)||r.write_sql!==false)
        throw Error('未确认 AI Insight Open API v1 的只读能力');
      const scopes=r.scopes.filter(x=>['metadata:read','sql:draft','sql:read','projects:read','sources:read'].includes(x));
      s.cap={scopes,query:scopes.includes('sql:read')&&r.query?.read_only===true&&
        Array.isArray(r.query.source_types)&&r.query.source_types.includes('SQLite')&&
        Number.isSafeInteger(r.query.max_rows)&&r.query.max_rows>=1,maxRows:Number.isSafeInteger(r.query?.max_rows)?r.query.max_rows:0};
      return this.state();
    }catch(e){if(this.#current===s)this.#clear();throw e;}
  }
  async projects(){
    const s=this.#session();
    const out=asList(await this.#request(s,'/projects')).filter(x=>x&&typeof x.id==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(x.id)).map(x=>({id:x.id,name:clip(x.name)||x.id}));
    for(const x of out)this.#projects.set(x.id,x);
    return out;
  }
  async sources(project){
    const s=this.#session(),p=segment(project);
    if(!this.#projects.has(p))throw Error('请先选择已列出的项目');
    const out=asList(await this.#request(s,'/projects/'+p+'/sources')).filter(x=>x&&typeof x.id==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(x.id))
      .map(x=>({id:x.id,name:clip(x.name)||x.id,type:clip(x.type,32)}));
    for(const x of out)this.#sources.set(mapKey(p,x.id),x);
    return out;
  }
  #selected(project,source){
    const p=segment(project),d=segment(source),meta=this.#sources.get(mapKey(p,d));
    if(!meta)throw Error('请先选择本次连接已列出的数据源');
    return {p,d,meta,path:'/projects/'+p+'/sources/'+d};
  }
  async tables(project,source){
    const s=this.#session(),{p,d,path}=this.#selected(project,source);
    const out=asList(await this.#request(s,path+'/tables')).filter(x=>x&&string(x.name,256))
      .map(x=>({name:x.name,schema:clip(x.schema_name,80)}));
    for(const x of out)this.#tables.set(mapKey(p,d,x.name),x);
    return out;
  }
  async describe(project,source,table){
    const s=this.#session(),{p,d,path,meta}=this.#selected(project,source);
    if(!this.#tables.has(mapKey(p,d,table)))throw Error('请从当前目录选择表');
    const raw=await this.#request(s,path+'/table?'+new URLSearchParams({table}));
    if(raw?.name!==table||String(raw.project_id)!==p||String(raw.source_id)!==d||raw.source_type!==meta.type)
      throw Error('返回的字段定义不属于当前数据源');
    const columns=asList(raw.columns,MAX_COLUMNS).filter(x=>x&&string(x.name,256))
      .map(x=>({name:x.name,type:clip(x.type,80)}));
    if(!columns.length)throw Error('服务未返回可用字段');
    const checked={table,schema:this.#tables.get(mapKey(p,d,table)).schema,dialect:meta.type,columns};
    this.#schemas.set(mapKey(p,d,table),checked);
    return checked;
  }
  async schemaReference(project,source,table){
    const session=this.#session(),{p,d,meta}=this.#selected(project,source);
    if(!session.cap.scopes.includes('metadata:read'))throw Error('引用表结构需要 metadata:read 权限。');
    const described=await this.describe(project,source,table);
    if(this.#current!==session)throw abortReason();
    const {columns,...definition}=described;
    const schema={...definition,columns:columns.slice(0,50),truncated:columns.length>50};
    const details={project:this.#projects.get(p)?.name??p,source:meta.name??d,schema,epoch:session.epoch};
    // Only allow a bounded structural snapshot through the model boundary.
    const text=JSON.stringify(details);
    const includesToken=value=>typeof value==='string'?value.includes(session.token):
      value&&typeof value==='object'?Object.values(value).some(includesToken):false;
    if(includesToken(details)||text.includes(session.token))throw Error('表结构包含集成凭据，不能附带。');
    if(text.length>10000)throw Error('字段定义过长，请选择较小的表。');
    return details;
  }
  promptContext(project,source,table,question){
    const s=this.#session();const {p,d}=this.#selected(project,source);
    const x=this.#schemas.get(mapKey(p,d,table));
    if(!x)throw Error('请先加载所选表的字段');
    if(typeof question!=='string'||!question.trim()||question.length>2500)throw Error('请填写不超过 2,500 字符的查询需求');
    const json=JSON.stringify({dialect:x.dialect,schema:x.schema,table:x.table,columns:x.columns.slice(0,50)});
    if(json.length>12000)throw Error('字段定义过长，请改用较小的表');
    if(question.includes(s.token)||json.includes(s.token))throw Error('不能将集成令牌发给模型');
    return {question:question.trim(),metadata:json,project:p,source:d,table,epoch:s.epoch};
  }
  rememberDraft(id,turnId,{project,source,table,epoch}){
    const s=this.#session();
    if(s.epoch!==epoch)throw abortReason();
    this.#drafts.delete(id);this.#drafts.set(id,{turnId,project,source,table,epoch});
    while(this.#drafts.size>24)this.#drafts.delete(this.#drafts.keys().next().value);
  }
  checkDraft(id,project,source,table){
    const s=this.#session(), row=this.#drafts.get(id);
    if(!row||row.epoch!==s.epoch||row.project!==project||row.source!==source||row.table!==table)
      throw Error('没有与当前连接及所选表匹配的草稿，请先起草或手动填写');
    return row.turnId;
  }
  dropDraft(id){this.#drafts.delete(id);
  }
  #queryInfo(project,source){
    const s=this.#session(), target=this.#selected(project,source);
    if(!s.cap.query||target.meta.type!=='SQLite')throw Error('只读执行需要 sql:read 范围和 SQLite 数据源；仍可查看结构和起草');
    return {s,...target};
  }
  async preview(project,source,table){
    const {s,p,d,path}=this.#queryInfo(project,source);
    if(!this.#tables.has(mapKey(p,d,table)))throw Error('请从当前目录选择表');
    const limit=Math.min(5,s.cap.maxRows);
    const sql='SELECT * FROM '+quote(table);
    return cleanResult(await this.#request(s,path+'/query',{sql,limit}),limit);
  }
  async execute({project,source,sql,limit}={},confirm){
    if(this.#acting)throw Error('已有一条查询正在确认或执行');
    const {s,meta,path}=this.#queryInfo(project,source);
    const checked=normalizeReadSql(sql);
    limit??=Math.min(MAX_ROWS,s.cap.maxRows);
    if(!Number.isSafeInteger(limit)||limit<1||limit>Math.min(MAX_ROWS,s.cap.maxRows))throw Error('结果行数需在许可的 1–50 行以内');
    if(typeof confirm!=='function')throw Error('必须经桌面确认才能查询');
    this.#acting=true;
    try{
      if(!await confirm({sql:checked,limit,source:meta.name,url:s.url}))return null;
      if(this.#current!==s)throw abortReason();
      return cleanResult(await this.#request(s,path+'/query',{sql:checked,limit}),limit);
    }finally{this.#acting=false;}
  }
}
