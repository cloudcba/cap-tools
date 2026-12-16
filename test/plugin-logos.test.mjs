import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Catalog,inspect} from '../app/catalog.mjs';
import {PluginLogos,LOGO_UPLOAD_MAX} from '../app/plugin-logos.mjs';
import {bundledLogoDigests} from '../app/bundled-plugin-logos.mjs';
const repo=resolve(import.meta.dirname,'..');
const sample='local.excel-cleaner';
const asset=id=>readFile(join(repo,'renderer/assets/plugin-logos',id+'.png'));
const urled=png=>'data:image/png;base64,'+png.toString('base64');

test('every bundled example has a distinct, bounded default PNG without modifying its package digest',async()=>{
  const names=await readdir(join(repo,'examples'));
  assert.equal(Object.keys(bundledLogoDigests).length,names.length);
  const unique=new Set();
  for(const name of names){
    const {manifest,digest}=await inspect(join(repo,'examples',name));
    const bytes=await asset(manifest.id);unique.add(bytes.toString('base64'));
    assert.equal(bundledLogoDigests[manifest.id],digest);
    assert.equal(bytes.readUInt32BE(16),128);
    assert.equal(bytes.readUInt32BE(20),128);
    assert.equal(bytes[25],6); // RGBA
    assert.ok(bytes.length<=32*1024);
  }
  assert.equal(unique.size,names.length);
});

async function setup(t){
  const path=await mkdtemp(join(tmpdir(),'cap-test-logos-')),root=join(path,'data');
  const catalog=await new Catalog(root).open();const logos=new PluginLogos(catalog);
  const report=()=>catalog.withIcons().then(rows=>logos.apply(rows));
  const install=async (version)=>{
    const source=join(repo,'examples','excel-cleaner');
    if(!version){await catalog.import(source);return;}
    const copy=join(path,'candidate');
    await cp(source,copy,{recursive:true});
    const file=join(copy,'plugin.json'),original=JSON.parse(await readFile(file,'utf8'));
    await writeFile(file,JSON.stringify({...original,version}));
    await catalog.import(copy);
  };
  t.after(async()=>{catalog.db.close();await rm(path,{recursive:true,force:true});});
  return {catalog,logos,report,install};
}

test('appearance persists across installed versions and restores the package or built-in default without altering releases',async t=>{
  const {catalog,logos,report,install}=await setup(t);
  await install();
  const [initial]=await report();assert.equal(initial.iconBundled,true);assert.equal(initial.iconCustomized,undefined);
  const version=initial.active,digest=catalog.digest(sample,version),other=await asset('local.model-chat');
  assert.equal(logos.replace(sample,other,(data,size)=>{assert.deepEqual(size,{sourceWidth:128,sourceHeight:128,width:128,height:128});return data;}),true);
  assert.equal((await report())[0].iconData,urled(other));
  assert.equal(catalog.digest(sample,version),digest);
  assert.equal((new PluginLogos(catalog)).apply(await catalog.withIcons())[0].iconCustomized,true);
  await install('2.0.0');assert.equal((await report())[0].iconData,urled(other));
  assert.equal(logos.reset(sample),true);
  const [reset]=await report();
  assert.equal(reset.iconCustomized,undefined);assert.notEqual(reset.iconBundled,true);
  assert.match(reset.iconData,/^data:image\/png;base64,/);assert.notEqual(reset.iconData,urled(other));
  assert.equal(logos.reset(sample),false);
});

test('invalid type, dimensions, late decoder failure and uninstalled identity cannot replace a logo',async t=>{
  const {catalog,logos,report,install}=await setup(t);
  await install();
  const other=await asset('local.model-chat');logos.replace(sample,other,bytes=>bytes);
  const huge=Buffer.from(other);huge.writeUInt32BE(20_000,16);
  for(const invalid of [Buffer.from('<svg>'),huge,Buffer.alloc(LOGO_UPLOAD_MAX+1)])assert.throws(()=>logos.replace(sample,invalid,()=>assert.fail('not decoded')),/有效的 PNG/);
  assert.throws(()=>logos.replace(sample,other,()=>Buffer.from('bad output')),/有效的 PNG/);
  assert.throws(()=>logos.replace('local.not-installed',other,bytes=>bytes),/已卸载/);
  assert.equal((await report())[0].iconData,urled(other));
  assert.equal(catalog.db.prepare('SELECT count(*) AS n FROM plugin_logo_overrides').get().n,1);
});
