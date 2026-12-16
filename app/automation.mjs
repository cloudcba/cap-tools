import { createHash, randomUUID } from 'node:crypto';
import { failureCodes, failureSummary } from './agent-diagnosis.mjs';
import { supportsLocalDirect } from './local-cli-public.mjs';
import { inspect } from './catalog.mjs';
import { commandCapability } from './plugin-capabilities.mjs';
import { readPluginDocs } from './plugin-docs.mjs';
import { acceptsHostCsv, matchHandoff, verifyPortShape } from './plugin-contract.mjs';
import {csvDigest,readLiveCsv} from './flow-csv-source.mjs';
import { managedDigest, managedFileName, managedRunDir, readManagedFile } from './managed-artifacts.mjs';
import { normalizeTask, TaskReviews } from './agent-task-review.mjs';
import {normalizeCalendar,normalizeTiming,initialScheduleTime,advanceScheduleTime,calendarTimeZone,calendarNeedsRebase} from './local-calendar.mjs';

const running=new Set(['queued','starting','running','stopping']);
export {MAX_FLOW_SOURCE_CSV} from './flow-csv-source.mjs';
const fixedCsvName='orders.csv';
const MIN=60000, MAX_INPUT=240_000, MAX_ARTIFACT=760_000;
const compact=(x,max=MAX_INPUT)=>{
  if(!x||typeof x!=='object'||Array.isArray(x))throw Error('请输入 JSON 对象');
  const str=JSON.stringify(x);
  if(Buffer.byteLength(str)>max)throw Error('JSON 数据过大');
  return JSON.parse(str);
};
const fail=(message,status='failed',code=null)=>Object.assign(new Error(message),{status,code});
const knownFailureCode=code=>failureCodes.includes(code)?code:null;
const positive=(x,a,b)=>Number.isSafeInteger(x)&&x>=a&&x<=b;
const key=(p,c)=>p+'/'+c;
const commandId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const cliFail=(code,message)=>Object.assign(new Error(message),{cliCode:code});
const commandFingerprint=(target,input)=>createHash('sha256').update(JSON.stringify([target,input],(_key,value)=>
  value&&typeof value==='object'&&!Array.isArray(value)
    ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value)).digest('hex');
