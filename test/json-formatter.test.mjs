import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {run} from '../examples/json-formatter/main.mjs';
import {createPlugin} from '../tools/create-plugin.mjs';
import {Catalog, inspect} from '../app/catalog.mjs';
import {RunQueue} from '../app/queue.mjs';
import {setTimeout as delay} from 'node:timers/promises';

const example=resolve(import.meta.dirname,'../examples/json-formatter');
async function temporary(t){
  const dir=await mkdtemp(join(tmpdir(),'cap-json-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
test('preserves large/exponential numbers, duplicate keys, lexemes and order',async()=>{
  const raw=String.raw`{"20":9007199254740993,"1":1e+999,"雪":"a\u002Fb","20":-0,"esc":"a\"b","arr":[{},[true,null]]}`;
  const {formatted}=await run({text:raw,indent:4});
  assert.equal(formatted.replace(/\n +|\n/g,'').replace(/: /g,':'),raw);
  assert.match(formatted,/\n    "20": 9007199254740993,/);
  assert.deepEqual(JSON.parse(formatted),JSON.parse(raw));
});
test('supports top-level scalar and empty containers, refuses invalid JSON and oversized nesting',async()=>{
  for(const text of ['false','1e-95','"a b"', '[]','{}'])assert.equal((await run({text})).formatted,text);
  await assert.rejects(()=>run({text:'{\n "password": "do-not-leak",\n}'}),e=>e.message.includes('JSON 格式无效')&&!e.message.includes('do-not-leak'));
  await assert.rejects(()=>run({text:'['.repeat(81)+'0'+']'.repeat(81)}),/嵌套太深/);
  await assert.rejects(()=>run({text:' '.repeat(64000)+'0'}),/64,000/);
  await assert.rejects(()=>run({text:'[]',indent:3}),/缩进/);
});
test('third plugin imports and supplies a run to unchanged host catalog, validators and queue',async t=>{
  const dir=await temporary(t), store=await new Catalog(dir).open();
  t.after(()=>store.db.close());
  const plugin=await store.import(example);
  const root=store.entry(plugin.id,plugin.active), pack=await inspect(root);
  const cmd=pack.commands.get('format'), input={text:'{"ok":true}'};
  assert.equal(cmd.inputValidator(input),true);
  assert.equal(input.indent,2);
  assert.equal(cmd.inputValidator({text:'false',indent:3}),false);
  const queue=new RunQueue({store,run:async(data,job)=>{
    job.running();
    const entry=await import(pathToFileURL(join(root,pack.manifest.runtime.entry)));
    const result=await entry.run(data);
    assert.equal(cmd.outputValidator(result),true);
    return {status:'succeeded',data:result};
  }});
  const id=queue.enqueue(plugin,'format',input);
  for(let i=0;i<40&&queue.size;i++)await delay(5);
  assert.equal(store.record(id).status,'succeeded');
  assert.equal(store.record(id).result.formatted,'{\n  "ok": true\n}');
});
test('template produces an independently installable plugin and cannot overwrite an existing directory',async t=>{
  const dir=await temporary(t), dest=join(dir,'我的新插件');
  await assert.rejects(()=>createPlugin(dest,'bad/../id','失败示例'),/清单/);
  assert.equal(await createPlugin(dest,'test.new-tool','自定义工具'),dest);
  const pack=await inspect(dest);
  assert.equal(pack.manifest.id,'test.new-tool');
  assert.equal(pack.manifest.name,'自定义工具');
  assert.equal(pack.manifest.ui.entry,'ui/index.html');
  await writeFile(join(dest,'keep.txt'),'unchanged');
  await assert.rejects(()=>createPlugin(dest,'test.overwrite','不允许'),/目标目录已存在/);
  assert.equal(await readFile(join(dest,'keep.txt'),'utf8'),'unchanged');
});
