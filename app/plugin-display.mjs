// Keep in-app focus and native fullscreen separate, even when the OS transition is asynchronous.
export class PluginDisplay {
  constructor(){this.focus=false;this.owned=false;this.native=false;}
  status(){return {focus:this.focus,fullscreen:this.native||this.owned};}
  command(action,available){
    if(!['focus','fullscreen','exit'].includes(action))throw Error('无效的显示操作');
    if(action!=='exit'&&!available)return null;
    if(action==='exit'||(action==='focus'&&this.focus)){
      const exit=this.owned;
      this.focus=false;this.owned=false;return exit?false:null;
    }
    if(action==='focus'){this.focus=true;return null;}
    if(this.owned||this.native){this.focus=false;this.owned=false;return false;}
    this.focus=true;this.owned=true;return true;
  }
  event(isFull){
    this.native=isFull;
    if(!isFull&&this.owned){this.owned=false;this.focus=false;}
  }
}
