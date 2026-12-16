import {hostExtensions} from './host-extensions.mjs';
import {GithubConnector} from './github-connector.mjs';
import {FeishuConnection} from './feishu.mjs';

export function desktopConnectors({catalog,safeStorage,cliDirectory,insight,pickCli,openAuth,confirmSend,
  github=new GithubConnector(),feishu=new FeishuConnection(catalog,{safeStorage,cliDirectory})}){
  return hostExtensions([
    {apiVersion:1,id:'github',close:()=>github.close(),actions:{
      'public-repo':name=>github.repo(name)
    }},
    {apiVersion:1,id:'feishu',close:()=>feishu.close(),actions:{
      state:()=>feishu.state(),
      'webhook-save':value=>feishu.saveWebhook(value),
      'webhook-clear':()=>feishu.clearWebhook(),
      'cli-save':path=>feishu.saveCli(path),
      'cli-clear':()=>feishu.clearCli(),
      'cli-test':()=>feishu.testCli(),
      'cli-pick':()=>pickCli(),
      'cli-install':()=>feishu.installCli(),
      'cli-auth-start':brand=>feishu.startCliAuth(brand),
      'cli-auth-state':()=>feishu.cliAuthState(),
      'cli-auth-cancel':()=>feishu.cancelCliAuth(),
      'cli-auth-open':()=>feishu.openCliAuth(openAuth),
      send:input=>feishu.send(input,confirmSend)
    }},
    {apiVersion:1,id:'insight',close:()=>insight.disconnect(),actions:{
      state:()=>insight.state(),
      connect:config=>insight.connect(config),
      disconnect:()=>insight.disconnect(),
      projects:()=>insight.projects(),
      sources:project=>insight.sources(project),
      tables:(project,source)=>insight.tables(project,source),
      describe:(project,source,table)=>insight.describe(project,source,table),
      preview:(project,source,table)=>insight.preview(project,source,table)
    }}
  ]);
}
