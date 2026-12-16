import { cp, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from '../app/catalog.mjs';
import {assertStarterMode,configureStarter} from '../app/plugin-starter.mjs';

const example = fileURLToPath(new URL('../examples/json-formatter/', import.meta.url));
// Use a working example, not placeholder code that installs but cannot run.
export async function createPlugin(destination, id, name, mode='cli') {
  assertStarterMode(mode);
  if (!destination || typeof id !== 'string' || typeof name !== 'string' || !name.trim() ||
      id === 'local.json-formatter' || id === 'local.excel-cleaner' || id === 'local.file-rename') {
    throw Error('请指定新目录、不同于内置示例的插件 ID 和显示名称');
  }
  const dest = resolve(destination);
  const tmp = await mkdtemp(join(tmpdir(), 'cap-plugin-template-'));
  const staged = join(tmp, 'plugin');
  try {
    await cp(example, staged, { recursive: true });
    const manifestPath = join(staged, 'plugin.json');
    const manifest = JSON.parse(await readFile(manifestPath,'utf8'));
    Object.assign(manifest, { id, name: name.trim(), description: '从 Cap Tools 的可运行插件模板创建。' });
    await configureStarter(staged,manifest,mode);
    await inspect(staged);
    try { await mkdir(dest); }
    catch(e) { if(e.code==='EEXIST')throw Error('目标目录已存在，未写入');throw e; }
    // mkdir claims the directory; cp still refuses any intervening file.
    for(const name of await readdir(staged)) {
      await cp(join(staged,name), join(dest,name), { recursive: true, force: false, errorOnExist: true });
    }
    return dest;
  } finally { await rm(tmp,{recursive:true,force:true}); }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  const usage='用法：npm run scaffold:plugin -- <新目录> <插件ID> <显示名称> [--template cli|ui]（默认 cli）';
  if(args.length===1&&args[0]==='--help')console.log(usage);
  else if(args.length!==3&&(args.length!==5||args[3]!=='--template')){
    console.error(usage);process.exitCode=1;
  }else{
    createPlugin(...args.slice(0,3),args[4]).then(dest=>console.log('插件目录已生成：'+dest))
      .catch(e=>{console.error(e.message);process.exitCode=1;});
  }
}
