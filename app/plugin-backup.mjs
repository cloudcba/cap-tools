import {databaseName} from './plugin-migration.mjs';
import * as sqlite from 'node:sqlite';
import {createHash, randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {link, lstat, mkdir, mkdtemp, open, readdir, realpath, rm} from 'node:fs/promises';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';

const magic=Buffer.from('CAPTOOLS-SQLITE-1\n','ascii');
const sqliteMagic=Buffer.from('SQLite format 3\0','ascii');
const maxHeader=2048, maxDb=64*1024*1024, block=512*1024;
const validId=x=>typeof x==='string'&&/^[a-z][a-z0-9.-]{0,62}$/.test(x)&&!x.endsWith('.')&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x);
const version=x=>Number.isSafeInteger(x)&&x>=1;
const rate=maxDb/512+1; // 512 bytes is the minimum SQLite page size.
const sqlVersion=db=>db.prepare('PRAGMA user_version').get().user_version;
const revision=db=>db.prepare('PRAGMA data_version').get().data_version;
const missing=e=>e?.code==='ENOENT';
const contains=(root,path)=>{const r=relative(root,path);return r===''||!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep);};
const mode=0o600;

async function stat(path){return lstat(path).catch(e=>{if(!missing(e))throw e;return null;});}
async function directory(dir,create=false){
  if(create)await mkdir(dir,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
  const info=await stat(dir);
  if(!info)return false;
  if(!info.isDirectory()||info.isSymbolicLink())throw Error('数据目录不是普通目录，操作已停止');
  return true;
}
async function dbStat(path){
  const s=await stat(path);
  if(!s)return null;
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw Error('业务数据库路径异常，操作已停止');
  if(s.size>maxDb)throw Error('业务数据库超过 64 MiB，本版本未处理');
  return s;
}
async function checkSidecars(path){
  for(const suffix of ['-wal','-shm','-journal']){
    const s=await stat(path+suffix);
    if(s&&(!s.isFile()||s.isSymbolicLink()||s.nlink!==1))throw Error('业务数据库辅助文件路径异常');
  }
}
function readDb(path){
  const db=new sqlite.DatabaseSync(path,{readOnly:true,allowExtension:false,enableForeignKeyConstraints:false});
  try{db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250;');return db;}
  catch(e){db.close();throw e;}
}
function capPages(db){
  const size=db.prepare('PRAGMA page_count').get().page_count*db.prepare('PRAGMA page_size').get().page_size;
  if(size>maxDb)throw Error('有效 SQLite 数据超过 64 MiB，本版本未处理');
}
function checkWritable(path){
  const db=new sqlite.DatabaseSync(path,{allowExtension:false});
  try{db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250; BEGIN IMMEDIATE; ROLLBACK;');}
  finally{db.close();}
}
function inspect(db){
  capPages(db);
  const results=db.prepare('PRAGMA integrity_check(1)').all();
  if(results.length!==1||Object.values(results[0])[0]!=='ok')throw Error('SQLite 完整性校验未通过');
  return sqlVersion(db);
}
function validatePayload(file){
  const db=readDb(file);
  try{return inspect(db);}finally{db.close();}
}
const backupAvailable=()=>{
  if(typeof sqlite.backup!=='function')throw Error('当前运行环境不支持数据库备份，请使用桌面版或 Node.js 22.16+');
};
function tidy(e){
  if([5,6,261,262,517,773].includes(e?.errcode)||/database (?:table )?is (?:busy|locked)/i.test(e?.message??''))
    return Error('业务数据库正在使用。请结束插件任务并关闭其他数据库程序，再试一次。',{cause:e});
  if(['EACCES','EPERM','EBUSY'].includes(e?.code))return Error('文件被占用或没有访问权限，请检查后重试',{cause:e});
  if(e?.code==='ENOSPC')return Error('磁盘空间不足，没有完成备份或恢复',{cause:e});
  return e;
}

async function writeAll(handle,buffer,position=null){
  let written=0;
  while(written<buffer.length){
    const n=await handle.write(buffer,written,buffer.length-written,position===null?null:position+written);
    if(!n.bytesWritten)throw Error('写入备份失败');
    written+=n.bytesWritten;
  }
}
async function readExactly(file,buffer,offset){
  let read=0;
  while(read<buffer.length){
    const n=await file.read(buffer,read,buffer.length-read,offset+read);
    if(!n.bytesRead)throw Error('备份文件不完整');
    read+=n.bytesRead;
  }
}
async function transfer(src,offset,length,dest,hash){
  const buffer=Buffer.allocUnsafe(Math.min(block,length));
  for(let pos=0;pos<length;){
    const chunk=buffer.subarray(0,Math.min(buffer.length,length-pos));
    await readExactly(src,chunk,offset+pos);
    hash?.update(chunk);
    if(dest)await writeAll(dest,chunk);
    pos+=chunk.length;
  }
}
function metadata(raw){
  if(!raw||raw.format!==1||!validId(raw.plugin)||!version(raw.schema)||!Number.isInteger(raw.userVersion)||
    raw.userVersion< -2147483648||raw.userVersion>2147483647||
    typeof raw.created!=='string'||!Number.isFinite(Date.parse(raw.created))||
    !Number.isSafeInteger(raw.bytes)||raw.bytes<100||raw.bytes>maxDb||!(/^[a-f0-9]{64}$/.test(raw.sha256??'')))
    throw Error('备份信息不完整或版本不支持');
  return {format:1,plugin:raw.plugin,schema:raw.schema,userVersion:raw.userVersion,created:raw.created,bytes:raw.bytes,sha256:raw.sha256};
}
function fingerprint(info){
  const {format,plugin,schema,userVersion,created,bytes}=info;
  return createHash('sha256').update(JSON.stringify({format,plugin,schema,userVersion,created,bytes})).update('\n');
}
async function publishFile(staged,path,existsMessage){
  try{await link(staged,path);}
  catch(e){
    if(e.code==='EEXIST')throw Error(existsMessage);
    if(['ENOTSUP','EOPNOTSUPP','EXDEV','ENOSYS'].includes(e.code))throw Error('所选磁盘不支持原子文件发布，请使用支持硬链接的本机目录',{cause:e});
    throw e;
  }
  if(process.platform!=='win32'){
    const dir=await open(dirname(path),'r').catch(()=>null);
    try{await dir?.sync().catch(()=>{});}finally{await dir?.close().catch(()=>{});}
  }
}
async function readHeader(input,target){
  const s=await input.stat();
  if(!s.isFile()||s.size<magic.length+4+100||s.size>maxDb+maxHeader+magic.length+4)throw Error('备份文件大小或格式无效');
  const prefix=Buffer.alloc(magic.length+4);
  await readExactly(input,prefix,0);
  if(!prefix.subarray(0,magic.length).equals(magic))throw Error('请选择 Cap Tools 生成的 .capdb 备份');
  const length=prefix.readUInt32BE(magic.length);
  if(length<2||length>maxHeader)throw Error('备份文件头无效');
  const header=Buffer.alloc(length);
  await readExactly(input,header,prefix.length);
  let raw;try{raw=JSON.parse(header.toString('utf8'));}catch{throw Error('备份文件头无效');}
  const info=metadata(raw),offset=prefix.length+length;
  if(info.plugin!==target.id)throw Error('备份属于另一个插件，不可导入');
  if(info.schema!==target.schema)throw Error('备份的业务库版本与当前插件不一致，不可导入');
  if(s.size!==offset+info.bytes)throw Error('备份文件大小不匹配');
  return {info,offset};
}
async function exportAtomic(path,file,identity,userVersion){
  const src=await open(file,'r');
  let temp;
  try{
    const {size}=await src.stat();
    if(size<100||size>maxDb)throw Error('备份快照超过 64 MiB 或为空');
    const front={format:1,plugin:identity.id,schema:identity.schema,userVersion,created:new Date().toISOString(),bytes:size};
    const hash=fingerprint(front);await transfer(src,0,size,null,hash);
    const info=metadata({...front,sha256:hash.digest('hex')});
    const header=Buffer.from(JSON.stringify(info));
    const prefix=Buffer.alloc(magic.length+4);magic.copy(prefix);prefix.writeUInt32BE(header.length,magic.length);
    temp=await mkdtemp(join(dirname(path),'.cap-tools-export-'));
    const staged=join(temp,'backup');
    const dest=await open(staged,'wx',mode);
    try{await writeAll(dest,prefix);await writeAll(dest,header);await transfer(src,0,size,dest);await dest.sync();}
    finally{await dest.close();}
    await publishFile(staged,path,'目标文件已存在，未覆盖。请使用新文件名');
    return info;
  }finally{await src.close();if(temp)await rm(temp,{recursive:true,force:true}).catch(()=>{});}
}
async function unpackBackup(path,staging,identity){
  if(!(await stat(path))?.isFile())throw Error('请选择普通备份文件，不支持链接');
  const fd=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    const {info,offset}=await readHeader(fd,identity);
    const first=Buffer.alloc(sqliteMagic.length);await readExactly(fd,first,offset);
    if(!first.equals(sqliteMagic))throw Error('备份不含有效的 SQLite 数据');
    const hash=fingerprint(info),out=await open(staging,'wx',mode);
    try{await transfer(fd,offset,info.bytes,out,hash);await out.sync();}finally{await out.close();}
    if(hash.digest('hex')!==info.sha256)throw Error('备份内容校验失败，未恢复数据');
    if(validatePayload(staging)!==info.userVersion)throw Error('备份 SQLite 内部版本与文件头不一致');
    return info;
  }finally{await fd.close();}
}
async function clone(source,path){
  // Single backup step gives a consistent view and SQLite owns the destination transaction.
  capPages(source);
  await sqlite.backup(source,path,{rate});
  const db=new sqlite.DatabaseSync(path,{allowExtension:false});
  try{
    db.exec('PRAGMA trusted_schema=OFF;');
    if(db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode!=='delete')throw Error('备份无法生成独立 SQLite 文件');
    return inspect(db);
  }
  finally{db.close();}
}

export class PluginBackups {
  constructor(root){this.root=root;}
  async #paths(target,create=false){
    if(!validId(target?.id)||!version(target.schema))throw Error('插件没有可管理的 SQLite 业务库');
    const root=await realpath(this.root), data=join(root,'plugin-data'), dir=join(data,target.id);
    if(await directory(data,create))await directory(dir,create);
    const db=join(dir,databaseName(target.generation));
    if((target.generation||target.fileRequired)&&!await dbStat(db))throw Error('指定的 SQLite 数据代缺失，备份或恢复已停止');
    return {root,dir,db,recovery:join(dir,'recovery')};
  }
  async #finishInterruptedLink({dir,db}){
    const current=await stat(db);
    if(!current?.isFile()||current.nlink!==2||!current.ino)return;
    // A crash after a fresh restore's atomic link may leave the staging name.
    // Only remove that extra name when it is provably the already published file.
    for(const entry of await readdir(dir,{withFileTypes:true})){
      if(!entry.isDirectory()||!/^\.cap-restore-[a-zA-Z0-9]{6}$/.test(entry.name))continue;
      const source=join(dir,entry.name,'publish.sqlite'),s=await stat(source);
      if(s?.isFile()&&s.dev===current.dev&&s.ino===current.ino&&s.nlink===2){await rm(source);return;}
    }
  }
  async recoveryFolder(target){
    const {recovery}=await this.#paths(target);
    if(!await directory(recovery))return null;
    return recovery;
  }
  async export(target,dest){
    backupAvailable();
    const p=await this.#paths(target);
    await this.#finishInterruptedLink(p);
    if(!await dbStat(p.db))throw Error('插件还没有生成业务数据库，先运行一次相关工具');
    const parent=await realpath(dirname(resolve(dest))), path=join(parent,basename(resolve(dest)));
    if(contains(p.root,path)||!path.toLowerCase().endsWith('.capdb'))throw Error('请选择工作台数据目录之外的新 .capdb 文件');
    await checkSidecars(p.db);
    const area=await mkdtemp(join(p.dir,'.cap-snapshot-'));
    let source;
    try{
      source=readDb(p.db);
      const snap=join(area,'snapshot.sqlite');
      const v=await clone(source,snap);
      return await exportAtomic(path,snap,target,v);
    }catch(e){throw tidy(e);}
    finally{source?.close();await rm(area,{recursive:true,force:true}).catch(()=>{});}
  }
  async restore(target,source,confirm){
    backupAvailable();
    const p=await this.#paths(target,true);
    await this.#finishInterruptedLink(p);
    const area=await mkdtemp(join(p.dir,'.cap-restore-'));
    let live,verified,checkpoint=null;
    try{
      const input=join(area,'incoming.sqlite');
      const info=await unpackBackup(source,input,target);
      const original=await dbStat(p.db);
      await checkSidecars(p.db);
      if(original){
        live=readDb(p.db);
        if(sqlVersion(live)!==info.userVersion)throw Error('当前 SQLite 内部版本与备份不一致，未恢复数据');
      }else{
        for(const suffix of ['-wal','-shm','-journal'])if(await stat(p.db+suffix))throw Error('发现残留 SQLite 辅助文件，请先核对原数据库');
      }
      if(!await confirm({...info,exists:!!original}))return null;
      if(original){
        await directory(p.recovery,true);
        const rev=revision(live), safety=join(area,'before.sqlite');
        const v=await clone(live,safety);
        if(v!==info.userVersion)throw Error('业务库版本发生变化，未恢复数据');
        const recovery=join(p.recovery,'恢复前-'+new Date().toISOString().slice(0,19).replace(/:/g,'')+'-'+randomUUID().slice(0,8)+'.capdb');
        await exportAtomic(recovery,safety,target,v);checkpoint=recovery;
        const latest=await dbStat(p.db);
        await checkSidecars(p.db);
        if(!latest||latest.ino!==original.ino||latest.dev!==original.dev||revision(live)!==rev||
          sqlVersion(live)!==info.userVersion)throw Error('业务库在备份期间发生变化，未恢复数据');
        checkWritable(p.db);
        if(revision(live)!==rev)throw Error('业务库在备份期间发生变化，未恢复数据');
        verified=readDb(input);
        try{await sqlite.backup(verified,p.db,{rate});}
        catch(e){if(e.message==='not an error')throw Error('无法写回业务库，请关闭其他数据库程序并检查文件权限',{cause:e});throw e;}
      }else{
        // The staging file lives beside the destination, so no existing
        // database can be replaced accidentally when importing to a fresh device.
        verified=readDb(input);
        const standalone=join(area,'publish.sqlite');
        if(await clone(verified,standalone)!==info.userVersion)throw Error('备份 SQLite 内部版本不一致');
        const file=await open(standalone,'r+');try{await file.chmod(mode);await file.sync();}finally{await file.close();}
        await checkSidecars(p.db);
        for(const suffix of ['-wal','-shm','-journal'])if(await stat(p.db+suffix))throw Error('发现残留 SQLite 辅助文件，请先核对原数据库');
        await publishFile(standalone,p.db,'业务库已出现，请重新确认；未覆盖');
        await rm(standalone).catch(()=>{});
      }
      return {info,safety:!!checkpoint};
    }catch(e){
      const error=tidy(e);
      if(checkpoint)throw Error(error.message+'。已保留恢复前副本，可在插件管理中查看。',{cause:error});
      throw error;
    }finally{
      verified?.close();live?.close();
      await rm(area,{recursive:true,force:true}).catch(()=>{});
    }
  }
}
