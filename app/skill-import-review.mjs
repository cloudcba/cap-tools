import {randomUUID} from 'node:crypto';
import {readSkillPackage} from './skill-package.mjs';

const MS=10*60_000;
export class SkillImportReview{
  #pending=null; #picking=false;
  constructor(skills,{choose,read=readSkillPackage,clock=Date.now}){
    Object.assign(this,{skills,choose,read,clock});
  }
  async chooseFile(){
    if(this.#picking)throw Error('已有技能文件正在选择。');
    this.#pending=null;this.#picking=true;
    try{
      const file=await this.choose();if(!file)return null;
      const {raw,resources}=await this.read(file),result=this.skills.previewInstall(raw,resources);
      if(result.identical)return result;
      const token=randomUUID();
      this.#pending={token,raw,resources,expectedDigest:result.current?.digest??null,expires:this.clock()+MS};
      return {...result,token};
    }finally{this.#picking=false;}
  }
  commit(token){
    const p=this.#pending;
    if(!p||p.token!==token)throw Error('导入预览已变化，请重新选择文件。');
    this.#pending=null;
    if(this.clock()>=p.expires)throw Error('导入预览已过期，请重新选择文件。');
    return this.skills.install(p.raw,p.resources,{expectedDigest:p.expectedDigest});
  }
  cancel(token){if(this.#pending?.token===token)this.#pending=null;}
}
