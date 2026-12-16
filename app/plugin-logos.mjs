import {bundledLogoDigests} from './bundled-plugin-logos.mjs';

export const LOGO_UPLOAD_MAX=2*1024*1024;
const STORE_MAX=96*1024,MAX_SIDE=2048,MAX_OUTPUT_SIDE=128;
const PNG=Buffer.from([137,80,78,71,13,10,26,10]);
const bad=()=>Error('请选择有效的 PNG 图像，尺寸须在 16 × 16 至 2048 × 2048 之间。');
function dimensions(bytes,limit,side,min){
  if(!Buffer.isBuffer(bytes)||bytes.length<45||bytes.length>limit||!bytes.subarray(0,8).equals(PNG)||
    bytes.readUInt32BE(8)!==13||bytes.toString('ascii',12,16)!=='IHDR')throw bad();
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  if(width<min||height<min||width>side||height>side)throw bad();
  return {width,height};
}
const toDataUrl=bytes=>'data:image/png;base64,'+bytes.toString('base64');

export class PluginLogos {
  constructor(catalog){
    this.catalog=catalog;this.db=catalog.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS plugin_logo_overrides(
      plugin_id TEXT PRIMARY KEY REFERENCES plugins(id) ON DELETE CASCADE,
      png BLOB NOT NULL
    );`);
  }
  apply(plugins){
    const icons=new Map(this.db.prepare('SELECT plugin_id,png FROM plugin_logo_overrides').all().map(x=>[x.plugin_id,x.png]));
    return plugins.map(p=>{
      const shipped=Object.hasOwn(bundledLogoDigests,p.id)&&(!p.iconData||
        this.catalog.digest(p.id,p.active)===bundledLogoDigests[p.id]);
      if(shipped)p={...p,iconBundled:true};
      const value=icons.get(p.id);
      if(!value)return p;
      try{
        const image=Buffer.from(value);dimensions(image,STORE_MAX,MAX_OUTPUT_SIDE,1);
        return {...p,iconCustomized:true,iconData:toDataUrl(image)};
      }catch{return p;}
    });
  }
  replace(id,input,normalize){
    if(!this.catalog.get(id))throw Error('插件已卸载，请刷新。');
    if(typeof normalize!=='function')throw Error('图像处理不可用。');
    const {width,height}=dimensions(input,LOGO_UPLOAD_MAX,MAX_SIDE,16);
    const scale=Math.min(1,MAX_OUTPUT_SIDE/Math.max(width,height));
    const result=normalize(input,{
      sourceWidth:width,sourceHeight:height,
      width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))
    });
    const checked=dimensions(result,STORE_MAX,MAX_OUTPUT_SIDE,1);
    if(checked.width!==Math.max(1,Math.round(width*scale))||checked.height!==Math.max(1,Math.round(height*scale)))throw bad();
    this.db.prepare(`INSERT INTO plugin_logo_overrides(plugin_id,png) VALUES(?,?)
      ON CONFLICT(plugin_id) DO UPDATE SET png=excluded.png`).run(id,result);
    return true;
  }
  reset(id){
    if(!this.catalog.get(id))throw Error('插件已卸载，请刷新。');
    return this.db.prepare('DELETE FROM plugin_logo_overrides WHERE plugin_id=?').run(id).changes===1;
  }
}
