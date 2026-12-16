import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FILE = 'records.csv';
const MAX_BYTES = 512_000;
const MAX_COLUMNS = 32;
const MAX_ROWS = 1000;
const INVALID_XML = /[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/u;
const LOOKS_LIKE_FORMULA = /^\s*[=+\-@＝＋－＠]|^[\t\r\n]/u;

function field(value) {
  let text;
  if (value === null) text = '';
  else if (typeof value === 'string') {
    if (value.length > 2000 || INVALID_XML.test(value)) throw Error('单元格文字过长或含不可转换的控制字符。');
    text = LOOKS_LIKE_FORMULA.test(value) ? "'" + value : value;
  } else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value) &&
       (!Number.isInteger(value) || Number.isSafeInteger(value)))) text = String(value);
  else throw Error('单元格只支持字符串、安全数值、布尔值或 null；长编号请写成字符串。');
  return !text || /[",\r\n]/u.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export async function run({columns,rows}, ctx) {
  if (!Array.isArray(columns) || !columns.length || columns.length > MAX_COLUMNS ||
      columns.some(x => typeof x !== 'string' || !x.trim() || x.length > 80) ||
      new Set(columns).size !== columns.length ||
      !Array.isArray(rows) || rows.length > MAX_ROWS) throw Error('需提供 1–32 个不重复列名，明细至多 1000 行。');
  const header = columns.map(field);
  if (new Set(header).size !== header.length) throw Error('文本保护后出现相同列名，请调整表头。');
  const chunks = ['\uFEFF'];
  let bytes = 3;
  function add(cells) {
    const line = cells.join(',') + '\r\n';
    bytes += Buffer.byteLength(line);
    if (bytes > MAX_BYTES) throw Error('CSV 超过 512 KB，请拆分数据。');
    chunks.push(line);
  }
  add(header);
  for (const [index, row] of rows.entries()) {
    if (!Array.isArray(row) || row.length !== columns.length) throw Error('第 ' + (index + 1) + ' 行的列数与表头不一致。');
    add(row.map(field));
  }
  await writeFile(join(ctx.workDir, FILE), chunks.join(''), {encoding:'utf8',flag:'wx'});
  return {csvFile:FILE,rows:rows.length,columns:columns.length,bytes};
}
