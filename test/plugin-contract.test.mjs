import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAutomation,automationPorts,matchHandoff } from '../app/plugin-contract.mjs';
import { run as normalize } from '../examples/json-normalizer/main.mjs';
import { run as profile } from '../examples/json-health/main.mjs';

const records={properties:{x:{type:'array'}},required:['x']};
const text={properties:{t:{type:'string'}},required:['t']};
const port={field:'x',type:'example.orders',version:1};

test('versioned endpoints must use a required object or array and cannot mix legacy fields',()=>{
  assert.doesNotThrow(()=>validateAutomation({outputContract:port},text,records,true));
  assert.doesNotThrow(()=>validateAutomation({inputContract:port},records,text,true));
  for(const a of [{outputContract:{...port,version:0}},{outputContract:{...port,version:'1'}},{outputContract:{...port,type:'unqualified'}},
    {outputContract:{...port,field:'t'}},{outputContract:port,media:'json-text'},{inputContract:null}]){
    assert.throws(()=>validateAutomation(a,text,records,true),/产物字段和协议/);
  }
  assert.throws(()=>validateAutomation({outputContract:port},text,{...records,required:[]},true),/协议/);
  assert.throws(()=>validateAutomation({outputContract:port},text,records,false),/无交互权限/);
  assert.throws(()=>matchHandoff(automationPorts({outputContract:port}),{input:'t',media:'json-text'}),/不能与旧文本/);
});

test('structured examples preserve false and zero, reject lossy integers and duplicate names, and leave text formatting unchanged',async()=>{
  const input='[{"qty":0,"verified":false,"note":null},{"qty":2.5,"verified":true,"note":" "}]';
  const {records}=await normalize({source:input});
  assert.deepEqual(records,JSON.parse(input));
  const structured=await profile({documents:records});
  assert.deepEqual(structured,await profile({text:input}));assert.equal(structured.missing,2);
  await assert.rejects(normalize({source:'[{"a":1,"\\u0061":2}]'}),/重复/);
  await assert.rejects(normalize({source:'[{"a":9007199254740993}]'}),/安全范围/);
  await assert.rejects(normalize({source:'[{"a":1e999}]'}),/安全范围/);
  await assert.rejects(normalize({source:'[true]'}),/对象数组/);
  assert.match((await normalize({text:'{"id":9007199254740993,"id":1}'})).formatted,/9007199254740993/);
});
