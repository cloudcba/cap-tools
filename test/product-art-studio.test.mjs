import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {inspect} from '../app/catalog.mjs';
import {execute} from '../app/runner.mjs';
import {run} from '../examples/product-art-studio/main.mjs';
import {acceptablePhoto,imageInfo,imagePlacement,outputSize,safeDesign} from '../examples/product-art-studio/ui/model.mjs';

const example=resolve(import.meta.dirname,'../examples/product-art-studio');
const png='iVBORw0KGgoAAAANSUhEUgAAAAYAAAAECAIAAAAiZtkUAAAAFElEQVR42mPc2BbCgAqYGDAAcUIAdAcBkyhqTfwAAAAASUVORK5CYII=';
const jpeg='/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAEAAYDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALQAZd//2Q==';
const bytes=value=>Buffer.from(value,'base64');
async function temporary(t){
  const dir=await mkdtemp(join(tmpdir(),'cap-product-art-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));return dir;
}
test('poster presets, crop anchors and saved-template fields are deterministic',()=>{
  assert.deepEqual(outputSize('story',.75),{width:810,height:1440});
  assert.deepEqual(outputSize('landscape',.5),{width:600,height:314});
  const d=safeDesign({style:'__proto__',size:'constructor',title:'A\0B',mark:'中'.repeat(150),zoom:400,shiftX:100,path:'/secret'});
  assert.equal(d.style,'studio');assert.equal(d.size,'square');assert.equal(d.title,'AB');assert.equal(d.mark.length,28);
  assert.equal(d.zoom,175);assert.equal(Object.hasOwn(d,'path'),false);
  assert.deepEqual(imagePlacement(100,50,64,64,safeDesign({shiftX:100})),{x:0,y:0,w:128,h:64});
  assert.deepEqual(imagePlacement(100,50,64,64,safeDesign({shiftX:-100})),{x:-64,y:0,w:128,h:64});
  assert.deepEqual(imagePlacement(100,50,64,64,safeDesign({fit:'contain',shiftX:-100})),{x:0,y:16,w:64,h:32});
});
test('input photo preflight rejects unsupported containers and oversized decoded dimensions',()=>{
  for(const [format,value] of [['png',png],['jpeg',jpeg]])assert.deepEqual(acceptablePhoto(bytes(value)),{format,width:6,height:4});
  assert.throws(()=>acceptablePhoto(Buffer.from('<svg/>')),/不能识别/);
  const big=bytes(png);big.writeUInt32BE(0x7fffffff,16);
  assert.throws(()=>acceptablePhoto(big),/尺寸过大/);
  assert.equal(imageInfo(Buffer.from([0xff,0xd8,0xff,0xe0,0xff,0xff])),null);
});
test('lossless canvas output persists only inside the run directory, without overwrite',async t=>{
  const workDir=await temporary(t), args={base64:png,format:'png',width:6,height:4};
  const output=await run(args,{workDir});
  assert.equal(output.compressed,false);assert.deepEqual(await readFile(output.outputFile),bytes(png));
  assert.deepEqual(await readdir(workDir),['商品素材.png']);
  await assert.rejects(()=>run(args,{workDir}),{code:'EEXIST'});
});
test('invalid sizes, checksums and encodings do not write files',async t=>{
  const workDir=await temporary(t), args={base64:png,format:'png',width:6,height:4};
  await assert.rejects(()=>run({...args,width:9},{workDir}),/尺寸不正确/);
  await assert.rejects(()=>run({...args,base64:'%'+png.slice(1)},{workDir}),/超过支持/);
  const damaged=bytes(png);damaged[44]^=1;
  await assert.rejects(()=>run({...args,base64:damaged.toString('base64')},{workDir}),/校验失败/);
  assert.deepEqual(await readdir(workDir),[]);
});
test('catalog and isolated JS worker execute JPEG input and emit true PNG artifact',async t=>{
  const workDir=await temporary(t);
  const pack=await inspect(example), cmd=pack.commands.get('save-png');
  assert.equal(pack.manifest.category,'design');
  assert.equal(cmd.automation,undefined);
  assert.deepEqual(pack.commands.get("encode-png").automation,{});
  const input={base64:jpeg,format:'jpeg',width:6,height:4};
  assert.equal(cmd.inputValidator(input),true);
  assert.equal(cmd.inputValidator({...input,outputFile:'/secret'}),false);
  const report=await execute({runtime:{type:'javascript'},wrapper:resolve(import.meta.dirname,'../app/js-wrapper.cjs'),
    entry:join(example,pack.manifest.runtime.entry),input,workDir,timeout:10000});
  assert.equal(report.status,'succeeded',report.error);
  assert.equal(cmd.outputValidator(report.data),true);
  assert.equal(report.data.compressed,true);
  assert.deepEqual(imageInfo(await readFile(join(workDir,'商品素材.png'))),{format:'png',width:6,height:4});
  // Re-read the generated PNG through the lossless branch to verify CRC+pixel stream.
  const other=await temporary(t);
  await run({base64:(await readFile(report.data.outputFile)).toString('base64'),format:'png',width:6,height:4},{workDir:other});
});
