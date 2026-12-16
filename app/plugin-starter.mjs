import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export const starterModes=Object.freeze(['ui','cli']);
export function assertStarterMode(mode){
  if(!starterModes.includes(mode))throw Error('模板必须是 ui（仅界面）或 cli（界面 + CLI）');
}
const cases=[
  {id:'valid-json',command:'format',input:{text:'{"数量":2}'},expect:{formatted:'{\n  "数量": 2\n}'}},
  {id:'invalid-json',command:'format',input:{text:'{'},reject:true}
];
const encode=value=>JSON.stringify(value,null,2)+'\n';
export async function configureStarter(root,manifest,mode){
  assertStarterMode(mode);
  const command=manifest.commands.find(x=>x.id==='format');
  if(!command)throw Error('入门模板缺少 format 命令');
  if(mode==='cli')command.automation={};
  else delete command.automation;
  const guide=[
    '# '+manifest.name,'',
    '- 插件 ID：`'+manifest.id+'`。目标版本：`'+manifest.version+'`。',
    '- 类型：'+(mode==='cli'?'界面 + CLI（安装后默认可调用，可在插件详情关闭）':'仅界面（未开放 CLI）')+'。',
    '- 宿主：Cap Tools 0.3.0 开发基线，插件 Host API v1、页面 API v1。无额外 Python 或 npm 依赖。',
    '',
    '## 导入与试用','',
    '在 Cap Tools「插件管理 → 导入插件」选择 ZIP 或插件目录。ZIP 根目录必须直接包含 plugin.json；不要直接在浏览器打开 HTML。',
    '打开工具，输入 `{"数量":2}`，点「格式化」，预期结果为带缩进的 JSON，数量仍为 2。输入单独的 `{`，预期提示 JSON 格式无效。',
    '命令 `format` 接收 `{"text":"…","indent":2}`（indent 可省略，支持 2 或 4），返回 `{"formatted":"…"}`。不修改文件、不联网。',
    '',
    ...(mode==='cli'?['## 本机 CLI（可选）','',
      '先在「开放 CLI」开启本机 CLI，并对当前版本的 format 命令授权；开发或导入模板不会自动授权。',
      '使用界面复制的本机 CLI 路径：先用 `doctor --json` 检查连接，再用 `describe '+manifest.id+' format` 看参数。',
      '随后把 `{"text":"[]"}` 从 stdin 传给 `run '+manifest.id+' format --wait 15`，预期结果是 `{"formatted":"[]"}`。用运行 ID 查询 status/result，不要更换 ID 重试。','']:[]),
    '## 验收与升级','',
    'acceptance.json 包含成功和预期失败用例。更改功能时请保持已交付版本的回归用例，添加自己的合成样例。',
    '交付前在干净工作台验证实际 ZIP。升级保留插件 ID 并提升版本，不覆盖同版本；CLI 授权按新版本重新确认。',''
  ].join('\n');
  await writeFile(join(root,'plugin.json'),encode(manifest));
  await writeFile(join(root,'README.md'),guide);
  await writeFile(join(root,'acceptance.json'),encode({cases}));
}
