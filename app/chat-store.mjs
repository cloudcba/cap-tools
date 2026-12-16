import { randomUUID } from 'node:crypto';
import { migrateChatProjects,resolveChatProject } from './chat-projects.mjs';

import {chatSearchSnippet,foldChatSearch} from './chat-search.mjs';

const CONTROL=/[\x00-\x1f\x7f]/;
export function conversationTitle(value){
  const title=typeof value==='string'?value.trim():'';
  if(!title||title.length>80||CONTROL.test(title))throw Error('对话名称须为 1 至 80 个字符，且不能换行');
  return title;
}

export class ChatStore {
  constructor(db){
    this.db=db;
    this.searchRevision=0;
    db.function('cap_chat_search_fold',{deterministic:true},foldChatSearch);
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_conversations(
        id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, profile_id TEXT,
        context_key TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chat_turns(
        id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
        context_key TEXT NOT NULL, source_label TEXT NOT NULL, prompt TEXT NOT NULL,
        reply TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'sending'
          CHECK(status IN ('sending','complete','incomplete','stopped','failed')),
        ordinal INTEGER NOT NULL, activity TEXT NOT NULL DEFAULT '[]', purpose TEXT NOT NULL DEFAULT 'chat'
      );
      CREATE INDEX IF NOT EXISTS idx_chat_turns_by_conversation ON chat_turns(conversation_id,ordinal,id);
    `);
    const columns=db.prepare('PRAGMA table_info(chat_turns)').all().map(c=>c.name);
    if(!columns.includes('activity'))
      db.exec("ALTER TABLE chat_turns ADD COLUMN activity TEXT NOT NULL DEFAULT '[]'");
    if(!columns.includes('purpose'))db.exec("ALTER TABLE chat_turns ADD COLUMN purpose TEXT NOT NULL DEFAULT 'chat'");
    migrateChatProjects(db);
  }
  list(){
    return this.db.prepare('SELECT id,title,project_id AS projectId,profile_id AS profileId,updated_at AS updatedAt FROM chat_conversations ORDER BY updated_at DESC,rowid DESC').all().map(row=>({...row}));
  }
  search(raw){
    if(typeof raw!=='string'||raw.length>80)throw Error('搜索词须为 1 至 80 个字符');
    const query=foldChatSearch(raw);
    if(!query)return {entries:[],truncated:false};
    const rows=this.db.prepare(`
      WITH matches AS MATERIALIZED (
        SELECT c.id,c.title,c.project_id AS projectId,c.updated_at,c.rowid AS rank,
          instr(cap_chat_search_fold(c.title),?1)>0 AS titleHit,
          (SELECT t.id FROM chat_turns t WHERE t.conversation_id=c.id
            AND (instr(cap_chat_search_fold(t.prompt),?1)>0 OR instr(cap_chat_search_fold(t.reply),?1)>0)
            ORDER BY t.ordinal DESC,t.id DESC LIMIT 1) AS turnId
        FROM chat_conversations c
      )
      SELECT m.id,m.title,m.projectId,m.turnId,t.prompt,t.reply
        FROM matches m LEFT JOIN chat_turns t ON t.id=m.turnId
        WHERE m.titleHit OR m.turnId IS NOT NULL ORDER BY m.updated_at DESC,m.rank DESC LIMIT 51
    `).all(query);
    return {truncated:rows.length>50,entries:rows.slice(0,50).map(({id,title,projectId,turnId,prompt,reply})=>{
      const question=turnId&&chatSearchSnippet(prompt,query);
      const answer=turnId&&!question&&chatSearchSnippet(reply,query);
      return {id,title,projectId,titleMatch:chatSearchSnippet(title,query),
        hit:question?{id:turnId,role:'user',...question}:answer?{id:turnId+':reply',role:'assistant',...answer}:null};
    })};
  }
  get(id){
    return this.db.prepare('SELECT id,title,project_id AS projectId,profile_id AS profileId,context_key AS contextKey,updated_at AS updatedAt FROM chat_conversations WHERE id=?').get(id);
  }
  create(title,profile,projectId=null){
    if(projectId!==null)resolveChatProject(this.db,projectId);
    const id=randomUUID();
    this.db.prepare('INSERT INTO chat_conversations(id,title,profile_id,context_key,updated_at,project_id) VALUES(?,?,?,?,?,?)').run(id,title,profile,randomUUID(),Date.now(),projectId);
    this.searchRevision++;
    return id;
  }
  rename(id,title){
    this.db.prepare('UPDATE chat_conversations SET title=? WHERE id=?').run(title,id);
    this.searchRevision++;
  }
  select(id,profile){
    this.db.prepare('UPDATE chat_conversations SET profile_id=?,context_key=? WHERE id=? AND profile_id IS NOT ?').run(profile,randomUUID(),id,profile);
  }
  resetProfile(profile){
    this.db.prepare('UPDATE chat_conversations SET context_key=? WHERE profile_id=?').run(randomUUID(),profile);
  }
  removeProfile(profile){
    this.db.prepare('UPDATE chat_conversations SET profile_id=NULL,context_key=? WHERE profile_id=?').run(randomUUID(),profile);
  }
  delete(id){
    this.transaction(()=>{
      this.db.prepare('DELETE FROM chat_turns WHERE conversation_id=?').run(id);
      this.db.prepare('DELETE FROM chat_conversations WHERE id=?').run(id);
    });
    this.searchRevision++;
  }
  deleteTurn(conversationId,turnId){
    const deleted=this.db.prepare('DELETE FROM chat_turns WHERE conversation_id=? AND id=?').run(conversationId,turnId).changes>0;
    if(deleted)this.searchRevision++;
    return deleted;
  }
  transaction(fn){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=fn();this.db.exec('COMMIT');return result;}
    catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}
  }
  start(row,{persist}){
    this.transaction(()=>{
      if(persist)this.db.prepare('INSERT INTO chat_turns(id,conversation_id,context_key,source_label,prompt,ordinal,activity,purpose) VALUES(?,?,?,?,?,?,?,?)')
        .run(row.id,row.conversationId,row.contextKey,row.label,row.prompt,row.ordinal,JSON.stringify(row.activity),row.purpose??'chat');
      this.db.prepare('UPDATE chat_conversations SET updated_at=? WHERE id=?').run(Date.now(),row.conversationId);
    });
    if(persist)this.searchRevision++;
  }
  finish(id,status,reply,activity){
    if(this.db.prepare('UPDATE chat_turns SET status=?,reply=?,activity=? WHERE id=? AND status=\'sending\'').run(status,reply,JSON.stringify(activity),id).changes)this.searchRevision++;
  }
  turns(id){
    return this.db.prepare('SELECT id,source_label AS label,prompt,reply,status,ordinal,activity,purpose FROM chat_turns WHERE conversation_id=? ORDER BY ordinal,id').all(id);
  }
  latestTurn(id,contextKey){
    return this.db.prepare("SELECT prompt,reply,status,purpose,ordinal FROM chat_turns WHERE conversation_id=? AND context_key=? ORDER BY ordinal DESC,id DESC LIMIT 1").get(id,contextKey);
  }
  context(id,contextKey,limit){
    return this.db.prepare("SELECT prompt,reply FROM chat_turns WHERE conversation_id=? AND context_key=? AND status='complete' ORDER BY ordinal DESC,id DESC LIMIT ?").all(id,contextKey,limit).reverse();
  }
}
