// macOS grips the application menu globally, so preserve native text editing
// and window shortcuts without shipping Electron's default developer menus.
const edit=[['撤销','undo'],['重做','redo'],null,['剪切','cut'],['复制','copy'],['粘贴','paste'],['全选','selectAll']];
const menuItems=items=>items.map(item=>item?{label:item[0],role:item[1]}:{type:'separator'});
export const desktopMenu=[
  {label:'Cap Tools',submenu:menuItems([['关于 Cap Tools','about'],null,['隐藏 Cap Tools','hide'],['退出 Cap Tools','quit']])},
  {label:'编辑',submenu:menuItems(edit)},
  {label:'窗口',submenu:menuItems([['关闭窗口','close'],['最小化','minimize'],['切换全屏','togglefullscreen']])},
];
