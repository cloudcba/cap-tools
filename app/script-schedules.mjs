import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,lstat} from 'node:fs/promises';
import {basename,extname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {runScheduledScript} from './script-schedule-runner.mjs';
import {MINUTE,normalizeCalendar,normalizeTiming,initialScheduleTime,advanceScheduleTime,calendarTimeZone,calendarNeedsRebase} from './local-calendar.mjs';

const MAX_SCRIPT=256*1024, MAX_STAGED=16, STAGE_TTL=20*MINUTE;
const extensions=new Set(['.js','.cjs','.mjs','.py']);
const digest=source=>createHash('sha256').update(source).digest('hex');
const iso=value=>value==null?null:new Date(value).toISOString();
const scheduleSql=`SELECT id,name,runtime,sha256,source_name AS sourceName,interval_minutes AS intervalMinutes,calendar,manual_only AS manualOnly,
 enabled,review_required AS reviewRequired,origin_conversation_id AS originConversationId,origin_message_id AS originMessageId,next_run_at AS nextRunAt,created_at AS createdAt,updated_at AS updatedAt FROM script_schedules`;
const runSql=`SELECT id,schedule_id AS scheduleId,status,trigger,started_at AS startedAt,finished_at AS finishedAt,output,error,stdout,stderr,scheduled_for AS scheduledFor,schedule_reason AS scheduleReason FROM script_runs`;
const publicSchedule=row=>({...row,manualOnly:!!row.manualOnly,calendar:row.calendar?normalizeCalendar(JSON.parse(row.calendar)):null,intervalMinutes:row.calendar||row.manualOnly?null:row.intervalMinutes,enabled:!!row.enabled,reviewRequired:!!row.reviewRequired,nextRunAt:iso(row.nextRunAt),createdAt:iso(row.createdAt),updatedAt:iso(row.updatedAt)});
const publicRun=row=>({...row,startedAt:iso(row.startedAt),finishedAt:iso(row.finishedAt),scheduledFor:iso(row.scheduledFor)});

class ScriptSchedules {
  #db;
  #pending=new Map();
  #active;
  #timer;
  #stopped=false;
  #started=false;
  #closed=false;
  #dataRoot;
  #clock;
  #run;
  #onChange;
  constructor({databasePath,dataRoot,clock=Date.now,runScript=runScheduledScript,resolvePython,onChange=()=>{}}){
    this.#db=new DatabaseSync(databasePath);
    this.#dataRoot=dataRoot;this.#clock=clock;this.#run=params=>runScript({...params,resolvePython});this.#onChange=onChange;
    try{
      this.#db.exec(`
        PRAGMA journal_mode=WAL;
        PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS script_schedules (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, runtime TEXT NOT NULL,
          extension TEXT NOT NULL, sha256 TEXT NOT NULL, source_name TEXT NOT NULL, source BLOB NOT NULL,
          interval_minutes INTEGER NOT NULL, calendar TEXT, enabled INTEGER NOT NULL DEFAULT 0,
          review_required INTEGER NOT NULL DEFAULT 0, origin_conversation_id TEXT, next_run_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS script_runs (
          id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, trigger TEXT NOT NULL, status TEXT NOT NULL,
          started_at INTEGER NOT NULL, finished_at INTEGER, output TEXT, error TEXT, stdout TEXT, stderr TEXT, scheduled_for INTEGER, schedule_reason TEXT
        );
        CREATE INDEX IF NOT EXISTS script_runs_time ON script_runs(started_at DESC);
        CREATE INDEX IF NOT EXISTS script_runs_schedule_time ON script_runs(schedule_id,started_at DESC);
      `);
      const columns=this.#db.prepare('PRAGMA table_info(script_schedules)').all().map(col=>col.name);
      if(!columns.includes('manual_only'))this.#db.exec('ALTER TABLE script_schedules ADD COLUMN manual_only INTEGER NOT NULL DEFAULT 0');
      if(!columns.includes('calendar'))this.#db.exec('ALTER TABLE script_schedules ADD COLUMN calendar TEXT');
      if(!columns.includes('review_required'))this.#db.exec('ALTER TABLE script_schedules ADD COLUMN review_required INTEGER NOT NULL DEFAULT 0');
      if(!columns.includes('origin_conversation_id'))this.#db.exec('ALTER TABLE script_schedules ADD COLUMN origin_conversation_id TEXT');
      if(!columns.includes('origin_message_id'))this.#db.exec('ALTER TABLE script_schedules ADD COLUMN origin_message_id TEXT');
      const runColumns=this.#db.prepare('PRAGMA table_info(script_runs)').all().map(col=>col.name);
      if(!runColumns.includes('stdout'))this.#db.exec('ALTER TABLE script_runs ADD COLUMN stdout TEXT');
      if(!runColumns.includes('stderr'))this.#db.exec('ALTER TABLE script_runs ADD COLUMN stderr TEXT');
      if(!runColumns.includes('scheduled_for'))this.#db.exec('ALTER TABLE script_runs ADD COLUMN scheduled_for INTEGER');
      if(!runColumns.includes('schedule_reason'))this.#db.exec('ALTER TABLE script_runs ADD COLUMN schedule_reason TEXT');
      this.#db.exec('CREATE UNIQUE INDEX IF NOT EXISTS script_schedule_origin_reply ON script_schedules(origin_conversation_id,origin_message_id) WHERE origin_message_id IS NOT NULL');
      this.#recover();
    }catch(error){this.#db.close();throw error;}
  }
  #transaction(fn){
    this.#db.exec('BEGIN IMMEDIATE');
    try{const result=fn();this.#db.exec('COMMIT');return result;}
    catch(error){if(this.#db.isTransaction)this.#db.exec('ROLLBACK');throw error;}
  }
  #recover(){
    const now=this.#clock();
    this.#transaction(()=>{
      this.#db.prepare(`UPDATE script_schedules SET enabled=0,review_required=1,next_run_at=NULL,updated_at=?
        WHERE id IN (SELECT schedule_id FROM script_runs WHERE status='running')`).run(now);
      this.#db.prepare(`UPDATE script_runs SET status='interrupted',finished_at=?,error=?
        WHERE status='running'`).run(now,'上次运行未确认结束，计划已暂停。请核对进程和业务结果后再启用。');
      this.#rebaseCalendar(now);
      const missed=this.#db.prepare('SELECT id,interval_minutes,next_run_at,calendar FROM script_schedules WHERE enabled=1 AND manual_only=0 AND next_run_at<=?').all(now);
      for(const row of missed)this.#skip(row,now,'offline-window','应用关闭期间错过的触发已跳过。');
    });
  }
  #ready(){if(this.#stopped)throw Error('应用正在退出，不能操作定时任务。');}
  #notify(){try{this.#onChange();}catch(error){console.error('定时任务界面通知失败',error.message);}}
  get busy(){return !!this.#active;}
  list(originConversationId=null){
    const success=this.#db.prepare("SELECT MAX(finished_at) AS time FROM script_runs WHERE schedule_id=? AND trigger='schedule' AND status='succeeded'");
    const latest=this.#db.prepare('SELECT status,error,started_at AS startedAt FROM script_runs WHERE schedule_id=? ORDER BY started_at DESC,rowid DESC LIMIT 1');
    const where=originConversationId===null?'':' WHERE origin_conversation_id=? AND origin_message_id IS NOT NULL';
    return this.#db.prepare(scheduleSql+where+' ORDER BY created_at DESC,rowid DESC')
      .all(...(originConversationId===null?[]:[originConversationId])).map(row=>{
      const run=latest.get(row.id);
      return {...publicSchedule(row),lastScheduledSuccess:iso(success.get(row.id).time),
        latestRun:run?{...run,startedAt:iso(run.startedAt)}:null};
    });
  }
  recent(id,limit=50){
    if(id!=null&&typeof id!=='string')throw Error('任务编号无效。');
    if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('历史记录数量无效。');
    const query=runSql+(id==null?'':' WHERE schedule_id=?')+' ORDER BY started_at DESC,rowid DESC LIMIT ?';
    return this.#db.prepare(query).all(...(id==null?[]:[id]),limit).map(publicRun);
  }
  async stageFile(filePath){
    this.#ready();
    const extension=extname(filePath).toLowerCase();
    if(!extensions.has(extension))throw Error('仅支持单文件 .js、.cjs、.mjs 和 .py 脚本。');
    const info=await lstat(filePath);
    if(!info.isFile()||info.size<1||info.size>MAX_SCRIPT)throw Error('脚本必须是小于等于 256 KB 的非空普通文件，不支持链接。');
    const flags=constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0);
    const file=await open(filePath,flags);
    let source;
    try{
      const opened=await file.stat();
      if(!opened.isFile()||opened.size<1||opened.size>MAX_SCRIPT||opened.dev!==info.dev||opened.ino!==info.ino)
        throw Error('脚本文件已变化，请重新选择。');
      const buffer=Buffer.alloc(MAX_SCRIPT+1);
      let length=0;
      while(length<buffer.length){
        const {bytesRead}=await file.read(buffer,length,buffer.length-length,length);
        if(!bytesRead)break;
        length+=bytesRead;
      }
      const after=await file.stat();
      if(length<1||length>MAX_SCRIPT||length!==opened.size||opened.mtimeMs!==after.mtimeMs)
        throw Error('脚本文件已变化，请重新选择。');
      source=Buffer.from(buffer.subarray(0,length));
    }finally{await file.close();}
    try{new TextDecoder('utf-8',{fatal:true}).decode(source);}catch{throw Error('请将脚本保存为 UTF-8 文本。');}
    if(source.includes(0))throw Error('脚本不是有效的文本文件。');
    return this.#stage(source,basename(filePath),extension);
  }
  stageProposal(runtime,text){
    this.#ready();
    if(!['python','javascript'].includes(runtime)||typeof text!=='string'||!text.trim()||text.length>20000||text.includes('\0'))
      throw Error('无效的候选脚本。');
    const extension=runtime==='python'?'.py':'.mjs';
    return this.#stage(Buffer.from(text,'utf8'),'对话候选脚本'+extension,extension);
  }
  #stage(source,name,extension){
    this.#ready();
    const now=this.#clock();
    for(const [id,file] of this.#pending)if(file.expires<=now)this.#pending.delete(id);
    if(this.#pending.size>=MAX_STAGED)this.#pending.delete(this.#pending.keys().next().value);
    const details={id:randomUUID(),name,runtime:extension==='.py'?'python':'javascript',sha256:digest(source),bytes:source.length};
    this.#pending.set(details.id,{...details,source,extension,expires:now+STAGE_TTL});
    return details;
  }
  create({name,sourceId,intervalMinutes,calendar,manualOnly=false,originConversationId=null,originMessageId=null}={}){
    this.#ready();
    const now=this.#clock(),stage=this.#pending.get(sourceId);
    if(!stage||stage.expires<=now)throw Error('请重新选择并确认要运行的本地脚本。');
    name=typeof name==='string'?name.trim():'';
    if(!name||name.length>100||/[\u0000-\u001f]/u.test(name))throw Error('请输入 1–100 字的任务名称。');
    const timing=normalizeTiming(intervalMinutes,calendar,manualOnly);
    if(originConversationId!==null&&(typeof originConversationId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(originConversationId)))
      throw Error('来源对话编号无效。');
    const id=randomUUID();
    this.#db.prepare(`INSERT INTO script_schedules
      (id,name,runtime,extension,sha256,source_name,source,interval_minutes,calendar,manual_only,origin_conversation_id,origin_message_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,name,stage.runtime,stage.extension,stage.sha256,stage.name,stage.source,timing.minutes,this.#calendarData(timing.calendar),Number(!!timing.manualOnly),originConversationId,originMessageId,now,now);
    this.#pending.delete(sourceId);
    this.#notify();return this.#schedule(id);
  }
  #calendarData(calendar){return calendar?JSON.stringify({...calendar,zone:calendarTimeZone()}):null;}
  setInterval(id,minutes){return this.setTiming(id,{intervalMinutes:minutes});}
  update(id,{name,sourceId,intervalMinutes,calendar,manualOnly=false}={}){
    this.#ready();const old=this.#schedule(id),now=this.#clock();
    if(this.#active?.scheduleId===id)throw Error('任务正在运行，请等待本次运行结束后编辑。');
    name=typeof name==='string'?name.trim():'';
    if(!name||name.length>100||/[\u0000-\u001f]/u.test(name))throw Error('请输入 1–100 字的任务名称。');
    const timing=normalizeTiming(intervalMinutes,calendar,manualOnly);
    const stage=sourceId?this.#pending.get(sourceId):null;
    if(sourceId&&(!stage||stage.expires<=now))throw Error('脚本选择已过期，请重新选择。');
    const enabled=old.enabled&&!manualOnly;
    const next=enabled?initialScheduleTime(timing.minutes,timing.calendar,now):null;
    this.#transaction(()=>{
      this.#db.prepare('UPDATE script_schedules SET name=?,interval_minutes=?,calendar=?,manual_only=?,enabled=?,next_run_at=?,updated_at=? WHERE id=?')
        .run(name,timing.minutes,this.#calendarData(timing.calendar),Number(manualOnly),Number(enabled),next,now,id);
      if(stage)this.#db.prepare('UPDATE script_schedules SET runtime=?,extension=?,sha256=?,source_name=?,source=?,review_required=0 WHERE id=?')
        .run(stage.runtime,stage.extension,stage.sha256,stage.name,stage.source,id);
    });
    if(stage)this.#pending.delete(sourceId);
    this.#arm();this.#notify();return this.#schedule(id);
  }
  setTiming(id,{intervalMinutes,calendar,manualOnly=false}={}){
    this.#ready();const timing=normalizeTiming(intervalMinutes,calendar,manualOnly);
    const row=this.#schedule(id);
    if(row.enabled||this.#active?.scheduleId===id)throw Error('请暂停任务并等待脚本结束后，再修改触发方式。');
    this.#db.prepare('UPDATE script_schedules SET interval_minutes=?,calendar=?,manual_only=?,updated_at=? WHERE id=?')
      .run(timing.minutes,this.#calendarData(timing.calendar),Number(!!timing.manualOnly),this.#clock(),id);
    this.#notify();return this.#schedule(id);
  }
  #rebaseCalendar(now){
    const rows=this.#db.prepare('SELECT id,interval_minutes,next_run_at,calendar FROM script_schedules WHERE enabled=1 AND manual_only=0 AND calendar IS NOT NULL').all();
    if(!rows.length)return false;
    const deviceZone=calendarTimeZone();
    let changed=false;
    for(const row of rows){
      const calendar=JSON.parse(row.calendar);
      if(!calendarNeedsRebase(calendar,row.next_run_at,calendar.zone,deviceZone))continue;
      this.#db.prepare('UPDATE script_schedules SET next_run_at=?,calendar=?,updated_at=? WHERE id=?')
        .run(initialScheduleTime(row.interval_minutes,calendar,now),JSON.stringify({...calendar,zone:deviceZone}),now,row.id);
      changed=true;
    }
    return changed;
  }
  #schedule(id){
    const row=this.#db.prepare(scheduleSql+' WHERE id=?').get(id);
    if(!row)throw Error('定时任务不存在。');
    return publicSchedule(row);
  }
  setEnabled(id,enabled){
    this.#ready();
    if(typeof enabled!=='boolean')throw Error('启用状态无效。');
    const row=this.#schedule(id);
    if(enabled&&row.manualOnly)throw Error('仅手动任务无需启用。');
    if(row.enabled===enabled)return row;
    if(enabled&&this.#active?.scheduleId===id)throw Error('任务正在运行，请等待本次运行结束。');
    const now=this.#clock();
    this.#db.prepare('UPDATE script_schedules SET enabled=?,next_run_at=?,calendar=?,updated_at=?,review_required=CASE WHEN ? THEN 0 ELSE review_required END WHERE id=?')
      .run(enabled?1:0,enabled?initialScheduleTime(row.intervalMinutes,row.calendar,now):null,this.#calendarData(row.calendar),now,enabled?1:0,id);
    this.#arm();this.#notify();return this.#schedule(id);
  }
  remove(id){
    this.#ready();this.#schedule(id);
    if(this.#active?.scheduleId===id)throw Error('任务正在运行，请先停止。');
    this.#db.prepare('DELETE FROM script_schedules WHERE id=?').run(id);
    this.#arm();this.#notify();return true;
  }
  #insertRun(id,scheduleId,trigger,status,at,{error=null,scheduledFor=null,reason=null}={}){
    this.#db.prepare(`INSERT INTO script_runs (id,schedule_id,trigger,status,started_at,finished_at,error,scheduled_for,schedule_reason)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(id,scheduleId,trigger,status,at,status==='running'?null:at,error,scheduledFor,reason);
  }
  #advance(row,now){
    this.#db.prepare('UPDATE script_schedules SET next_run_at=? WHERE id=?').run(
      advanceScheduleTime(row.interval_minutes,row.calendar?JSON.parse(row.calendar):null,row.next_run_at,now),row.id);
  }
  #skip(row,now,reason,error){
    this.#advance(row,now);this.#insertRun(randomUUID(),row.id,'schedule','skipped',now,{error,scheduledFor:row.next_run_at,reason});
  }
  #begin(id,trigger,now=this.#clock(),due,acknowledgeReview=false){
    if(this.#active)throw Error('已有脚本正在运行，请稍候。');
    const row=this.#db.prepare('SELECT id,extension,source,sha256 FROM script_schedules WHERE id=?').get(id);
    if(!row)throw Error('定时任务不存在。');
    const job={id:randomUUID(),scheduleId:id,controller:new AbortController()};
    this.#transaction(()=>{
      if(due)this.#advance(due,now);
      this.#insertRun(job.id,id,trigger,'running',now,{scheduledFor:due?.next_run_at});
      if(acknowledgeReview)this.#db.prepare('UPDATE script_schedules SET review_required=0 WHERE id=?').run(id);
    });
    this.#active=job;
    job.promise=this.#execute(row,job);
    this.#notify();return job.promise;
  }
  async #execute(row,job){
    let result;
    try{
      if(!extensions.has(row.extension)||digest(row.source)!==row.sha256){
        result={status:'failed',error:'已批准的脚本内容校验失败。请重新导入并审核脚本。',pause:true};
      }else{
        const workDir=join(this.#dataRoot,'runs',job.id);
        await mkdir(workDir,{recursive:true,mode:0o700});
        result=await this.#run({source:Buffer.from(row.source),extension:row.extension,workDir,signal:job.controller.signal});
        if(job.cancelled&&result.status==='interrupted'&&!result.cleanupUnconfirmed)
          result={...result,status:'cancelled',error:'已请求停止；已发生的文件或业务操作不会撤销。'};
      }
    }catch(error){result={status:'failed',error:String(error.message).slice(0,1000)};}
    try{
      const now=this.#clock();
      this.#transaction(()=>{
        if(result.status==='interrupted'||result.pause)
          this.#db.prepare('UPDATE script_schedules SET enabled=0,review_required=1,next_run_at=NULL,updated_at=? WHERE id=?').run(now,row.id);
        this.#db.prepare('UPDATE script_runs SET status=?,finished_at=?,output=?,error=?,stdout=?,stderr=? WHERE id=?')
          .run(result.status,now,result.output??null,result.error??null,result.stdout??null,result.stderr??null,job.id);
      });
      return publicRun(this.#db.prepare(runSql+' WHERE id=?').get(job.id));
    }finally{this.#active=null;this.#arm();this.#notify();}
  }
  runNow(id,{acknowledgeReview=false}={}){
    this.#ready();
    const row=this.#schedule(id),ack=row.reviewRequired&&row.manualOnly&&acknowledgeReview===true;
    if(row.reviewRequired&&!ack)throw Error('请先核对上次运行及业务结果。');
    return this.#begin(id,'manual',this.#clock(),undefined,ack);
  }
  cancel(runId){
    if(!this.#active||this.#active.id!==runId||this.#active.controller.signal.aborted)return false;
    this.#active.cancelled=true;this.#active.controller.abort();return true;
  }
  tick(){
    this.#ready();
    const now=this.#clock();
    const rebased=this.#rebaseCalendar(now);
    const due=this.#db.prepare(`SELECT id,interval_minutes,next_run_at,calendar FROM script_schedules
      WHERE enabled=1 AND manual_only=0 AND next_run_at<=? ORDER BY next_run_at ASC,rowid ASC`).all(now);
    if(!due.length){if(rebased)this.#notify();return;}
    for(const row of due){
      if(this.#active||now-row.next_run_at>30_000){
        this.#transaction(()=>this.#skip(row,now,this.#active?'overlap':'late-wake',this.#active?'另一脚本正在运行，本次已跳过。':'系统休眠或时钟变化，已跳过错过的触发。'));
      }else{
        void this.#begin(row.id,'schedule',now,row).catch(error=>console.error('定时任务执行记录失败',error.message));
      }
    }
    this.#notify();
  }
  start(){
    this.#ready();
    this.#started=true;this.#arm();
  }
  #arm(){
    if(this.#timer!=null)clearTimeout(this.#timer);
    this.#timer=null;
    if(!this.#started||this.#closed||this.#stopped)return;
    const {due}=this.#db.prepare('SELECT MIN(next_run_at) AS due FROM script_schedules WHERE enabled=1 AND manual_only=0').get();
    if(due==null)return;
    const delay=Math.max(1,Math.min(15_000,due-this.#clock()));
    this.#timer=setTimeout(()=>{
      try{this.tick();}
      catch(error){console.error('定时任务检查失败',error.message);}
      this.#arm();
    },delay);
    this.#timer.unref?.();
  }
  async stop(){
    this.#stopped=true;this.#started=false;this.#arm();this.#pending.clear();
    const job=this.#active;
    if(job){job.controller.abort();await job.promise;}
  }
  close(){
    if(this.busy)throw Error('定时脚本仍在运行，请等待停止。');
    if(this.#closed)return;
    this.#stopped=true;this.#started=false;this.#arm();this.#pending.clear();
    this.#db.close();this.#closed=true;
  }
}

export const createScriptSchedules=options=>new ScriptSchedules(options);
