import { readFile, writeFile } from 'node:fs/promises';

export const guideName = 'Cap-Tools-Agent插件开发与任务拆分.md';

export function loadGuide(source) {
  return readFile(source, 'utf8');
}

/** File selection belongs to the host, not to any renderer or plugin. */
export async function saveGuide(source, chooseDestination) {
  const destination = await chooseDestination(guideName);
  if (!destination) return false;
  if (!destination.toLowerCase().endsWith('.md')) {
    throw Error('请使用 .md 扩展名保存');
  }
  const bytes = await readFile(source);
  try {
    await writeFile(destination, bytes, { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw Error('文件已存在，未覆盖。请选择新名称。');
    throw error;
  }
  return true;
}
