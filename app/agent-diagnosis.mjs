import {writeFile} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {diagnosticReport} from './diagnostics.mjs';

const hints=Object.freeze({
  'plugin-integrity':'核对这版插件包是否被改动、文件是否齐全，或与登记的摘要不一致。',
  'runtime-unavailable':'核对运行环境、依赖和宿主版本；独立 Python 环境应从锁定依赖准备。',
  'preflight':'核对插件版本、参数权限和文件选择；不要从排查资料推测用户实际输入。',
  'runner':'检查运行器启动、协议握手和进程退出情况。',
  'script':'先用合成数据复现，检查此版本指令和输入输出契约。',
  'result-rejected':'脚本可能已经写入文件或数据库；先核对结果，再检查输出结构为什么不符合契约。',
  'cleanup-unconfirmed':'先人工核对关联进程和业务结果；不要重跑或继续后续步骤。',
  'blocked-by-interruption':'本任务未启动；应先确认上一任务的关联进程和结果。',
  'previous-session-interrupted':'宿主退出时结果未确认；先核对业务是否已经执行。',
  'execution-timed-out':'区分依赖启动、脚本阻塞和输入规模；先核对外部写入，不要自动重跑。'
});
export const diagnosable=['failed','timed_out','interrupted'];
export const failureCodes=Object.freeze(Object.keys(hints));
const stageNote=Object.freeze({
  'plugin-integrity':'插件文件校验未通过，脚本未启动',
  'runtime-unavailable':'运行环境未就绪，脚本未启动',
  preflight:'运行准备失败，请检查插件授权、版本或输入参数',
  runner:'运行器未能确认正常结果，请核对是否已发生业务操作',
  script:'插件执行失败，已发生的业务操作不会自动撤销',
  'result-rejected':'插件已执行，但输出不符合约定；重跑前请先核对实际结果',
  'cleanup-unconfirmed':'关联进程未确认停止，请核对进程与业务结果',
  'blocked-by-interruption':'本步骤未启动，请先核对前序任务的进程与业务结果',
  'previous-session-interrupted':'宿主退出时结果未确认，请先核对实际结果',
  'execution-timed-out':'运行超时，已发生的业务操作不会自动撤销'
});
export const failureSummary=code=>failureCodes.includes(code)?stageNote[code]:null;
const safeDigest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)?x:null;

export function agentDiagnosis({run,release,host,platform,architecture,now}){
  if(!run||!diagnosable.includes(run.status))throw Error('仅可交接失败、超时或中断的插件记录');
  const report=diagnosticReport({run,host,platform,architecture,now});
  const code=Object.hasOwn(hints,run.failure_code)?run.failure_code:
    run.status==='timed_out'?'execution-timed-out':null;
  const runtime=['javascript','python'].includes(release?.runtime)?release.runtime:null;
  return [
    '# Cap Tools 插件故障排查',
    '',
    '请先只读分析以下记录。给出可验证的原因、需要补充的证据和最小复现步骤。无法确定原因时，请说明还缺什么，不要猜测或宣称已修复。',
    '',
    '- 核对准确版本，不把当前版本当成发生故障的版本。优先使用合成样例和隔离开发区。',
    '- 未经用户明确确认，不要重跑原任务、写入业务数据、修改正式插件或发布。脚本报错不代表操作已回滚。',
    '- 如需用户提供日志或样例，请先说明用途并请用户脱敏；不要索取密钥或完整业务文件。',
    '',
    '## 建议优先检查',
    '',
    code?hints[code]:'这是旧记录或缺少结构化原因。按阶段排查，必要时请用户补充一小段脱敏信息。',
    '',
    '## 脱敏运行信息',
    '',
    '```json',
    JSON.stringify({...report,run:{...report.run,reason:code,runtime,digest:safeDigest(release?.digest)}},null,2),
    '```',
    ''
  ].join('\n');
}
export async function saveAgentDiagnosis(markdown,choose){
  const path=await choose('Cap-Tools-plugin-triage.md');
  if(!path)return false;
  if(typeof path!=='string'||!isAbsolute(path)||!path.toLowerCase().endsWith('.md'))throw Error('请选择 Markdown 文件');
  try{await writeFile(path,markdown,{mode:0o600,flag:'wx'});}
  catch(e){if(e.code==='EEXIST')throw Error('同名文件已存在，未覆盖');throw e;}
  return true;
}
