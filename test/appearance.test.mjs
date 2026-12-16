import test from 'node:test';
import assert from 'node:assert/strict';
import {readTheme,saveTheme} from '../app/appearance.mjs';

test('appearance defaults to system, persists valid themes, and rejects invalid values',()=>{
  const settings=new Map();
  const catalog={getSetting:key=>settings.get(key),setSetting:(key,value)=>settings.set(key,value)};
  assert.equal(readTheme(catalog),'system');
  for(const mode of ['dark','light','system']){
    assert.equal(saveTheme(catalog,mode),mode);assert.equal(readTheme(catalog),mode);
  }
  assert.throws(()=>saveTheme(catalog,{mode:'dark'}),/不支持/);
  assert.equal(readTheme(catalog),'system');
  settings.set('shell:theme','unknown');
  assert.equal(readTheme(catalog),'system');
});
