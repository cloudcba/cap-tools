// Intentionally render only the Markdown used by the bundled document. Raw HTML
// and images are never interpreted, and no requests are made while reading.
export function guideBlocks(markdown) {
  const lines = String(markdown).split(/\r?\n/);
  const blocks = [];
  const cells = line => line.trim().slice(1, -1).split('|').map(x => x.trim());
  const table = line => /^\s*\|.*\|\s*$/.test(line ?? '');
  const feature = /^(?:#{1,6}\s|>\s?|\s*[-*]\s|\s*\d+\.\s|\s*```|\s*\|)/;
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    if (!line.trim()) continue;
    if (line.trimStart().startsWith('```')) {
      const body = [];
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) body.push(lines[i++]);
      i++;
      blocks.push({ type: 'code', text: body.join('\n') });
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)/);
    if (heading) { blocks.push({type: 'heading', depth: heading[1].length, text: heading[2]}); continue; }
    if (table(line) && table(lines[i]) && cells(lines[i]).every(x => /^:?-{3,}:?$/.test(x))) {
      const head = cells(line), rows = [];
      i++;
      while (i < lines.length && table(lines[i])) rows.push(cells(lines[i++]));
      blocks.push({type: 'table', head, rows});
      continue;
    }
    if (/^>/.test(line)) {
      const items = [line.replace(/^>\s?/, '')];
      while (i < lines.length && /^>/.test(lines[i])) items.push(lines[i++].replace(/^>\s?/, ''));
      blocks.push({type: 'quote', text: items.join('\n')});
      continue;
    }
    const list = line.match(/^\s*([-*]|\d+\.)\s+(.*)/);
    if (list) {
      const ordered = /^\d/.test(list[1]);
      const items = [list[2]];
      while (i < lines.length) {
        const item = lines[i].match(/^\s*([-*]|\d+\.)\s+(.*)/);
        if (!item || /^\d/.test(item[1]) !== ordered) break;
        items.push(item[2]);i++;
      }
      blocks.push({type: 'list', ordered, items});
      continue;
    }
    const paragraph = [line];
    while (i < lines.length && lines[i].trim() && !feature.test(lines[i])) paragraph.push(lines[i++]);
    blocks.push({type: 'paragraph', text: paragraph.join('\n')});
  }
  return blocks;
}

export function paintGuide(parent, markdown, document = parent.ownerDocument) {
  function text(target, source) {
    const token = /(`[^`\n]+`|\*\*[^\n]+?\*\*|\[[^\]\n]+\]\(https:\/\/[^\s)]+\))/g;
    let at = 0;
    for (const match of source.matchAll(token)) {
      target.append(document.createTextNode(source.slice(at,match.index)));
      const value = match[0];
      const child = document.createElement(value[0] === '`' ? 'code' : value[0] === '*' ? 'strong' : 'span');
      if (value[0] === '[') {
        const index = value.indexOf('](');
        child.textContent = value.slice(1,index);
        child.title = value.slice(index+2,-1);
      } else if (value[0] === '*') text(child,value.slice(2,-2));
      else child.textContent = value.slice(1,-1);
      target.append(child);
      at = match.index + value.length;
    }
    target.append(document.createTextNode(source.slice(at)));
    return target;
  }
  function el(tag, value) {
    const element = document.createElement(tag);
    return value===undefined ? element : text(element,value);
  }
  const fragment = document.createDocumentFragment();
  for (const b of guideBlocks(markdown)) {
    if (b.type === 'heading') { fragment.append(el('h'+Math.min(b.depth+1,6), b.text)); }
    else if (b.type === 'code') {
      const pre = el('pre'), code = el('code');code.textContent = b.text;pre.append(code);fragment.append(pre);
    } else if (b.type === 'list') {
      const list = el(b.ordered ? 'ol' : 'ul');list.append(...b.items.map(x=>el('li',x)));fragment.append(list);
    } else if (b.type === 'table') {
      const wrap = el('div'), table = el('table'), head = el('thead'), body = el('tbody');
      const line = (cells, tag) => {const tr = el('tr');tr.append(...cells.map(x=>el(tag,x)));return tr;};
      wrap.className = 'guide-table';
      head.append(line(b.head,'th'));body.append(...b.rows.map(row=>line(row,'td')));
      table.append(head,body);wrap.append(table);fragment.append(wrap);
    } else fragment.append(el(b.type === 'quote' ? 'blockquote' : 'p',b.text));
  }
  parent.replaceChildren(fragment);
}
