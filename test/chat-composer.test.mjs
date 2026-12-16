import test from 'node:test';
import assert from 'node:assert/strict';
import {mentionAnchor,findReferences} from '../renderer/chat-composer.js';

const typing={inputType:'insertText',data:'@'};
test('typing @ at an empty boundary opens a reference without affecting email, paste or IME',()=>{
  assert.equal(mentionAnchor('@',1,1,typing),0);
  assert.equal(mentionAnchor('核对 @',4,4,typing),3);
  assert.equal(mentionAnchor('核对 @此处',4,4,typing),3);
  assert.equal(mentionAnchor('mail@',5,5,typing),null);
  assert.equal(mentionAnchor('@',1,1,{...typing,inputType:'insertFromPaste'}),null);
  assert.equal(mentionAnchor('@',1,1,{...typing,isComposing:true}),null);
  assert.equal(mentionAnchor('@abc',1,3,typing),null);
});
test('reference search matches name and version without conflating draft and release',()=>{
  const draft={kind:'draft',name:'Excel 清洗',version:'2.0.0'};
  const release={kind:'plugin',name:'Excel 清洗',version:'1.0.0'};
  const entries=[draft,release];
  assert.deepEqual(findReferences(entries,'ｅｘｃｅｌ   ２.０'),[draft]);
  assert.deepEqual(findReferences(entries,'清洗','plugin'),[release]);
  assert.deepEqual(findReferences(entries,'草稿'),[draft]);
  assert.deepEqual(findReferences(entries,'缺货'),[]);
});
