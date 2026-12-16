import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exportBundle, inspect } from './catalog.mjs';
import { lineDiff, reviewedText, upgradeImpact } from './plugin-review.mjs';
import {assertStarterMode,configureStarter} from './plugin-starter.mjs';
import { acceptancePlan, removedBaselineCases, runAcceptance } from './acceptance.mjs';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const vid=/^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/;
const nextVersion=(a,b)=>{
  const aa=a.split('.').map(BigInt),bb=b.split('.').map(BigInt);
  const i=aa.findIndex((v,j)=>v!==bb[j]);return i!==-1&&aa[i]>bb[i];
};
const now=()=>new Date().toISOString();
const encode=x=>JSON.stringify(x,null,2)+'\n';
async function plain(path){
  const st=await lstat(path);
  if(!st.isDirectory())throw Error('草稿目录不是普通目录，未读取链接');
  return path;
}
function changes(a,b){
  const result=[];
  for(const path of new Set([...Object.keys(a),...Object.keys(b)])){
    const status=!Object.hasOwn(a,path)?'added':!Object.hasOwn(b,path)?'removed':a[path]!==b[path]?'modified':null;
    if(status)result.push({path,status});
  }
  return result.sort((a,b)=>a.path.localeCompare(b.path));
}
function sampleLimit(bundle,command){
  if(!command)return '指令不存在';
  if(bundle.manifest.runtime.type!=='javascript')return 'Python 或其他非 JS 环境';
  if(bundle.manifest.storage?.sqlite)return '需要插件 SQLite';
  if(command.confirm)return '需要交互确认';
  if(Object.keys(command.paths??{}).length)return '需要文件或目录';
  return null;
}
const sampleCommands=b=>[...b.commands.values()].filter(c=>!sampleLimit(b,c));
function splitPlan(bundle,plan,baseline){
  const groups={automatic:[],manual:[],missing:[],cases:[]};
  for(const c of plan){
    const command=bundle.commands.get(c.command),reason=sampleLimit(bundle,command);
    const wasAutomatic=c.key.startsWith('内置 / ')||baseline&&c.key.startsWith('原版本 / ')&&!sampleLimit(baseline.bundle,baseline.bundle.commands.get(c.command));
    const mode=!command||reason&&wasAutomatic?'missing':reason?'manual':'automatic';
    groups[mode].push(c);groups.cases.push({key:c.key,command:c.command,reject:c.reject===true,fields:Object.keys(c.expect??{}),mode,
      reason:reason&&wasAutomatic&&command?'原版本自动样例不能降级成人工验收':reason});
  }
  return groups;
}
export class Workshop {
  #busy=new Set();
  constructor(catalog,template,{runner,related=()=>({flows:[],schedules:[],grants:0})}={}){
    this.catalog=catalog;this.db=catalog.db;this.template=template;this.runner=runner;this.related=related;
    this.root=join(catalog.root,'workshop');
    this.cache=join(this.root,'_snapshots');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS plugin_drafts(id TEXT PRIMARY KEY, plugin TEXT NOT NULL, name TEXT NOT NULL,
        version TEXT NOT NULL, base_version TEXT, base_digest TEXT, baseline TEXT NOT NULL, created TEXT NOT NULL, exported TEXT,
        published TEXT, checked TEXT, last_digest TEXT, test_log TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS unique_draft_release ON plugin_drafts(plugin,version);
      CREATE TABLE IF NOT EXISTS draft_review_text(id TEXT NOT NULL REFERENCES plugin_drafts(id) ON DELETE CASCADE,path TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(id,path));
      CREATE TABLE IF NOT EXISTS draft_acceptance(id TEXT PRIMARY KEY REFERENCES plugin_drafts(id) ON DELETE CASCADE,digest TEXT NOT NULL,plan TEXT NOT NULL,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS draft_manual_acceptance(id TEXT PRIMARY KEY REFERENCES plugin_drafts(id) ON DELETE CASCADE,digest TEXT NOT NULL,plan TEXT NOT NULL,note TEXT NOT NULL,at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS draft_submissions(id TEXT PRIMARY KEY REFERENCES plugin_drafts(id) ON DELETE CASCADE,
        digest TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS draft_diagnostics(id TEXT PRIMARY KEY REFERENCES plugin_drafts(id) ON DELETE CASCADE,stage TEXT NOT NULL,result TEXT NOT NULL,code TEXT NOT NULL,at TEXT NOT NULL);
    `);
  }
  get busy(){return this.#busy.size;}
  async open(){
    await mkdir(this.root,{recursive:true});await plain(this.root);
    await mkdir(this.cache,{recursive:true});await plain(this.cache);
    for(const entry of await readdir(this.cache,{withFileTypes:true})){
      if(entry.isDirectory()&&/^stage-[A-Za-z0-9]{6}$/.test(entry.name))await rm(join(this.cache,entry.name),{recursive:true,force:true}).catch(()=>{});
    }
    return this;
  }
  list(){
    return this.db.prepare(`SELECT d.id,plugin,name,version,base_version,created,exported,published,checked,last_digest,
      s.digest AS submitted_digest,s.at AS submitted_at FROM plugin_drafts d LEFT JOIN draft_submissions s ON s.id=d.id ORDER BY d.rowid DESC`).all();
  }
  #row(id){
    if(typeof id!=='string'||!uuid.test(id))throw Error('无效的草稿 ID');
    const r=this.db.prepare('SELECT * FROM plugin_drafts WHERE id=?').get(id);
    if(!r)throw Error('没有找到该草稿');return r;
  }
  note(id,stage,result,code){
    this.#row(id);
    this.db.prepare('INSERT OR REPLACE INTO draft_diagnostics VALUES(?,?,?,?,?)').run(id,stage,result,code,now());
  }
  diagnostic(id){
    const r=this.#row(id),d=this.db.prepare('SELECT stage,result,code,at FROM draft_diagnostics WHERE id=?').get(id);
    return {plugin:r.plugin,version:r.version,baseVersion:r.base_version,latest:d??null};
  }
  async folder(id){
    const r=this.#row(id);
    await plain(this.root);
    const dir=await plain(join(this.root,r.id));
    await plain(join(dir,'plugin'));
    return dir;
  }
  handoff(id){
    const r=this.#row(id);
    return [
      '在 Cap Tools 的插件草稿目录工作，只编辑本目录内的 plugin/。不要读取工作台数据目录的其他内容。',
      '目标插件：'+r.name+'。保留 plugin.json 中的 ID '+r.plugin+' 和目标版本 '+r.version+'，保持 ui.entry、输入与输出 JSON Schema 有效。'+(r.base_version?' 旧版本 '+r.base_version+' 属于正式安装，只能在此草稿修改。':''),
      '按我接下来给出的使用场景开发。先核对现有主程序、清单、独立页面与样例；如升级，保留兼容输入和原数据结构，明确列出不兼容变化。',
      '保留独立 HTML/CSS/JS 页面，所有资源随包提供，不用远程脚本、网络或凭据。以合成样例测试，绝不修改真实业务文件。',
      '保留原版本的行为回归标准。如需新增规则，补充 acceptance.json 的合成输入和顶层标量预期。不要把期望改成迎合失败结果。补齐 README 的适用宿主、依赖、导入和排错说明。',
      '完成后汇报变更、测试输入、实际结果与未验证事项。不要自动安装、授权或推送；如用户要求发布，可用 CLI 发起本机发布请求，由用户在 Cap Tools 审阅确认。'
    ].join('\n');
  }
  async create({plugin,name,version='1.0.0',base=null,fromDraft=null,template}={}){
    if(template!==undefined){assertStarterMode(template);if(base||fromDraft)throw Error('升级草稿保留原版本，不选择入门模板');}
    if(typeof name!=='string'||!name.trim()||name.length>72||typeof plugin!=='string'||!vid.test(version))throw Error('请填写插件 ID、名称和数字版本号');
    this.catalog.entry(plugin,version);
    if(this.list().length>=50)throw Error('草稿数量达到上限');
    if(this.list().some(d=>d.plugin===plugin&&d.version===version))throw Error('该插件版本已经有草稿');
    let source=this.template,baseVersion=null,baseDigest=null;
    const old=this.catalog.get(plugin),archived=this.catalog.removed().some(x=>x.id===plugin);
    if(base){
      if(!old||base!==old.active||!this.catalog.versions(plugin).every(x=>nextVersion(version,x.version)))throw Error('请选择当前版本，并使用高于已安装版本的目标版本号');
      baseVersion=old.active;baseDigest=this.catalog.digest(plugin,baseVersion);source=this.catalog.entry(plugin,baseVersion);
      await plain(this.catalog.plugins);await plain(join(this.catalog.plugins,plugin));await plain(source);
    }else if(old||archived)throw Error('插件 ID 已存在；请从现有插件创建新版本');
    if(fromDraft){
      if(baseDigest&&(await inspect(source)).digest!==baseDigest)throw Error('正式版本无法核验');
      const d=await this.#load(fromDraft);
      if(!d.row.published||d.row.plugin!==plugin||d.row.version!==baseVersion)
        throw Error('继续开发必须以当前已发布插件为基线');
      source=d.root;
    }
    const sourceBundle=await inspect(source);
    if(baseDigest&&!fromDraft&&sourceBundle.digest!==baseDigest)throw Error('现有版本内容已变化，不能作为草稿基线');
    await plain(this.root);
    const id=randomUUID(),dir=join(this.root,id),target=join(dir,'plugin');
    await mkdir(dir,{mode:0o700});
    try{
      await cp(source,target,{recursive:true,force:false,errorOnExist:true});await plain(target);
      if((await inspect(target)).digest!==sourceBundle.digest)throw Error('源插件在创建草稿时变化');
      const manifest={...sourceBundle.manifest,id:plugin,name:name.trim(),version};
      if(baseVersion)await writeFile(join(target,'plugin.json'),encode(manifest));
      else await configureStarter(target,manifest,template??'cli');
      const b=await inspect(target);
      this.db.prepare('INSERT INTO plugin_drafts(id,plugin,name,version,base_version,base_digest,baseline,created) VALUES(?,?,?,?,?,?,?,?)')
        .run(id,plugin,name.trim(),version,baseVersion,baseDigest,JSON.stringify(b.fingerprints),now());
      if(!baseVersion){
        let remaining=512_000;
        for(const file of Object.keys(b.fingerprints)){
          if(remaining<1024)break;
          const t=await reviewedText(target,file,b.fingerprints[file],Math.min(remaining,64_000));
          if(t!==null){
            remaining-=Buffer.byteLength(t);
            this.db.prepare('INSERT INTO draft_review_text VALUES(?,?,?)').run(id,file,t);
          }
        }
      }
      await writeFile(join(dir,'AGENTS.md'),'# Cap Tools 插件草稿\n\n'+this.handoff(id)+'\n',{flag:'wx'});
      return id;
    }catch(e){
      this.db.prepare('DELETE FROM plugin_drafts WHERE id=?').run(id);
      await rm(dir,{recursive:true,force:true}).catch(()=>{});throw e;
    }
  }
  async #load(id){
    const row=this.#row(id),dir=await this.folder(id),root=join(dir,'plugin'),bundle=await inspect(root);
    if(bundle.manifest.id!==row.plugin||bundle.manifest.version!==row.version)throw Error('草稿的插件 ID 或版本号已变化，请恢复草稿设定');
    return {row,root,bundle};
  }
  #nextVersion(plugin){
    const versions=[...this.catalog.versions(plugin).map(x=>x.version),...this.list().filter(r=>r.plugin===plugin).map(r=>r.version)];
    const highest=versions.reduce((max,v)=>nextVersion(v,max)?v:max,'0.0.0');
    let [a,b,c]=highest.split('.').map(BigInt);
    if(c<999999n)c++;else if(b<999999n){b++;c=0n;}else{a++;b=0n;c=0n;}
    const result=[a,b,c].join('.');
    if(!vid.test(result))throw Error('当前版本超过自动递增范围，请检查版本策略');
    return result;
  }
  async openFromRelease(plugin){
    const old=this.catalog.get(plugin);
    if(!old)throw Error('请先安装该插件');
    const digest=this.catalog.digest(plugin,old.active);
    const existing=this.db.prepare('SELECT id FROM plugin_drafts WHERE plugin=? AND base_version=? AND base_digest=? AND published IS NULL ORDER BY rowid DESC LIMIT 1').get(plugin,old.active,digest);
    return existing?.id??this.create({plugin,name:old.manifest.name,version:this.#nextVersion(plugin),base:old.active});
  }
  async devStatus(id){
    const row=this.#row(id);
    const release=row.published?this.catalog.digest(row.plugin,row.version):null;
    const reference=release??row.last_digest;
    try{
      const s=await this.#load(id);
      const differs=reference?s.bundle.digest!==reference:
        changes(JSON.parse(row.baseline),s.bundle.fingerprints).length>0;
      return {state:differs?'changed':'clean',release:!!release,digest:s.bundle.digest,version:row.version};
    }catch{return {state:'invalid',release:!!release,digest:null,version:row.version};}
  }
  async nextDraft(id,version){
    const row=this.#row(id);
    if(!row.published)throw Error('请先发布或返回编辑当前草稿');
    return this.create({plugin:row.plugin,name:row.name,version:version??this.#nextVersion(row.plugin),base:row.version,fromDraft:id});
  }
  async #baseline(row){
    if(!row.base_version)return null;
    const root=this.catalog.entry(row.plugin,row.base_version);
    await plain(this.catalog.plugins);await plain(join(this.catalog.plugins,row.plugin));await plain(root);
    const b=await inspect(root);
    if(b.digest!==row.base_digest)throw Error('无法核验已安装基线，未读取差异');
    return {root,bundle:b};
  }
  #acceptanceResult(id,digest,plan){
    const r=this.db.prepare('SELECT * FROM draft_acceptance WHERE id=?').get(id);
    if(!r)return null;
    return r.digest===digest&&r.plan===JSON.stringify(plan)?JSON.parse(r.body):{passed:false,stale:true,at:null,rows:[]};
  }
  #manualResult(id,digest,plan){
    const r=this.db.prepare('SELECT digest,plan,note,at FROM draft_manual_acceptance WHERE id=?').get(id);
    return r&&r.digest===digest&&r.plan===JSON.stringify(plan)?{at:r.at}:null;
  }
  async manualAcceptance(id,digest,note,confirm){
    const text=typeof note==='string'?note.trim():'';
    if(text.length<8||text.length>300)throw Error('请填写 8 至 300 字的验收摘要，不要填入业务数据');
    const s=await this.snapshot(id,digest);
    try{
      const old=await this.#baseline(s.row),g=splitPlan(s.bundle,await acceptancePlan(s,old),old);
      if(!g.manual.length||g.missing.length)throw Error('没有可确认的人工样例，或仍缺少声明的指令');
      if(!await confirm(s.bundle.manifest,g.manual.length))return null;
      if(this.#row(id).last_digest!==digest)throw Error('草稿已重新校验，需重新确认');
      const at=now();
      this.db.prepare('INSERT OR REPLACE INTO draft_manual_acceptance VALUES(?,?,?,?,?)').run(id,digest,JSON.stringify(g.manual),text,at);
      return {at};
    }finally{await s.release();}
  }
  async validate(id){
    const checked=await this.#load(id), {row,bundle}=checked, previous=await this.#baseline(row);
    const plan=await acceptancePlan(checked,previous);
    const groups=splitPlan(bundle,plan,previous);
    const change=changes(previous?.bundle.fingerprints??JSON.parse(row.baseline),bundle.fingerprints);
    this.db.prepare('UPDATE plugin_drafts SET checked=?,last_digest=? WHERE id=?').run(now(),bundle.digest,id);
    const tested=row.test_log?JSON.parse(row.test_log):null,impact=upgradeImpact(previous?.bundle,bundle);
    if(impact){
      Object.assign(impact,this.related(row.plugin,row.base_version));
      const lost=await removedBaselineCases(checked,previous);
      if(lost.length){impact.blocking=true;impact.issues.push({kind:'test-regression',blocking:true,label:'请保留原版本验收规则：'+lost.join('、')});}
    }
    return {digest:bundle.digest,entry:bundle.manifest.ui.entry,runtime:bundle.manifest.runtime.type,change:change.slice(0,50),changeCount:change.length,impact,
      acceptance:{cases:groups.cases,report:this.#acceptanceResult(id,bundle.digest,groups.automatic),manual:this.#manualResult(id,bundle.digest,groups.manual)},
      commands:sampleCommands(bundle).map(c=>({id:c.id,title:c.title,input:c.inputDefinition})),tested:tested?.digest===bundle.digest?{status:tested.status,command:tested.command,at:tested.at}:null};
  }
  async submitForReview(id,digest){
    if(typeof digest!=='string'||!/^([a-f0-9]{64})$/.test(digest))throw Error('请提供静态自检返回的完整摘要');
    const row=this.#row(id);
    if(row.published)throw Error('已发布版本不能提交待审，请创建下一版本草稿');
    const result=await this.validate(id);
    if(result.digest!==digest)throw Error('草稿内容已变化，请重新自检');
    if(result.impact?.blocking||result.acceptance.cases.some(c=>c.mode==='missing'))throw Error('存在阻止发布的兼容性或样例问题，请先修复');
    const snapshot=await this.snapshot(id,digest);
    try{
      this.#canPublish(snapshot);
      if(this.#row(id).last_digest!==digest)throw Error('草稿已重新校验，请重新提交');
      this.db.prepare('INSERT OR REPLACE INTO draft_submissions VALUES(?,?,?)').run(id,digest,now());
      return {id,digest,status:'pending-desktop-review'};
    }finally{await snapshot.release();}
  }
  async review(id,digest,path){
    const s=await this.snapshot(id,digest);
    try{
      if(typeof path!=='string')throw Error('无效的文件');
      const prev=await this.#baseline(s.row), before=prev?.bundle.fingerprints??JSON.parse(s.row.baseline);
      const old=Object.hasOwn(before,path)?before[path]:null;
      const cur=Object.hasOwn(s.bundle.fingerprints,path)?s.bundle.fingerprints[path]:null;
      if((!old&&!cur)||old===cur)throw Error('未找到有变化的文件');
      const a=old?(prev?await reviewedText(prev.root,path,old):this.db.prepare('SELECT body FROM draft_review_text WHERE id=? AND path=?').get(id,path)?.body??null):'';
      const b=cur?await reviewedText(s.root,path,cur):'';
      if(a===null||b===null)return {kind:'summary',reason:'二进制、过大或旧草稿未保存原文；请在外部编辑器审阅',path};
      return {path,...lineDiff(a,b)};
    }finally{await s.release();}
  }
  async accept(id,digest,confirm){
    if(this.#busy.size)throw Error('已有草稿在试跑');
    this.#busy.add(id);let s;
    try{
      s=await this.snapshot(id,digest);
      const old=await this.#baseline(s.row),plan=splitPlan(s.bundle,await acceptancePlan(s,old),old).automatic,commands=sampleCommands(s.bundle);
      if(!plan.length)throw Error('没有配置样例验收');
      if(!this.runner)throw Error('运行器不可用');
      if(!await confirm(s.bundle.manifest,plan.length))return null;
      const r=await runAcceptance(plan,s,commands,this.runner),body={...r,at:now()};
      this.db.prepare('INSERT OR REPLACE INTO draft_acceptance VALUES(?,?,?,?)').run(id,digest,JSON.stringify(plan),JSON.stringify(body));
      return body;
    }finally{await s?.release();this.#busy.delete(id);}
  }
  async snapshot(id,expected){
    const s=await this.#load(id);
    if(typeof expected!=='string'||s.row.last_digest!==expected||s.bundle.digest!==expected)throw Error('草稿已修改，请重新校验再试');
    await plain(this.root);await plain(this.cache);
    const work=await mkdtemp(join(this.cache,'stage-')),root=join(work,'plugin');
    const release=()=>rm(work,{recursive:true,force:true}).catch(()=>{});
    try{
      await cp(s.root,root,{recursive:true,force:false,errorOnExist:true});await plain(root);
      const built=await inspect(root);
      if(built.digest!==expected)throw Error('复制时草稿发生变化，请重新校验');
      const tested=s.row.test_log?JSON.parse(s.row.test_log):null;
      return {row:s.row,root,work,bundle:built,release,tested:tested?.digest===built.digest?tested:null};
    }catch(e){await release();throw e;}
  }
  async sample(id,digest,command,input,confirm){
    if(this.#busy.size>=1)throw Error('已有草稿在试跑');
    this.#busy.add(id);
    let snapshot;
    try{
      snapshot=await this.snapshot(id,digest);
      const c=sampleCommands(snapshot.bundle).find(x=>x.id===command);
      if(!c||!this.runner||!input||typeof input!=='object'||Array.isArray(input)||Buffer.byteLength(JSON.stringify(input))>150000)throw Error('仅可试跑不接触业务文件且不使用插件库的 JS 指令');
      const values=JSON.parse(JSON.stringify(input));
      if(!c.inputValidator(values))throw Error('样例参数与指令输入不符');
      if(!await confirm(snapshot.bundle.manifest,c))return null;
      const result=await this.runner(snapshot,c,values);
      if(result.status==='succeeded'&&!c.outputValidator(result.data))throw Error('草稿输出与清单约定不符');
      const report={digest,command,status:result.status,at:now(),result:result.status==='succeeded'?result.data:null,
        error:result.status==='succeeded'?null:String(result.error??'试跑未成功').slice(0,300)};
      this.db.prepare('UPDATE plugin_drafts SET test_log=? WHERE id=?').run(JSON.stringify(report),id);
      return report;
    }finally{await snapshot?.release();this.#busy.delete(id);}
  }
  async exportZip(id,digest,choose){
    const s=await this.snapshot(id,digest);
    try{
      if(s.row.published&&this.catalog.digest(s.row.plugin,s.row.version)!==s.bundle.digest)
        throw Error('开发内容已变化，请先生成下一版本，不能导出同版本的新内容');
      const target=await choose(s.row.plugin+'-'+s.row.version+'.zip');
      if(!target)return false;
      const exported=await exportBundle(s.root,s.bundle.digest,target,this.catalog.root);
      if(exported)this.db.prepare('UPDATE plugin_drafts SET exported=? WHERE id=?').run(now(),id);
      return exported;
    }finally{await s.release();}
  }
  #canPublish(s){
    const {plugin,version,base_version,base_digest,published}=s.row;
    if(published||this.catalog.digest(plugin,version))throw Error('该版本已经安装或发布，请提高版本号');
    const old=this.catalog.get(plugin),removed=this.catalog.removed().some(x=>x.id===plugin);
    if(base_version){
      if(!old||old.active!==base_version||this.catalog.digest(plugin,base_version)!==base_digest)throw Error('当前已安装版本与草稿基线不一致，未覆盖');
      if(!this.catalog.versions(plugin).every(x=>nextVersion(version,x.version)))throw Error('发布版本须高于现有版本');
    }else if(old||removed)throw Error('该插件 ID 已被使用，未覆盖');
  }
  async publish(id,digest,confirm,beforeActivate,stillAllowed=()=>true){
    const s=await this.snapshot(id,digest);
    try{
      this.#canPublish(s);
      const old=await this.#baseline(s.row), plan=await acceptancePlan(s,old);
      if((await removedBaselineCases(s,old)).length)throw Error('请保留原版本的验收规则，再发布');
      if(upgradeImpact(old?.bundle,s.bundle)?.blocking)throw Error('缺少适用的受保护 SQLite 迁移路径，不支持自动迁移，未发布');
      const groups=splitPlan(s.bundle,plan,old);
      if(groups.missing.length)throw Error('样例指令不存在或原自动验收已不可运行，未发布');
      if(groups.automatic.length&&!this.#acceptanceResult(id,digest,groups.automatic)?.passed)throw Error('请先通过当前候选摘要的样例验收');
      if(groups.manual.length&&!this.#manualResult(id,digest,groups.manual))throw Error('请先确认当前候选摘要的人工验收');
      if(!await confirm(s.bundle.manifest))return null;
      this.#canPublish(s);
      return await this.catalog.import(s.root,{beforeActivate,publication:{digest,plugin:s.row.plugin,version:s.row.version,
        verify:()=>{if(!stillAllowed())throw Error('CLI 发布会话已关闭，未安装');this.#canPublish(s);if(this.#row(id).last_digest!==digest)throw Error('草稿已重新校验，请再次确认发布');},
        mark:()=>{
          const updated=this.db.prepare('UPDATE plugin_drafts SET published=? WHERE id=? AND published IS NULL AND last_digest=?').run(now(),id,digest);
          if(updated.changes!==1)throw Error('发布草稿状态已变化，未安装新版本');
        }
      }});
    }finally{await s.release();}
  }
}
