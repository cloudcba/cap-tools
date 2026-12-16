import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,cp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inspect} from '../app/catalog.mjs';

test('SDK v1 loads an existing bundle and identifies unsupported compatibility fields',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cap-sdk-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await cp(new URL('../examples/json-normalizer/',import.meta.url),root,{recursive:true});
  const path=join(root,'plugin.json'), original=JSON.parse(await readFile(path,'utf8'));
  const valid=await inspect(root);
  assert.ok(valid.commands.has('format'));
  for(const [change,field] of [[{manifestVersion:2},'manifestVersion'],[{hostApi:'^2.0.0'},'hostApi'],[{ui:{...original.ui,apiVersion:2}},'ui.apiVersion']]){
    await writeFile(path,JSON.stringify({...original,...change}));
    await assert.rejects(inspect(root),error=>error.pluginPath==='plugin.json'&&error.message.includes(field));
  }
});
