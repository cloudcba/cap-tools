import {describeScheduleTiming} from './local-calendar.mjs';
const keyPattern=/^[a-z][a-z0-9-]{0,30}$/;
const taskId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function taskDirectory(targets){
  const adapters=new Map();
  for(const t of targets){
    if(t?.apiVersion!==1||typeof t.kind!=='string'||!keyPattern.test(t.kind)||adapters.has(t.kind)||
      typeof t.tasks!=='function'||typeof t.history!=='function')throw Error('无效或重复的任务目标');
    adapters.set(t.kind,Object.freeze({kind:t.kind,tasks:t.tasks,history:t.history}));
  }
  const mark=(kind,rows)=>rows.map(row=>({...row,kind}));
  return Object.freeze({
    kinds:()=>[...adapters.keys()],
    list(){
      const tasks=[],history=[];
      for(const t of adapters.values()){
        tasks.push(...mark(t.kind,t.tasks()));
        history.push(...mark(t.kind,t.history()));
      }
      history.sort((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt));
      return {tasks,runs:history.slice(0,40)};
    },
    history(kind,id){
      if(typeof id!=='string'||!taskId.test(id))throw Error('任务编号无效');
      const target=adapters.get(kind);
      if(!target)throw Error('未知的任务类型');
      return mark(target.kind,target.history(id));
    }
  });
}
const commandRun=x=>({
  id:x.id,scheduleId:x.schedule,scheduleName:x.target,status:x.status,trigger:x.source==='desktop'?'manual':'schedule',
  startedAt:x.started,finishedAt:x.ended??null,scheduledFor:x.scheduledFor??null,scheduleReason:x.scheduleReason??null,failureCode:x.failure_code??null,error:x.note,step:x.step
});
export function desktopTaskDirectory(scriptSchedules,automation){
  return taskDirectory([
    {apiVersion:1,kind:'script',tasks:()=>scriptSchedules.list(),history:id=>id?scriptSchedules.recent(id,32):scriptSchedules.recent()},
    {apiVersion:1,kind:'plugin',tasks:()=>automation.commandPlans(),history:id=>automation.commandPlanRuns(id??null).map(commandRun)}
  ]);
}
// The directory is deliberately read-only. Execution and enabling still go
// through the concrete target, its native confirmation and its own queue/lease.
export {describeScheduleTiming};
