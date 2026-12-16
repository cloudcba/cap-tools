import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {decodeChatAttachment,readChatAttachment} from '../app/chat-attachment.mjs';
import {maxChatAttachmentBytes,pastedFiles,readPastedTextFile} from '../renderer/chat-file-paste.js';

test('native picker and pasted file bytes use the same UTF-8 policy',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cap-chat-attach-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const name='订单.CSV',bytes=Buffer.from('订单,数量\nA,2\n');
  const file=join(root,name);
  await writeFile(file,bytes);
  assert.deepEqual(await readChatAttachment(file),decodeChatAttachment(name,bytes));
  assert.equal(decodeChatAttachment('README.md',bytes).text,'订单,数量\nA,2\n');
  for(const x of ['../note.txt','C:\\note.txt','/home/note.txt','x\u202enote.txt','picture.png','表格.xlsx','.env']){
    assert.throws(()=>decodeChatAttachment(x,bytes),/仅支持/);
  }
  assert.throws(()=>decodeChatAttachment('c.txt',[]),/24 KB/);
  assert.throws(()=>decodeChatAttachment('c.txt',Buffer.from([0xff])),/UTF-8/);
  assert.throws(()=>decodeChatAttachment('c.txt',Buffer.from([0x00])),/纯文本/);
  assert.equal(decodeChatAttachment('a.txt',Buffer.alloc(maxChatAttachmentBytes,0x61)).text.length,maxChatAttachmentBytes);
  const bad=join(root,'long.txt');
  await writeFile(bad,Buffer.alloc(maxChatAttachmentBytes+1,0x61));
  await assert.rejects(readChatAttachment(bad),/24 KB/);
  const folder=join(root,'directory.txt');await mkdir(folder);
  await assert.rejects(readChatAttachment(folder),/普通文本文件/);
});

test('paste reads one actual File, not text or file URLs, and sizes are checked before reading',async()=>{
  const file=new File(['脚本说明'],'用法.txt',{type:'text/plain'});
  const item={kind:'file',getAsFile:()=>file};
  const list=pastedFiles({files:[],items:[{kind:'string',getAsFile(){throw Error('text must not be read');}},item]});
  assert.deepEqual(list,[file]);
  assert.deepEqual(pastedFiles({files:[file],items:[item]}),[file]);
  assert.deepEqual(pastedFiles({types:['text/plain','text/uri-list'],getData:()=>{throw Error('path must not be read');}}),[]);
  const {name,bytes}=await readPastedTextFile(list);
  assert.deepEqual(decodeChatAttachment(name,bytes),{name:'用法.txt',text:'脚本说明'});
  await assert.rejects(readPastedTextFile([file,file]),/一个文件/);
  await assert.rejects(readPastedTextFile([{size:maxChatAttachmentBytes+1,arrayBuffer(){throw Error('must not read');}}]),/24 KB/);
});
