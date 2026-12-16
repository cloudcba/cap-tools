import test from 'node:test';
import assert from 'node:assert/strict';
import {agentCliCommand,agentQuickstart} from '../renderer/agent-quickstart.js';
import {execFileSync} from 'node:child_process';
test('quickstart shows live discovery, does not include sample unless authorized, and never contains a credential',()=>{
  const options={cliPath:"C:\\Apostrophe's Folder\\cap-tools.mjs",dataDir:'C:\\Workbench',platform:'win32'};
  const first=agentQuickstart(options);
  assert.match(first,/PowerShell 7/);assert.match(first,/node 'C:\\Apostrophe''s Folder\\cap-tools\.mjs'/);
  assert.match(first,/doctor --json/);
  assert.doesNotMatch(first,/--request-id/);
  assert.match(first,/discover local\.json-health/);
  assert.doesNotMatch(first,/run local\.json-health/);
  assert.match(agentQuickstart(options,{sampleVersion:'1.1.2'}),/run local\.json-health profile-json --expect-version 1\.1\.2/);
  assert.throws(()=>agentCliCommand({...options,dataDir:'line\nbreak'}),/路径无效/);
});
test('POSIX copy commands preserve shell characters in paths and pass valid synthetic JSON via stdin',{skip:process.platform==='win32'},()=>{
  const options={cliPath:"x 'quoted' `$HOME`",dataDir:"/a/$HOME ' dir",platform:'linux'};
  const snippet=agentQuickstart(options,{sampleVersion:'1.1.2'}).split('\n').find(line=>line.startsWith('printf '));
  const stage='showargs(){ printf "%s\\n" "$@"; cat; };\n'+snippet.replace('| node ','| showargs ');
  const lines=execFileSync('sh',['-c',stage],{encoding:'utf8'}).trimEnd().split('\n');
  assert.deepEqual(lines.slice(0,7),[options.cliPath,'--data-dir',options.dataDir,'--json','validate','local.json-health','profile-json']);
  assert.deepEqual(JSON.parse(lines[7]),{text:'[{"order":"SO-1","qty":2},{"order":"SO-2","qty":null}]'});
});

test('installed Windows CLI uses quoted private executable, not PATH or a system prerequisite',()=>{
  const options={cliPath:"C:\\工作 台's\\resources\\cli\\cap-tools.mjs",
    cliRuntimePath:"C:\\工作 台's\\resources\\cli\\runtime\\node.exe",dataDir:'D:\\验收 目录',platform:'win32'};
  assert.equal(agentCliCommand(options),"& 'C:\\工作 台''s\\resources\\cli\\runtime\\node.exe' 'C:\\工作 台''s\\resources\\cli\\cap-tools.mjs' --data-dir 'D:\\验收 目录' doctor --json");
  assert.doesNotMatch(agentQuickstart(options,{sampleVersion:'1.1.2'}),/^node |node --version/m);
  assert.match(agentQuickstart(options,{sampleVersion:'1.1.2'}),/无需另外安装 Node\.js/);
  assert.throws(()=>agentCliCommand({...options,cliRuntimePath:'bad\nvalue'}),/路径无效/);
});

test('older or unconfirmed example never generates a command that runs it',()=>{
  const opts={cliPath:'/example/cli.mjs',dataDir:'/example profile',platform:'darwin'};
  const fallback=agentQuickstart(opts,{sampleVersion:'1.1.2-beta'});
  assert.match(fallback,/未确认随附示例/);
  assert.match(fallback,/BRIDGE_NOT_CONNECTED 不能判断/);
  assert.doesNotMatch(fallback,/run local\.json-health/);
});
