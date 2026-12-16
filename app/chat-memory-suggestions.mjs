import {createHash,randomUUID} from 'node:crypto';

const setting='chat-memory-suggestions-v1';
const sensitive=/(?:密[码钥]|凭[据证]|口令|验证码|令牌|私钥|身份证|手机号|银行账号|银行卡|秘密|password|passphrase|secret|credential|api[ _-]?key|access[ _-]?token|bearer\s|private[ _-]?key|\bsk-[\w-]{8,}|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|https?:\/\/|(?:\d[ -]?){7,}|已隐去凭据)/i;
const oneOff=/(?:临时|暂时|先这样|这(?:一)?次|本次|当前这轮|今天|明天|昨晚|这周|本周|下周|这几天|切勿记|不要记|不用记|别记|不留存|不要保存|不保存|别保存)/;
const maxPending=40,maxReceipts=200;
const normalize=text=>String(text??'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const fingerprint=text=>createHash('sha256').update(normalize(text)).digest('hex');

export function extractMemorySuggestion(text){
  if(typeof text!=='string'||text.length>900||/[\x60<>\u0000-\u0008]/.test(text)||/^\s*(?:>|[「『“"])/m.test(text)||sensitive.test(text)||oneOff.test(text))return null;
  const utterance=text.trim();
  if(!utterance||utterance.includes('\n')||/[?？]\s*$/.test(utterance))return null;
  const explicit=utterance.match(/^(?:请\s*)?(?:帮我\s*)?(?:记住|记一下|记下来|请牢记|请记得)\s*[:：,，]?\s*(.+)$/u);
  const standing=utterance.match(/^(?:请\s*)?(?:以后|今后|往后|从现在起|长期|默认)\s*[:：,，]?\s*(.+)$/u);
  const preference=utterance.match(/^我(?:更)?(?:偏好|喜欢|习惯|希望以后)\s*(.+)$/u);
  const project=/^(?:这个|当前|本)项目.{0,36}(?:统一|一律|始终|默认|约定)/u.test(utterance);
  if(!explicit&&!standing&&!preference&&!project)return null;
  const body=(explicit?.[1]??standing?.[1]??utterance).trim().replace(/[。！!；;]+$/u,'');
  if(body.length<4||body.length>240||/[\p{Cc}\p{Cf}]/u.test(body)||sensitive.test(body)||!normalize(body))return null;
  return {title:project?'项目约定':preference?'长期偏好':'对话约定',body,evidence:utterance.slice(0,280)};
}

export class ChatMemorySuggestions {
  constructor({db,getSetting,setSetting,memory,clock=Date.now}){
    this.db=db;this.getSetting=getSetting;this.setSetting=setSetting;this.memory=memory;this.clock=clock;
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_memory_suggestions(
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL UNIQUE REFERENCES chat_turns(id) ON DELETE CASCADE,
        context_key TEXT NOT NULL, project_id TEXT REFERENCES chat_projects(id) ON DELETE CASCADE,
        digest TEXT NOT NULL, title TEXT, body TEXT, created_at INTEGER NOT NULL, resolved_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_chat_memory_suggestions_scope ON chat_memory_suggestions(project_id,digest,resolved_at);
    `);
    this.valid=`FROM chat_memory_suggestions s
      JOIN chat_conversations c ON c.id=s.conversation_id AND c.context_key=s.context_key AND c.project_id IS s.project_id
      JOIN chat_turns t ON t.id=s.turn_id AND t.conversation_id=c.id AND t.context_key=s.context_key AND t.purpose='chat' AND t.status='complete'
      LEFT JOIN chat_projects p ON p.id=s.project_id
      WHERE s.resolved_at IS NULL AND (s.project_id IS NULL OR p.id IS NOT NULL)`;
  }
  #generation=0;
  enabled(){return this.getSetting(setting)!=='0';}
  captureStamp(){return this.enabled()?this.#generation:null;}
  setEnabled(value){
    if(typeof value!=='boolean')throw Error('记忆建议设置无效。');
    if(this.enabled()!==value){this.setSetting(setting,value?'1':'0');this.#generation++;}
    return this.management();
  }
  #hasNote(projectId,digest){
    return this.db.prepare('SELECT body FROM chat_memory WHERE project_id IS ?').all(projectId)
      .some(row=>fingerprint(row.body)===digest);
  }
  collect({conversationId,turnId,contextKey,projectId,stamp}){
    if(this.captureStamp()!==stamp||stamp===null)return false;
    const row=this.db.prepare(`SELECT t.prompt FROM chat_turns t JOIN chat_conversations c ON c.id=t.conversation_id
      WHERE c.id=? AND c.context_key=? AND c.project_id IS ? AND t.id=? AND t.context_key=c.context_key
        AND t.status='complete' AND t.purpose='chat'`).get(conversationId,contextKey,projectId,turnId);
    const candidate=extractMemorySuggestion(row?.prompt);
    if(!candidate)return false;
    const digest=fingerprint(candidate.body);
    this.db.prepare('DELETE FROM chat_memory_suggestions WHERE resolved_at IS NULL AND id NOT IN (SELECT s.id '+this.valid+')').run();
    if(this.#hasNote(projectId,digest)||this.db.prepare('SELECT 1 FROM chat_memory_suggestions WHERE project_id IS ? AND digest=?').get(projectId,digest))return false;
    if(this.db.prepare('SELECT count(*) AS count '+this.valid).get().count>=maxPending)return false;
    const result=this.db.prepare('INSERT OR IGNORE INTO chat_memory_suggestions VALUES(?,?,?,?,?,?,?,?,?,NULL)')
      .run(randomUUID(),conversationId,turnId,contextKey,projectId,digest,candidate.title,candidate.body,this.clock());
    return !!result.changes;
  }
  count(conversationId){
    return this.db.prepare('SELECT count(*) AS count '+this.valid+' AND s.conversation_id=?').get(conversationId).count;
  }
  management(){
    const pending=this.db.prepare(`SELECT s.id,s.title,s.body,s.project_id AS projectId,c.title AS conversationTitle,
      s.conversation_id AS conversationId,s.turn_id AS turnId,t.prompt AS evidence,s.created_at AS createdAt `+
      this.valid+' ORDER BY s.created_at DESC,s.rowid DESC LIMIT ?').all(maxPending)
      .map(row=>({...row,evidence:row.evidence.trim().slice(0,280)}));
    return {...this.memory.management(),suggestions:{enabled:this.enabled(),pending}};
  }
  resolve(id,choice){
    if(typeof id!=='string'||id.length>80||!['save','dismiss'].includes(choice))throw Error('无效的记忆候选操作。');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const row=this.db.prepare('SELECT s.title,s.body,s.digest,s.project_id AS projectId '+this.valid+' AND s.id=?').get(id);
      if(!row)throw Error('这条建议已处理，或原对话的范围已变化。');
      if(choice==='save'&&!this.#hasNote(row.projectId,row.digest))
        this.memory.saveManaged({title:row.title,body:row.body,projectId:row.projectId});
      // Keep only a deduplication receipt. The original text remains in the conversation.
      this.db.prepare('UPDATE chat_memory_suggestions SET title=NULL,body=NULL,resolved_at=? WHERE id=?').run(this.clock(),id);
      this.db.prepare(`DELETE FROM chat_memory_suggestions WHERE id IN (
        SELECT id FROM chat_memory_suggestions WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC,rowid DESC LIMIT -1 OFFSET ?
      )`).run(maxReceipts);
      this.db.exec('COMMIT');
    }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
    return this.management();
  }
  dropTurn(id){this.db.prepare('DELETE FROM chat_memory_suggestions WHERE turn_id=?').run(id);}
  dropConversation(id){this.db.prepare('DELETE FROM chat_memory_suggestions WHERE conversation_id=?').run(id);}
}
