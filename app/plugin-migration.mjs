import {randomUUID} from 'node:crypto';
import {lstat, mkdir, open, rm} from 'node:fs/promises';
import {join} from 'node:path';
import * as sqlite from 'node:sqlite';

const idPattern=/^[a-z][a-z0-9.-]{0,62}$/;
const generationPattern=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const identifier=/^[A-Za-z_][A-Za-z_0-9]{0,62}$/;
const typePattern=/^(INTEGER|REAL|TEXT|BLOB|NUMERIC)$/;
const maxDb=64*1024*1024;
const scoped=new Set(['createTable','addColumn','createIndex']);
const fail=()=>{throw Error('无效的 SQLite 迁移声明');};
export const schemaOf=m=>m?.storage?.sqlite?m.storage.schemaVersion:0;
const schema=x=>Number.isInteger(x)&&x>=1&&x<=2147483647;
const name=x=>typeof x==='string'&&identifier.test(x)&&!/^sqlite_/i.test(x);
const keys=(x,allowed)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>allowed.includes(k));
const col=c=>keys(c,['name','type','primaryKey'])&&name(c.name)&&typeof c.type==='string'&&typePattern.test(c.type)&&
  (c.primaryKey===undefined||typeof c.primaryKey==='boolean');
const distinct=names=>new Set(names.map(x=>x.toLowerCase())).size===names.length;
export function validateMigrations(storage){
  const migrations=storage?.migrations;
  if(migrations===undefined)return;
  if(!storage.sqlite||!schema(storage.schemaVersion)||!Array.isArray(migrations)||migrations.length>8)fail();
  const seen=new Set();
  for(const leg of migrations){
    if(!keys(leg,['from','to','operations'])||!schema(leg.from)||!schema(leg.to)||leg.to!==leg.from+1||
      leg.to>storage.schemaVersion||seen.has(leg.from)||!Array.isArray(leg.operations)||!leg.operations.length||leg.operations.length>64)fail();
    seen.add(leg.from);
    for(const op of leg.operations){
      if(!keys(op,['op','table','columns','column','name'])||!scoped.has(op.op)||!name(op.table))fail();
      if(op.op==='createTable'&&(!keys(op,['op','table','columns'])||!Array.isArray(op.columns)||!op.columns.length||
        op.columns.length>32||!op.columns.every(col)||!distinct(op.columns.map(x=>x.name))||op.columns.filter(x=>x.primaryKey).length>1))fail();
      if(op.op==='addColumn'&&(!keys(op,['op','table','column'])||!col(op.column)||op.column.primaryKey))fail();
      if(op.op==='createIndex'&&(!keys(op,['op','table','name','columns'])||!name(op.name)||!Array.isArray(op.columns)||
        !op.columns.length||op.columns.length>16||!op.columns.every(name)||!distinct(op.columns)))fail();
    }
  }
}
export function migrationChain(before,after){
  const from=schemaOf(before),to=schemaOf(after);
  if(!schema(from)||!schema(to)||from>=to||to-from>8)return null;
  const chain=[];
  for(let v=from;v<to;v++){
    const leg=after.storage.migrations?.find(x=>x.from===v&&x.to===v+1);
    if(!leg)return null;
    chain.push(leg);
  }
  return chain;
}
const stat=p=>lstat(p).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
async function folder(path,create){
  if(create)await mkdir(path,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
  const s=await stat(path);
  if(s&&!s.isDirectory())throw Error('SQLite 数据目录不是普通目录');
}
export function databaseName(generation){
  if(generation===null||generation===undefined)return 'plugin.sqlite';
  if(typeof generation!=='string'||!generationPattern.test(generation))throw Error('无效的 SQLite 数据代');
  return 'plugin-'+generation+'.sqlite';
}
export async function databasePath(root,id,generation,{create=false,required=false}={}){
  if(typeof id!=='string'||!idPattern.test(id)||id.endsWith('.')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id))throw Error('无效的插件标识');
  const parent=join(root,'plugin-data'),dir=join(parent,id);
  await folder(parent,create);await folder(dir,create);
  const db=join(dir,databaseName(generation));
  for(const suffix of ['','-wal','-shm','-journal']){
    const s=await stat(db+suffix);
    if(s&&(!s.isFile()||s.nlink!==1))throw Error('SQLite 数据文件或辅助文件路径异常');
    if(s&&!suffix&&s.size>maxDb&&generation)throw Error('SQLite 数据超过 64 MiB');
  }
  if((generation||required)&&!await stat(db))throw Error('指定的 SQLite 数据代缺失；未创建空库');
  return db;
}
function dbOpen(path,readOnly=false){
  const db=new sqlite.DatabaseSync(path,{readOnly,allowExtension:false,enableForeignKeyConstraints:true,enableDoubleQuotedStringLiterals:false});
  try{db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250;');return db;}
  catch(e){db.close();throw e;}
}
function verify(db,version){
  if(db.prepare('PRAGMA page_count').get().page_count*db.prepare('PRAGMA page_size').get().page_size>maxDb)
    throw Error('SQLite 数据超过 64 MiB');
  if(Object.values(db.prepare('PRAGMA integrity_check(1)').get())[0]!=='ok')throw Error('SQLite 完整性校验未通过');
  if(version!==undefined&&db.prepare('PRAGMA user_version').get().user_version!==version)throw Error('SQLite 内部版本与迁移目标不一致');
}
const q=x=>'"'+x+'"';
const column=c=>q(c.name)+' '+c.type+(c.primaryKey?' PRIMARY KEY':'');
function migrate(db,chain){
  db.exec('BEGIN IMMEDIATE');
  try{
    for(const leg of chain){
      for(const op of leg.operations){
        const table=q(op.table);
        if(op.op==='createTable')db.exec('CREATE TABLE '+table+' ('+op.columns.map(column).join(', ')+')');
        if(op.op==='addColumn'||op.op==='createIndex'){
          const t=db.prepare('PRAGMA table_list').all().find(x=>x.schema==='main'&&x.name.toLowerCase()===op.table.toLowerCase());
          if(t?.type!=='table')throw Error('迁移对象不是普通 SQLite 表：'+op.table);
          if(op.op==='addColumn')db.exec('ALTER TABLE '+table+' ADD COLUMN '+column(op.column));
          else {
            const cols=db.prepare('PRAGMA table_xinfo('+table+')').all();
            if(op.columns.some(c=>!cols.some(x=>x.name.toLowerCase()===c.toLowerCase())))throw Error('索引包含缺失字段');
            db.exec('CREATE INDEX '+q(op.name)+' ON '+table+' ('+op.columns.map(q).join(', ')+')');
          }
        }
      }
      db.exec('PRAGMA user_version='+leg.to);
    }
    verify(db,chain.at(-1).to);
    if(db.prepare('PRAGMA foreign_key_check').get())throw Error('SQLite 外键校验未通过');
    db.exec('COMMIT');
  }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
}
async function sync(path){
  const fd=await open(path,'r+');try{await fd.sync();}finally{await fd.close();}
}
async function syncDirectory(path){
  if(process.platform==='win32')return; // Directory handles are not fsync-able on Windows.
  const fd=await open(path,'r');try{await fd.sync();}finally{await fd.close();}
}
export async function installGeneration(root,id,current,chain,commit,sourceRequired=false){
  validateMigrations({sqlite:true,schemaVersion:chain.at(-1)?.to,migrations:chain});
  if(typeof sqlite.backup!=='function')throw Error('当前运行环境不支持 SQLite 联机快照');
  const from=await databasePath(root,id,current,{create:true,required:sourceRequired}),generation=randomUUID();
  const dir=join(root,'plugin-data',id),dest=join(dir,databaseName(generation));
  let source, lock, published=false, reserved=false;
  try{
    const input=await stat(from);
    if(!input&&(await Promise.all(['-wal','-shm','-journal'].map(s=>stat(from+s)))).some(Boolean))throw Error('业务数据库存在残留辅助文件');
    const empty=await open(dest,'wx',0o600);
    reserved=true;await empty.close();
    if(input){
      if(input.size>maxDb)throw Error('SQLite 数据超过 64 MiB');
      lock=dbOpen(from);lock.exec('BEGIN IMMEDIATE');
      source=dbOpen(from,true);verify(source,current?chain[0].from:undefined);
      const original=source.prepare('PRAGMA user_version').get().user_version;
      if(original!==0&&original!==chain[0].from)throw Error('原 SQLite 内部版本与迁移起点不一致');
      await sqlite.backup(source,dest,{rate:maxDb/512+1});
    }
    const next=dbOpen(dest);
    try{
      if(next.prepare('PRAGMA journal_mode=DELETE').get().journal_mode!=='delete')throw Error('不能生成独立 SQLite 文件');
      next.exec('PRAGMA synchronous=FULL;');
      migrate(next,chain);
    }finally{next.close();}
    await sync(dest);await syncDirectory(dir);
    commit(generation,!!input);
    published=true;
  }catch(e){
    if([5,6,261,262,517,773].includes(e?.errcode))throw Error('SQLite 数据库正在使用，未迁移；请关闭其他进程后重试',{cause:e});
    throw e;
  }finally{
    try{source?.close();}catch{}
    try{lock?.close();}catch{}
    if(!published&&reserved)for(const suffix of ['','-wal','-shm','-journal'])await rm(dest+suffix,{force:true}).catch(()=>{});
  }
}
async function lockSavedDatabase(root,id,generation,version,required){
  const path=await databasePath(root,id,generation,{required});
  if(!await stat(path)){
    if(generation||required||(await Promise.all(['-wal','-shm','-journal'].map(s=>stat(path+s)))).some(Boolean))throw Error('原 SQLite 数据代缺失');
    return null;
  }
  const db=dbOpen(path);
  try{db.exec('BEGIN IMMEDIATE');verify(db,generation?version:undefined);return db;}
  catch(e){db.close();throw e;}
}
export async function switchSavedDatabase(root,id,source,target,commit){
  const locks=[];
  try{
    for(const info of [source,target])locks.push(await lockSavedDatabase(root,id,info.generation,info.version,info.required));
    commit(target.generation,!!locks[0]);
  }catch(e){
    if([5,6,261,262,517,773].includes(e?.errcode))throw Error('SQLite 数据库正在使用，未切换；请关闭其他进程后重试',{cause:e});
    throw e;
  }finally{for(const lock of locks.reverse())try{lock?.close();}catch{}}
}
