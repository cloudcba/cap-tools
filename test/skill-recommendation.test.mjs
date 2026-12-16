import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeSkillText,recommendSkills,skillMatchesSearch} from '../renderer/skill-recommendation.js';

const rows=[
  {id:'data-review',enabled:true,name:'数据复核',keywords:['指标口径','数据质量','CSV'],description:'复核筛选条件、聚合逻辑和数据质量。'},
  {id:'design-review',enabled:true,name:'界面评审',keywords:['界面评审','页面布局','交互体验'],description:'审核信息层级与导航。'},
  {id:'disabled',enabled:false,name:'统计',keywords:['指标口径','聚合逻辑','数据质量'],description:'复核数据。'},
  {id:'delivery',enabled:true,name:'交付自检',keywords:['验收','回归测试'],description:'判断修复结果并记录证据。'},
  {id:'project-ops',enabled:true,name:'Workbook checkout',description:'Compare workbook rows and reconcile duplicate invoices.'}
];

test('ranks explicit tags from a Chinese draft, skips disabled skills and explains the choice',()=>{
  const suggested=recommendSkills(rows,'请检查这个 CSV 的指标口径和数据质量，再给我验收建议。');
  assert.deepEqual(suggested.map(x=>x.id),['data-review','delivery']);
  assert.match(suggested[0].reason,/指标口径/);
  assert.ok(suggested.every(x=>!('body' in x)));
});

test('blank, generic and partial Latin matches do not produce a recommendation',()=>{
  for(const q of ['','请帮一下','这个任务可以怎么处理？','csvimport','a'])assert.deepEqual(recommendSkills(rows,q),[],q);
  assert.equal(recommendSkills(rows,'Reconcile these duplicate invoices')[0].id,'project-ops');
  assert.equal(recommendSkills(rows,'请检查 ＣＳＶ')[0].id,'data-review');
});

test('keyword search remains available when no draft matches',()=>{
  assert.equal(skillMatchesSearch(rows[0],normalizeSkillText(' ＣＳＶ ')),true);
  assert.equal(skillMatchesSearch(rows[1],'csv'),false);
});

test('recommendations are capped at three and ties use deterministic IDs',()=>{
  const duplicates=['e','b','f','a','c'].map(id=>({id,enabled:true,keywords:['复盘']}));
  assert.deepEqual(recommendSkills(duplicates,'需要复盘').map(x=>x.id),['a','b','c']);
});
