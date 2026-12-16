import { writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

const tags=/^[a-z0-9][a-z0-9.-]{0,64}$/;
const ver=/^\d{1,18}\.\d{1,18}\.\d{1,18}(?:-[a-z0-9.-]{1,20})?$/i;
const states=new Set(['queued','starting','running','stopping','succeeded','failed','cancelled','timed_out','interrupted','skipped']);
const stages=new Set(['validate','review','acceptance','sample','export','publish','preview']);
const codes=new Set(['ok','not-completed','draft-invalid','review-unavailable','sample-failed','acceptance-failed','export-failed','publish-blocked','preview-failed']);
const stamp=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x)?x:null;
const name=x=>typeof x==='string'&&tags.test(x)?x:null;
const version=x=>typeof x==='string'&&ver.test(x)?x:null;

export function diagnosticReport({host,platform,architecture,run,draft,now=new Date()}){
  const data={version:1,generated:now.toISOString(),host:{version:version(host),
    platform:['darwin','win32','linux'].includes(platform)?platform:'other',
    architecture:['arm64','x64','ia32','arm'].includes(architecture)?architecture:'other'}};
  if(run){
    const status=states.has(run.status)?run.status:'unknown', started=stamp(run.started), begun=stamp(run.begun_at), ended=stamp(run.ended);
    const phase=begun?'execution':status==='queued'?'queue':'before-execution';
    const summary={failed:begun?'script-or-runtime-failed':'preflight-or-startup-failed',timed_out:'execution-timed-out',
      interrupted:'previous-session-interrupted',cancelled:'run-cancelled',succeeded:'ok'}[status]??'not-completed';
    data.run={plugin:name(run.plugin_id),version:version(run.version),command:name(run.command),status,phase,summary,started,ended};
  }
  if(draft){
    const r=draft.latest;
    data.draft={plugin:name(draft.plugin),version:version(draft.version),baseVersion:version(draft.baseVersion),
      latest:r?{stage:stages.has(r.stage)?r.stage:null,result:['ok','failed','cancelled'].includes(r.result)?r.result:null,
        code:codes.has(r.code)?r.code:null,at:stamp(r.at)}:null};
  }
  return data;
}
export async function saveDiagnostic(report,choose){
  const path=await choose('Cap-Tools-diagnostic.json');
  if(!path)return false;
  if(typeof path!=='string'||!isAbsolute(path)||!path.toLowerCase().endsWith('.json'))throw Error('请选择绝对路径下的 JSON 文件');
  try{await writeFile(path,JSON.stringify(report,null,2)+'\n',{mode:0o600,flag:'wx'});}
  catch(e){if(e.code==='EEXIST')throw Error('同名文件已存在，未覆盖');throw e;}
  return true;
}
