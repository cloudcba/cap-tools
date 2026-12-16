// Quarantine only the affected plugin (including other versions of it). Keep
// the source run as a stable, stale-safe acknowledgement target.
export function installInterruptionProtection(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS run_interruptions(
    plugin_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id),
    reason TEXT NOT NULL CHECK(reason IN ('cleanup-unconfirmed','previous-session-interrupted')),
    recorded_at TEXT NOT NULL
  )`);
}

export function withInterruptionTransaction(db, operation) {
  if(db.isTransaction)return operation();
  db.exec('BEGIN IMMEDIATE');
  try{
    const result=operation();
    db.exec('COMMIT');
    return result;
  }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
}

function freezeSchedules(db) {
  if(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN ('auto_schedules','auto_flows')").get().count!==2)return;
  db.prepare(`UPDATE auto_schedules SET enabled=0,note=?
    WHERE enabled=1 AND flow IN (
      SELECT f.id FROM auto_flows f JOIN run_interruptions q ON
        q.plugin_id=CASE WHEN json_valid(f.first) THEN json_extract(f.first,'$.plugin') END OR
        q.plugin_id=CASE WHEN json_valid(f.second) THEN json_extract(f.second,'$.plugin') END
    )`).run('关联插件的进程和业务结果待核对，计划已暂停；核对后须手动启用');
}

export function storeInterruption(db, runId, reason, recordedAt) {
  db.prepare(`INSERT OR IGNORE INTO run_interruptions(plugin_id,run_id,reason,recorded_at)
    SELECT plugin_id,id,?,? FROM runs WHERE id=?`).run(reason,recordedAt,runId);
  freezeSchedules(db);
}

export function recoverInterruption(db, recordedAt) {
  db.prepare(`INSERT OR IGNORE INTO run_interruptions(plugin_id,run_id,reason,recorded_at)
    SELECT plugin_id,id,'previous-session-interrupted',? FROM runs
    WHERE status='running' OR (status='stopping' AND begun_at IS NOT NULL)
    ORDER BY started DESC,rowid DESC`).run(recordedAt);
  freezeSchedules(db);
}

export function readInterruption(db, pluginId) {
  if(typeof pluginId!=='string')return null;
  const record=db.prepare(`SELECT plugin_id AS pluginId,run_id AS runId,reason,recorded_at AS recordedAt
    FROM run_interruptions WHERE plugin_id=?`).get(pluginId);
  return record?{...record}:null;
}

export function clearInterruption(db, pluginId, runId) {
  // Also freeze here, before removing the last durable signal, in case a
  // schedule was modified while the plugin was isolated.
  freezeSchedules(db);
  return db.prepare('DELETE FROM run_interruptions WHERE plugin_id=? AND run_id=?').run(pluginId,runId).changes===1;
}
