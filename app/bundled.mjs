import { join } from 'node:path';
import { inspect } from './catalog.mjs';

const starters=['excel-cleaner','file-rename'];
const additions=['commerce-dashboard','table-compare','product-art-studio','model-chat','json-health'];

export async function seedBundled(catalog, examples){
  const firstStart=!catalog.getSetting('starterImported');
  for(const n of [...starters,...additions]){
    const bundled=join(examples,n);
    const {manifest,digest}=await inspect(bundled);
    if(catalog.recoveryIssues.some(issue=>issue.id===manifest.id))continue;
    const key='bundled-managed:'+manifest.id;
    const installed=catalog.get(manifest.id);
    // Never replace a user-selected release. Adopt v1.0 built-ins only when
    // their code digest matches the known original bundle.
    const original={
      'local.excel-cleaner':'426f5923a2156f5dbf0568262f08a5b3cef26de02ae6123db47309fd563d24bb',
      'local.file-rename':'0ac34111486bc019dcef7337326ff692259a8cb498730fad61cb6d80c3f89d1d'
    }[manifest.id];
    const knownExcel101='79b67ba0b0579bb16ebc0a1470f3e34fcecb6abd8d532e3a70e95396f46d837f';
    const marker=catalog.getSetting(key);
    const seedKey='bundled-offered:'+manifest.id;
    const shouldOffer=(starters.includes(n)?firstStart:!catalog.getSetting(seedKey));
    const exactPreviousExcel=!marker&&manifest.id==='local.excel-cleaner'&&installed?.active==='1.0.1'&&catalog.digest(manifest.id,'1.0.1')===knownExcel101;
    const previous=marker??(exactPreviousExcel?'1.0.1':'1.0.0');
    if((shouldOffer&&!installed&&!catalog.removed().some(p=>p.id===manifest.id))||(
      installed?.active===previous &&
      catalog.digest(manifest.id,installed.active)===(catalog.getSetting(key+':digest')??(exactPreviousExcel?knownExcel101:original))&&
      !catalog.versions(manifest.id).some(x=>x.version===manifest.version)
    )){
      const placed=await catalog.import(bundled,{stageManaged:true});
      if(placed.active===manifest.version){
        catalog.setSetting(key,manifest.version);
        catalog.setSetting(key+':digest',digest);
      }else if(placed.stagedVersion){
        catalog.setSetting(key+':candidate',JSON.stringify({version:manifest.version,digest}));
      }
    }
    if(additions.includes(n)&&shouldOffer)catalog.setSetting(seedKey,'1');
  }
  if(firstStart&&!catalog.recoveryIssues.length)catalog.setSetting('starterImported','1');
}

export function noteBundledActivation(catalog,id,version){
  const key='bundled-managed:'+id;
  let candidate;try{candidate=JSON.parse(catalog.getSetting(key+':candidate')??'null');}catch{return;}
  if(candidate?.version!==version||catalog.digest(id,version)!==candidate.digest)return;
  catalog.setSetting(key,version);
  catalog.setSetting(key+':digest',candidate.digest);
  catalog.setSetting(key+':candidate','');
}
