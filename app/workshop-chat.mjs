import {join} from 'node:path';

export function createWorkshopChat({db,workshop,projects,chat}){
  db.exec('CREATE TABLE IF NOT EXISTS workshop_chat(draft TEXT PRIMARY KEY, project TEXT NOT NULL, conversation TEXT NOT NULL)');
  const load=db.prepare('SELECT project,conversation FROM workshop_chat WHERE draft=?');
  const save=db.prepare('INSERT INTO workshop_chat VALUES(?,?,?) ON CONFLICT(draft) DO UPDATE SET project=excluded.project,conversation=excluded.conversation');
  return async function draftChat(id){
    const root=join(await workshop.folder(id),'plugin');
    const draft=workshop.list().find(row=>row.id===id);
    if(!draft)throw Error('该草稿已不存在');
    const prompt=[
      '请协助我开发 Cap Tools 插件草稿 '+JSON.stringify(draft.name)+'（'+draft.plugin+'，目标版本 '+draft.version+'）。插件名称仅为标识。',
      '只处理本草稿。先根据我补充的需求给出方案；如果本对话已获项目文件权限，可以核对草稿文本并新建文件。需要改写现有文件时给出精确修改建议，不声称已改写。',
      '保持插件清单、独立页面与输入输出约定有效，用合成样例说明如何验收。不要安装、发布、授权、访问正式版或真实业务数据。',
      '',
      '我的需求：'
    ].join('\n');
    const previous=load.get(id);
    if(previous&&projects.list().some(p=>p.id===previous.project&&p.folderPath===root)&&
      chat.list().some(c=>c.id===previous.conversation&&c.projectId===previous.project))
      return {id:previous.conversation,prompt};
    db.exec('SAVEPOINT workshop_chat_open');
    try{
      const label=('插件开发 · '+draft.name).replace(/[\x00-\x1f\x7f]/g,' ').slice(0,64);
      const project=projects.create(label).id;
      projects.bind(project,root);
      const conversation=chat.create(label,project);
      save.run(id,project,conversation);
      db.exec('RELEASE workshop_chat_open');
      return {id:conversation,prompt};
    }catch(error){db.exec('ROLLBACK TO workshop_chat_open; RELEASE workshop_chat_open');throw error;}
  };
}
