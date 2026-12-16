const API='https://api.github.com';
const REPO=/^([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9_.-]{1,100})$/;
const MAX_DATA=240*1024;

export function githubRepoName(value){
  const name=typeof value==='string'?value.trim():'';
  const match=REPO.exec(name);
  if(!match||match[2]==='.'||match[2]==='..')throw Error('请输入公开仓库的 owner/repository，例如 octocat/Hello-World');
  return name;
}
const string=(value,max)=>typeof value==='string'
  ?value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,max)
  :'';
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const time=value=>{
  if(typeof value!=='string'||value.length>40)return null;
  const parsed=Date.parse(value);
  return Number.isFinite(parsed)?new Date(parsed).toISOString():null;
};
const plainObject=value=>value&&typeof value==='object'&&!Array.isArray(value);
const officialRepoUrl=name=>'https://github.com/'+name;
function repoInfo(raw,name){
  if(!plainObject(raw)||raw.private!==false||typeof raw.full_name!=='string')
    throw Error('未收到明确的公开仓库回执');
  const fullName=githubRepoName(raw.full_name);
  if(fullName.toLowerCase()!==name.toLowerCase())
    throw Error('返回的仓库与输入不一致，请核对完整仓库名称');
  let license=string(raw.license?.spdx_id,50);
  if(license==='NOASSERTION')license=string(raw.license?.name,140);
  return {fullName,url:officialRepoUrl(fullName),description:string(raw.description,480),defaultBranch:string(raw.default_branch,160),
    stars:count(raw.stargazers_count),forks:count(raw.forks_count),openIssues:count(raw.open_issues_count),
    language:string(raw.language,60),license,pushedAt:time(raw.pushed_at),archived:raw.archived===true,fork:raw.fork===true};
}
function latestInfo(raw,name){
  if(!plainObject(raw)||raw.draft!==false||raw.prerelease!==false)throw Error('未收到可识别的正式发布结果');
  const tag=string(raw.tag_name,120);
  if(!tag)throw Error('正式发布缺少版本标识');
  // Compare the URL to GitHub's repository-specific releases path before exposing it.
  let url=null;
  try{
    if(typeof raw.html_url==='string'&&raw.html_url.length<=600){
      const parsed=new URL(raw.html_url),path='/'+name+'/releases/tag/';
      if(parsed.origin==='https://github.com'&&!parsed.username&&!parsed.password&&!parsed.search&&!parsed.hash&&
          parsed.pathname.slice(0,path.length).toLowerCase()===path.toLowerCase()&&parsed.pathname.length>path.length)
        url=parsed.href;
    }
  }catch{}
  return {tag,title:string(raw.name,220),url,publishedAt:time(raw.published_at)};
}
class GithubProblem extends Error {
  constructor(kind,message){super(message);this.kind=kind;}
}
function apiProblem(response){
  if(response.status===429||response.status===403&&
    (response.headers.get('x-ratelimit-remaining')==='0'||response.headers.has('retry-after')))
    return new GithubProblem('limit','GitHub 匿名访问已限流，请稍后重试');
  if(response.status===404)return new GithubProblem('not-found','未找到该公开仓库，请检查名称。此连接器不访问私有仓库。');
  if(response.status===403)return new GithubProblem('blocked','GitHub 拒绝匿名访问，请检查组织或网络策略');
  return new GithubProblem('http','GitHub 暂时未返回可用结果（HTTP '+response.status+'）');
}
async function jsonResponse(response){
  if(!response.body)throw new GithubProblem('invalid','GitHub 返回空响应');
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let length=0,body='';
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      length+=value.byteLength;
      if(length>MAX_DATA)throw new GithubProblem('invalid','GitHub 返回数据超过本页读取上限');
      body+=decoder.decode(value,{stream:true});
    }
    body+=decoder.decode();
  }catch(e){
    void reader.cancel().catch(()=>{});
    if(e instanceof GithubProblem)throw e;
    throw new GithubProblem('invalid','GitHub 响应没有完整读取，请重试');
  }finally{reader.releaseLock();}
  try{return JSON.parse(body);}
  catch{throw new GithubProblem('invalid','GitHub 响应格式异常');}
}
export class GithubConnector{
  #pending=false;#closed=new AbortController();
  constructor({request=globalThis.fetch,timeout=10000}={}){this.request=request;this.timeout=timeout;}
  close(){this.#closed.abort();}
  async #get(path,signal){
    let response;
    try{response=await this.request(API+path,{method:'GET',credentials:'omit',redirect:'error',signal,headers:{
      accept:'application/vnd.github+json','x-github-api-version':'2022-11-28'
    }});}
    catch{throw new GithubProblem('network','无法访问 GitHub 官方 API。请检查网络，或输入迁移后的仓库名称。');}
    if(!response.ok){
      void response.body?.cancel().catch(()=>{});
      throw apiProblem(response);
    }
    return jsonResponse(response);
  }
  async repo(value){
    const name=githubRepoName(value);
    if(this.#pending)throw Error('已有仓库查询正在进行');
    if(this.#closed.signal.aborted)throw Error('工作台正在关闭');
    this.#pending=true;
    const signal=AbortSignal.any([this.#closed.signal,AbortSignal.timeout(this.timeout)]);
    const path='/repos/'+name.split('/').map(encodeURIComponent).join('/');
    try{
      const info=repoInfo(await this.#get(path,signal),name);
      try{
        const release=latestInfo(await this.#get(path+'/releases/latest',signal),info.fullName);
        return {...info,releaseStatus:'available',release};
      }catch(error){
        const releaseStatus=error.kind==='not-found'?'none':error.kind==='limit'?'limited':'unavailable';
        return {...info,releaseStatus,release:null};
      }
    }finally{this.#pending=false;}
  }
}
