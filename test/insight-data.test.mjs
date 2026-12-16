import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { InsightData,normalizeReadSql } from '../app/insight-data.mjs';

const token='synthetic-test-token-0000001';
const base='https://insight.example.test/workbench';
const src='/projects/p1/sources/s1';
const response=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const capabilities={api_version:'v1',scopes:['metadata:read','sql:draft','sql:read'],query:{source_types:['SQLite'],read_only:true,max_rows:1000},write_sql:false};
function fixture({caps=capabilities,sourceType='SQLite',override}={}){
  const calls=[];
  const db=new DatabaseSync(':memory:');
  db.exec("CREATE TABLE orders (month TEXT, qty INTEGER); INSERT INTO orders VALUES ('01',2),('01',5),('02',4),('03',9),('04',1),('05',1);");
  const service=new InsightData({fetchImpl:async(address,opts)=>{
    assert.equal(opts.headers.Authorization,'Bearer '+token);assert.equal(opts.redirect,'error');
    assert.ok(address.startsWith(base+'/api/open/v1'));
    const path=address.slice((base+'/api/open/v1').length), body=opts.body&&JSON.parse(opts.body);
    calls.push({path,method:opts.method,body});
    const custom=await override?.(path,opts);if(custom)return custom;
    if(path==='/capabilities')return response(caps);
    if(path==='/projects')return response([{id:'p1',name:'合成项目',password:'stripme'}]);
    if(path==='/projects/p1/sources')return response([{id:'s1',name:'合成测试库',type:sourceType,dsn:'stripme'}]);
    if(path===src+'/tables')return response([{name:'orders',schema_name:'main',comment:'untrusted description'}]);
    if(path===src+'/table?table=orders')return response({name:'orders',project_id:'p1',source_id:'s1',source_type:sourceType,
      columns:[{name:'month',type:'TEXT',comment:'untrusted'},{name:'qty',type:'INTEGER'}],guide:{markdown:'untrusted content'}});
    if(path===src+'/query'){
      const stmt=db.prepare(body.sql),columns=stmt.columns().map(c=>c.name),values=stmt.all();
      return response({status:'succeeded',columns,rows:values.slice(0,body.limit).map(r=>columns.map(k=>r[k])),
        row_count:Math.min(values.length,body.limit),truncated:values.length>body.limit,read_only:true,persisted:false});
    }
    return response({detail:'secret error'},404);
  }});
  return {service,calls,close:()=>{service.disconnect();db.close();}};
}
async function open(service){
  const state=await service.connect({url:base,token});
  await service.projects();await service.sources('p1');await service.tables('p1','s1');return state;
}

test('schema, five-row preview, draft binding and explicitly confirmed SQL use the real v1 request contract',async t=>{
  const {service,calls,close}=fixture();t.after(close);
  const state=await open(service);
  assert.equal(state.query,true);assert.ok(!JSON.stringify(state).includes(token));
  assert.deepEqual(await service.describe('p1','s1','orders'),{table:'orders',schema:'main',dialect:'SQLite',
    columns:[{name:'month',type:'TEXT'},{name:'qty',type:'INTEGER'}]});
  const sample=await service.preview('p1','s1','orders');
  assert.equal(sample.rowCount,5);assert.equal(sample.truncated,true);
  const ctx=service.promptContext('p1','s1','orders','按月汇总');
  assert.doesNotMatch(ctx.metadata,/untrusted|stripme|\["01",2\]/);
  assert.throws(()=>service.promptContext('p1','s1','orders',token),/不能将/);
  service.rememberDraft('c1','message-1',ctx);
  assert.equal(service.checkDraft('c1','p1','s1','orders'),'message-1');
  assert.throws(()=>service.checkDraft('c1','p1','other','orders'),/匹配/);
  const sql='SELECT month, SUM(qty) AS qty FROM orders GROUP BY month ORDER BY month';
  assert.equal(await service.execute({project:'p1',source:'s1',sql},()=>false),null);
  assert.equal(calls.filter(c=>c.method==='POST').length,1);
  const result=await service.execute({project:'p1',source:'s1',sql,limit:2},detail=>{
    assert.deepEqual(detail,{sql,limit:2,url:base,source:'合成测试库'});return true;
  });
  assert.deepEqual(result,{columns:['month','qty'],rows:[['01',7],['02',4]],rowCount:2,truncated:true});
  service.disconnect();
  assert.throws(()=>service.checkDraft('c1','p1','s1','orders'),/先连接/);
});

test('read-only shape and scope fail closed; changing the connection during confirmation cannot ship the old query',async t=>{
  const a=fixture({caps:{...capabilities,scopes:['metadata:read']}});t.after(a.close);
  assert.equal((await open(a.service)).query,false);
  await assert.rejects(a.service.preview('p1','s1','orders'),/sql:read/);assert.ok(!a.calls.some(c=>c.method==='POST'));
  const b=fixture();t.after(b.close);await open(b.service);
  await assert.rejects(b.service.execute({project:'p1',source:'s1',sql:'SELECT * FROM orders'},()=>{b.service.disconnect();return true;}),/已变化/);
  assert.ok(!b.calls.some(c=>c.method==='POST'));
  const c=fixture({override:(path)=>path.endsWith('/query')?response({status:'succeeded',rows:[],columns:[],row_count:0,truncated:false,read_only:false,persisted:false}):null});t.after(c.close);
  await open(c.service);
  await assert.rejects(c.service.preview('p1','s1','orders'),/未返回可确认/);
});

test('secret-safe errors, authorizer limits and large integer preview do not silently round',async t=>{
  const a=fixture({override:(path)=>path.endsWith('/query')?new Response(
    '{"status":"succeeded","columns":["id","payload"],"rows":[[9007199254740993,{"binary_bytes":21}]],"row_count":1,"truncated":false,"read_only":true,"persisted":false}',
    {headers:{'Content-Type':'application/json'}}):null});t.after(a.close);
  await open(a.service);
  assert.deepEqual((await a.service.preview('p1','s1','orders')).rows,[['9007199254740993','BLOB (21 字节)']]);
  const b=fixture({override:path=>path==='/projects'?response({detail:token+' root password'},401):null});t.after(b.close);
  await b.service.connect({url:base,token});
  await assert.rejects(b.service.projects(),e=>/令牌无效/.test(e.message)&&!e.message.includes(token));
  assert.equal(b.service.state().connected,false);
  await assert.rejects(b.service.connect({url:'http://example.test',token}),/仅支持 HTTPS/);
  await assert.rejects(b.service.connect({url:'https://user:password@example.test',token}),/不能带凭据/);
  const c=fixture({override:path=>path==='/projects'?new Response('[]',{headers:{'Content-Length':'1200001'}}):null});t.after(c.close);
  await c.service.connect({url:base,token});await assert.rejects(c.service.projects(),/超出上限/);
});

test('local SQL preflight is restrictive, while the AI Insight server remains the permission authority',()=>{
  assert.equal(normalizeReadSql("SELECT 'x;y', \"drop\" FROM orders;"),"SELECT 'x;y', \"drop\" FROM orders;");
  assert.match(normalizeReadSql('WITH a AS (SELECT 1) SELECT * FROM a'),/^WITH/);
  for(const sql of ['DELETE FROM orders','SELECT * FROM orders; SELECT 1','WITH a AS (SELECT 1) DELETE FROM orders',
    "SELECT 1 -- comment",'SELECT load_extension(1)',"SELECT 'unclosed","SELECT 1;  /* anything */"])
    assert.throws(()=>normalizeReadSql(sql),/只读|注释/);
});
