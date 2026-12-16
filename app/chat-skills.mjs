import {createHash} from 'node:crypto';
import {load,FAILSAFE_SCHEMA} from 'js-yaml';
import {skillDigest,skillResources} from './skill-resources.mjs';

export const MAX_SKILL_BYTES=24_576;
const MAX_REFERENCE_BYTES=8192;
const slug=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const unsafe=/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u;
const sample=(name,description,body)=>`---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const builtinKeywords={
  'data-analysis-review':['数据分析','指标口径','数据质量','异常数据','缺失值','统计口径','报表校验'],
  'design-review':['界面评审','UI 设计','页面布局','竞品分析','交互体验','视觉设计','无障碍'],
  'delivery-review':['交付自检','验收','回归测试','测试用例','上线检查','release checklist']
};
function parseKeywords(metadata){
  const raw=metadata?.metadata?.['cap-tools-keywords'];
  if(typeof raw!=='string'||raw.length>360||unsafe.test(raw.replace(/\n/g,'')))return [];
  return [...new Set(raw.split(/[,，;；\n]/u).map(term=>term.normalize('NFKC').trim())
    .filter(term=>term.length>=2&&term.length<=28&&/[\p{L}\p{N}]/u.test(term)))].slice(0,12);
}
const builtin=[
  ['数据分析复核',sample('data-analysis-review','复核指标口径、来源与异常，区分已验证事实和待核实的推断。','# 数据分析复核\n\n先明确问题、数据范围和时间口径。分别检查粒度、重复、缺失、异常及对照组。对能计算的结论展示依据；没有数据时列出所需字段，不编造数字。输出：主要发现、证据、限制、下一步。')],
  ['竞品与界面评审',sample('design-review','根据产品目标审核界面层级、操作路径、可读性与可访问性。','# 竞品与界面评审\n\n先列出使用者、主要工作场景和关键动作。按信息层级、交互反馈、布局和无障碍给出具体判断。区分截图可见事实与假设。输出三项优先修改、预期价值和测试方式。')],
  ['交付自检',sample('delivery-review','根据任务目标整理功能、回归与验收检查，标注证据和未验证项。','# 交付自检\n\n先复述验收目标，按正常路径、边界和失败恢复列测试。仅把有证据的检查标为通过；没有真机、账号或数据的列为未验证。按阻断程度给出下一步，不执行外部操作。')]
];

export function parseSkill(raw){
  if(typeof raw!=='string'||Buffer.byteLength(raw)>MAX_SKILL_BYTES)throw Error('SKILL.md 不能超过 24 KiB。');
  const text=raw.replace(/^\ufeff/,'').replace(/\r\n?/g,'\n');
  if(unsafe.test(text))throw Error('技能包含不可安全显示的控制字符。');
  const match=/^---[ \t]*\n([\s\S]+?)\n---[ \t]*\n([\s\S]+)$/.exec(text);
  if(!match||match[1].length>8192||!match[2].trim())throw Error('SKILL.md 需要 YAML 元数据和非空 Markdown 正文。');
  let metadata;
  try{metadata=load(match[1],{schema:FAILSAFE_SCHEMA});}catch{throw Error('SKILL.md 的 YAML 元数据格式无效。');}
  const id=metadata?.name,description=metadata?.description;
  if(typeof id!=='string'||id.length>64||!slug.test(id))throw Error('技能 name 须为小写字母、数字和单连字符组成的标识。');
  if(typeof description!=='string'||!description.trim()||description.length>1024||unsafe.test(description))
    throw Error('技能 description 须为 1 至 1,024 个字符。');
  const digest=createHash('sha256').update(text).digest('hex');
  const version=metadata?.metadata?.version,keywords=parseKeywords(metadata);
  return {id,name:id,description:description.replace(/\s+/g,' ').trim(),text,body:match[2].trim(),digest,
    ...(keywords.length?{keywords}:{}),...(typeof version==='string'&&/^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/.test(version)?{version}:{})};
}
const publicRow=({text,body,enabled,...row})=>({...row,enabled:Boolean(enabled)});
const resourceIndex=({path,kind,size,sha256})=>({path,kind,size,sha256,usableInChat:kind==='text'&&size<=MAX_REFERENCE_BYTES});
const indexAssets=assets=>[...assets].sort((a,b)=>Buffer.compare(Buffer.from(a.path),Buffer.from(b.path))).map(resourceIndex);
const reviewInfo=({version,digest,text,resources})=>({version:version??null,digest,text,resources});
function resourceChanges(current,next){
  const old=new Map((current??[]).map(x=>[x.path,x.sha256])), incoming=new Map(next.map(x=>[x.path,x.sha256]));
  return {added:[...incoming.keys()].filter(p=>!old.has(p)),removed:[...old.keys()].filter(p=>!incoming.has(p)),
    changed:[...incoming.keys()].filter(p=>old.has(p)&&old.get(p)!==incoming.get(p))};
}

export class ChatSkills {
  constructor(db){
    this.db=db;this.builtin=new Map(builtin.map(([name,source])=>{
      const p=parseSkill(source);return [p.id,{...p,name,origin:'builtin',keywords:[...builtinKeywords[p.id]]}];
    }));
    db.exec(`CREATE TABLE IF NOT EXISTS cap_chat_skills(
      id TEXT PRIMARY KEY NOT NULL, source TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
    ); CREATE TABLE IF NOT EXISTS cap_chat_builtin_skill_flags(
      id TEXT PRIMARY KEY NOT NULL, enabled INTEGER NOT NULL
    ); CREATE TABLE IF NOT EXISTS cap_chat_skill_assets(
      id TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, content BLOB NOT NULL,
      PRIMARY KEY (id,path)
    ); CREATE TABLE IF NOT EXISTS cap_chat_skill_previous(
      id TEXT PRIMARY KEY NOT NULL, digest TEXT NOT NULL, source TEXT NOT NULL, assets TEXT NOT NULL, saved_at TEXT NOT NULL
    );`);
    if(!db.prepare('PRAGMA table_info(cap_chat_skills)').all().some(row=>row.name==='catalog_info'))
      db.exec('ALTER TABLE cap_chat_skills ADD COLUMN catalog_info TEXT');
    // One-time backfill for older profiles; normal listing does not read source.
    for(const {id} of db.prepare('SELECT id FROM cap_chat_skills WHERE catalog_info IS NULL').all())
      this.#index(id);
  }
  #index(id){
    const {enabled,...metadata}=publicRow(this.#row(id));
    this.db.prepare('UPDATE cap_chat_skills SET catalog_info=? WHERE id=?').run(JSON.stringify(metadata),id);
  }
  #row(id){
    if(typeof id!=='string'||id.length>64||!slug.test(id))throw Error('未找到技能。');
    const known=this.builtin.get(id);
    if(known)return {...known,resources:[],enabled:this.db.prepare('SELECT enabled FROM cap_chat_builtin_skill_flags WHERE id=?').get(id)?.enabled??1};
    const saved=this.db.prepare('SELECT source,enabled FROM cap_chat_skills WHERE id=?').get(id);
    if(!saved)throw Error('技能已移除或不存在。');
    const parsed=parseSkill(saved.source);
    const resources=this.db.prepare('SELECT path,kind,size,sha256 FROM cap_chat_skill_assets WHERE id=? ORDER BY path COLLATE BINARY').all(id)
      .map(resourceIndex);
    // Text otherwise looks identical when only a supporting file is updated.
    const digest=skillDigest(parsed.digest,resources);
    return {...parsed,origin:'local',enabled:saved.enabled,resources,digest};
  }
  list(){
    return [
      ...[...this.builtin.keys()].map(id=>publicRow(this.#row(id))),
      ...this.db.prepare('SELECT catalog_info,enabled FROM cap_chat_skills ORDER BY id').all()
        .map(row=>({...JSON.parse(row.catalog_info),enabled:Boolean(row.enabled)}))
    ];
  }
  read(id,digest){
    const p=this.#row(id);
    if(typeof digest!=='string'||digest!==p.digest)throw Error('技能已更新，请刷新后重新选择。');
    const previous=this.db.prepare('SELECT digest,saved_at FROM cap_chat_skill_previous WHERE id=?').get(id);
    return {...publicRow(p),text:p.text,previous:previous?{digest:previous.digest,savedAt:previous.saved_at}:null};
  }
  readResource(id,digest,path){
    const skill=this.read(id,digest);
    const entry=skill.resources.find(x=>x.path===path);
    if(!entry||entry.kind!=='text')throw Error('未找到可预览的文本资料。');
    const row=this.db.prepare('SELECT content FROM cap_chat_skill_assets WHERE id=? AND path=?').get(id,path);
    return {path,text:Buffer.from(row.content).toString('utf8')};
  }
  resourceBytes(id,digest){
    const {resources}=this.read(id,digest);
    const read=this.db.prepare('SELECT content FROM cap_chat_skill_assets WHERE id=? AND path=?');
    return resources.map(row=>({path:row.path,bytes:Buffer.from(read.get(id,row.path).content)}));
  }
  selected(id,digest,referencePath){
    const p=this.#row(id);
    if(!p.enabled||typeof digest!=='string'||digest!==p.digest)throw Error('该技能已停用或更新，请重新选择。');
    let reference;
    if(referencePath!==undefined){
      if(typeof referencePath!=='string'||!p.resources.some(x=>x.path===referencePath&&x.usableInChat))
        throw Error('本轮仅可引用已选技能包内不超过 8 KiB 的文本资料。');
      reference=this.readResource(id,digest,referencePath);
    }
    return {id:p.id,name:p.name,digest:p.digest,body:p.body,...(reference?{reference}:{})};
  }
  #candidate(raw,resources){
    const p=parseSkill(raw);
    if(this.builtin.has(p.id))throw Error('不能用导入文件替换内置技能。');
    const assets=skillResources(resources),index=indexAssets(assets);
    return {assets,info:{...p,resources:index,digest:skillDigest(p.digest,index)}};
  }
  #installed(id){return this.db.prepare('SELECT 1 FROM cap_chat_skills WHERE id=?').get(id)?this.#row(id):null;}
  previewInstall(raw,resources=[]){
    const {info}=this.#candidate(raw,resources),current=this.#installed(info.id);
    return {id:info.id,description:info.description,identical:current?.digest===info.digest,
      current:current?reviewInfo(current):null,next:reviewInfo(info),changes:resourceChanges(current?.resources,info.resources)};
  }
  #previous(id,digest){
    const row=this.db.prepare('SELECT * FROM cap_chat_skill_previous WHERE id=? AND digest=?').get(id,digest);
    if(!row)throw Error('上一版已变化，请重新打开版本记录。');
    const assets=JSON.parse(row.assets).map(([path,data])=>({path,bytes:Buffer.from(data,'base64')}));
    const {info}=this.#candidate(row.source,assets);
    if(info.id!==id||info.digest!==digest)throw Error('历史内容校验失败，未恢复。');
    return {info,assets,savedAt:row.saved_at};
  }
  previewRestore(id,currentDigest,previousDigest){
    const current=this.#row(id);
    if(current.origin!=='local'||current.digest!==currentDigest)throw Error('当前版本已变化，请重新打开技能详情。');
    const {info,savedAt}=this.#previous(id,previousDigest);
    return {id,description:info.description,savedAt,current:reviewInfo(current),next:reviewInfo(info),
      changes:resourceChanges(current.resources,info.resources)};
  }
  restore(id,currentDigest,previousDigest){
    const current=this.#row(id);
    if(current.origin!=='local'||current.digest!==currentDigest)throw Error('当前版本已变化，请重新打开技能详情。');
    const {info,assets}=this.#previous(id,previousDigest);
    return this.install(info.text,assets,{expectedDigest:currentDigest});
  }
  install(raw,resources=[],{expectedDigest}={}){
    const {info:p,assets}=this.#candidate(raw,resources);
    this.db.exec('SAVEPOINT cap_install_skill');
    try{
      const current=this.#installed(p.id);
      if(expectedDigest!==undefined&&(current?.digest??null)!==expectedDigest)
        throw Error('当前版本已变化，请重新选择文件并预览。');
      if(current?.digest===p.digest){
        this.db.exec('RELEASE cap_install_skill');
        return this.list();
      }
      if(!current&&this.db.prepare('SELECT count(*) AS n FROM cap_chat_skills').get().n>=50)
        throw Error('本地技能已达 50 个，请先移除不需要的技能。');
      if(current){
        const previousAssets=JSON.stringify(this.resourceBytes(p.id,current.digest).map(a=>[a.path,a.bytes.toString('base64')]));
        this.db.prepare(`INSERT INTO cap_chat_skill_previous(id,digest,source,assets,saved_at) VALUES(?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET digest=excluded.digest,source=excluded.source,assets=excluded.assets,saved_at=excluded.saved_at`)
          .run(p.id,current.digest,current.text,previousAssets,new Date().toISOString());
      }
      this.db.prepare(`INSERT INTO cap_chat_skills(id,source,enabled) VALUES(?,?,1)
        ON CONFLICT(id) DO UPDATE SET source=excluded.source`).run(p.id,p.text);
      this.db.prepare('DELETE FROM cap_chat_skill_assets WHERE id=?').run(p.id);
      const put=this.db.prepare('INSERT INTO cap_chat_skill_assets(id,path,kind,size,sha256,content) VALUES(?,?,?,?,?,?)');
      for(const a of assets)put.run(p.id,a.path,a.kind,a.size,a.sha256,a.bytes);
      this.#index(p.id);
      this.db.exec('RELEASE cap_install_skill');
    }catch(e){this.db.exec('ROLLBACK TO cap_install_skill; RELEASE cap_install_skill');throw e;}
    return this.list();
  }
  enable(id,enabled){
    this.#row(id);
    if(typeof enabled!=='boolean')throw Error('技能状态无效。');
    if(this.builtin.has(id))this.db.prepare(`INSERT INTO cap_chat_builtin_skill_flags VALUES(?,?)
      ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled`).run(id,Number(enabled));
    else this.db.prepare('UPDATE cap_chat_skills SET enabled=? WHERE id=?').run(Number(enabled),id);
    return this.list();
  }
  remove(id){
    if(this.#row(id).origin!=='local')throw Error('内置技能可停用，不可移除。');
    this.db.exec('SAVEPOINT cap_remove_skill');
    try{
      this.db.prepare('DELETE FROM cap_chat_skill_assets WHERE id=?').run(id);
      this.db.prepare('DELETE FROM cap_chat_skill_previous WHERE id=?').run(id);
      this.db.prepare('DELETE FROM cap_chat_skills WHERE id=?').run(id);
      this.db.exec('RELEASE cap_remove_skill');
    }catch(e){this.db.exec('ROLLBACK TO cap_remove_skill; RELEASE cap_remove_skill');throw e;}
    return this.list();
  }
}
