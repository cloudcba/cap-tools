export const rejectedOutput = usesDatabase=>({
  status:'failed',reason:'result-rejected',
  error:'插件输出不符合声明。脚本已执行；'+(usesDatabase?'数据库或文件可能已改变。':'文件或其他业务操作可能已发生。')+'请核对实际结果后再运行。'
});

/**
 * Persist the run and its immutable version before accepting it. Payloads and
 * grants are only held in this session; startup interrupts all unfinished runs.
 * Pick the oldest runnable item, retaining FIFO within each plugin.
 */
export class RunQueue {
  #store;
  #run;
  #limit;
  #waiting;
  #items = new Map();
  #active = new Set();
  #blocked = new Set();
  #scheduled = false;
  #activityPending=false;
  #onChange;
  constructor({store,run,parallel=2,maxWaiting=24,onChange}) {
    this.#store=store;this.#run=run;this.#limit=parallel;this.#waiting=maxWaiting;this.#onChange=onChange;
  }
  #notify(){
    if(!this.#onChange||this.#activityPending)return;
    this.#activityPending=true;
    queueMicrotask(()=>{
      this.#activityPending=false;
      try{this.#onChange();}catch(e){console.error('无法刷新运行动态',e.message);}
    });
  }
  get size(){return this.#items.size;}
  interruption(scope){return this.#store.interruption?.(scope)??null;}
  isBlocked(scope){return this.#blocked.has(scope)||!!this.interruption(scope);}
  acknowledgeInterruption(scope,runId,confirmed){
    if(typeof scope!=='string'||typeof runId!=='string'||confirmed!==true)throw Error('请先核对关联进程与实际业务结果');
    if([...this.#items.values()].some(job=>job.scope===scope))throw Error('请等待该插件的队列处理结束');
    if(!this.#store.acknowledgeInterruption?.(scope,runId))throw Error('隔离记录已变更，请刷新后重试');
    this.#blocked.delete(scope);this.#notify();
    return true;
  }
  hasScope(scope){return this.isBlocked(scope)||[...this.#items.values()].some(job=>job.scope===scope);}
  has(id){return this.#items.has(id);}
  progress(id){return this.#items.get(id)?.progress??null;}
  enqueue(plugin,command,payload){
    if(this.isBlocked(plugin.id))throw Error('此前运行的关联进程或结果未确认，插件已隔离；请在桌面工作台核对后解除。');
    if(this.#items.size>=this.#limit+this.#waiting)throw Error('运行队列已满，请等当前任务完成');
    const id=this.#store.begin(plugin,command);
    this.#items.set(id,{id,scope:plugin.id,payload,started:false,cancelled:false,control:{},progress:null,logs:[]});
    this.#notify();this.#kick();
    return id;
  }
  cancel(id,scope){
    const job=this.#items.get(id);
    if(!job||(scope&&job.scope!==scope))return false;
    if(job.cancelled)return true;
    if(!job.started){
      this.#store.finish(id,'cancelled',null,'已取消排队任务，脚本未启动。',[]);
      this.#items.delete(id);this.#notify();
      return true;
    }
    const accepted=job.control.cancel?.();
    if(accepted===false)return false;
    this.#store.stopping(id);
    job.cancelled=true;this.#notify();
    return true;
  }
  #kick(){
    if(this.#scheduled)return;
    this.#scheduled=true;
    queueMicrotask(()=>{
      this.#scheduled=false;
      for(const job of this.#items.values()){
        if(this.#active.size>=this.#limit)break;
        if(job.started||this.#active.has(job.scope))continue;
        if(this.isBlocked(job.scope)){
          try{this.#store.finish(job.id,'interrupted',null,'此前任务的关联进程未确认停止；这个排队任务未启动。',[],'blocked-by-interruption');this.#notify();}
          catch(e){console.error('无法保存被隔离的任务终态',job.id,e.message);}
          this.#items.delete(job.id);continue;
        }
        job.started=true;this.#active.add(job.scope);
        void this.#launch(job);
      }
    });
  }
  async #launch(job){
    const {id,scope,payload,control,logs}=job;
    let outcome;
    try{
      this.#store.starting(id);this.#notify();
      outcome=await this.#run(payload,{
        id,control,isCancelled:()=>job.cancelled,
        running:()=>{if(job.cancelled)return false;this.#store.running(id);this.#notify();return true;},
        progress:v=>{job.progress=v;},
        log:line=>{if(line&&!payload?.automation){if(logs.length>=100)logs.shift();logs.push(String(line).slice(0,3000));}}
      });
    }catch(e){outcome={status:'failed',reason:'preflight',error:String(e?.message??e).slice(0,3000)};}
    try{
      if(outcome.reason==='cleanup-unconfirmed')this.#blocked.add(scope);
      if(payload?.automation&&outcome.status!=='succeeded'&&!['result-rejected','cleanup-unconfirmed'].includes(outcome.reason))outcome={status:outcome.status,reason:outcome.reason,error:'自动化步骤未成功；详细输入和脚本日志未记录。'};
      if(job.cancelled&&outcome.reason!=='cleanup-unconfirmed'&&!['cancelled','interrupted'].includes(outcome.status)){
        outcome={status:'cancelled',error:'已取消；已发生的文件或业务操作不会自动撤销。'};
      }
      this.#store.finish(id,outcome.status,outcome.data,outcome.error,logs,outcome.reason??(outcome.status==='timed_out'?'execution-timed-out':null),outcome.artifactDigest);this.#notify();
    }catch(e){
      // Keep the unfinished row for restart recovery if SQLite could not persist.
      console.error('无法保存任务终态',id,e.message);
    }finally{
      this.#active.delete(scope);this.#items.delete(id);this.#kick();
    }
  }
}
