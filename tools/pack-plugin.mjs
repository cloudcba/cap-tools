import {lstat,mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {Catalog,inside} from '../app/catalog.mjs';

const args=process.argv.slice(2),usage='用法：npm run pack:plugin -- <插件目录> <输出 ZIP>';
if(args.length===1&&args[0]==='--help')console.log(usage);
else if(args.length!==2||args.some(x=>x.startsWith('--'))){console.error(usage);process.exitCode=1;}
else{
  let root,catalog;
  try{
    const source=resolve(args[0]),dest=resolve(args[1]);
    if(!(await lstat(source)).isDirectory())throw Error('请选择普通插件目录');
    // Do not put generated archives into the next source snapshot.
    if(inside(await realpath(source),join(await realpath(dirname(dest)),basename(dest))))
      throw Error('请选择插件源码目录之外的位置');
    root=await mkdtemp(join(tmpdir(),'cap-pack-plugin-'));
    catalog=await new Catalog(root).open();
    const p=await catalog.import(source);
    await catalog.exportZip(p.id,p.active,()=>dest);
    console.log(JSON.stringify({id:p.id,version:p.active,digest:catalog.digest(p.id,p.active),zip:dest,executed:false}));
  }catch(e){console.error('插件打包失败：'+e.message);process.exitCode=1;}
  finally{catalog?.db.close();if(root)await rm(root,{recursive:true,force:true});}
}
