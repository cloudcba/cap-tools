import {test} from 'node:test';
import assert from 'node:assert/strict';
import {selectGrantCommands} from '../renderer/agent-command-route.js';

const command=(plugin,command,version,allowed=false)=>({plugin,command,version,allowed,title:'同名命令'});
const inventory=[
  command('local.a','read','1.0.0',true),command('local.a','read-detail','1.0.0'),
  command('local.b','read-detail','2.0.0')
];
test('targeted authorization distinguishes similar titles, plugin IDs, versions and command IDs',()=>{
  const target={pluginId:'local.a',commandId:'read-detail',version:'1.0.0'};
  const now=selectGrantCommands(inventory,{target,ready:true});
  assert.equal(now.exact,inventory[1]);
  assert.deepEqual(now.commands,inventory.slice(0,2));
  for(const staleTarget of [{...target,version:'2.0.0'},{...target,commandId:'removed'},{...target,pluginId:'local.missing'}]){
    assert.deepEqual(selectGrantCommands(inventory,{target:staleTarget,showAll:true}),{commands:[],stale:true,exact:null});
  }
});
test('the general Agent page shows granted commands first after onboarding',()=>{
  assert.deepEqual(selectGrantCommands(inventory,{ready:true}).commands,[inventory[0]]);
  assert.deepEqual(selectGrantCommands(inventory,{ready:true,showAll:true}).commands,inventory);
  assert.deepEqual(selectGrantCommands(inventory).commands,inventory);
});
