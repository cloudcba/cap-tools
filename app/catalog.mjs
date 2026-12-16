import { createHash, randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import Ajv from 'ajv';
import yauzl from 'yauzl';
import {databasePath, installGeneration, migrationChain, schemaOf, validateMigrations, switchSavedDatabase} from './plugin-migration.mjs';
import { pluginZip } from './plugin-zip.mjs';
import { pythonDelivery } from './python-delivery.mjs';
import {automationRuntime,validateAutomation} from './plugin-contract.mjs';
import { failureCodes } from './agent-diagnosis.mjs';
import { clearInterruption, installInterruptionProtection, readInterruption, recoverInterruption, storeInterruption, withInterruptionTransaction } from './interruption.mjs';

const MAX_SIZE = 32 * 1024 * 1024, MAX_FILES = 1500;
const MAX_ZIP_SIZE=MAX_SIZE+MAX_FILES*(76+2*660)+22; // archive overhead for accepted UTF-8 paths
const safeId = /^[a-z][a-z0-9.-]{0,62}$/;
const version = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const journalId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const blocked = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
export const now = () => new Date().toISOString();
const validId = id => typeof id==='string' && safeId.test(id) && !id.endsWith('.') && !blocked.test(id);
const statIfPresent = path => lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
async function directoryIfPresent(path) {
  const st=await statIfPresent(path);
  if(st&&!st.isDirectory())throw Error('托管目录不是普通目录');
  return !!st;
}
const keyOf = value => value.normalize('NFC').toLowerCase();
export function inside(root, path) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..'+sep) && !isAbsolute(rel);
}
export function safePath(root, name) {
  if (typeof name !== 'string' || !name.length || name.length > 220 ||
      name.split('/').some(part => !part || part==='.' || part==='..' || blocked.test(part)
        || /[\x00-\x1f<>:"\\|?*]/u.test(part) || /[. ]$/.test(part))) throw Error('无效的插件资源路径：'+name);
  const path = resolve(root, ...name.split('/'));
  if (!inside(root, path)) throw Error('资源不在插件目录内');
  return path;
}
const ICON_LIMIT=32*1024, pngSignature=Buffer.from([137,80,78,71,13,10,26,10]);
async function readIcon(root,name){
  if(typeof name!=='string'||!name.startsWith('ui/')||!name.endsWith('.png'))throw Error('插件图标必须是 ui/ 下的 PNG');
  const path=safePath(root,name), actual=await realpath(path), realRoot=await realpath(root);
  if(!inside(realRoot,actual)||relative(realRoot,actual)!==relative(root,path))throw Error('插件图标路径无效');
  const st=await lstat(path);
  if(!st.isFile()||st.size<45||st.size>ICON_LIMIT)throw Error('插件图标须小于或等于 32 KiB');
  const bytes=await readFile(path);
  if(bytes.length!==st.size||!bytes.subarray(0,8).equals(pngSignature)||bytes.readUInt32BE(8)!==13||bytes.toString('ascii',12,16)!=='IHDR')
    throw Error('插件图标不是有效的 PNG');
  const w=bytes.readUInt32BE(16), h=bytes.readUInt32BE(20);
  if(w!==h||w<24||w>256)throw Error('插件图标须为 24–256 像素的正方形 PNG');
  return bytes;
}
async function scan(root) {
  let total = 0, entries = 0;
  const files = [], used = new Set();
  async function walk(dir) {
    for (const entry of await readdir(dir, {withFileTypes:true})) {
      const f = join(dir,entry.name), n = relative(root,f).split(sep).join('/');
      if (++entries > MAX_FILES) throw Error('插件文件过多');
      safePath(root,n);
      const key=keyOf(n); if (used.has(key)) throw Error('插件存在重复或大小写冲突路径：'+n);
      used.add(key);
      if (entry.isDirectory()) await walk(f);
      else if (entry.isFile()) {
        const info = await lstat(f); if (!info.isFile() || (total+=info.size)>MAX_SIZE) throw Error('插件超过 32 MiB');
        files.push(n);
      } else throw Error('插件不能包含链接或特殊文件');
    }
  }
  await walk(root); return files.sort();
}
async function unzip(input, target) {
  const zip = await new Promise((ok,no)=>yauzl.open(input,{lazyEntries:true,strictFileNames:true,validateEntrySizes:true},(e,z)=>e?no(e):ok(z)));
  let count=0, bytes=0;const paths=new Set();
  await new Promise((ok,no)=>{
    const fail = e => {zip.close();no(e);};
    zip.on('error',fail);zip.on('end',ok);
    zip.on('entry',async entry=>{
      try {
        const dir=entry.fileName.endsWith('/'), name=entry.fileName.replace(/\/$/,'');
        const out=safePath(target,name), key=keyOf(name);
        if (++count>MAX_FILES || (bytes+=entry.uncompressedSize)>MAX_SIZE) throw Error('ZIP 超过导入限制');
        if(paths.has(key)) throw Error('ZIP 中存在重复路径');paths.add(key);
        const mode=(entry.externalFileAttributes>>>16)&0o170000;
        if (mode && mode!==(dir?0o040000:0o100000)) throw Error('ZIP 中存在链接或特殊文件');
        if (dir) await mkdir(out,{recursive:true});
        else {
          await mkdir(dirname(out),{recursive:true});
          const stream=await new Promise((yes,no)=>zip.openReadStream(entry,(e,s)=>e?no(e):yes(s)));
          await pipeline(stream,createWriteStream(out,{flags:'wx'}));
        }
        zip.readEntry();
      } catch(e) { fail(e); }
    });
    zip.readEntry();
  });
}
const ajv = new Ajv({strict:true, useDefaults:true, allErrors:true});
function validateSchema(schema) {
  function check(v, depth=0) {
    if (depth>6 || !v || typeof v!=='object' || Array.isArray(v)) throw Error('不支持的 schema');
    const allowed = ['type','properties','items','required','additionalProperties','enum','default','minLength','maxLength','minimum','maximum','minItems','maxItems','description','title'];
    if(Object.keys(v).some(k=>!allowed.includes(k))) throw Error('schema 含不支持的关键字');
    if(v.properties) for (const [k,p] of Object.entries(v.properties)) {
      if(['__proto__','prototype','constructor'].includes(k)) throw Error('无效的 schema 字段');
      check(p,depth+1);
    }
    if(v.items) check(v.items,depth+1);
  }
  check(schema);
  if(schema.type!=='object' || schema.additionalProperties!==false) throw Error('根 schema 必须是禁止额外属性的对象');
  return ajv.compile(schema);
}
export async function inspect(root) {
  const files = await scan(root); const found = new Set(files);
  const json = async name => {
    const f=safePath(root,name);
    if(!found.has(name) || (await lstat(f)).size>128*1024) throw Object.assign(Error('缺少或过大的配置：'+name),{pluginPath:name});
    const content=await readFile(f,'utf8');
    try{return JSON.parse(content);}
    catch{throw Object.assign(Error('JSON 格式无效：'+name),{pluginPath:name});}
  };
  const m = await json('plugin.json');
  const manifestError=message=>Object.assign(Error(message),{pluginPath:'plugin.json'});
  if(!m||m.manifestVersion!==1)throw manifestError('不支持 manifestVersion：当前需要 1');
  if(m.hostApi!=='^1.0.0')throw manifestError('不支持 hostApi：当前需要 ^1.0.0');
  if(!validId(m.id)
     || typeof m.version!=='string' || !version.test(m.version)
     || typeof m.name!=='string' || !m.name.trim() || m.name.length>72
     || (m.category!==undefined&&!['tool','dashboard','design'].includes(m.category))
     || (m.description!==undefined&&(typeof m.description!=='string'||m.description.length>300))) throw manifestError('无效的插件清单');
  if(m.platforms && (!Array.isArray(m.platforms)||!m.platforms.includes(process.platform))) throw Error('插件不支持当前平台');
  if(m.ui?.apiVersion!==1)throw manifestError('不支持 ui.apiVersion：当前需要 1');
  if(typeof m.ui.entry!=='string' || !m.ui.entry.startsWith('ui/') || !m.ui.entry.endsWith('.html') || !found.has(m.ui.entry)) throw manifestError('插件必须自带 ui/ 下的独立 HTML 页面');
  if(m.ui.modelChat!==undefined&&typeof m.ui.modelChat!=='boolean')
    throw Object.assign(Error('ui.modelChat 必须为布尔值'),{pluginPath:'plugin.json'});
  if(m.icon!==undefined){
    if(!found.has(m.icon))throw Error('找不到插件图标');
    await readIcon(root,m.icon);
  }
  const r=m.runtime;
  if(!r || !['javascript','python'].includes(r.type)||r.export!=='run'||typeof r.entry!=='string' || r.entry.startsWith('ui/')|| !found.has(r.entry)||!r.entry.endsWith(r.type==='python'?'.py':'.mjs')) throw Error('无效的业务脚本入口');
  if(r.type==='python'&&((r.modules!==undefined&&(!Array.isArray(r.modules)||r.modules.length>20||r.modules.some(x=>typeof x!=='string'||!/^[_a-zA-Z][_a-zA-Z0-9]{0,63}$/.test(x))))||(r.pythonMinor!==undefined&&(!Number.isSafeInteger(r.pythonMinor)||r.pythonMinor<10||r.pythonMinor>20))))throw Error('无效的 Python 模块或版本配置');
  if(r.type==='python' && r.dependencyFile!==undefined && (!found.has(r.dependencyFile)||r.dependencyFile.startsWith('ui/'))) throw Error('依赖清单不存在');
  if(m.storage && (typeof m.storage.sqlite!=='boolean' || (m.storage.sqlite && (!Number.isSafeInteger(m.storage.schemaVersion)||m.storage.schemaVersion<1)))) throw Error('无效的 SQLite 配置');
  validateMigrations(m.storage);
  if(!Array.isArray(m.commands)||m.commands.length<1||m.commands.length>30) throw Error('无效的插件命令');
  const commands=new Map(),automated=[];
  for(const c of m.commands){
    if(typeof c.id!=='string'||!safeId.test(c.id)||commands.has(c.id) || typeof c.title!=='string'||!c.title.trim()||c.title.length>70 ||
       (c.timeoutMs!==undefined&&(!Number.isSafeInteger(c.timeoutMs)||c.timeoutMs<100||c.timeoutMs>3600000))) throw Error('无效的命令声明');
    const inputSchema=await json(c.inputSchema), outputSchema=await json(c.outputSchema);
    if(c.paths!==undefined&&(!c.paths||typeof c.paths!=='object'||Array.isArray(c.paths))) throw Error('无效的文件参数配置');
    for(const [k,v] of Object.entries(c.paths??{})) if(inputSchema.properties?.[k]?.type!=='string'||!['file','directory'].includes(v)) throw Error('无效的文件参数配置');
    if(c.automation!==undefined){
      validateAutomation(c.automation,inputSchema,outputSchema,!m.storage?.sqlite&&!c.confirm&&
        !Object.keys(c.paths??{}).length&&!Object.hasOwn(outputSchema.properties??{},'outputFile'));
      automated.push(c.id);
    }
    const schema=(definition,path)=>{
      try{return validateSchema(definition);}
      catch(e){throw Object.assign(e,{pluginPath:path});}
    };
    commands.set(c.id,{...c,inputDefinition:inputSchema,outputDefinition:outputSchema,inputValidator:schema(inputSchema,c.inputSchema),outputValidator:schema(outputSchema,c.outputSchema)});
  }
  const hash=createHash('sha256'),fingerprints=Object.create(null);
  for(const n of files){
    const digest=createHash('sha256').update(await readFile(safePath(root,n))).digest();
    fingerprints[n]=digest.toString('hex');hash.update(n+'\0').update(digest);
  }
  const python=await pythonDelivery(root,r,fingerprints);
  if(automated.length&&!automationRuntime(m,!!python))throw Error('Python 自动化命令须使用标准库或已锁定的离线依赖包');
  return {manifest:m,commands,digest:hash.digest('hex'),fingerprints,python};

}
export async function exportBundle(root,digest,dest,dataRoot){
    if(typeof dest!=='string'||!isAbsolute(dest)||!dest.toLowerCase().endsWith('.zip'))throw Error('请选择 .zip 导出位置');
    const managedRoot=await realpath(dataRoot), realRoot=await realpath(root);
    const selectedParent=await realpath(dirname(dest)), target=join(selectedParent,basename(dest));
    if(inside(managedRoot,target))throw Error('请选择工作台数据目录之外的位置');
    const archive=[], hash=createHash('sha256');let total=0;
    for(const name of await scan(root)){
      const full=safePath(root,name), actual=await realpath(full), st=await lstat(full);
      if(!inside(realRoot,actual)||relative(realRoot,actual)!==relative(root,full)||!st.isFile())throw Error('插件资源路径已变化');
      const bytes=await readFile(full);
      if(bytes.length!==st.size||(total+=bytes.length)>MAX_SIZE)throw Error('插件包大小已变化，未导出');
      hash.update(name+'\0').update(createHash('sha256').update(bytes).digest());
      archive.push([name,bytes]);
    }
    if(hash.digest('hex')!==digest)throw Error('插件文件已改变，请重新导入新版本');
    const temporary=await mkdtemp(join(selectedParent,'.cap-tools-export-'));
    try{
      const staged=join(temporary,'package.zip');
      await writeFile(staged,pluginZip(archive),{flag:'wx',mode:0o600});
      try{await copyFile(staged,target,constants.COPYFILE_EXCL);}
      catch(e){if(e.code==='EEXIST')throw Error('同名文件已存在，未覆盖');throw e;}
      return true;
    }finally{await rm(temporary,{recursive:true,force:true}).catch(()=>{});}
  }

export class Catalog {
  constructor(root) {this.root=root;this.plugins=join(root,'plugins');}
  async open() {
    await mkdir(this.plugins,{recursive:true});
    await directoryIfPresent(this.plugins);
    this.recoveryIssues=[];
    this.db=new DatabaseSync(join(this.root,'workbench.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS plugins(id TEXT PRIMARY KEY,active TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,favorite INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS versions(plugin_id TEXT NOT NULL REFERENCES plugins(id),version TEXT NOT NULL,digest TEXT NOT NULL,manifest TEXT NOT NULL,installed TEXT NOT NULL,PRIMARY KEY(plugin_id,version));
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,plugin_id TEXT NOT NULL,version TEXT NOT NULL,command TEXT NOT NULL,status TEXT NOT NULL,started TEXT NOT NULL,ended TEXT,result TEXT,error TEXT,logs TEXT NOT NULL DEFAULT '[]');
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS plugin_database_generations(
        plugin_id TEXT NOT NULL REFERENCES plugins(id),schema_version INTEGER NOT NULL,
        generation TEXT,created TEXT NOT NULL,file_required INTEGER NOT NULL,PRIMARY KEY(plugin_id,schema_version),UNIQUE(plugin_id,generation));
      CREATE TABLE IF NOT EXISTS plugin_database_current(
        plugin_id TEXT PRIMARY KEY,schema_version INTEGER NOT NULL,
        FOREIGN KEY(plugin_id,schema_version) REFERENCES plugin_database_generations(plugin_id,schema_version));
      CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL);`);
    if(!this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=1').get()){
      this.db.exec('BEGIN IMMEDIATE');
      try{
        this.db.exec('ALTER TABLE runs ADD COLUMN begun_at TEXT; CREATE INDEX IF NOT EXISTS idx_runs_plugin_started ON runs(plugin_id,started DESC);');
        this.db.prepare('INSERT INTO schema_migrations VALUES(1,?)').run(now());
        this.db.exec('COMMIT');
      }catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');this.db.close();throw e;}
    }
    if(!this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=2').get()){
      this.db.exec('BEGIN IMMEDIATE');
      try{
        this.db.exec(`ALTER TABLE plugins ADD COLUMN removed_at TEXT;
          CREATE TABLE install_journal(stage_id TEXT PRIMARY KEY,plugin_id TEXT,version TEXT,digest TEXT);`);
        this.db.prepare('INSERT INTO schema_migrations VALUES(2,?)').run(now());
        this.db.exec('COMMIT');
      }catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');this.db.close();throw e;}
    }
    if(!this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=3').get()){
      this.db.exec('BEGIN IMMEDIATE');
      try{
        this.db.exec('ALTER TABLE runs ADD COLUMN failure_code TEXT');
        this.db.prepare('INSERT INTO schema_migrations VALUES(3,?)').run(now());
        this.db.exec('COMMIT');
      }catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');this.db.close();throw e;}
    }
    if(!this.db.prepare('SELECT 1 FROM schema_migrations WHERE version=4').get()){
      this.db.exec('BEGIN IMMEDIATE');
      try{
        this.db.exec('ALTER TABLE runs ADD COLUMN artifact_digest TEXT');
        this.db.prepare('INSERT INTO schema_migrations VALUES(4,?)').run(now());
        this.db.exec('COMMIT');
      }catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');this.db.close();throw e;}
    }
    for(const row of this.db.prepare('SELECT * FROM install_journal').all()) {
      try{await this.#finishInstall(row);}
      catch{this.recoveryIssues.push({id:row.plugin_id,key:row.stage_id});}
    }
    await this.#recoverLegacyMarkers();
    installInterruptionProtection(this.db);
    withInterruptionTransaction(this.db,()=>{
      const stamp=now();
      recoverInterruption(this.db,stamp);
      this.db.prepare(`UPDATE runs
      SET status='interrupted',ended=?,failure_code='previous-session-interrupted',
      error=CASE WHEN begun_at IS NULL AND status<>'running' THEN '上次退出前脚本未启动；需要时请重新提交。'
      ELSE '上次退出时尚未确认结果；请先核对关联进程与业务结果，不会自动重跑。' END
      WHERE status IN ('queued','starting','running','stopping')`).run(stamp);
    });
    return this;
  }
  getSetting(key){return this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value;}
  setSetting(key,value){this.db.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,value);}
  #plugins(where='') {
    return this.db.prepare('SELECT p.*,v.manifest FROM plugins p JOIN versions v ON p.id=v.plugin_id AND p.active=v.version '+where+' ORDER BY favorite DESC,p.id')
      .all().map(x=>({...x,enabled:!!x.enabled,favorite:!!x.favorite,manifest:JSON.parse(x.manifest)}));
  }
  list(){return this.#plugins('WHERE p.removed_at IS NULL');}
  async exportZip(id,version,choose){
    const p=this.get(id);
    if(!p||p.active!==version)throw Error('当前插件版本已变化，请刷新后重试');
    const dest=await choose(id+'-'+version+'.zip');
    if(!dest)return false;
    if(this.get(id)?.active!==version)throw Error('当前插件版本已变化，请刷新后重试');
    const root=this.entry(id,version);
    if(!await directoryIfPresent(dirname(root))||!await directoryIfPresent(root))throw Error('找不到插件包');
    return exportBundle(root,this.digest(id,version),dest,this.root);
  }
  async withIcons(){
    return Promise.all(this.list().map(async p=>{
      if(!p.manifest.icon)return p;
      try{
        const dir=this.entry(p.id,p.active);
        if(!await directoryIfPresent(dirname(dir))||!await directoryIfPresent(dir))return p;
        const bytes=await readIcon(dir,p.manifest.icon);
        return {...p,iconData:'data:image/png;base64,'+bytes.toString('base64')};
      }catch{return p;}
    }));
  }
  removed(){return this.#plugins('WHERE p.removed_at IS NOT NULL');}
  get(id){return this.list().find(p=>p.id===id);}
  digest(id,ver){return this.db.prepare('SELECT digest FROM versions WHERE plugin_id=? AND version=?').get(id,ver)?.digest??null;}
  diagnosticRelease(id,version){
    const row=this.db.prepare('SELECT digest,manifest FROM versions WHERE plugin_id=? AND version=?').get(id,version);
    if(!row)return null;
    return {digest:row.digest,runtime:JSON.parse(row.manifest).runtime?.type};
  }
  versions(id){return this.db.prepare('SELECT version,installed FROM versions WHERE plugin_id=? ORDER BY installed DESC,version DESC').all(id);}
  entry(id,ver){if(!validId(id)||typeof ver!=='string'||!version.test(ver))throw Error('无效的插件版本');return join(this.plugins,id,ver);}
  setFlag(id,k,v){if(!['enabled','favorite'].includes(k)||typeof v!=='boolean')throw Error('无效的设置');this.db.prepare('UPDATE plugins SET '+k+'=? WHERE id=? AND removed_at IS NULL').run(Number(v),id);}
  #release(id,ver){
    const row=this.db.prepare('SELECT manifest,digest FROM versions WHERE plugin_id=? AND version=?').get(id,ver);
    if(!row)throw Error('未找到已安装的版本');
    return {...row,manifest:JSON.parse(row.manifest)};
  }
  #databaseCurrent(id){
    return this.db.prepare('SELECT c.schema_version,g.generation,g.file_required FROM plugin_database_current c JOIN plugin_database_generations g USING(plugin_id,schema_version) WHERE c.plugin_id=?').get(id);
  }
  databaseGeneration(id){
    const current=this.#databaseCurrent(id);
    if(current&&current.schema_version!==schemaOf(this.get(id)?.manifest))throw Error('插件版本与 SQLite 数据代不一致，已暂停使用');
    return current?.generation??null;
  }
  databaseFileRequired(id){return this.#databaseCurrent(id)?.file_required===1;}
  databasePath(id,options){
    return databasePath(this.root,id,this.databaseGeneration(id),{...options,required:this.databaseFileRequired(id)});
  }
  async #activation(id,ver){
    const active=this.get(id);
    if(!active)throw Error('未找到已安装的插件');
    const target=this.#release(id,ver);
    const from=schemaOf(active.manifest),to=schemaOf(target.manifest);
    const generation=this.databaseGeneration(id);
    if(from===to)return {publicPlan:null,active,target};
    if(!from||!to)throw Error('不能切换 SQLite 存储模式');
    const dir=this.entry(id,ver);
    if(!await directoryIfPresent(dirname(dir))||!await directoryIfPresent(dir)||(await inspect(dir)).digest!==target.digest)
      throw Error('插件包完整性校验失败，未切换');
    const saved=this.db.prepare('SELECT generation,file_required FROM plugin_database_generations WHERE plugin_id=? AND schema_version=?').get(id,to);
    const chain=saved?null:migrationChain(active.manifest,target.manifest);
    if(!saved&&!chain)throw Error('缺少适用的 SQLite 迁移路径或已保留的数据代');
    const kind=saved?(to<from?'rollback':'resume'):'migrate';
    return {publicPlan:{kind,from,to,fromVersion:active.active,toVersion:ver,steps:chain?.length??0},active,target,generation,saved,chain};
  }
  async activationPlan(id,ver){return (await this.#activation(id,ver)).publicPlan;}
  activate(id,ver){
    const current=this.get(id),target=this.#release(id,ver);
    if(!current)throw Error('未找到已安装的插件');
    if(schemaOf(current.manifest)!==schemaOf(target.manifest))throw Error('业务库版本不同，请使用受保护的迁移或切换');
    this.databaseGeneration(id);
    this.db.prepare('UPDATE plugins SET active=? WHERE id=?').run(ver,id);
    return this.get(id);
  }
  async activateDatabase(id,ver,{confirm}={}){
    const state=await this.#activation(id,ver),plan=state.publicPlan;
    if(!plan)return this.activate(id,ver);
    if(typeof confirm!=='function')throw Error('请确认 SQLite 数据迁移或历史数据切换');
    if(!await confirm({...plan}))return null;
    const expected=await this.#activation(id,ver);
    if(JSON.stringify(expected.publicPlan)!==JSON.stringify(plan)||state.generation!==expected.generation||
       state.saved?.generation!==expected.saved?.generation||state.target.digest!==expected.target.digest)
      throw Error('SQLite 数据状态已改变，请刷新并重新确认');
    const requireIdle=()=>{
      if(this.db.prepare("SELECT 1 FROM runs WHERE plugin_id=? AND status IN ('queued','starting','running','stopping') LIMIT 1").get(id))
        throw Error('插件有排队或运行中的任务，未切换数据库');
    };
    requireIdle();
    const commit=(generation,sourceExists)=>{
      this.db.exec('BEGIN IMMEDIATE');
      try{
        requireIdle();
        if(this.get(id)?.active!==plan.fromVersion||this.databaseGeneration(id)!==expected.generation||this.digest(id,ver)!==expected.target.digest)
          throw Error('插件版本或数据状态已改变，未切换');
        if(expected.chain){
          this.db.prepare('INSERT OR IGNORE INTO plugin_database_generations VALUES(?,?,?,?,?)').run(id,plan.from,expected.generation,now(),Number(sourceExists));
          this.db.prepare('INSERT INTO plugin_database_generations VALUES(?,?,?,?,?)').run(id,plan.to,generation,now(),1);
        }
        if(sourceExists)this.db.prepare('UPDATE plugin_database_generations SET file_required=1 WHERE plugin_id=? AND schema_version=?').run(id,plan.from);
        this.db.prepare('INSERT INTO plugin_database_current VALUES(?,?) ON CONFLICT(plugin_id) DO UPDATE SET schema_version=excluded.schema_version').run(id,plan.to);
        this.db.prepare('UPDATE plugins SET active=? WHERE id=?').run(ver,id);
        this.db.exec('COMMIT');
      }catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}
    };
    if(expected.chain)await installGeneration(this.root,id,expected.generation,expected.chain,commit,this.databaseFileRequired(id));
    else {
      const source={generation:expected.generation,version:plan.from,required:this.databaseFileRequired(id)};
      const target={generation:expected.saved.generation,version:plan.to,required:expected.saved.file_required===1};
      await switchSavedDatabase(this.root,id,source,target,commit);
    }
    return this.get(id);
  }
  uninstall(id){
    if(!this.get(id))return false;
    if(this.db.prepare("SELECT 1 FROM runs WHERE plugin_id=? AND status IN ('queued','starting','running','stopping') LIMIT 1").get(id))
      throw Error('该插件有排队或运行中的任务，请先完成或取消任务后再卸载');
    return this.db.prepare('UPDATE plugins SET removed_at=? WHERE id=? AND removed_at IS NULL').run(now(),id).changes===1;
  }
  async restore(id,ver){
    const archived=this.removed().find(p=>p.id===id);
    if(!archived)return null;
    const target=ver??archived.active;
    if(schemaOf(archived.manifest)!==schemaOf(this.#release(id,target).manifest))
      throw Error('请恢复与已保留业务库兼容的插件版本后再切换');
    const dest=this.entry(id,target), digest=this.digest(id,target);
    if(!digest||!await directoryIfPresent(dirname(dest))||!await directoryIfPresent(dest)||(await inspect(dest)).digest!==digest)
      throw Error('保留的插件包缺失或内容已变化，请导入兼容的新版本');
    if(this.db.prepare('UPDATE plugins SET active=?, removed_at=NULL WHERE id=? AND removed_at IS NOT NULL').run(target,id).changes!==1)
      throw Error('插件安装状态已变化，请刷新后重试');
    return this.get(id);
  }
  #stage(id){
    if(typeof id!=='string'||!journalId.test(id))throw Error('无效的安装记录');
    return join(this.plugins,'.stage-'+id);
  }
  async #legacyMarker(dest,ver){
    const marker=join(dirname(dest),'.installing-'+ver);
    const st=await statIfPresent(marker);
    return st?.isDirectory()&&(await readdir(marker)).length===0?marker:null;
  }
  async #recoverLegacyMarkers(){
    // Pre-0.1.4 markers carry no digest. Only clear markers for an empty
    // destination or a registered, verified release. Retry of an orphan
    // requires an explicit import of byte-identical, trusted source.
    for(const plugin of await readdir(this.plugins,{withFileTypes:true})){
      if(!plugin.isDirectory()||!validId(plugin.name))continue;
      const parent=join(this.plugins,plugin.name);
      let entries;
      try{entries=await readdir(parent,{withFileTypes:true});}
      catch{this.recoveryIssues.push({id:plugin.name,key:plugin.name});continue;}
      for(const item of entries){
        if(!item.name.startsWith('.installing-'))continue;
        const ver=item.name.slice(12);
        if(!version.test(ver))continue;
        try{
          const dest=this.entry(plugin.name,ver), marker=await this.#legacyMarker(dest,ver);
          if(!marker)continue;
          const st=await statIfPresent(dest), digest=this.digest(plugin.name,ver);
          if(!st||(st.isDirectory()&&digest&&(await inspect(dest)).digest===digest))await rmdir(marker);
          else this.recoveryIssues.push({id:plugin.name,key:plugin.name+'@'+ver});
        }catch{this.recoveryIssues.push({id:plugin.name,key:plugin.name+'@'+ver});}
      }
    }
  }
  async #finishInstall(row){
    const stage=this.#stage(row.stage_id);
    const present=await directoryIfPresent(stage);
    // A staged payload has not been moved yet. Never touch a conflicting
    // destination in that case, nor any registered version after commit.
    if(row.plugin_id!==null && !(present&&await statIfPresent(join(stage,'payload')))){
      const dest=this.entry(row.plugin_id,row.version);
      if(!this.digest(row.plugin_id,row.version)&&await directoryIfPresent(dirname(dest))&&await directoryIfPresent(dest)){
        const bundle=await inspect(dest);
        if(bundle.digest!==row.digest)throw Error('待恢复插件与安装记录不一致');
        const quarantine=join(this.plugins,'.recovered-'+row.stage_id);
        if(await statIfPresent(quarantine))throw Error('恢复位置已存在，未覆盖');
        await rename(dest,quarantine);
      }
    }
    if(present)await rm(stage,{recursive:true,force:true});
    this.db.prepare('DELETE FROM install_journal WHERE stage_id=?').run(row.stage_id);
  }
  async import(source,{confirm=async()=>true,publication,stageManaged=false,beforeActivate,expectedId}={}) {
    const st=await lstat(source);
    if(!st.isDirectory()&&!(st.isFile()&&basename(source).toLowerCase().endsWith('.zip')))throw Error('请选择插件目录或 ZIP');
    if(!st.isDirectory()&&st.size>MAX_ZIP_SIZE)throw Error('ZIP 文件超过导入限制');
    const stageId=randomUUID(), stage=this.#stage(stageId), payload=join(stage,'payload');
    const row={stage_id:stageId,plugin_id:null,version:null,digest:null};
    this.db.prepare('INSERT INTO install_journal(stage_id) VALUES(?)').run(stageId);
    try {
      await mkdir(stage);
      if(st.isDirectory()){await scan(source);await cp(source,payload,{recursive:true,force:false,errorOnExist:true});}
      else {await mkdir(payload);await unzip(source,payload);}
      const bundle=await inspect(payload), m=bundle.manifest;
      if(expectedId&&m.id!==expectedId)throw Error('所选插件包与当前插件不匹配，请选择相同插件的新版本');
      if(expectedId&&!this.get(expectedId))throw Error('原插件不存在或已卸载，请刷新后重试');
      if(expectedId&&this.get(expectedId).active===m.version)throw Error('该版本已是当前版本，请选择其他版本');
      if(publication && (publication.digest!==bundle.digest||publication.plugin!==m.id||publication.version!==m.version))throw Error('发布内容与确认的草稿不一致');
      const previous=this.get(m.id)??this.removed().find(p=>p.id===m.id);
      const crossSchema=!!previous&&schemaOf(previous.manifest)!==schemaOf(m);
      if(crossSchema&&(previous.removed_at||!migrationChain(previous.manifest,m)))
        throw Error('SQLite 业务库版本不兼容；需提供完整的安全迁移路径');
      const existing=this.digest(m.id,m.version);
      if(existing){
        if(publication)throw Error('该版本已经安装或发布，请提高版本号');
        if(existing!==bundle.digest)throw Error('相同版本包含不同内容，请更新版本号');
        if(!previous?.removed_at)return crossSchema||expectedId?{...this.get(m.id),stagedVersion:m.version}:this.get(m.id);
        if(!await confirm(m))return null;
        return await this.restore(m.id,m.version);
      }
      if(!await confirm(m))return null;
      const staged=crossSchema||stageManaged&&bundle.python&&!!previous&&!previous.removed_at&&!publication;
      if(beforeActivate&&!staged&&bundle.python){
        await beforeActivate(bundle,payload);
        if((await inspect(payload)).digest!==bundle.digest)throw Error('准备插件时内容已改变，未安装');
      }
      const dest=this.entry(m.id,m.version);
      await mkdir(dirname(dest),{recursive:true});
      await directoryIfPresent(dirname(dest));
      const occupied=await statIfPresent(dest);
      let legacy=null;
      if(occupied){
        legacy=await this.#legacyMarker(dest,m.version);
        if(!legacy||!occupied.isDirectory()||(await inspect(dest)).digest!==bundle.digest)
          throw Error('目标插件目录已存在，未覆盖；若为旧版中断，请重新导入原包');
      }else{
        // Commit the intent before moving the payload, so a process exit can
        // be reconciled against the version registry on the next launch.
        this.db.prepare('UPDATE install_journal SET plugin_id=?,version=?,digest=? WHERE stage_id=?').run(m.id,m.version,bundle.digest,stageId);
        Object.assign(row,{plugin_id:m.id,version:m.version,digest:bundle.digest});
        await rename(payload,dest);
      }
      this.db.exec('BEGIN IMMEDIATE');
      try{
        publication?.verify();
        const latest=this.get(m.id)??this.removed().find(p=>p.id===m.id);
        if((latest?.active??null)!==(previous?.active??null)||!!latest?.removed_at!==!!previous?.removed_at)
          throw Error('安装期间插件状态发生变化，未安装');
        if(!staged)this.db.prepare('INSERT INTO plugins(id,active) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET active=excluded.active,removed_at=NULL').run(m.id,m.version);
        this.db.prepare('INSERT INTO versions VALUES(?,?,?,?,?)').run(m.id,m.version,bundle.digest,JSON.stringify(m),now());
        publication?.mark();
        this.db.exec('COMMIT');
      }catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}
      if(legacy){
        try{
          await rmdir(legacy);
          this.recoveryIssues=this.recoveryIssues.filter(issue=>issue.key!==m.id+'@'+m.version);
        }catch{/* retry marker removal at next launch */}
      }
      const item=this.get(m.id);
      return staged?{...item,stagedVersion:m.version}:item;
    } finally {
      try{await this.#finishInstall(row);}
      catch{this.recoveryIssues.push({id:row.plugin_id,key:row.stage_id});}
    }
  }
  begin(plugin,command){const id=randomUUID();this.db.prepare("INSERT INTO runs(id,plugin_id,version,command,status,started) VALUES(?,?,?,?,?,?)").run(id,plugin.id,plugin.active,command,'queued',now());return id;}
  starting(id){this.db.prepare("UPDATE runs SET status='starting' WHERE id=? AND status='queued'").run(id);}
  running(id){this.db.prepare("UPDATE runs SET status='running',begun_at=? WHERE id=? AND status='starting'").run(now(),id);}
  stopping(id){this.db.prepare("UPDATE runs SET status='stopping' WHERE id=? AND status IN ('starting','running')").run(id);}
  finish(id,status,result,error,logs,reason,artifactDigest){
    const stamp=now();
    const finish=()=>this.db.prepare("UPDATE runs SET status=?,ended=?,result=?,error=?,logs=?,failure_code=?,artifact_digest=? WHERE id=? AND status IN ('queued','starting','running','stopping')")
      .run(status,stamp,result==null?null:JSON.stringify(result),error??null,JSON.stringify(logs),failureCodes.includes(reason)?reason:null,status==='succeeded'&&/^[a-f0-9]{64}$/.test(artifactDigest??'')?artifactDigest:null,id);
    if(reason!=='cleanup-unconfirmed')return finish();
    return withInterruptionTransaction(this.db,()=>{
      const outcome=finish();
      if(outcome.changes===1)storeInterruption(this.db,id,reason,stamp);
      return outcome;
    });
  }
  interruption(pluginId){return readInterruption(this.db,pluginId);}
  acknowledgeInterruption(pluginId,runId){return withInterruptionTransaction(this.db,()=>clearInterruption(this.db,pluginId,runId));}
  record(id,scope){if(typeof id!=='string')return null;const row=scope?this.db.prepare('SELECT * FROM runs WHERE id=? AND plugin_id=?').get(id,scope):this.db.prepare('SELECT * FROM runs WHERE id=?').get(id);return row?{...row,result:row.result?JSON.parse(row.result):null,logs:JSON.parse(row.logs)}:null;}
  managedOutputPort(row,manifest=null){
    if(row?.status!=='succeeded'||!row.result)return null;
    const stored=manifest??JSON.parse(this.db.prepare('SELECT manifest FROM versions WHERE plugin_id=? AND version=?').get(row.plugin_id,row.version)?.manifest??'null');
    const port=stored?.commands?.find(x=>x.id===row.command)?.automation?.outputContract;
    return port?.transport==='file'&&typeof row.result[port.field]==='string'?port:null;
  }
  managedOutputName(row,manifest=null){
    const port=this.managedOutputPort(row,manifest);
    return port?row.result[port.field]:null;
  }
  records(id){
    const rows=id?this.db.prepare('SELECT * FROM runs WHERE plugin_id=? ORDER BY started DESC LIMIT 100').all(id):this.db.prepare('SELECT * FROM runs ORDER BY started DESC LIMIT 100').all();
    const cached=new Map(),load=this.db.prepare('SELECT manifest FROM versions WHERE plugin_id=? AND version=?');
    return rows.map(x=>{
      const row={...x,result:x.result?JSON.parse(x.result):null,logs:JSON.parse(x.logs)};
      if(row.status==='succeeded'&&row.result){
        const key=x.plugin_id+'@'+x.version;
        if(!cached.has(key))cached.set(key,JSON.parse(load.get(x.plugin_id,x.version)?.manifest??'null'));
        const port=this.managedOutputName(row,cached.get(key));
        if(port)row.managedFile=port;
      }
      return row;
    });
  }
}
