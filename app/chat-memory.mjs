import {randomUUID} from 'node:crypto';
const INVALID=/[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u;
const MAX_NOTES=100;
const columns='id, title, body, project_id AS projectId, revision, updated_at AS updatedAt';
export class ChatMemory {
  constructor(db,redact=value=>value){
    this.db=db;this.redact=redact;
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_memory (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        project_id TEXT REFERENCES chat_projects(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chat_memory_scope ON chat_memory(project_id, updated_at);
    `);
  }
  #scope(conversationId){
    const result=typeof conversationId==='string'&&conversationId.length<=80&&
      this.db.prepare('SELECT p.id AS projectId, p.name AS projectName FROM chat_conversations c LEFT JOIN chat_projects p ON p.id=c.project_id WHERE c.id=?').get(conversationId);
    if(!result)throw Error('未找到对话，无法读取记忆。');
    return result;
  }
  list(conversationId){
    const scope=this.#scope(conversationId);
    const entries=this.db.prepare(`SELECT ${columns} FROM chat_memory WHERE project_id IS NULL OR project_id=? ORDER BY updated_at DESC,rowid DESC LIMIT ?`).all(scope.projectId,MAX_NOTES);
    return {...scope,entries};
  }
  #entry(conversationId,id,revision){
    const {projectId}=this.#scope(conversationId);
    const row=typeof id==='string'&&id.length<=80&&Number.isSafeInteger(revision)&&
      this.db.prepare(`SELECT ${columns} FROM chat_memory WHERE id=? AND revision=? AND (project_id IS NULL OR project_id=?)`).get(id,revision,projectId);
    if(!row)throw Error('这条记忆已变化或不属于当前对话，请刷新后重新选择。');
    return row;
  }
  #write(input,projectId,row){
    const title=typeof input?.title==='string'?this.redact(input.title.trim()):'';
    const body=typeof input?.body==='string'?this.redact(input.body.replace(/\r\n?/g,'\n').replaceAll('\t','  ').trim()):'';
    if(!title||title.length>80||INVALID.test(title)||title.includes('\n'))throw Error('记忆标题须为 1 至 80 个字符，且不能换行。');
    if(!body||body.length>2000||INVALID.test(body))throw Error('记忆正文须为 1 至 2,000 个纯文本字符。');
    if(row){
      this.db.prepare('UPDATE chat_memory SET title=?,body=?,project_id=?,revision=revision+1,updated_at=? WHERE id=?')
        .run(title,body,projectId,Date.now(),row.id);
    }else{
      if(this.db.prepare('SELECT count(*) AS count FROM chat_memory').get().count>=MAX_NOTES)throw Error('最多保存 100 条记忆，请先删除不需要的记忆。');
      this.db.prepare('INSERT INTO chat_memory(id,title,body,project_id,revision,updated_at) VALUES(?,?,?,?,1,?)')
        .run(randomUUID(),title,body,projectId,Date.now());
    }
  }
  save(conversationId,input={}){
    const {id,revision,scope}=input??{},current=this.#scope(conversationId);
    if(scope!=='global'&&(scope!=='project'||!current.projectId))throw Error('当前对话未加入项目，请选择全局记忆。');
    this.#write(input,scope==='project'?current.projectId:null,id!=null?this.#entry(conversationId,id,revision):null);
    return this.list(conversationId);
  }
  management(){
    const projects=this.db.prepare('SELECT id,name FROM chat_projects ORDER BY name,id').all();
    const entries=this.db.prepare(`SELECT ${columns} FROM chat_memory ORDER BY updated_at DESC,rowid DESC LIMIT ?`).all(MAX_NOTES);
    return {projects,entries};
  }
  #managedEntry(id,revision){
    const row=typeof id==='string'&&id.length<=80&&Number.isSafeInteger(revision)&&
      this.db.prepare('SELECT id FROM chat_memory WHERE id=? AND revision=?').get(id,revision);
    if(!row)throw Error('这条记忆已变化，请刷新后再试。');
    return row;
  }
  saveManaged(input={}){
    const {id,revision,projectId}=input??{};
    if(projectId!==null&&(typeof projectId!=='string'||projectId.length>80||
      !this.db.prepare('SELECT 1 FROM chat_projects WHERE id=?').get(projectId)))throw Error('请选择有效的全局或项目范围。');
    this.#write(input,projectId,id!=null?this.#managedEntry(id,revision):null);
    return this.management();
  }
  deleteManaged(id,revision){
    const row=this.#managedEntry(id,revision);
    this.db.prepare('DELETE FROM chat_memory WHERE id=?').run(row.id);
    return this.management();
  }
  delete(conversationId,id,revision){
    const row=this.#entry(conversationId,id,revision);
    this.db.prepare('DELETE FROM chat_memory WHERE id=?').run(row.id);
    return this.list(conversationId);
  }
  preview(conversationId,id,revision){
    const row=this.#entry(conversationId,id,revision);
    const name=this.redact(row.title),body=this.redact(row.body);
    return {name,text:'标题：'+name+'\n正文：\n'+body};
  }
}
