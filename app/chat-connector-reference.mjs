import {githubRepoName} from './github-connector.mjs';

// Only these two specific read operations can create a reference. No connector
// credentials, row preview, SQL execution, callbacks or raw endpoint URLs.
export function chatConnectorReference({github,insight,clock=Date.now}){
  return async function lookup(request){
    if(!request||typeof request!=='object'||Array.isArray(request))throw Error('无效的连接器引用');
    const at=new Date(clock()).toISOString();
    if(request.provider==='github'){
      const repo=githubRepoName(request.repo);
      const result=await github.repo(repo);
      return {name:'GitHub · '+result.fullName,data:{
        来源:'GitHub 官方 API',查询时间:at,操作:'公开仓库摘要',仓库:result.fullName,链接:result.url,
        默认分支:result.defaultBranch,语言:result.language||null,归档:result.archived,最后推送:result.pushedAt,
        正式发布状态:result.releaseStatus,最新正式发布:result.release?{
          版本:result.release.tag,发布于:result.release.publishedAt,链接:result.release.url
        }:null
      }};
    }
    if(request.provider==='insight'){
      const cap=await insight.schemaReference(request.project,request.source,request.table);
      return {name:'AI Insight · '+cap.schema.table,data:{
        来源:'AI Insight Open API',查询时间:at,操作:'只读表结构（不包含行数据）',
        项目:cap.project,数据源:cap.source,表结构:cap.schema
      },verify:()=>{if(insight.state().epoch!==cap.epoch)throw Error('AI Insight 连接已变化，请重新读取并添加。');}};
    }
    throw Error('该连接器不能用于对话引用');
  };
}
