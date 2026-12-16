import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {saveScriptDraft} from '../app/script-drafts.mjs';
test('explicit script-draft export writes only a new matching file outside the managed root; never runs it',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cap-script-draft-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const managedRoot=join(root,'data');await mkdir(managedRoot);
  const file=join(root,'draft.mjs');
  const input={kind:'javascript',source:'throw new Error("should never execute")',managedRoot};
  assert.equal(await saveScriptDraft({...input,choose:async()=>null}),false);
  assert.equal(await saveScriptDraft({...input,choose:async(name,ext)=>{assert.ok(name.endsWith('.mjs'));assert.equal(ext,'mjs');return file;}}),true);
  assert.equal(await readFile(file,'utf8'),input.source+'\n');
  await assert.rejects(saveScriptDraft({...input,choose:async()=>file}),/未覆盖/);
  await assert.rejects(saveScriptDraft({...input,choose:async()=>join(managedRoot,'protected.mjs')}),/目录之外/);
  if(process.platform!=='win32'){
    const shortcut=join(root,'linked');await symlink(managedRoot,shortcut);
    await assert.rejects(saveScriptDraft({...input,choose:async()=>join(shortcut,'protected.mjs')}),/目录之外/);
  }
  await assert.rejects(saveScriptDraft({...input,choose:async()=>join(root,'draft.js')}),/mjs/);
  await assert.rejects(saveScriptDraft({...input,kind:'shell',choose:async()=>file}),/JavaScript 或 Python/);
});
