export const maxChatAttachmentBytes=24000;
// Ignore textual clipboard flavors, including pasted file paths and file URLs.
export function pastedFiles(clipboard){
  if(!clipboard)return [];
  if(clipboard.files?.length)return Array.from(clipboard.files);
  return Array.from(clipboard.items??[]).filter(item=>item.kind==='file').map(item=>item.getAsFile()).filter(Boolean);
}
export async function readPastedTextFile(files){
  if(files.length!==1)throw Error('一次只能粘贴一个文件');
  const file=files[0];
  if(file.size>maxChatAttachmentBytes)throw Error('请选择 24 KB 以内的普通文本文件');
  return {name:file.name,bytes:new Uint8Array(await file.arrayBuffer())};
}
