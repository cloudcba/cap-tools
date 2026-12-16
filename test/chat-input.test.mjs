import test from 'node:test';
import assert from 'node:assert/strict';
import {bindChatSend} from '../renderer/chat-input.js';

function mount(){
  const input=new EventTarget();
  let sends=0;
  bindChatSend(input,()=>sends++);
  return {input,sends:()=>sends,key({handled=false,...overrides}={}){
    const event=Object.assign(new Event('keydown',{cancelable:true}),{key:'Enter'},overrides);
    if(handled)event.preventDefault();
    return input.dispatchEvent(event);
  }};
}
test('Enter submits once; Shift + Enter and other keys preserve editing',()=>{
  const {key,sends}=mount();
  assert.equal(key({shiftKey:true}),true);
  assert.equal(key({altKey:true}),true);
  assert.equal(key({key:'a'}),true);
  assert.equal(sends(),0);
  assert.equal(key(),false);
  assert.equal(key({repeat:true}),false);
  assert.equal(sends(),1);
  assert.equal(key({ctrlKey:true}),false);
  assert.equal(key({metaKey:true}),false);
  assert.equal(sends(),3);
});
test('IME owns composing Enter and Chromium commit key; next deliberate Enter still sends',()=>{
  const {input,key,sends}=mount();
  input.dispatchEvent(new Event('compositionstart'));
  assert.equal(key(),true);
  input.dispatchEvent(new Event('compositionend'));
  assert.equal(key({isComposing:true}),true);
  assert.equal(key({keyCode:229}),true);
  assert.equal(sends(),0);
  assert.equal(key(),false);
  assert.equal(sends(),1);
});
test('focus loss clears composition and handled events do not trigger another send',()=>{
  const {input,key,sends}=mount();
  input.dispatchEvent(new Event('compositionstart'));
  input.dispatchEvent(new Event('blur'));
  assert.equal(key({handled:true}),false);
  assert.equal(sends(),0);
  assert.equal(key(),false);
  assert.equal(sends(),1);
});
