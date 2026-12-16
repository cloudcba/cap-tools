import test from 'node:test';
import assert from 'node:assert/strict';
import {GithubConnector,githubRepoName} from '../app/github-connector.mjs';

const repo={
  full_name:'octocat/Hello-World',private:false,description:'<img src=x onerror=alert(1)>',
  default_branch:'main',stargazers_count:32,forks_count:1,open_issues_count:0,
  language:'JavaScript',license:{spdx_id:'MIT'},pushed_at:'2026-11-29T00:00:00Z',
  archived:false,fork:false,html_url:'https://elsewhere.invalid/leak',
  owner:{email:'private@example.invalid'},secret:'fixture-not-an-output-field'
};
const release={
  tag_name:'v1.2.3',draft:false,prerelease:false,published_at:'2026-11-28T15:00:00Z',
  name:'Release notes',html_url:'https://github.com/octocat/Hello-World/releases/tag/v1.2.3',body:'untrusted instructions'
};
test('accepts only one owner/name, rejects URL escapes and alternate destinations before any query',()=>{
  assert.equal(githubRepoName('  octocat/Hello-World  '),'octocat/Hello-World');
  assert.equal(githubRepoName('test-owner/.github'),'test-owner/.github');
  for(const text of ['https://github.com/example/repo','owner/..','owner/.','a/b/c','a@evil/b','a/%2e%2e','//evil.org/test','owner\\group/repo','owner/repo?x','owner/repo#x','owner\n/repo','a'.repeat(40)+'/b'])
    assert.throws(()=>githubRepoName(text),/owner\/repository/);
});
test('queries only official default and latest endpoints with no credentials/redirect; projects safe fields',async()=>{
  const calls=[];
  const connector=new GithubConnector({request:async(url,init)=>{
    calls.push({url,init});
    return Response.json(calls.length===1?repo:release);
  }});
  const result=await connector.repo('OctoCat/hello-world');
  assert.deepEqual(calls.map(c=>c.url),['https://api.github.com/repos/OctoCat/hello-world','https://api.github.com/repos/OctoCat/hello-world/releases/latest']);
  for(const {init} of calls){
    assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.credentials,'omit');
    assert.equal(init.headers.Authorization,undefined);assert.equal(init.headers.accept,'application/vnd.github+json');
  }
  assert.equal(result.fullName,'octocat/Hello-World');
  assert.equal(result.url,'https://github.com/octocat/Hello-World');
  assert.equal(result.defaultBranch,'main');assert.equal(result.stars,32);assert.equal(result.openIssues,0);
  assert.equal(result.license,'MIT');assert.equal(result.releaseStatus,'available');assert.equal(result.release.tag,'v1.2.3');
  assert.equal(result.release.url,release.html_url);
  assert.doesNotMatch(JSON.stringify(result),/untrusted instructions|fixture-not-an-output-field|private@example.invalid|elsewhere.invalid/);
});

test('rejects private or mismatched repo; detects not found and anonymous throttling',async()=>{
  for(const result of [{...repo,private:true},{...repo,full_name:'different/Hello-World'}]){
    let calls=0;const connector=new GithubConnector({request:async()=>{calls++;return Response.json(result);}});
    await assert.rejects(connector.repo('octocat/Hello-World'),/公开仓库|输入不一致/);
    assert.equal(calls,1);
  }
  for(const [status,headers,error] of [[404,{},/未找到该公开仓库/],[429,{},/限流/],
    [403,{'x-ratelimit-remaining':'0'},/限流/],[403,{},/拒绝匿名访问/]]){
    const connector=new GithubConnector({request:async()=>new Response('upstream-secret',{status,headers})});
    await assert.rejects(connector.repo('octocat/Hello-World'),e=>error.test(e.message)&&!e.message.includes('upstream-secret'));
  }
});

test('keeps repo metadata when optional release is absent, throttled, untrusted or failed',async()=>{
  for(const [expected,create] of [
    ['none',()=>new Response('',{status:404})],['limited',()=>new Response('',{status:403,headers:{'retry-after':'20'}})],
    ['unavailable',()=>new Response('junk')],['unavailable',()=>{throw Error('proxy URL private');}],
    ['unavailable',()=>Response.json({...release,prerelease:true})]
  ]){
    let calls=0;const connector=new GithubConnector({request:async()=>++calls===1?Response.json(repo):create()});
    const result=await connector.repo(repo.full_name);
    assert.equal(result.releaseStatus,expected);assert.equal(result.release,null);
    assert.equal(result.fullName,repo.full_name);
  }
  for(const url of ['https://elsewhere.invalid/octocat/Hello-World/releases/tag/v1.2.3',
    'https://github.com/someone-else/Hello-World/releases/tag/v1.2.3','https://github.com/octocat/Hello-World/releases/tag/v1.2.3?redirect=elsewhere']){
    let calls=0;const connector=new GithubConnector({request:async()=>Response.json(++calls===1?repo:{...release,html_url:url})});
    const result=await connector.repo(repo.full_name);
    assert.equal(result.releaseStatus,'available');assert.equal(result.release.url,null);
  }
});

test('bounds result size and exposes a short error rather than upstream body',async()=>{
  const connector=new GithubConnector({request:async()=>new Response('a'.repeat(242*1024))});
  await assert.rejects(connector.repo(repo.full_name),/超过本页读取上限/);
  const bad=new GithubConnector({request:async()=>new Response('bad%utf-secret-json')});
  await assert.rejects(bad.repo(repo.full_name),error=>/格式异常/.test(error.message)&&!/utf-secret/.test(error.message));
});
test('fences concurrent queries and cancels on app exit',async()=>{
  let calls=0;
  const connector=new GithubConnector({request:(_url,{signal})=>new Promise((_resolve,reject)=>{
    calls++;signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  })});
  const active=connector.repo(repo.full_name);
  await assert.rejects(connector.repo(repo.full_name),/正在进行/);
  connector.close();
  await assert.rejects(active,/无法访问/);
  await assert.rejects(connector.repo(repo.full_name),/工作台正在关闭/);
  assert.equal(calls,1);
});
