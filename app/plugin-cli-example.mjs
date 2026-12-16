import {randomUUID} from 'node:crypto';
import {agentCliCommand,quoteCliArg} from '../renderer/agent-quickstart.js';

export function pluginCliExample(options,plugin,command,{csvFile,paramsFile='params.json',sample}={}){
  if(!command||!['standalone','csv-file'].includes(command.mode))throw Error('该命令不支持 CLI 单独调用');
  const ps=options.platform==='win32',csv=command.mode==='csv-file';
  const quote=arg=>quoteCliArg(arg,options.platform);
  const args=[plugin,command.id,...(csv?['--csv-file',csvFile??'./sample.csv']:[])];
  const example=action=>agentCliCommand(options,[action,...args,...(action==='run'?['--request-id',randomUUID()]:[])]);
  const supplied=sample===undefined?null:quote(JSON.stringify(sample));
  const input=quote(paramsFile);
  const withInput=cmd=>ps?(supplied??('Get-Content -LiteralPath '+input+' -Raw -Encoding utf8'))+' | '+cmd:
    supplied===null?cmd+' < '+input:"printf '%s\\n' "+supplied+' | '+cmd;
  return [
    '# '+(ps?'PowerShell 7':'macOS / Linux 终端')+'。保持 Cap Tools 运行，并使用同一系统账户。',
    '# 确认全局和单插件 CLI 开关已开启，且命令当前版本已授权。',
    ...(csv?['# 将 CSV 路径替换为本机非空 UTF-8 文件（最多 200000 字节）；不要在 JSON 里重复传文件字段。']:[]),
    ...(supplied===null?['# 先根据 describe 输出准备参数 JSON 对象（UTF-8 文件），或替换参数文件路径。']:[]),
    agentCliCommand(options,['describe',plugin,command.id]),
    withInput(example('validate')),
    '# 校验后按需取消下一行注释执行。恢复同一次提交用原 ID；发起新运行时请重新复制示例。',
    '# '+withInput(example('run'))
  ].join('\n');
}
