import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PluginPageTabs} from '../app/plugin-page-tabs.mjs';

const page=(id,version='1.0.0',digest='first')=>({id,version,digest,view:{kept:'private'}});
test('tabs retain instances while returning only id and version; closing one does not replace peers',()=>{
  const set=new PluginPageTabs(2);
  const a=page('local.a'), b=page('local.b');
  assert.equal(set.remember(a),true);assert.equal(set.remember(b),true);
  assert.equal(set.reusable('local.a','1.0.0','first'),a);
  assert.deepEqual(set.list(),[{id:a.id,version:a.version},{id:b.id,version:b.version}]);
  assert.equal(set.canOpen('local.c'),false);
  assert.equal(set.remember(page('local.c')),false);
  assert.equal(set.forget({...a}),false);
  assert.equal(set.forget(a),true);
  assert.equal(set.reusable('local.b','1.0.0','first'),b);
  assert.equal(set.canOpen('local.c'),true);
});

test('tabs reject draft previews and never reuse an outdated plugin instance',()=>{
  const set=new PluginPageTabs();
  const a=page('local.a');
  assert.equal(set.remember({...a,draft:true}),false);
  assert.equal(set.remember(a),true);
  assert.equal(set.remember(page('local.a')),false);
  assert.equal(set.reusable(a.id,'1.0.1',a.digest),null);
  assert.equal(set.reusable(a.id,a.version,'second'),null);
  assert.equal(set.forget(a),true);
  const b=page(a.id,'1.0.1','second');
  assert.equal(set.remember(b),true);
  assert.equal(set.reusable(b.id,b.version,b.digest),b);
});
