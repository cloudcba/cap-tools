import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp, readFile, rm, writeFile, readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {guideName, loadGuide, saveGuide} from '../app/guide.mjs';
import {guideBlocks} from '../renderer/guide.js';

const source = fileURLToPath(new URL('../docs/agent-guide.md',import.meta.url));
test('bundled guide contains current and planned work with visible headings, tables and a valid manifest',async()=>{
  const data=await loadGuide(source), blocks=guideBlocks(data);
  const heading=blocks.filter(x=>x.type==='heading').map(x=>x.text);
  assert.ok(heading.some(x=>x.includes('哪些已经做了')));
  assert.ok(heading.some(x=>x.includes('宿主待办')));
  const manifest=blocks.filter(x=>x.type==='code').map(x=>x.text).find(x=>x.startsWith('{'));
  assert.equal(JSON.parse(manifest).ui.entry,'ui/index.html');
  const tables=blocks.filter(x=>x.type==='table');
  assert.ok(tables.length>=3);
  assert.ok(tables.every(t=>t.rows.every(row=>row.length===t.head.length)));
});
test('the built-in and downloadable guide describes the current workshop and permission boundaries',async()=>{
  const data=await loadGuide(source);
  for(const label of ['从已有插件升级','打开开发对话','打开目录并复制说明','校验并进入验收','导出候选 ZIP','发布到本机']){
    assert.ok(data.includes(label),label);
  }
  assert.match(data,/绑定不等于授权/);
  assert.match(data,/内部对话不能覆盖或删除已有文件/);
  assert.doesNotMatch(data,/实际开发仍走前述工坊与外部 Codex 流程/);
});
test('guide preview does not consume unknown syntax as blocks or skip malformed lines',()=>{
  assert.deepEqual(guideBlocks('# 标题\r\n\r\n普通文字\r\n第二行\r\n<html>raw</html>'),[
    {type:'heading',depth:1,text:'标题'},{type:'paragraph',text:'普通文字\n第二行\n<html>raw</html>'}
  ]);
  assert.deepEqual(guideBlocks('```js\nabc'),[{type:'code',text:'abc'}]);
});
test('download preserves exact Markdown bytes; cancellation and duplicate name never overwrite',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cap-guide-download-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  assert.equal(await saveGuide(source,async()=>null),false);
  assert.deepEqual(await readdir(dir),[]);
  const path=join(dir,'中文 文件.md');
  assert.equal(await saveGuide(source,async name=>{assert.equal(name,guideName);return path;}),true);
  assert.deepEqual(await readFile(path),await readFile(source));
  await writeFile(path,'previous content');
  await assert.rejects(()=>saveGuide(source,async()=>path),/未覆盖/);
  assert.equal(await readFile(path,'utf8'),'previous content');
  await assert.rejects(()=>saveGuide(source,async()=>join(dir,'not-markdown.txt')),/\.md/);
});
test('only the host page receives guide endpoints',async()=>{
  const host=await readFile(new URL('../app/host-preload.cjs',import.meta.url),'utf8');
  const plugin=await readFile(new URL('../app/plugin-preload.cjs',import.meta.url),'utf8');
  assert.match(host,/guide-read/);assert.match(host,/guide-save/);
  assert.doesNotMatch(plugin,/guide-read|guide-save/);
});
