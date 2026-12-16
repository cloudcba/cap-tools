// Only fixed lifecycle events cross into the renderer or the local database.
const steps=new Set(['request','codex_handshake','catalog_ready','thread_ready','turn_ready','http_ok','first_text','stop_requested',
  'agent_enabled','agent_running','agent_executed','agent_created','agent_read','completed','stopped','timed_out','incomplete','failed','storage_failed']);

export function noteChatActivity(row,step){
  if(!steps.has(step)||row.activity.some(event=>event.step===step))return;
  row.activity.push({step,ms:Math.max(row.activity.at(-1)?.ms??0,Math.round(performance.now()-row.activityStart))});
}

export function readChatActivity(value){
  try{
    const events=JSON.parse(value);
    if(!Array.isArray(events)||events.length>steps.size)return [];
    return events.flatMap(event=>event&&steps.has(event.step)&&Number.isSafeInteger(event.ms)&&event.ms>=0?
      [{step:event.step,ms:event.ms}]:[]);
  }catch{return [];}
}
