// The desktop keeps a bounded set of installed page instances. A draft preview
// is never a member, and version/digest changes require a fresh instance.
export class PluginPageTabs {
  #pages=new Map();
  constructor(limit=5){this.limit=limit;}
  list(){return [...this.#pages.values()].map(({id,version})=>({id,version}));}
  values(){return [...this.#pages.values()];}
  get(id){return this.#pages.get(id);}
  canOpen(id){return this.#pages.has(id)||this.#pages.size<this.limit;}
  remember(page){
    if(page.draft||!this.canOpen(page.id)||this.#pages.has(page.id))return false;
    this.#pages.set(page.id,page);return true;
  }
  forget(page){
    if(this.#pages.get(page.id)!==page)return false;
    return this.#pages.delete(page.id);
  }
  reusable(id,version,digest){
    const page=this.get(id);
    return page?.version===version&&page.digest===digest?page:null;
  }
}
