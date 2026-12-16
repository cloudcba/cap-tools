import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createScriptSchedules} from '../app/script-schedules.mjs';
test('editing an enabled script task preserves its identity and applies name, timing and replacement atomically',async t=>{
 const root=await mkdtemp(join(tmpdir(),'cap-edit-test-'));let now=new Date(2026,10,29,8,0).getTime();
 const s=createScriptSchedules({databasePath:join(root,'tasks.sqlite'),dataRoot:root,clock:()=>now});
 t.after(async()=>{await s.stop();s.close();await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 const first=s.stageProposal('javascript','console.log("one")');const original=s.create({name:'old',sourceId:first.id,intervalMinutes:60});s.setEnabled(original.id,true);
 const replacement=join(root,'new.mjs');await writeFile(replacement,'console.log("two")');const staged=await s.stageFile(replacement);
 const edited=s.update(original.id,{name:'new',sourceId:staged.id,calendar:{time:'09:00',weekdays:[1,2,3,4,5,6,0]}});
 assert.equal(edited.id,original.id);assert.equal(edited.enabled,true);assert.equal(edited.name,'new');assert.equal(edited.sourceName,'new.mjs');assert.equal(edited.calendar.time,'09:00');assert.ok(Date.parse(edited.nextRunAt)>now);
 assert.throws(()=>s.update(original.id,{name:'',intervalMinutes:3}),/任务名称/);assert.equal(s.list()[0].name,'new');
 const manual=s.update(original.id,{name:'manual',manualOnly:true});assert.equal(manual.enabled,false);assert.equal(manual.nextRunAt,null);assert.equal(manual.sourceName,'new.mjs');
});
