import {createHash,randomUUID} from 'node:crypto';
import {mkdir,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import yauzl from 'yauzl';

export const LARK_CLI_VERSION='1.0.100';
// Official release asset digests: github.com/larksuite/cli/releases/expanded_assets/v1.0.100
const TARGETS={
  'darwin-x64':['darwin-amd64.tar.gz','7f5d442e5da3ae62b03a5b552880b651637b16b2eed91b588afaca6d72a6643a'],
  'darwin-arm64':['darwin-arm64.tar.gz','d068a27f608335016a8a7fb1b3cd1fccfb96bda92075a027e2bf1c4c23134e30'],
  'win32-x64':['windows-amd64.zip','93118ca1992b4e5f1a40c14301f6fbde703d5e9160a9113099e409b4bd1c1d8d'],
  'win32-arm64':['windows-arm64.zip','69bdaad4925567165086109b2ee02352dc81dc6b90e994095b14638e5cb8709e'],
  'linux-x64':['linux-amd64.tar.gz','cd7363f731c9e5dd2becd909837922cffea8aad229d581a84eb13c6aa0ce6808'],
  'linux-arm64':['linux-arm64.tar.gz','166e95ffaec34f82123f50316480250329884c09e71a6f92313047e2c5c3fa5d']
};
const MAX_ARCHIVE=24*1024*1024,MAX_BINARY=64*1024*1024;
export const larkInstallTarget=(platform=process.platform,arch=process.arch)=>TARGETS[platform+'-'+arch]??null;
const downloadUrl=file=>'https://github.com/larksuite/cli/releases/download/v'+LARK_CLI_VERSION+'/lark-cli-'+LARK_CLI_VERSION+'-'+file;
const filename=platform=>platform==='win32'?'lark-cli.exe':'lark-cli';
export const managedCliPath=(root,platform=process.platform)=>join(root,LARK_CLI_VERSION,filename(platform));
const approvedDownload=url=>{
  const parsed=new URL(url);
  return parsed.protocol==='https:'&&!parsed.username&&!parsed.password&&!parsed.port&&!parsed.hash&&
    ['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(parsed.hostname);
};
async function signedArchive(url,sha,request,signal){
  for(let i=0;i<4;i++){
    if(!approvedDownload(url))throw Error('官方 CLI 下载地址发生异常跳转');
    const response=await request(url,{redirect:'manual',signal});
    if([301,302,303,307,308].includes(response.status)){
      const to=response.headers.get('location');await response.body?.cancel();
      if(!to)throw Error('官方 CLI 下载跳转缺少地址');
      url=new URL(to,url).href;continue;
    }
    if(!response.ok||!response.body)throw Error('无法下载官方 CLI，请稍后重试');
    const digest=createHash('sha256'),chunks=[];
    let bytes=0;
    for await(const chunk of response.body){
      bytes+=chunk.byteLength;
      if(bytes>MAX_ARCHIVE)throw Error('官方 CLI 压缩包超出大小限制');
      digest.update(chunk);chunks.push(chunk);
    }
    if(digest.digest('hex')!==sha)throw Error('官方 CLI 压缩包校验未通过，未安装');
    return Buffer.concat(chunks,bytes);
  }
  throw Error('官方 CLI 下载跳转过多');
}
function fromTar(gzip,name){
  const tar=gunzipSync(gzip,{maxOutputLength:MAX_BINARY+1024*1024});
  let binary=null;
  for(let offset=0;offset+512<=tar.length;){
    const header=tar.subarray(offset,offset+512);
    if(header.every(byte=>byte===0))break;
    const file=header.toString('utf8',0,100).split('\0',1)[0];
    const size=header.toString('ascii',124,136).replace(/\0/g,'').trim();
    if(!/^[0-7]+$/.test(size))throw Error('不支持的 CLI 压缩包');
    const length=Number.parseInt(size,8),begin=offset+512;
    if(length>MAX_BINARY||begin+length>tar.length)throw Error('官方 CLI 压缩包损坏');
    if(file===name||file==='./'+name){
      if(binary||![0,48].includes(header[156])||!length)throw Error('官方 CLI 执行文件结构无效');
      binary=tar.subarray(begin,begin+length);
    }
    offset=begin+512*Math.ceil(length/512);
  }
  if(!binary)throw Error('下载包中找不到官方 CLI 执行文件');
  return binary;
}
function fromZip(archive,name){
  return new Promise((resolve,reject)=>{
    yauzl.fromBuffer(archive,{lazyEntries:true},(error,zip)=>{
      if(error){reject(error);return;}
      let binary=null,count=0;
      const fail=err=>{zip.close();reject(err);};
      zip.once('error',fail);zip.once('end',()=>binary?resolve(binary):reject(Error('下载包中找不到官方 CLI 执行文件')));
      zip.on('entry',entry=>{
        if(++count>64){fail(Error('官方 CLI 压缩包结构异常'));return;}
        if(entry.fileName!==name&&entry.fileName!=='./'+name){zip.readEntry();return;}
        if(binary||entry.uncompressedSize>MAX_BINARY||!entry.uncompressedSize){fail(Error('官方 CLI 执行文件结构无效'));return;}
        zip.openReadStream(entry,(err,stream)=>{
          if(err){fail(err);return;}
          const items=[];let bytes=0;
          stream.once('error',fail);
          stream.on('data',item=>{
            bytes+=item.length;if(bytes>MAX_BINARY){stream.destroy(Error('官方 CLI 执行文件超出大小限制'));return;}
            items.push(item);
          });
          stream.once('end',()=>{binary=Buffer.concat(items,bytes);zip.readEntry();});
        });
      });
      zip.readEntry();
    });
  });
}
export async function installLarkCli(root,{request=globalThis.fetch,signal,platform=process.platform,arch=process.arch}={}){
  const target=larkInstallTarget(platform,arch);
  if(!target)throw Error('当前系统没有配套的官方 Lark CLI，请手动选择已安装的执行文件');
  const [file,sha]=target,name=filename(platform);
  let binary;
  try{
    const archive=await signedArchive(downloadUrl(file),sha,request,AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(120000)]));
    binary=platform==='win32'?await fromZip(archive,name):fromTar(archive,name);
  }catch(e){
    if(e instanceof Error&&/(官方 CLI|压缩包|下载包)/.test(e.message))throw e;
    throw Error('无法完成官方 Lark CLI 下载或解包，请检查网络后重试');
  }
  const folder=join(root,LARK_CLI_VERSION),path=managedCliPath(root,platform),temp=join(folder,'.'+randomUUID()+'.download');
  signal?.throwIfAborted();
  try{
    await mkdir(folder,{recursive:true,mode:0o700});
    await writeFile(temp,binary,{mode:0o700,flag:'wx'});
    signal?.throwIfAborted();
    await rename(temp,path);
  }catch{throw Error('无法保存官方 Lark CLI；请关闭正在运行的 CLI 或检查本机目录权限');}
  finally{await rm(temp,{force:true}).catch(()=>{});}
  return path;
}
// Exposed to offline parser tests only; installation always verifies the digest first.
export {fromTar,fromZip};
