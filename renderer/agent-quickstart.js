// Explicit shell dialect. JSON.stringify is not shell escaping.
export function quoteCliArg(value,platform){
  if(typeof value!=='string'||/[\x00-\x1f\x7f]/.test(value))throw Error('CLI 参数无效。');
  return platform==='win32'?"'"+value.replaceAll("'","''")+"'":"'"+value.replaceAll("'","'\"'\"'")+"'";
}
export function agentCliCommand({cliPath,dataDir,platform,cliRuntimePath},tail='doctor --json'){
  const quote=value=>quoteCliArg(value,platform);
  if([cliPath,dataDir,...(cliRuntimePath===undefined?[]:[cliRuntimePath])].some(value=>typeof value!=='string'||!value||/[\x00-\x1f\x7f]/.test(value)))
    throw Error('本机 CLI 路径无效。');
  const runtime=cliRuntimePath===undefined?'node':(platform==='win32'?'& ':'')+quote(cliRuntimePath);
  return runtime+' '+quote(cliPath)+' --data-dir '+quote(dataDir)+' '+(Array.isArray(tail)?tail.map(arg=>/^[A-Za-z0-9_.-]+$/.test(arg)?arg:quote(arg)).join(' '):tail);
}
export const quickstartPlugin='local.json-health', quickstartCommand='profile-json';

export function agentQuickstart(options,{sampleVersion=null}={}){
  const win=options.platform==='win32';
  const cli=(...args)=>agentCliCommand(options,['--json',...args]);
  const info=[agentCliCommand(options),cli('list'),cli('discover',quickstartPlugin)];
  const sample=typeof sampleVersion==='string'&&/^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/.test(sampleVersion);
  const input=JSON.stringify({text:JSON.stringify([{order:'SO-1',qty:2},{order:'SO-2',qty:null}])});
  const pipe=(win?"'"+input+"'":"printf '%s\\n' '"+input+"'")+' | ';
  return [
    '请连接本机 Cap Tools。与桌面版在同一计算机和操作系统账户下运行。'+
      (options.cliRuntimePath?'安装版使用随附的 CLI 运行时，无需另外安装 Node.js。':'先确认 Node.js 22.13+；不需要 npm install。')+
      (win?'以下语法用于 PowerShell 7。':'以下语法用于 macOS/Linux 终端。'),
    '逐条执行并核对结果，不要把整段说明直接交给 shell。',
    ...(!options.cliRuntimePath?['node --version']:[]),...info,
    'BRIDGE_NOT_CONNECTED 不能判断是桌面未启动还是 CLI 已关闭。先确认本机 Cap Tools 正在运行，再让我检查「开放 CLI」开关。若收到 UPDATE_DESKTOP，请更新桌面端后重新复制。发现 PLUGIN_NOT_FOUND 时请让我安装随附示例；若插件已停用、插件 CLI 已关闭、命令被禁用或仅支持界面，报告原因并停止，不修改授权。',
    ...(sample?[
      '若 discover 确认 JSON 数据体检的独立命令可用，且版本仍为 '+sampleVersion+'，用以下仅含合成数据的示例；不读取业务文件、不创建计划。',
      cli('describe',quickstartPlugin,quickstartCommand),
      pipe+cli('validate',quickstartPlugin,quickstartCommand),
      '只有 describe 和 validate 返回预期版本、且 valid 为 true 才执行 run。先生成并保存一个小写 UUID v4，将以下命令中每个 RUN_UUID 替换成同一个值。',
      pipe+cli('run',quickstartPlugin,quickstartCommand,'--expect-version',sampleVersion,'--request-id','RUN_UUID','--wait','10'),
      cli('status','RUN_UUID'),
      cli('result','RUN_UUID'),
      '只有 status 为 succeeded、返回 result 且 plugin_versions 匹配才算成功；报告运行 ID、实际版本和报告摘要。超时或断线后先查 status/result，不要换新 ID 重跑。版本不匹配时停止并告诉我。'
    ]:['本次未确认随附示例可独立运行，只做发现与诊断。请告诉我缺少哪个条件，不要自动安装、启用或运行其他插件。']),
    '不查找或输出会话凭据，不自行授权、创建计划或发布插件。'
  ].join('\n');
}
