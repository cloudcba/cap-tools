import test from 'node:test';
import assert from 'node:assert/strict';
import {railSizes,railWidth,railLayout,maxRailWidth} from '../renderer/nav-rail-policy.js';

test('rail defaults to short labels, opens full labels at threshold and keeps collapse independent',()=>{
  assert.deepEqual(railLayout(undefined,false,1210),{width:72,mode:'compact'});
  assert.deepEqual(railLayout(52,false,1210),{width:52,mode:'icons'});
  assert.deepEqual(railLayout(53,false,1210),{width:53,mode:'compact'});
  assert.deepEqual(railLayout(127,false,1210),{width:127,mode:'compact'});
  assert.deepEqual(railLayout(128,false,1210),{width:128,mode:'full'});
  assert.deepEqual(railLayout(170,true,1210),{width:52,mode:'icons'});
  assert.deepEqual(railLayout(170,false,1210),{width:170,mode:'full'});
});

test('rail clamps invalid preferences, bounds widths and preserves the preference across temporary shrink',()=>{
  assert.equal(railWidth(NaN),railSizes.compact);
  assert.equal(railWidth(300),railSizes.max);
  assert.equal(railWidth(4),railSizes.icons);
  const preferred=210;
  assert.equal(maxRailWidth(850),150);
  assert.equal(railLayout(preferred,false,850).width,150);
  assert.equal(railLayout(preferred,false,1210).width,210);
});
