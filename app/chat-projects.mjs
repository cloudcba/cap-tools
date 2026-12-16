import {randomUUID} from 'node:crypto';
import {isAbsolute,normalize} from 'node:path';
import {statSync} from 'node:fs';

export function migrateChatProjects(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_projects(
      id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, folder_path TEXT, created_at INTEGER NOT NULL
    )
  `);
  if(!db.prepare('PRAGMA table_info(chat_conversations)').all().some(column=>column.name==='project_id'))
    db.exec('ALTER TABLE chat_conversations ADD COLUMN project_id TEXT REFERENCES chat_projects(id) ON DELETE SET NULL');
  db.exec('CREATE INDEX IF NOT EXISTS idx_chat_conversations_by_project ON chat_conversations(project_id)');
}

export function resolveChatProject(db,id){
  if(typeof id!=='string'||!db.prepare('SELECT 1 FROM chat_projects WHERE id=?').get(id))
    throw Error('未找到对话项目');
  return id;
}

function projectName(value){
  const name=typeof value==='string'?value.trim():'';
  if(!name||name.length>80||/[\x00-\x1f\x7f]/.test(name))throw Error('项目名称须为 1 至 80 个字符，且不能换行');
  return name;
}

const columns='id,name,folder_path AS folderPath,created_at AS createdAt';

export class ChatProjects {
  constructor(db){this.db=db;}
  list(){
    return this.db.prepare(`SELECT ${columns} FROM chat_projects ORDER BY created_at DESC,rowid DESC`).all();
  }
  create(value){
    const id=randomUUID();
    this.db.prepare('INSERT INTO chat_projects(id,name,created_at) VALUES(?,?,?)').run(id,projectName(value),Date.now());
    return this.#get(id);
  }
  rename(id,value){
    this.db.prepare('UPDATE chat_projects SET name=? WHERE id=?').run(projectName(value),resolveChatProject(this.db,id));
    return this.#get(id);
  }
  bind(id,folderPath){
    resolveChatProject(this.db,id);
    if(folderPath!==null){
      if(typeof folderPath!=='string'||folderPath.includes('\0')||!isAbsolute(folderPath))throw Error('请选择本地文件夹');
      folderPath=normalize(folderPath);
      // Validate only the directory itself. Never enumerate or include its contents in model prompts.
      if(!statSync(folderPath,{throwIfNoEntry:false})?.isDirectory())throw Error('所选文件夹不可用');
    }
    this.db.prepare('UPDATE chat_projects SET folder_path=? WHERE id=?').run(folderPath,id);
    return this.#get(id);
  }
  remove(id){
    resolveChatProject(this.db,id);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      // Detach explicitly even for a SQLite connection with foreign keys disabled.
      this.db.prepare('UPDATE chat_conversations SET project_id=NULL WHERE project_id=?').run(id);
      this.db.prepare('DELETE FROM chat_projects WHERE id=?').run(id);
      this.db.exec('COMMIT');
    }catch(err){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw err;}
    return true;
  }
  assign(conversationId,projectId){
    if(typeof conversationId!=='string'||!this.db.prepare('SELECT 1 FROM chat_conversations WHERE id=?').get(conversationId))
      throw Error('未找到对话');
    if(projectId!==null)resolveChatProject(this.db,projectId);
    this.db.prepare('UPDATE chat_conversations SET project_id=? WHERE id=?').run(projectId,conversationId);
    return true;
  }
  #get(id){
    return this.db.prepare(`SELECT ${columns} FROM chat_projects WHERE id=?`).get(id);
  }
}