const pinOf=({plugin,command,version,digest,lease})=>({plugin,command,version,digest,lease});
// Default local authorization is never a desktop/workflow lease.
const defaultLocalLease='default-local-cli';
const defaultLocal=(pin)=>!!pin&&(!pin.io.input||acceptsHostCsv(pin.io));
const cliCsvLimit=200_000;
function cliCsv(pin,params,encoded){
  if(!acceptsHostCsv(pin.io))throw cliFail('MANAGED_INPUT_REQUIRED','该命令不支持 CLI CSV 交接');
  if(typeof encoded!=='string'||encoded.length>Math.ceil(cliCsvLimit/3)*4||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))throw cliFail('INVALID_INPUT','CSV 内容无效或超过 200000 字节');
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.length>cliCsvLimit||bytes.toString('base64')!==encoded)throw cliFail('INVALID_INPUT','CSV 内容无效或超过 200000 字节');
  const digest=csvDigest(bytes),input=compact(params),field=pin.io.inputContract.field;
  if(Object.hasOwn(input,field))throw cliFail('INVALID_INPUT','使用 CSV 文件交接时不能同时指定 '+field);
  return {input:{...input,[field]:fixedCsvName},managed:{name:fixedCsvName,bytes},digest};
}
const missed='应用关闭期间错过的触发已跳过';
const overlap='其他插件运行未结束，本轮已跳过';
const nextTime=(due,ms,now)=>due+(Math.floor(Math.max(0,now-due)/ms)+1)*ms;
const date=ms=>new Date(ms).toISOString();
const sourceSteps=(...steps)=>steps.map(({plugin,command,version,digest})=>({plugin,command,version,digest}));
export class Automation {
  #pending=new Map();
  #timer;
  #scheduling=false;
  #reviews;
  constructor(catalog,queue,{clock=Date.now,wait=ms=>new Promise(r=>setTimeout(r,ms)),setTimer=setTimeout,clearTimer=clearTimeout,onChange=()=>{}}={}){
    this.catalog=catalog;this.db=catalog.db;this.queue=queue;this.clock=clock;this.wait=wait;this.#reviews=new TaskReviews(clock);this.setTimer=setTimer;this.clearTimer=clearTimer;this.onChange=onChange;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS auto_grants(plugin TEXT NOT NULL,command TEXT NOT NULL,version TEXT NOT NULL,digest TEXT NOT NULL,lease TEXT NOT NULL,PRIMARY KEY(plugin,command));
      CREATE TABLE IF NOT EXISTS auto_cli_disabled_plugins(plugin TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS auto_cli_denied_commands(plugin TEXT NOT NULL,command TEXT NOT NULL,PRIMARY KEY(plugin,command));
      CREATE TABLE IF NOT EXISTS auto_flows(id TEXT PRIMARY KEY,name TEXT NOT NULL,first TEXT NOT NULL,second TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS auto_flow_csv_sources(flow TEXT PRIMARY KEY REFERENCES auto_flows(id) ON DELETE CASCADE, digest TEXT NOT NULL, bytes BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS auto_flow_live_csv(
        flow TEXT PRIMARY KEY REFERENCES auto_flows(id) ON DELETE CASCADE,path TEXT NOT NULL,identity TEXT NOT NULL,digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS auto_schedules(id TEXT PRIMARY KEY,flow TEXT NOT NULL REFERENCES auto_flows(id),minutes INTEGER NOT NULL,params TEXT NOT NULL,enabled INTEGER NOT NULL,next INTEGER NOT NULL,note TEXT);
      CREATE TABLE IF NOT EXISTS auto_command_schedules(
        id TEXT PRIMARY KEY,name TEXT NOT NULL,plugin TEXT NOT NULL,command TEXT NOT NULL,pin TEXT NOT NULL,
        minutes INTEGER NOT NULL,params TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0,next INTEGER,note TEXT,
        last_success TEXT,overlap_skips INTEGER NOT NULL DEFAULT 0,calendar TEXT);
      CREATE INDEX IF NOT EXISTS auto_command_schedules_next ON auto_command_schedules(enabled,next);
      CREATE TABLE IF NOT EXISTS auto_runs(id TEXT PRIMARY KEY,source TEXT NOT NULL,status TEXT NOT NULL,target TEXT NOT NULL,flow TEXT,schedule TEXT,child TEXT,step INTEGER NOT NULL DEFAULT 0,artifact TEXT,started TEXT NOT NULL,ended TEXT,note TEXT);
      CREATE INDEX IF NOT EXISTS auto_runs_started ON auto_runs(started DESC);
      CREATE TABLE IF NOT EXISTS auto_artifacts(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES auto_runs(id),child TEXT NOT NULL,media TEXT NOT NULL);
    `);
    if(!this.db.prepare('PRAGMA table_info(auto_grants)').all().some(x=>x.name==='scope'))
      this.db.exec("ALTER TABLE auto_grants ADD COLUMN scope TEXT NOT NULL DEFAULT 'grant' CHECK(scope IN ('grant','local-direct'))");
    if(!this.db.prepare('PRAGMA table_info(auto_command_schedules)').all().some(x=>x.name==='manual_only'))
      this.db.exec('ALTER TABLE auto_command_schedules ADD COLUMN manual_only INTEGER NOT NULL DEFAULT 0');
    if(!this.db.prepare('PRAGMA table_info(auto_command_schedules)').all().some(x=>x.name==='calendar'))
      this.db.exec('ALTER TABLE auto_command_schedules ADD COLUMN calendar TEXT');
    if(!this.db.prepare('PRAGMA table_info(auto_command_schedules)').all().some(x=>x.name==='origin_conversation_id'))
      this.db.exec('ALTER TABLE auto_command_schedules ADD COLUMN origin_conversation_id TEXT');
    if(!this.db.prepare('PRAGMA table_info(auto_command_schedules)').all().some(x=>x.name==='origin_message_id'))
      this.db.exec('ALTER TABLE auto_command_schedules ADD COLUMN origin_message_id TEXT');
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS auto_command_origin_reply ON auto_command_schedules(origin_conversation_id,origin_message_id) WHERE origin_message_id IS NOT NULL');
    if(!this.db.prepare('PRAGMA table_info(auto_runs)').all().some(x=>x.name==='failure_code'))
      this.db.exec('ALTER TABLE auto_runs ADD COLUMN failure_code TEXT');
    const runColumns=this.db.prepare('PRAGMA table_info(auto_runs)').all().map(x=>x.name);
    if(!runColumns.includes('scheduled_for'))this.db.exec('ALTER TABLE auto_runs ADD COLUMN scheduled_for TEXT');
    if(!runColumns.includes('schedule_reason'))this.db.exec('ALTER TABLE auto_runs ADD COLUMN schedule_reason TEXT');
    if(!this.db.prepare('PRAGMA table_info(auto_runs)').all().some(x=>x.name==='input_digest'))
      this.db.exec('ALTER TABLE auto_runs ADD COLUMN input_digest TEXT');
    if(!this.db.prepare('PRAGMA table_info(auto_runs)').all().some(x=>x.name==='cli_fingerprint'))
      this.db.exec('ALTER TABLE auto_runs ADD COLUMN cli_fingerprint TEXT');
    if(!this.db.prepare('PRAGMA table_info(auto_runs)').all().some(x=>x.name==='pinned_steps'))
      this.db.exec('ALTER TABLE auto_runs ADD COLUMN pinned_steps TEXT');
    if(!this.db.prepare('PRAGMA table_info(auto_schedules)').all().some(x=>x.name==='source_rejected')){
      this.db.exec(`ALTER TABLE auto_schedules ADD COLUMN source_rejected INTEGER NOT NULL DEFAULT 0;
        UPDATE auto_schedules SET source_rejected=1, enabled=0
          WHERE flow IN (SELECT flow FROM auto_flow_live_csv)
            AND note LIKE '%；计划已暂停' AND id IN (
              SELECT schedule FROM auto_runs WHERE status='failed' AND failure_code='preflight'
            );`);
    }
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare(`UPDATE auto_command_schedules SET enabled=0,next=NULL,note='上次运行中断，核对设备及业务结果后才能试跑', last_success=NULL
        WHERE id IN (SELECT schedule FROM auto_runs WHERE status IN ('queued','running','stopping'))`).run();
      this.db.prepare(`UPDATE auto_schedules SET enabled=0,note='上次运行中断，请核对数据和已产出的结果后再启用'
        WHERE flow IN (SELECT flow FROM auto_flow_live_csv)
        AND id IN (SELECT schedule FROM auto_runs WHERE status IN ('queued','running','stopping'))`).run();
      this.db.prepare("UPDATE auto_runs SET status='interrupted',ended=?,failure_code='previous-session-interrupted',note='应用退出，未确认结果；不会自动补跑' WHERE status IN ('queued','running','stopping')").run(date(clock()));
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
    this.#rebaseCommandCalendars(clock());
    for(const row of this.db.prepare('SELECT * FROM auto_command_schedules WHERE enabled=1 AND manual_only=0 AND next<=?').all(clock())){
      if(!this.#commandAvailable(row))this.#pauseCommand(row,'插件指令或授权已变化，已暂停');
      else this.#skipCommand(row,clock(),missed,'offline-window');
    }
    const due=this.db.prepare('SELECT * FROM auto_schedules WHERE enabled=1 AND next<=?').all(clock());
    for(const s of due){
      const f=this.flow(s.flow);if(!this.#available(f)){this.#pauseUnavailable(s,clock());continue;}
      this.skip(s,clock(),'应用关闭期间错过的触发已跳过','offline-window');
    }
  }
  get size(){return this.#pending.size;}
  startTimer(){
    if(this.#scheduling)return;
    this.#scheduling=true;this.#arm();
  }
  stopTimer(){
    this.#scheduling=false;
    if(this.#timer!=null)this.clearTimer(this.#timer);
    this.#timer=null;
  }
  #arm(){
    if(!this.#scheduling)return;
    if(this.#timer!=null)this.clearTimer(this.#timer);
    this.#timer=null;
    let delay;
    try{
      const next=this.db.prepare(`SELECT MIN(next) AS deadline FROM (
        SELECT next FROM auto_schedules WHERE enabled=1 UNION ALL SELECT next FROM auto_command_schedules WHERE enabled=1 AND manual_only=0)`).get().deadline;
      if(next===null)return;
      // Recheck long waits periodically in case the system clock changes.
      delay=Math.max(1,Math.min(60_000,next-this.clock()));
    }catch(e){console.error('Cap Tools 读取下一次调度失败',e.message);delay=5000;}
    this.#timer=this.setTimer(()=>{
      this.#timer=null;
      try{this.tick();}
      catch(e){
        console.error('Cap Tools 调度检查失败',e.message);
        if(this.#scheduling)this.#timer=this.setTimer(()=>this.#arm(),5000);
        return;
      }
      this.#arm();
    },delay);
  }
  #queryGrant(p,c){return this.db.prepare('SELECT * FROM auto_grants WHERE plugin=? AND command=?').get(p,c);}
  #current(plugin,command){
    const p=this.catalog.get(plugin),c=p?.manifest.commands.find(x=>x.id===command);
    if(!p?.enabled||!c)return null;
    const definition=commandCapability(p,c);
    if(!definition.io)return null;
    return {plugin,command,version:p.active,digest:this.catalog.digest(plugin,p.active),name:p.manifest.name,
      title:c.title,runtime:definition.runtime,io:definition.io,schema:definition.schema,requirements:definition.requirements,
      ...definition.access};
  }
  cliEnabledFor(plugin){
    return !this.db.prepare('SELECT 1 FROM auto_cli_disabled_plugins WHERE plugin=?').get(plugin);
  }
  setPluginCliEnabled(plugin,enabled){
    if(typeof plugin!=='string'||typeof enabled!=='boolean'||!this.catalog.get(plugin))
      throw Error('未找到插件或 CLI 设置无效');
    if(enabled)this.db.prepare('DELETE FROM auto_cli_disabled_plugins WHERE plugin=?').run(plugin);
    else this.db.prepare('INSERT OR IGNORE INTO auto_cli_disabled_plugins(plugin) VALUES(?)').run(plugin);
    return enabled;
  }
  #requirePluginCli(plugin){
    if(!this.cliEnabledFor(plugin))throw fail('此插件的本机 CLI 调用已关闭');
  }
  #cliDenied(plugin,command){
    return Boolean(this.db.prepare('SELECT 1 FROM auto_cli_denied_commands WHERE plugin=? AND command=?').get(plugin,command));
  }
  #isCurrent(x,local=false){
    if(local){
      this.#requirePluginCli(x.plugin);
      if(this.#cliDenied(x.plugin,x.command))throw fail('此指令的本机 CLI 调用已关闭');
    }
    if(this.queue.isBlocked?.(x.plugin))throw fail('此前任务关联进程未确认停止；请在工作台核对进程及业务结果后解除隔离','interrupted','blocked-by-interruption');
    const n=this.#current(x.plugin,x.command),g=this.#queryGrant(x.plugin,x.command);
    if(local&&x.lease===defaultLocalLease&&defaultLocal(n)&&n.version===x.version&&n.digest===x.digest)return n;
    if(!n||!g||(g.scope==='local-direct'&&!supportsLocalDirect(n))||n.version!==x.version||n.digest!==x.digest||g.lease!==x.lease||g.version!==x.version||g.digest!==x.digest)
      throw fail('指令未授权、已撤回或版本已变化');
    return n;
  }
  #granted(p,c,local=false,allowDirect=local){
    const row=this.#queryGrant(p,c);
    if(local&&!row){
      const pin=this.#current(p,c);
      if(defaultLocal(pin)){
        const lease=defaultLocalLease;
        return {...this.#isCurrent({...pin,lease},true),lease};
      }
    }
    if(!row||(!allowDirect&&row.scope==='local-direct'))throw fail('指令未授权');
    return {...this.#isCurrent(row,local),lease:row.lease};
  }
  cliSupport(plugin,{connected=false,globalEnabled=connected}={}){
    const digest=this.catalog.digest(plugin.id,plugin.active);
    const cliEnabled=this.cliEnabledFor(plugin.id);
    const commands=plugin.manifest.commands.map(c=>{
      const {access,...base}=commandCapability(plugin,c),{io}=base;
      if(!io)return {...base,authorization:'not-applicable'};
      const directEligible=supportsLocalDirect({plugin:plugin.id,command:c.id,version:plugin.active,digest,runtime:plugin.manifest.runtime.type,io});
      const grant=this.#queryGrant(plugin.id,c.id);
      const current=!!grant&&grant.version===plugin.active&&grant.digest===digest&&(grant.scope!=='local-direct'||directEligible);
      const denied=this.#cliDenied(plugin.id,c.id);
      const authorization=denied?'cli-denied':current?(grant.scope==='local-direct'?'local-direct':'authorized'):
        !grant&&defaultLocal({io})?'local-default':'not-authorized';
      const availability=!plugin.enabled?'disabled':!cliEnabled?'plugin-cli-off':this.queue.isBlocked?.(plugin.id)?'protected':
        denied?'cli-denied':authorization==='not-authorized'?'not-authorized':
        authorization==='local-direct'&&!connected?'local-direct-off':connected?authorization:'bridge-off';
      return {...base,...access,authorization,availability,...(directEligible?{directEligible}:{})};
    });
    const adapted=commands.filter(c=>c.mode!=='desktop-only');
    return {version:plugin.active,cliEnabled,bridgeEnabled:connected,globalEnabled,pluginEnabled:plugin.enabled,
      level:!adapted.length?'none':adapted.length<commands.length?'partial':adapted.some(c=>c.mode==='standalone')?'supported':
        adapted.some(c=>c.mode==='csv-file')?'csv-required':'workflow-only',
      commands};
  }
  commands(onlyGranted=false,local=false){
    const result=[];
    for(const p of this.catalog.list()){
      for(const c of p.manifest.commands){
        const x=this.#current(p.id,c.id);if(!x)continue;
        let allowed=false;
        const canDirect=supportsLocalDirect(x);
        let direct=false,defaulted=false;
        try{
          defaulted=this.#granted(p.id,c.id,local,local||!onlyGranted).lease===defaultLocalLease;allowed=true;
          direct=this.#queryGrant(p.id,c.id)?.scope==='local-direct';
        }catch{}
        if(allowed||!onlyGranted)result.push({...x,allowed,
          ...(canDirect&&!onlyGranted?{canDirect}:{}),...(defaulted?{authorization:'local-default',schedulable:false}:direct?{localDirect:true,schedulable:false}:{})});
      }
    }
    return result;
  }
  async describe(plugin,command,local=false){
    if(typeof plugin!=='string'||typeof command!=='string')throw Error('未指定插件命令');
    const pin=this.#granted(plugin,command,local), bundle=await inspect(this.catalog.entry(pin.plugin,pin.version));
    const item=this.#isCurrent(pin,local), c=bundle.commands.get(command);
    if(bundle.digest!==item.digest||!c)throw Error('插件包校验失败');
    return {plugin,command,version:pin.version,runtime:pin.runtime,io:pin.io,schema:pin.schema,requirements:pin.requirements,
      cliMode:pin.cliMode,cliRunnable:pin.cliRunnable,workflowRole:pin.workflowRole,schedulable:pin.schedulable,desktopCsvSource:pin.desktopCsvSource,cliCsvSource:pin.cliCsvSource,...(pin.lease===defaultLocalLease?{authorization:'local-default',schedulable:false}:this.#queryGrant(plugin,command)?.scope==='local-direct'?{localDirect:true,schedulable:false}:{}),input:c.inputDefinition,output:c.outputDefinition};
  }
  async pluginDoc(plugin,command,local=false){
    if(typeof plugin!=='string'||typeof command!=='string'||plugin.length>63||command.length>63)throw Error('未指定插件命令');
    const pin=this.#granted(plugin,command,local);
    const doc=await readPluginDocs(this.catalog,pin.plugin,pin.version,pin.digest);
    this.#isCurrent(pin,local);
    return doc;
  }
  grant(plugin,command,version,digest,allow,scope='grant'){
    if(typeof allow!=='boolean'||!['grant','local-direct'].includes(scope))throw Error('授权状态无效');
    if(!allow){
      const current=this.#queryGrant(plugin,command)??this.#current(plugin,command);
      if(!current||current.version!==version||current.digest!==digest)throw Error('插件状态已变化，请刷新');
      this.db.prepare('INSERT OR IGNORE INTO auto_cli_denied_commands(plugin,command) VALUES(?,?)').run(plugin,command);
      this.db.prepare('DELETE FROM auto_grants WHERE plugin=? AND command=?').run(plugin,command);
      this.#invalidateCommandPlans(plugin,command);
      return false;
    }
    const x=this.#current(plugin,command);
    if(!x||x.version!==version||x.digest!==digest)throw Error('插件状态已变化，请刷新');
    if(scope==='local-direct'&&!supportsLocalDirect(x))throw Error('该插件版本未经本机直调审核，请使用普通授权');
    this.db.prepare(`INSERT INTO auto_grants(plugin,command,version,digest,lease,scope) VALUES(?,?,?,?,?,?) ON CONFLICT(plugin,command)
      DO UPDATE SET version=excluded.version,digest=excluded.digest,lease=excluded.lease,scope=excluded.scope`).run(plugin,command,version,digest,randomUUID(),scope);
    this.db.prepare('DELETE FROM auto_cli_denied_commands WHERE plugin=? AND command=?').run(plugin,command);
    this.#invalidateCommandPlans(plugin,command);
    return true;
  }
  revokePlugin(plugin){this.db.prepare('DELETE FROM auto_grants WHERE plugin=?').run(plugin);this.#invalidateCommandPlans(plugin);}
  #invalidateCommandPlans(plugin,command=null){
    for(const row of this.db.prepare('SELECT * FROM auto_command_schedules WHERE plugin=? AND (? IS NULL OR command=?)').all(plugin,command,command))
      if(!this.#commandAvailable(row))this.#pauseCommand(row,'插件指令或授权已变化，请重新创建计划');
    this.#arm();this.onChange();
  }
  flow(id){
    const x=this.db.prepare('SELECT * FROM auto_flows WHERE id=?').get(id);
    if(!x)throw Error('未找到流程');
    return {...x,first:JSON.parse(x.first),second:JSON.parse(x.second)};
  }
  flows(local=false){
    return this.db.prepare('SELECT f.id,f.name,f.first,f.second,s.digest AS sourceDigest,l.digest AS liveDigest FROM auto_flows f LEFT JOIN auto_flow_csv_sources s ON s.flow=f.id LEFT JOIN auto_flow_live_csv l ON l.flow=f.id ORDER BY f.rowid DESC').all().map(f=>{
      const first=JSON.parse(f.first),second=JSON.parse(f.second);
      let available=false;
      try{this.#isCurrent(first,local);this.#isCurrent(second,local);available=true;}catch{}
      return {id:f.id,name:f.name,first:key(first.plugin,first.command),second:key(second.plugin,second.command),available,...(f.liveDigest?{source:{type:'tabular.csv',mode:'live',digest:f.liveDigest}}:f.sourceDigest?{source:{type:'tabular.csv',digest:f.sourceDigest}}:{})};
    });
  }
  impactFor(plugin,version){
    const rows=this.db.prepare('SELECT id,name,first,second FROM auto_flows').all();
    const flows=rows.filter(f=>[f.first,f.second].some(v=>{const p=JSON.parse(v);return p.plugin===plugin&&p.version===version;}))
      .map(({id,name})=>({id,name}));
    const ids=new Set(flows.map(f=>f.id));
    return {flows,schedules:this.schedules().filter(s=>ids.has(s.flow)).map(({name,minutes,enabled})=>({name,minutes,enabled:!!enabled})),
      grants:this.db.prepare('SELECT COUNT(*) AS count FROM auto_grants WHERE plugin=? AND version=?').get(plugin,version).count};
  }
  #pinFlow(name,a,b,hostCsv=false,local=false){
    const [ap,ac,ax]=typeof a==='string'?a.split('/'):[];
    const [bp,bc,bx]=typeof b==='string'?b.split('/'):[];
    if(typeof name!=='string'||!name.trim()||name.length>70||!ap||!ac||!bp||!bc||ax||bx||ap===bp)throw Error('需要名称和两个不同插件的指令');
    if(local){this.#requirePluginCli(ap);this.#requirePluginCli(bp);}
    const first=this.#granted(ap,ac),second=this.#granted(bp,bc);
    matchHandoff(first.io,second.io,{hostCsv});
    const project=({plugin,command,version,digest,lease})=>({plugin,command,version,digest,lease});
    return {name:name.trim(),first:project(first),second:project(second)};
  }
  #insertFlow({name,first,second}){
    if(this.db.prepare('SELECT COUNT(*) AS count FROM auto_flows').get().count>=30)throw Error('流程已达上限');
    this.#isCurrent(first);this.#isCurrent(second);
    const id=randomUUID();
    this.db.prepare('INSERT INTO auto_flows VALUES(?,?,?,?)').run(id,name,JSON.stringify(first),JSON.stringify(second));
    return id;
  }
  createFlow(name,a,b){return this.#insertFlow(this.#pinFlow(name,a,b));}

  async #inspectLink(first,second,hostCsv=false){
    const [a,b]=await Promise.all([this.describe(first.plugin,first.command),this.describe(second.plugin,second.command)]);
    this.#isCurrent(first);this.#isCurrent(second);
    const link=matchHandoff(a.io,b.io,{hostCsv});
    verifyPortShape(link,a.output,b.input);
    return link;
  }
  async createVerifiedFlow(name,from,to){
    const draft=this.#pinFlow(name,from,to);
    await this.#inspectLink(draft.first,draft.second);
    return this.#insertFlow(draft);
  }
  // This operation is called only after the desktop file picker and confirmation.
  // Store a reviewed copy, not a standing permission to read from the filesystem.
  async createCsvFlow(name,from,to,bytes){
    const digest=csvDigest(bytes),snapshot=Buffer.from(bytes);
    const draft=this.#pinFlow(name,from,to,true);
    await this.#inspectLink(draft.first,draft.second,true);
    this.db.exec('SAVEPOINT cap_csv_flow');
    try{
      const id=this.#insertFlow(draft);
      this.db.prepare('INSERT INTO auto_flow_csv_sources VALUES(?,?,?)').run(id,digest,snapshot);
      this.db.exec('RELEASE cap_csv_flow');return {id,digest};
    }catch(e){this.db.exec('ROLLBACK TO cap_csv_flow; RELEASE cap_csv_flow');throw e;}
  }
  async createLiveCsvFlow(name,from,to,approved){
    const draft=this.#pinFlow(name,from,to,true);
    await this.#inspectLink(draft.first,draft.second,true);
    const {digest}=await readLiveCsv(approved);
    if(digest!==approved.digest)throw Error('确认期间 CSV 内容已变化，请重新选择文件');
    this.db.exec('SAVEPOINT cap_live_csv_flow');
    try{
      const id=this.#insertFlow(draft);
      this.db.prepare('INSERT INTO auto_flow_live_csv(flow,path,identity,digest) VALUES(?,?,?,?)').run(id,approved.path,approved.identity,digest);
      this.db.exec('RELEASE cap_live_csv_flow');return {id,digest};
    }catch(e){this.db.exec('ROLLBACK TO cap_live_csv_flow; RELEASE cap_live_csv_flow');throw e;}
  }
  #flowParams(flow,params,source='desktop'){
    const data=compact(params), live=this.db.prepare('SELECT path,identity FROM auto_flow_live_csv WHERE flow=?').get(flow.id);
    if(live&&!['desktop','schedule'].includes(source))throw Error('实时 CSV 只允许工作台手动运行或定时运行');
    const rec=live?null:this.db.prepare('SELECT digest,bytes FROM auto_flow_csv_sources WHERE flow=?').get(flow.id);
    const io=this.#isCurrent(flow.first).io,port=io.inputContract;
    if(!rec&&!live){
      if(io.input)throw fail('已保存的 CSV 不存在，请重新选择文件','failed','preflight');
      return {data,managed:null};
    }
    if(!acceptsHostCsv(io)||Object.hasOwn(data,port.field))throw Error('文件输入只能由桌面已保存的 CSV 提供');
    const input={...data,[port.field]:fixedCsvName};
    if(live)return {data:input,live};
    const bytes=Buffer.from(rec.bytes);
    let digest;
    try{digest=csvDigest(bytes);}catch{}
    if(digest!==rec.digest)throw fail('已保存的 CSV 摘要不符，请重新选择文件','failed','preflight');
    return {data:input,managed:{name:fixedCsvName,bytes},digest};
  }
  async checkLink(from,to){
    const {first,second}=this.#pinFlow('检查协议',from,to,false,true);
    const {tag,...link}=await this.#inspectLink(first,second);
    this.#isCurrent(first,true);this.#isCurrent(second,true);
    return {compatible:true,...link};
  }

  async proposeTask(input){
    const {name,first,second,schedule}=normalizeTask(input);
    const draft=this.#pinFlow(name,first,second,false,true);
    if(this.#isCurrent(draft.first).io.outputContract)await this.#inspectLink(draft.first,draft.second);
    if(schedule)await this.#validatedStep(draft.first,schedule.input);
    this.#isCurrent(draft.first,true);this.#isCurrent(draft.second,true);
    return this.#reviews.add({...draft,schedule});
  }
  pendingTasks(){
    const redacted=({plugin,command,version,digest})=>({plugin,command,version,digest});
    return this.#reviews.pending().map(x=>({...x,first:redacted(x.first),second:redacted(x.second)}));
  }
  pendingTaskIds(){return this.#reviews.pendingIds();}
  clearTaskRequests(){this.#reviews.clear();}
  reviewTask(id,action){
    return this.#reviews.review(id,action,async(candidate,current)=>{
      if(candidate.schedule)await this.#validatedStep(candidate.first,candidate.schedule.input);
      current();
      this.#isCurrent(candidate.first,true);this.#isCurrent(candidate.second,true);
      this.db.exec('SAVEPOINT agent_task_approval');
      try{
        const flow=this.#insertFlow(candidate);
        let scheduleId;
        if(candidate.schedule){
          const {minutes,input}=candidate.schedule;
          if(this.db.prepare('SELECT COUNT(*) AS count FROM auto_schedules').get().count>=30)throw Error('计划已达上限');
          scheduleId=randomUUID();
          this.db.prepare('INSERT INTO auto_schedules(id,flow,minutes,params,enabled,next,note) VALUES(?,?,?,?,0,?,?)')
            .run(scheduleId,flow,minutes,JSON.stringify(input),this.clock()+minutes*MIN,'Agent 提议 · 待试跑和启用');
        }
        this.db.exec('RELEASE agent_task_approval');
        return {flow,scheduleId};
      }catch(e){
        this.db.exec('ROLLBACK TO agent_task_approval; RELEASE agent_task_approval');
        throw e;
      }
    });
  }
  removeFlow(id){
    if(this.#flowBusy(id)||this.db.prepare('SELECT 1 FROM auto_schedules WHERE flow=?').get(id))throw Error('请先停止运行并移除相关计划');
    return this.db.prepare('DELETE FROM auto_flows WHERE id=?').run(id).changes===1;
  }
  async #validatedStep(pin,params,local=false){
    const d=this.#isCurrent(pin,local), root=this.catalog.entry(d.plugin,d.version);
    const bundle=await inspect(root);
    const a=this.#isCurrent(pin,local);
    if(bundle.digest!==a.digest)throw fail(failureSummary('plugin-integrity'),'failed','plugin-integrity');
    const command=bundle.commands.get(pin.command),input=compact(params,MAX_ARTIFACT);
    if(!command?.inputValidator(input)){
      const issue=command?.inputValidator?.errors?.[0];
      const missing=issue?.keyword==='required'?issue.params.missingProperty:null;
      const field=missing?issue.instancePath+'/'+missing.replaceAll('~','~0').replaceAll('/','~1'):issue?.instancePath;
      const hint=typeof field==='string'&&field&&!/[\p{Cc}\p{Cf}]/u.test(field)?'：'+field.slice(0,120):'';
      throw fail('参数不符合插件输入约定'+hint,'failed','preflight');
    }
    const check=()=>{
      const verified=this.#isCurrent(pin,local);
      if(verified.digest!==bundle.digest)throw fail(failureSummary('plugin-integrity'),'failed','plugin-integrity');
    };
    return {p:{id:d.plugin,version:d.version,root,bundle},command,input,check};
  }
  #recordStart(source,target,flow,schedule,{digest,steps,id=randomUUID(),cliFingerprint,scheduledFor}={}){
    if(this.size>=12)throw cliFail('QUEUE_FULL','自动化队列已满');
    this.db.prepare("INSERT INTO auto_runs(id,source,status,target,flow,schedule,started,input_digest,pinned_steps,cli_fingerprint,scheduled_for) VALUES(?,?,'queued',?,?,?,?,?,?,?,?)")
      .run(id,source,target,flow,schedule,date(this.clock()),digest??null,steps?JSON.stringify(steps):null,cliFingerprint??null,scheduledFor==null?null:date(scheduledFor));
    const state={id,cancelled:false,child:null,schedule,source};this.#pending.set(id,state);return state;
  }
  #launch(state,first,second,params,initial=null,live=null){
    void this.#perform(state,first,second,params,initial,live).catch(e=>{
      console.error('Cap Tools 无法完成自动化记录：',String(e.message).slice(0,200));
    }).finally(()=>this.#pending.delete(state.id));
    return state.id;
  }
  startCommand(plugin,command,params,source='desktop'){
    if(typeof plugin!=='string'||typeof command!=='string')throw Error('未指定插件命令');
    const first=this.#granted(plugin,command,source==='local-cli');
    if(first.io.input)throw Error('此指令只接受流程内受控产物');
    const input=compact(params);
    return this.#launch(this.#recordStart(source,key(plugin,command),null,null),first,null,input);
  }
  #startCliCommand(plugin,command,params,id,csv,expectedVersion){
    if(expectedVersion!==undefined&&(typeof expectedVersion!=='string'||!/^(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})$/.test(expectedVersion)))
      throw cliFail('INVALID_REQUEST','预期插件版本必须是三段数字版本号');
    if(id===undefined&&expectedVersion!==undefined)throw cliFail('INVALID_REQUEST','绑定版本时需要运行 ID');
    if(id===undefined)return {id:this.startCommand(plugin,command,params,'local-cli')};
    if(typeof id!=='string'||!commandId.test(id)||typeof plugin!=='string'||typeof command!=='string')
      throw cliFail('INVALID_REQUEST','无效的运行 ID 或插件命令');
    let input, fingerprint;
    const target=key(plugin,command);
    try{input=compact(params);fingerprint=commandFingerprint(expectedVersion===undefined?[plugin,command]:[plugin,command,expectedVersion],csv===undefined?input:{input,csvDigest:createHash('sha256').update(String(csv)).digest('hex')});}
    catch{throw cliFail('INVALID_INPUT','参数必须是大小及深度受限的 JSON 对象');}
    const previous=this.db.prepare('SELECT source,cli_fingerprint FROM auto_runs WHERE id=?').get(id);
    if(previous){
      if(previous.source!=='local-cli'||previous.cli_fingerprint!==fingerprint)
        throw cliFail('RUN_ID_CONFLICT','运行 ID 已被使用；不能用于不同命令或参数');
      return {id,status:this.status(id,'local-cli').status,replayed:true};
    }
    let first;
    try{first=this.#granted(plugin,command,true);}
    catch(e){throw cliFail('COMMAND_UNAVAILABLE',e.message);}
    if(expectedVersion!==undefined&&first.version!==expectedVersion)throw cliFail('VERSION_MISMATCH','插件版本已变化：预期 '+expectedVersion+'，当前 '+first.version+'；未执行');
    let managed=null,digest;
    if(csv!==undefined){const prepared=cliCsv(first,input,csv);({input,managed,digest}=prepared);}
    else if(first.io.input)throw cliFail('MANAGED_INPUT_REQUIRED',acceptsHostCsv(first.io)?'此指令需要托管 CSV；请使用 --csv-file 或桌面流程':'此指令只接受流程内受控产物');
    this.#launch(this.#recordStart('local-cli',target,null,null,{id,cliFingerprint:fingerprint,steps:sourceSteps(first),digest}),first,null,input,managed);
    return {id,status:this.status(id,'local-cli').status,replayed:false};
  }
  startFlow(id,params,source='desktop',schedule=null,scheduledFor=null){
    const f=this.flow(id), local=source==='local-cli';
    this.#isCurrent(f.first,local);this.#isCurrent(f.second,local);
    const {data,managed,digest,live}=this.#flowParams(f,params,source);
    const provenance={scheduledFor,...(digest?{digest,steps:sourceSteps(f.first,f.second)}:{})};
    const state=this.#recordStart(source,f.name,id,schedule,provenance);
    return this.#launch(state,f.first,f.second,data,managed,live);
  }
  async #submit(state,pin,params,step,managed=null){
    if(state.cancelled)throw fail('已取消','cancelled');
    const {p,command,input,check}=await this.#validatedStep(pin,params,state.source==='local-cli');
    if(state.cancelled)throw fail('已取消','cancelled');
    check();
    const eligible=this.catalog.get(p.id);
    const child=this.queue.enqueue(eligible,command.id,{p,command,data:input,grants:new Map(),automation:true,check,managed});
    state.child=child;
    this.db.prepare('UPDATE auto_runs SET child=?,step=? WHERE id=?').run(child,step,state.id);
    for(;;){
      await this.wait(90);
      const row=this.catalog.record(child);
      if(row&&!running.has(row.status)){
        const code=knownFailureCode(row.failure_code)??(row.status==='timed_out'?'execution-timed-out':null);
        const message=failureSummary(code);
        if(row.status==='interrupted')throw fail((message??'运行结果未确认，请核对进程和业务结果')+'；未执行后续步骤','interrupted',code);
        if(state.cancelled||row.status==='cancelled')throw fail('已停止；已发生的业务操作不会自动撤销','cancelled');
        if(row.status!=='succeeded')throw fail(message??'执行未成功；未自动重试',row.status,code);
        return row;
      }
      if(!this.queue.has(child))throw fail('无法确认该步骤已完成；未执行后续步骤','interrupted');
    }
  }
  async #perform(state,first,second,params,initial,live){
    let status='succeeded',note=null,code=null,liveRejected=false;
    try{
      this.db.prepare("UPDATE auto_runs SET status='running' WHERE id=? AND status='queued'").run(state.id);
      const local=state.source==='local-cli';
      if(second&&this.#isCurrent(first,local).io.outputContract){
        try{await this.#inspectLink(first,second,!!(initial||live));}
        catch(e){throw fail(e.message,'failed','preflight');}
      }
      if(live){
        if(state.cancelled)throw fail('已取消','cancelled');
        this.#isCurrent(first);this.#isCurrent(second);
        let read;
        try{read=await readLiveCsv(live);}
        catch(e){
          if(state.cancelled)throw fail('已取消','cancelled');
          liveRejected=true;
          throw fail(e.message,'failed','preflight');
        }
        if(state.cancelled)throw fail('已取消','cancelled');
        this.#isCurrent(first);this.#isCurrent(second);
        initial={name:fixedCsvName,bytes:read.bytes};
        this.db.prepare('UPDATE auto_runs SET input_digest=?,pinned_steps=? WHERE id=?')
          .run(read.digest,JSON.stringify(sourceSteps(first,second)),state.id);
      }
      if(local&&second)this.#isCurrent(second,true);
      const r=await this.#submit(state,first,params,1,initial);
      if(second){
        const producer=this.#isCurrent(first,local),consumer=this.#isCurrent(second,local);
        let link;
        try{link=matchHandoff(producer.io,consumer.io,{hostCsv:!!initial});}catch(e){throw fail(e.message);}
        const payload=r.result?.[link.from];
        const size=typeof payload==='string'&&link.kind==='text'?Buffer.byteLength(payload):
          link.kind==='json'&&payload&&typeof payload==='object'?Buffer.byteLength(JSON.stringify(payload)):Infinity;
        if(link.kind!=='file'&&size>MAX_ARTIFACT)throw fail('第一步没有提供合法的受控产物：'+link.from);
        let managed=null;
        if(link.kind==='file'){
          try{
            const {name,bytes}=await readManagedFile(await managedRunDir(this.catalog.root,r.id),payload);
            if(r.artifact_digest&&managedDigest(bytes)!==r.artifact_digest)throw Error('产物内容已变化');
            managed={name,bytes};
          }catch{throw fail('第一步的文件产物不合法、缺失或过大：'+link.from,'failed','preflight');}
        }
        const artifact=randomUUID();
        this.db.prepare('INSERT INTO auto_artifacts VALUES(?,?,?,?)').run(artifact,state.id,r.id,link.tag);
        this.db.prepare('UPDATE auto_runs SET artifact=? WHERE id=?').run(artifact,state.id);
        const a=this.db.prepare('SELECT * FROM auto_artifacts WHERE id=? AND owner=?').get(artifact,state.id);
        const owned=a&&a.child===r.id&&a.media===link.tag?this.catalog.record(a.child):null;
        if(owned?.status!=='succeeded'||owned.id!==r.id)throw fail('找不到该流程的有效产物');
        if(link.kind!=='text')this.db.prepare('UPDATE auto_runs SET step=2 WHERE id=?').run(state.id);
        await this.#submit(state,second,{[link.to]:owned.result[link.from]},2,managed);
      }
    }catch(e){status=e.status??'failed';note=e.status?e.message:'准备或执行失败；未自动重试';code=knownFailureCode(e.code);}
    const ended=date(this.clock()), commandPlan=state.schedule&&!second, pauseLive=liveRejected&&state.schedule;
    if(commandPlan||pauseLive)this.db.exec('SAVEPOINT finish_auto_schedule');
    try{
      this.db.prepare('UPDATE auto_runs SET status=?,note=?,failure_code=?,ended=? WHERE id=?').run(status,note,code,ended,state.id);
      if(commandPlan){
        const row=this.db.prepare('SELECT * FROM auto_command_schedules WHERE id=?').get(state.schedule);
        if(row&&status==='succeeded'&&this.#commandAvailable(row))
          this.db.prepare('UPDATE auto_command_schedules SET last_success=?,overlap_skips=0,note=NULL WHERE id=?').run(ended,row.id);
        if(row&&state.source==='desktop'&&status!=='succeeded')this.db.prepare('UPDATE auto_command_schedules SET last_success=NULL WHERE id=?').run(row.id);
        if(row&&status==='interrupted')this.#pauseCommand(row,'运行中断，请先核对设备及业务结果');
      }
      if(pauseLive)this.db.prepare('UPDATE auto_schedules SET enabled=0,note=?,source_rejected=1 WHERE id=?').run(note+'；计划已暂停',state.schedule);
      if(commandPlan||pauseLive)this.db.exec('RELEASE finish_auto_schedule');
    }catch(e){
      if(commandPlan||pauseLive)this.db.exec('ROLLBACK TO finish_auto_schedule; RELEASE finish_auto_schedule');
      throw e;
    }
    if(commandPlan||pauseLive){this.#arm();this.onChange();}
  }
  #managedArtifact(row,child){
    if(child?.status!=='succeeded'||row.status!=='succeeded'||!commandId.test(child.id))return null;
    const port=this.catalog.managedOutputPort(child);
    if(!port||!/^[a-f0-9]{64}$/.test(child.artifact_digest??''))return null;
    let name;
    try{name=managedFileName(child.result[port.field]);}catch{return null;}
    return {name,type:port.type,version:port.version,sha256:child.artifact_digest};
  }
  artifact(id){
    if(typeof id!=='string'||!commandId.test(id))throw cliFail('INVALID_REQUEST','无效的运行 ID');
    const row=this.db.prepare("SELECT * FROM auto_runs WHERE id=? AND source='local-cli'").get(id);
    const child=row?.child?this.catalog.record(row.child):null;
    const artifact=row?this.#managedArtifact(row,child):null;
    if(!artifact)throw cliFail('ARTIFACT_UNAVAILABLE','该运行没有可导出的已校验文件产物');
    this.#requirePluginCli(child.plugin_id);
    if(this.#cliDenied(child.plugin_id,child.command)||!this.catalog.get(child.plugin_id)?.enabled)
      throw cliFail('ARTIFACT_UNAVAILABLE','插件或命令已关闭，不能通过 CLI 导出');
    return {...artifact,runDirectory:child.id};
  }
  status(id,source,{result=false}={}){
    if(typeof id!=='string')throw cliFail('INVALID_REQUEST','无效的运行 ID');
    const row=this.db.prepare('SELECT * FROM auto_runs WHERE id=?').get(id);
    if(!row||(source&&row.source!==source))throw cliFail('RUN_NOT_FOUND','未找到该调用的运行');
    const withResult=result&&row.status==='succeeded'&&row.child;
    const child=withResult?this.catalog.record(row.child):null;
    const fileArtifact=child&&row.source==='local-cli'?this.#managedArtifact(row,child):null;
    return {...this.#publicRun(row),...(withResult?{result:child?.result??null}:{}),...(fileArtifact?{fileArtifact}:{})};
  }
  #publicRun({child,input_digest,pinned_steps,cli_fingerprint:_fingerprint,scheduled_for,schedule_reason,...row}){
    const progress=row.status==='running'&&child?this.queue.progress?.(child):null;
    return {...row,...(scheduled_for?{scheduledFor:scheduled_for}:{}),...(schedule_reason?{scheduleReason:schedule_reason}:{}),...(input_digest?{csv_digest:input_digest}:{}),...(pinned_steps?{plugin_versions:JSON.parse(pinned_steps)}:{}),failure_code:knownFailureCode(row.failure_code),
      progress:Number.isFinite(progress)&&progress>=0&&progress<=1?progress:null};
  }
  recent(){
    return this.db.prepare('SELECT * FROM auto_runs ORDER BY started DESC,rowid DESC LIMIT 24').all().map(row=>{
      const run=this.#publicRun(row);
      // Desktop-only receipt. Do not use this to authorize CLI reads or expose a managed file path.
      if(row.source!=='schedule'||!row.flow||row.status!=='succeeded'||row.step!==2||!row.child)return run;
      const child=this.catalog.record(row.child);
      if(child?.status!=='succeeded')return run;
      const fileArtifact=this.#managedArtifact(row,child);
      const {id,flow,schedule,status,scheduledFor,started,ended,csv_digest,plugin_versions}=run;
      return {...run,flowReceipt:{id,flow,schedule,status,scheduledFor,started,ended,csv_digest,plugin_versions,...(fileArtifact?{fileArtifact}:{})}};
    });
  }
  cancel(id,source){
    const row=this.status(id,source), state=this.#pending.get(id);
    if(!state||!running.has(row.status))return false;
    state.cancelled=true;
    this.db.prepare("UPDATE auto_runs SET status='stopping' WHERE id=?").run(id);
    if(state.child)this.queue.cancel(state.child);
    return true;
  }
  schedules(){return this.db.prepare('SELECT s.id,s.flow,s.minutes,s.enabled,s.next,s.note,s.source_rejected AS sourceRejected,f.name FROM auto_schedules s JOIN auto_flows f ON f.id=s.flow ORDER BY s.next').all();}
  async createSchedule(flow,minutes,params,{enabled=true,note=null}={}){
    if(!positive(minutes,1,10080))throw Error('间隔必须在 1 至 10080 分钟之间');
    const f=this.flow(flow);this.#isCurrent(f.first);this.#isCurrent(f.second);
    const original=compact(params);await this.#validatedStep(f.first,this.#flowParams(f,original).data);
    this.flow(flow);this.#isCurrent(f.first);this.#isCurrent(f.second);
    if(this.db.prepare('SELECT COUNT(*) AS count FROM auto_schedules').get().count>=30)throw Error('计划已达上限');
    const input=JSON.stringify(original), id=randomUUID();
    this.db.prepare('INSERT INTO auto_schedules(id,flow,minutes,params,enabled,next,note) VALUES(?,?,?,?,?,?,?)').run(id,flow,minutes,input,Number(enabled),this.clock()+minutes*MIN,note);
    if(enabled)this.#arm();
    return id;
  }
  async copySchedule(id,flow){
    const old=this.db.prepare('SELECT * FROM auto_schedules WHERE id=?').get(id);
    if(!old||old.enabled)throw Error('请先选择已暂停的旧计划');
    const before=this.flow(old.flow),next=this.flow(flow);
    if(before.id===next.id||!['first','second'].every(k=>before[k].plugin===next[k].plugin&&before[k].command===next[k].command))
      throw Error('请选择用同一组指令新建的流程');
    return this.createSchedule(flow,old.minutes,JSON.parse(old.params),{enabled:false,note:'已复制参数，建议先试跑新流程再启用'});
  }
  setSchedule(id,enable){
    if(typeof enable!=='boolean')throw Error('计划状态无效');
    const s=this.db.prepare('SELECT * FROM auto_schedules WHERE id=?').get(id);
    if(!s)throw Error('未找到计划');
    if(enable){
      if(s.source_rejected)throw Error('原 CSV 已不再适用。请重新绑定，并复制为暂停计划。');
      const f=this.flow(s.flow);this.#isCurrent(f.first);this.#isCurrent(f.second);
    }
    if(s.source_rejected)return;
    this.db.prepare('UPDATE auto_schedules SET enabled=?,next=?,note=NULL WHERE id=?').run(Number(enable),this.clock()+s.minutes*MIN,id);
    this.#arm();
  }
  removeSchedule(id){
    const removed=this.db.prepare('DELETE FROM auto_schedules WHERE id=?').run(id).changes===1;
    if(removed)this.#arm();
    return removed;
  }
  #flowBusy(flow){return !!this.db.prepare("SELECT 1 FROM auto_runs WHERE flow=? AND status IN ('queued','running','stopping') LIMIT 1").get(flow);}
  advance(s,now,note){this.db.prepare('UPDATE auto_schedules SET next=?,note=? WHERE id=?').run(nextTime(s.next,s.minutes*MIN,now),note,s.id);}
  skip(s,now,note,reason){
    this.advance(s,now,note);
    const stamp=date(now),f=this.flow(s.flow);
    this.db.prepare("INSERT INTO auto_runs(id,source,status,target,flow,schedule,started,ended,note,scheduled_for,schedule_reason) VALUES(?,'schedule','skipped',?,?,?,?,?,?,?,?)")
      .run(randomUUID(),f.name,s.flow,s.id,stamp,stamp,note,date(s.next),reason);
  }
  #available(f){try{this.#isCurrent(f.first);this.#isCurrent(f.second);return true;}catch{return false;}}
  #pauseUnavailable(s,now){
    const note='流程或命令授权已失效，计划已暂停';
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.skip(s,now,note,'flow-unavailable');
      this.db.prepare('UPDATE auto_schedules SET enabled=0 WHERE id=?').run(s.id);
      this.db.exec('COMMIT');
    }catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}
  }
  #commandRow(id){
    const row=this.db.prepare('SELECT * FROM auto_command_schedules WHERE id=?').get(id);
    if(!row)throw Error('未找到插件计划');
    return row;
  }
  #commandAvailable(row){
    try{this.#isCurrent(JSON.parse(row.pin));return true;}catch{return false;}
  }
  #pauseCommand(row,note){
    this.db.prepare('UPDATE auto_command_schedules SET enabled=0,next=NULL,note=?,last_success=NULL WHERE id=?').run(note,row.id);
  }
  #commandCalendarData(calendar){return calendar?JSON.stringify({...calendar,zone:calendarTimeZone()}):null;}
  #nextCommandTime(row,now){
    return advanceScheduleTime(row.minutes,row.calendar?JSON.parse(row.calendar):null,row.next,now);
  }
  #rebaseCommandCalendars(now){
    const rows=this.db.prepare('SELECT id,minutes,next,calendar FROM auto_command_schedules WHERE enabled=1 AND manual_only=0 AND calendar IS NOT NULL').all();
    if(!rows.length)return false;
    const deviceZone=calendarTimeZone();
    let changed=false;
    for(const row of rows){
      const calendar=JSON.parse(row.calendar);
      if(!calendarNeedsRebase(calendar,row.next,calendar.zone,deviceZone))continue;
      this.db.prepare('UPDATE auto_command_schedules SET next=?,calendar=? WHERE id=?')
        .run(initialScheduleTime(row.minutes,calendar,now),JSON.stringify({...calendar,zone:deviceZone}),row.id);
      changed=true;
    }
    return changed;
  }
  #skipCommand(row,now,note,reason){
    const stamp=date(now);
    this.db.exec('SAVEPOINT skip_command_schedule');
    try{
      this.db.prepare('UPDATE auto_command_schedules SET next=?,note=?,overlap_skips=CASE WHEN ? THEN overlap_skips+1 ELSE 0 END WHERE id=?')
        .run(this.#nextCommandTime(row,now),note,Number(reason==='overlap'),row.id);
      this.db.prepare("INSERT INTO auto_runs(id,source,status,target,schedule,started,ended,note,scheduled_for,schedule_reason) VALUES(?,'schedule','skipped',?,?,?,?,?,?,?)")
        .run(randomUUID(),row.name,row.id,stamp,stamp,note,date(row.next),reason);
      this.db.exec('RELEASE skip_command_schedule');
    }catch(e){this.db.exec('ROLLBACK TO skip_command_schedule; RELEASE skip_command_schedule');throw e;}
  }
  #runCommandPlan(row,source,now=null){
    if([...this.#pending.values()].some(x=>x.schedule===row.id))throw Error('此计划已有运行，请等待完成');
    const pin=JSON.parse(row.pin);this.#isCurrent(pin);
    const input=JSON.parse(row.params);
    if(now===null){const id=this.#launch(this.#recordStart(source,row.name,null,row.id),pin,null,input);this.onChange();return id;}
    let state;
    this.db.exec('SAVEPOINT start_command_schedule');
    try{
      this.db.prepare('UPDATE auto_command_schedules SET next=?,note=NULL,overlap_skips=0 WHERE id=?').run(this.#nextCommandTime(row,now),row.id);
      state=this.#recordStart(source,row.name,null,row.id,{scheduledFor:row.next});
      this.db.exec('RELEASE start_command_schedule');
    }catch(e){
      this.db.exec('ROLLBACK TO start_command_schedule; RELEASE start_command_schedule');
      if(state)this.#pending.delete(state.id);
      throw e;
    }
    const id=this.#launch(state,pin,null,input);this.onChange();return id;
  }
  commandPlans(originConversationId=null){
    const where=originConversationId===null?'':' WHERE origin_conversation_id=? AND origin_message_id IS NOT NULL';
    return this.db.prepare('SELECT * FROM auto_command_schedules'+where+' ORDER BY rowid DESC')
      .all(...(originConversationId===null?[]:[originConversationId])).map(row=>{
      const pin=JSON.parse(row.pin);
      const eligible=this.#commandAvailable(row);
      if(!eligible&&row.enabled){this.#pauseCommand(row,'插件指令或授权已变化，请重新创建计划');row.enabled=0;row.note='插件指令或授权已变化，请重新创建计划';row.next=null;row.last_success=null;}
      const lastScheduled=this.db.prepare("SELECT MAX(ended) AS time FROM auto_runs WHERE schedule=? AND source='schedule' AND status='succeeded'").get(row.id).time;
      return {id:row.id,name:row.name,plugin:row.plugin,command:row.command,version:pin.version,manualOnly:!!row.manual_only,intervalMinutes:row.calendar||row.manual_only?null:row.minutes,
        calendar:row.calendar?normalizeCalendar(JSON.parse(row.calendar)):null,
        enabled:!!row.enabled,available:eligible,nextRunAt:row.next==null?null:date(row.next),note:row.note,
        originConversationId:row.origin_conversation_id??null,originMessageId:row.origin_message_id??null,trialPassed:!!row.last_success,lastScheduledSuccess:lastScheduled,overlapSkips:row.overlap_skips,canCopy:this.canCopyCommandPlan(row)};
    });
  }
  commandPlanRuns(id=null){
    return this.db.prepare("SELECT * FROM auto_runs WHERE schedule IS NOT NULL AND flow IS NULL"+
      (id==null?'':' AND schedule=?')+" ORDER BY started DESC,rowid DESC LIMIT 32")
      .all(...(id==null?[]:[id])).map(row=>this.#publicRun(row));
  }
  commandPlanChild(id,taskId){
    return this.db.prepare("SELECT child FROM auto_runs WHERE id=? AND schedule=? AND flow IS NULL AND status='succeeded'").get(id,taskId)?.child??null;
  }
  canCopyCommandPlan(row){
    try{return !this.#commandAvailable(row)&&!this.#granted(row.plugin,row.command).io.input;}catch{return false;}
  }
  async copyCommandPlan(id){
    const row=this.#commandRow(id);
    if(row.enabled||!this.canCopyCommandPlan(row))throw Error('请暂停原计划并重新授权最新版本后再复制');
    const calendar=row.calendar?normalizeCalendar(JSON.parse(row.calendar)):null;
    return this.createCommandPlan({name:row.name.slice(0,75)+'（副本）',plugin:row.plugin,command:row.command,
      ...(row.manual_only?{manualOnly:true}:calendar?{calendar}:{minutes:row.minutes}),input:JSON.parse(row.params),originConversationId:row.origin_conversation_id});
  }
  async createCommandPlan({name,plugin,command,minutes,calendar,manualOnly=false,input,originConversationId=null,originMessageId=null}={}){
    if(typeof name!=='string'||!name.trim()||name.length>80||/[\p{Cc}\p{Cf}]/u.test(name))throw Error('请输入有效的任务名称');
    if(typeof plugin!=='string'||typeof command!=='string')throw Error('未指定插件命令');
    if(originConversationId!==null&&(typeof originConversationId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(originConversationId)))throw Error('来源对话编号无效');
    const timing=normalizeTiming(minutes,calendar,manualOnly);
    const params=compact(input,16_384), pin=pinOf(this.#granted(plugin,command));
    if(this.#isCurrent(pin).io.input)throw Error('只能调度可独立执行的插件命令');
    await this.#validatedStep(pin,params);
    this.#isCurrent(pin);
    if(this.db.prepare('SELECT COUNT(*) AS count FROM auto_command_schedules').get().count>=30)throw Error('插件计划已达上限');
    const id=randomUUID();
    this.db.prepare('INSERT INTO auto_command_schedules(id,name,plugin,command,pin,minutes,params,calendar,manual_only,origin_conversation_id,origin_message_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,name.trim(),plugin,command,JSON.stringify(pin),timing.minutes,JSON.stringify(params),this.#commandCalendarData(timing.calendar),Number(!!timing.manualOnly),originConversationId,originMessageId);
    this.onChange();return id;
  }
  commandPlan(id){return this.commandPlans().find(row=>row.id===id)??null;}
  runCommandPlan(id){return this.#runCommandPlan(this.#commandRow(id),'desktop');}
  enableCommandPlan(id,enabled,{allowWithoutTrial=false}={}){
    if(typeof enabled!=='boolean')throw Error('计划状态无效');
    const row=this.#commandRow(id);
    if(enabled&&row.manual_only)throw Error('仅手动任务无需启用。');
    if(!!row.enabled===enabled)return true;
    if(enabled){
      if([...this.#pending.values()].some(x=>x.schedule===id))throw Error('请等待试跑结束');
      this.#isCurrent(JSON.parse(row.pin));
      if(!row.last_success&&!allowWithoutTrial)throw Error('请先试跑成功，再启用计划');
    }
    const calendar=row.calendar?normalizeCalendar(JSON.parse(row.calendar)):null;
    this.db.prepare('UPDATE auto_command_schedules SET enabled=?,next=?,calendar=?,overlap_skips=0,note=NULL WHERE id=?')
      .run(Number(enabled),enabled?initialScheduleTime(row.minutes,calendar,this.clock()):null,this.#commandCalendarData(calendar),id);
    this.#arm();this.onChange();return true;
  }
  setCommandPlanTiming(id,{minutes,calendar,manualOnly=false}={}){
    const timing=normalizeTiming(minutes,calendar,manualOnly),row=this.#commandRow(id);
    if(row.enabled||[...this.#pending.values()].some(x=>x.schedule===id))throw Error('请暂停任务并等待命令结束后，再修改触发方式。');
    this.db.prepare('UPDATE auto_command_schedules SET minutes=?,calendar=?,manual_only=?,next=NULL WHERE id=?')
      .run(timing.minutes,this.#commandCalendarData(timing.calendar),Number(!!timing.manualOnly),id);
    this.onChange();return this.commandPlan(id);
  }
  commandPlanInput(id){return JSON.parse(this.#commandRow(id).params);}
  async updateCommandPlan(id,{name,plugin,command,input,minutes,calendar,manualOnly=false}={}){
    const before=this.#commandRow(id);
    if([...this.#pending.values()].some(x=>x.schedule===id))throw Error('任务正在运行，请等待结束后编辑。');
    if(typeof name!=='string'||!name.trim()||name.length>80||/[\p{Cc}\p{Cf}]/u.test(name))throw Error('请输入有效的任务名称');
    const timing=normalizeTiming(minutes,calendar,manualOnly),params=compact(input,16_384),pin=pinOf(this.#granted(plugin,command));
    if(this.#isCurrent(pin).io.input)throw Error('只能调度可独立执行的插件命令');
    await this.#validatedStep(pin,params);this.#isCurrent(pin);
    const row=this.#commandRow(id);
    if([...this.#pending.values()].some(x=>x.schedule===id))throw Error('任务正在运行，请等待结束后编辑。');
    if(JSON.stringify(row)!==JSON.stringify(before))throw Error('任务已变化，请刷新后重新编辑。');
    const changed=row.plugin!==plugin||row.command!==command||row.pin!==JSON.stringify(pin)||row.params!==JSON.stringify(params);
    const enabled=!!row.enabled&&!manualOnly;
    this.db.prepare('UPDATE auto_command_schedules SET name=?,plugin=?,command=?,pin=?,params=?,minutes=?,calendar=?,manual_only=?,enabled=?,next=?,last_success=CASE WHEN ? THEN NULL ELSE last_success END,note=NULL,overlap_skips=0 WHERE id=?')
      .run(name.trim(),plugin,command,JSON.stringify(pin),JSON.stringify(params),timing.minutes,this.#commandCalendarData(timing.calendar),Number(manualOnly),Number(enabled),enabled?initialScheduleTime(timing.minutes,timing.calendar,this.clock()):null,Number(changed),id);
    this.#arm();this.onChange();return this.commandPlan(id);
  }
  removeCommandPlan(id){
    this.#commandRow(id);
    if([...this.#pending.values()].some(x=>x.schedule===id))throw Error('此计划仍有运行，请先停止');
    const result=this.db.prepare('DELETE FROM auto_command_schedules WHERE id=?').run(id).changes===1;
    this.#arm();this.onChange();return result;
  }
  async validateCommand(plugin,command,input,local=false,csv){
    if(typeof plugin!=='string'||typeof command!=='string')throw Error('未指定插件命令');
    const pin=this.#granted(plugin,command,local);
    let digest;
    if(csv!==undefined){const prepared=cliCsv(pin,input,csv);input=prepared.input;digest=prepared.digest;}
    else if(pin.io.input)throw Error(acceptsHostCsv(pin.io)?'此指令需要托管 CSV；请使用 --csv-file 或桌面流程':'此指令只接受流程内受控产物');
    await this.#validatedStep(pin,compact(input),local);
    return {valid:true,plugin,command,version:pin.version,...(digest?{csvSha256:digest}: {})};
  }
  tick(now=this.clock()){
    for(const s of this.db.prepare('SELECT * FROM auto_schedules WHERE enabled=1 AND next<=? ORDER BY next').all(now)){
      const f=this.flow(s.flow);
      if(!this.#available(f)){this.#pauseUnavailable(s,now);continue;}
      if(now-s.next>5000){this.skip(s,now,'休眠或延迟期间的触发已跳过','late-wake');continue;}
      if(this.#flowBusy(s.flow)){this.skip(s,now,'上一轮未结束，本轮已跳过','overlap');continue;}
      if(this.size>=12){this.skip(s,now,'队列已满，本轮已跳过','queue-full');continue;}
      try{this.startFlow(s.flow,JSON.parse(s.params),'schedule',s.id,s.next);}
      catch(e){
        if(!this.#isCurrent(f.first).io.input||e.code!=='preflight')throw e;
        const note='已保存的 CSV 缺失或内容已变化，已暂停计划';
        this.skip(s,now,note,'source-unavailable');
        this.db.prepare('UPDATE auto_schedules SET enabled=0,note=? WHERE id=?').run(note,s.id);
        continue;
      }
      this.advance(s,now,null);
    }
    const rebased=this.#rebaseCommandCalendars(now);
    const commands=this.db.prepare('SELECT * FROM auto_command_schedules WHERE enabled=1 AND manual_only=0 AND next<=? ORDER BY next,rowid').all(now);
    for(const row of commands){
      if(!this.#commandAvailable(row)){this.#pauseCommand(row,'插件指令或授权已变化，请重新创建计划');continue;}
      if(now-row.next>5000){this.#skipCommand(row,now,'休眠或延迟期间的触发已跳过','late-wake');continue;}
      if(this.size||this.queue.size){this.#skipCommand(row,now,overlap,'overlap');continue;}
      this.#runCommandPlan(row,'schedule',now);
    }
    if(rebased||commands.length)this.onChange();
  }
  dispatch(request){
    if(!request||typeof request!=='object'||Array.isArray(request))throw Error('无效的 CLI 请求');
    const {op,plugin,command,input,id}=request;
    switch(op){
      case 'capabilities':return {protocol:2,transport:'local-inbox',runReceipt:{version:1,requestId:'uuid-v4',expectedVersion:true},commandCatalog:{version:1},fileArtifact:{version:1,maxBytes:8388608},cliCsv:{version:1,maxBytes:cliCsvLimit},handoff:{version:1,formats:['legacy-text','structured-json','managed-file']},taskProposal:{steps:2,review:'desktop',proposedSchedules:'paused',ttlSeconds:600},
        operations:['list','discover','describe','plugin-doc','check-link','validate','run','flows','flow','status','result','artifact','cancel','task-propose','task-status','task-withdraw']};
      case 'task-withdraw':return this.#reviews.review(id,'withdraw');
      case 'task-propose':return this.proposeTask(input);
      case 'task-status':return this.#reviews.status(id);
      case 'list':return this.commands(true,true).map(({digest,...c})=>c);
      case 'discover':{
        if(typeof plugin!=='string'||!/^[a-z][a-z0-9.-]{0,62}$/.test(plugin))throw cliFail('INVALID_REQUEST','无效的插件 ID');
        const item=this.catalog.get(plugin);
        if(!item)throw cliFail('PLUGIN_NOT_FOUND','未找到已安装的插件');
        return {plugin,name:item.manifest.name,...this.cliSupport(item,{connected:true})};
      }
      case 'flows':return this.flows(true).filter(f=>f.available&&f.source?.mode!=='live');
      case 'describe':return this.describe(plugin,command,true);
      case 'plugin-doc':return this.pluginDoc(plugin,command,true);
      case 'check-link':return this.checkLink(request.from,request.to);
      case 'validate':return this.validateCommand(plugin,command,input,true,request.csv);
      case 'run':return this.#startCliCommand(plugin,command,input,request.requestId,request.csv,request.expectedVersion);
      case 'flow':return {id:this.startFlow(id,input,'local-cli')};
      case 'status':return this.status(id,'local-cli');
      case 'artifact':return this.artifact(id);
      case 'result':return this.status(id,'local-cli',{result:true});
      case 'cancel':return {cancelled:this.cancel(id,'local-cli')};
      default:throw Error('不支持的 CLI 操作');
    }
  }
}
