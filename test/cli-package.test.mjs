import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import yauzl from 'yauzl';
import {buildCliPackage,saveCliPackage} from '../app/cli-package.mjs';

test('CLI archive contains only the exact scripts and guide, runs offline help, does not overwrite',async t=>{
  const temp=await mkdtemp(join(tmpdir(),'cap-cli-zip-'));t.after(()=>rm(temp,{recursive:true,force:true}));
  const dir=fileURLToPath(new URL('../cli/',import.meta.url));
  const bytes=await buildCliPackage(dir);
  const extracted=new Map();
  await new Promise((resolve,reject)=>{
    yauzl.fromBuffer(bytes,{lazyEntries:true},(err,zip)=>{
      if(err)return reject(err);
      zip.on('error',reject);zip.on('end',resolve);
      zip.on('entry',entry=>{zip.openReadStream(entry,(error,stream)=>{
        if(error)return reject(error);
        const chunks=[];stream.on('error',reject);stream.on('data',c=>chunks.push(c));
        stream.on('end',()=>{extracted.set(entry.fileName,Buffer.concat(chunks));zip.readEntry();});
      });});zip.readEntry();
    });
  });
  assert.deepEqual([...extracted.keys()],['cap-tools.mjs','wire.mjs','README.md']);
  for(const [name,data] of extracted){assert.deepEqual(data,await readFile(join(dir,name)));await writeFile(join(temp,name),data);}
  assert.match(execFileSync(process.execPath,[join(temp,'cap-tools.mjs'),'--help'],{encoding:'utf8'}),/task-propose/);
  assert.equal(await saveCliPackage(dir,()=>null),false);
  const dest=join(temp,'cli.zip');
  assert.equal(await saveCliPackage(dir,()=>dest),true);
  await assert.rejects(saveCliPackage(dir,()=>dest),/未覆盖/);
});
