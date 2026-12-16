import {railLayout,railSizes} from '../renderer/nav-rail-policy.js';
// The workbench needs state, not log bodies, result filenames or plugin inputs.
export const activeRunStatuses = ['queued','starting','running','stopping'];
const OPEN_HISTORY_KEY='workbench:plugin-opens';
const OPEN_HISTORY_LIMIT=64;
function openedPlugins(db){
  const raw=db.prepare('SELECT value FROM settings WHERE key=?').get(OPEN_HISTORY_KEY)?.value;
  if(!raw||raw.length>24_000)return [];
  try{
    const rows=JSON.parse(raw);
    if(!Array.isArray(rows))return [];
    return rows.slice(0,OPEN_HISTORY_LIMIT).filter(row=>typeof row?.plugin_id==='string'&&
      typeof row.started==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.started))
      .map(({plugin_id,started})=>({plugin_id,started}));
  }catch{return [];}
}

// Called only after an installed plugin becomes the foreground page.
// Storage tracks plugin identity and ordering, never its parameters or results.
export function recordPluginOpen(db,id,version,clock=Date.now){
  if(!db.prepare('SELECT 1 FROM plugins WHERE id=? AND active=? AND enabled=1 AND removed_at IS NULL').get(id,version))return false;
  const opened=openedPlugins(db).filter(entry=>entry.plugin_id!==id);
  opened.unshift({plugin_id:id,started:new Date(clock()).toISOString()});
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(OPEN_HISTORY_KEY,JSON.stringify(opened.slice(0,OPEN_HISTORY_LIMIT)));
  return true;
}
export function workbenchActivity(db){
  const active=db.prepare(`SELECT id,plugin_id,version,command,status,started FROM runs
    WHERE status IN ('queued','starting','running','stopping') ORDER BY started,id`).all();
  const recent=db.prepare(`SELECT id,plugin_id,version,command,status,started FROM runs
    WHERE status NOT IN ('queued','starting','running','stopping') ORDER BY started DESC,id DESC LIMIT 8`).all();
  const ran=db.prepare(`SELECT r.plugin_id,MAX(r.started) AS started FROM runs r
    JOIN plugins p ON p.id=r.plugin_id WHERE p.removed_at IS NULL AND p.enabled=1
    GROUP BY r.plugin_id ORDER BY started DESC,r.plugin_id LIMIT 8`).all();
  const available=new Set(db.prepare('SELECT id FROM plugins WHERE enabled=1 AND removed_at IS NULL').all().map(row=>row.id));
  const opened=openedPlugins(db).filter(row=>available.has(row.plugin_id));
  const byPlugin=new Map(opened.map(row=>[row.plugin_id,row]));
  for(const row of ran){
    if(!byPlugin.has(row.plugin_id)||byPlugin.get(row.plugin_id).started<row.started)byPlugin.set(row.plugin_id,row);
  }
  const used=[...byPlugin.values()].sort((a,b)=>b.started.localeCompare(a.started)).slice(0,8);
  return {active,recent,used,resume:opened[0]?.plugin_id??null};
}
export const shellLayout=Object.freeze({expanded:railSizes.compact,collapsed:railSizes.icons,top:54});
export function pluginBounds(width,height,collapsed,focus=false,preferred=railSizes.compact){
  const x=focus?0:railLayout(preferred,collapsed,width).width,y=shellLayout.top;
  return {x,y,width:Math.max(1,width-x),height:Math.max(1,height-y)};
}
