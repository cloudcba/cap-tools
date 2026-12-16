import test from 'node:test';
import assert from 'node:assert/strict';
import {pluginCliExample} from '../app/plugin-cli-example.mjs';

test('copied PowerShell example reuses proper quoting and is safe to paste as a block',()=>{
  const options={platform:'win32',cliPath:"C:\\Tools's Folder\\cap-tools.mjs",cliRuntimePath:"C:\\Tools's Folder\\node.exe",dataDir:"C:\\Work 台"};
  const example=pluginCliExample(options,'local.table-compare',{id:'clean-managed',mode:'csv-file'},{csvFile:"D:\\sample $x's.csv",paramsFile:"D:\\param $y'z.json"});
  assert.match(example,/PowerShell 7/);
  assert.ok(example.includes("Get-Content -LiteralPath 'D:\\param $y''z.json' -Raw -Encoding utf8 | & 'C:\\Tools''s Folder\\node.exe'"));
  assert.ok(example.includes("validate local.table-compare clean-managed --csv-file 'D:\\sample $x''s.csv'"));
  assert.match(example,/^# .* run local\.table-compare .* --request-id [a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/m);
  assert.doesNotMatch(example,/^(?!#).* run local\.table-compare /m);
  assert.throws(()=>pluginCliExample(options,'local.workflow',{id:'process',mode:'workflow-only'}),/不支持/);
  assert.throws(()=>pluginCliExample(options,'local.ui',{id:'process',mode:'desktop-only'}),/不支持/);
  assert.throws(()=>pluginCliExample(options,'local.tool',{id:'format',mode:'standalone'},{paramsFile:'one\ntwo'}),/无效/);
});
