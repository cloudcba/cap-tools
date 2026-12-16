import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getScriptDraft,getSqlDraft } from '../renderer/chat-code.js';

test('only a single, complete, labelled Python/JavaScript code fence can be handed off',()=>{
  assert.deepEqual(getScriptDraft('Use this:\n```python\nprint(1)\n```\nDone'),{kind:'python',source:'print(1)\n'});
  assert.deepEqual(getScriptDraft('~~~js\r\nconsole.log(1)\r\n~~~~'),{kind:'javascript',source:'console.log(1)\r\n'});
  for(const invalid of ['```sh\nhello\n```','```js\nhello','```js\n\n```','```js\na\n```\n```python\nb\n```','````js\na\n```'])
    assert.equal(getScriptDraft(invalid),null);
});

test('SQL cards recognize one labelled closed fence without collecting multiple candidates',()=>{
  assert.equal(getSqlDraft('只起草：\n~~~sql\nSELECT 1;\n~~~'),'SELECT 1;\n');
  assert.equal(getSqlDraft(' ```SQL\nSELECT qty FROM orders\n```'),'SELECT qty FROM orders\n');
  for(const invalid of [null,'```sql\nSELECT 1','```sql\nSELECT 1\n```\n```sql\nSELECT 2\n```','```python\nprint(1)\n```'])
    assert.equal(getSqlDraft(invalid),null);
});
