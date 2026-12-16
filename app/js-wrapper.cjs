const {pathToFileURL}=require('node:url');
const {DatabaseSync}=require('node:sqlite');
const wire=process.stdout.write.bind(process.stdout);
const writeLog=process.stderr.write.bind(process.stderr);
process.stdout.write=writeLog;
const send=m=>wire(JSON.stringify(m)+'\n');
send({type:'ready'});
(async ()=>{
  let db;
  try {
    const chunks=[];let bytes=0;
    for await(const chunk of process.stdin){
      bytes+=chunk.length;if(bytes>1048576)throw Error('运行参数过大');
      chunks.push(chunk);
    }
    const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(data.dbPath)db=new DatabaseSync(data.dbPath);
    const {run}=await import(pathToFileURL(data.entry).href);
    const ctx={workDir:data.workDir,db,log:message=>send({type:'log',message:String(message).slice(0,3000)}),
      progress:value=>send({type:'progress',value})};
    const payload=await run(data.input,ctx);
    if(!payload||typeof payload!=='object'||Array.isArray(payload))throw Error('业务脚本必须返回对象');
    const encoded=JSON.stringify(payload);
    if(Buffer.byteLength(encoded)>1000000)throw Error('结果过大，请改用产物文件');
    db?.close();db=null;
    send({type:'result',data:JSON.parse(encoded)});
  }catch(e){send({type:'error',message:String(e?.message??e).slice(0,3000)});}
  finally{db?.close();}
})();
