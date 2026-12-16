// This is a small Markdown subset, not an HTML renderer. No syntax can
// introduce a link, an external asset, HTML, or executable code.
const MAX_SOURCE=48_000;
const openingFence=/^ {0,3}(`{3,}|~{3,})(.*)$/;
const closingFence=/^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const heading=/^ {0,3}(#{1,6})[ \t]+(.*)$/;
const listRow=/^ {0,3}(?:([-*+])|(\d{1,9})[.)])[ \t]+(.*)$/;
const tableSeparator=/^:?-{3,}:?$/;
const quoteLine=/^ {0,3}>[ \t]?(.*)$/;
const languageNames=new Map(Object.entries({js:'JavaScript',mjs:'JavaScript',javascript:'JavaScript',ts:'TypeScript',typescript:'TypeScript',
  py:'Python',python:'Python',sql:'SQL',json:'JSON',html:'HTML',xml:'XML',css:'CSS',yaml:'YAML',yml:'YAML',
  bash:'Bash',sh:'Shell',shell:'Shell',powershell:'PowerShell',ps1:'PowerShell',md:'Markdown',markdown:'Markdown'}));
const renderedBlocks=new WeakMap();

function cells(line){
  const row=line.trim();
  if(!row.includes('|'))return null;
  const parts=[];
  let value='',slashes=0;
  for(const c of row){
    if(c==='|'&&slashes%2===0){parts.push(value.trim());value='';}
    else if(c==='|'){value=value.slice(0,-1)+'|';}
    else value+=c;
    slashes=c==='\\'?slashes+1:0;
  }
  parts.push(value.trim());
  if(row.startsWith('|'))parts.shift();
  if(!parts.at(-1))parts.pop();
  return parts.length>=2&&parts.length<=20?parts:null;
}

/**
 * Returns plain block data: paragraph {text}, heading {level,text},
 * fenced code {language,source}, literal {text}, list {ordered,start,items},
 * quote {text}, and simple table {columns,rows}. Unsupported syntax is not HTML.
 * If streaming, the trailing open fence is a provisional code block.
 */
export function parseChatBlocks(text,{streaming=false}={}){
  if(typeof text!=='string'||!text)return [];
  if(text.length>MAX_SOURCE)return [{type:'literal',text}];
  const newline=/\r\n?|\n/g, starts=[0],lines=[];
  for(const match of text.matchAll(newline)){
    lines.push(text.slice(starts.at(-1),match.index));
    starts.push(match.index+match[0].length);
  }
  lines.push(text.slice(starts.at(-1)));
  const blocks=[];
  let para=[];
  const flush=()=>{if(para.length){blocks.push({type:'paragraph',text:para.join('\n')});para=[];}};
  for(let i=0;i<lines.length;){
    const line=lines[i++];
    if(!line.trim()){flush();continue;}
    const fence=openingFence.exec(line);
    if(fence&&!(fence[1][0]==='`'&&fence[2].includes('`'))){
      flush();
      const start=i;
      const info=fence[2].trim().split(/\s/,1)[0];
      const language=/^[a-z\d_+#.-]{1,32}$/i.test(info)?info:'';
      while(i<lines.length){
        const end=closingFence.exec(lines[i]);
        if(end&&end[1][0]===fence[1][0]&&end[1].length>=fence[1].length)break;
        ++i;
      }
      if(i===lines.length){
        blocks.push(streaming?{type:'code',language,source:text.slice(starts[start]??text.length),pending:true}:
          {type:'literal',text:lines.slice(start-1).join('\n')});break;
      }
      const source=text.slice(starts[start],starts[i]);
      // While streaming the apparent closing line can still acquire suffix
      // text, so treat it as tentative until a line break or the turn ends.
      if(streaming&&i===lines.length-1){blocks.push({type:'code',language,source,pending:true});break;}
      blocks.push({type:'code',language,source});
      ++i;continue;
    }
    const title=heading.exec(line);
    if(title){flush();blocks.push({type:'heading',level:title[1].length,text:title[2].replace(/[ \t]+#+[ \t]*$/,'')});continue;}
    const quote=quoteLine.exec(line);
    if(quote){
      flush();const rows=[quote[1]];
      while(i<lines.length){const next=quoteLine.exec(lines[i]);if(!next)break;rows.push(next[1]);++i;}
      blocks.push({type:'quote',text:rows.join('\n')});continue;
    }
    const first=listRow.exec(line);
    if(first){
      flush();const ordered=first[2]!==undefined,items=[first[3]];
      while(i<lines.length){
        const next=listRow.exec(lines[i]);
        if(!next||(next[2]!==undefined)!==ordered)break;
        items.push(next[3]);++i;
      }
      blocks.push({type:'list',ordered,start:ordered?Number(first[2]):null,items});continue;
    }
    if(i<lines.length&&!para.length&&line.includes('|')&&lines[i].includes('|')){
      const columns=cells(line),separator=cells(lines[i]);
      if(columns&&separator?.length===columns.length&&separator.every(x=>tableSeparator.test(x))){
        const rows=[];++i;
        while(i<lines.length&&rows.length<200){
          const row=cells(lines[i]);
          if(row?.length!==columns.length)break;
          rows.push(row);++i;
        }
        blocks.push({type:'table',columns,rows});continue;
      }
    }
    para.push(line);
  }
  flush();return blocks;
}

// Split inline tokens; unmatched delimiters remain exactly as entered.
function inline(target, text, allowBold=true){
  const doc=target.ownerDocument;
  const tokens=allowBold?/`([^`\n]+)`|\*\*([^\n]+?)\*\*/g:/`([^`\n]+)`/g;
  let cursor=0;
  for(const part of text.matchAll(tokens)){
    if((part[1]&&(text[part.index-1]==='`'||text[part.index+part[0].length]==='`'))||
      (part[2]&&(!part[2].trim()||text[part.index-1]==='*'||text[part.index+part[0].length]==='*')))continue;
    target.append(doc.createTextNode(text.slice(cursor,part.index)));
    const tag=doc.createElement(part[1]?'code':'strong');
    if(part[1])tag.textContent=part[1];
    else inline(tag,part[2],false);
    target.append(tag);cursor=part.index+part[0].length;
  }
  target.append(doc.createTextNode(text.slice(cursor)));
}

/** Render safe structured DOM. Reuse the unchanged block prefix across
 * streamed updates so selection, focus, copy state, and scroll stay intact.
 * onCopy receives text only on an explicit click. */
export function renderChatMarkdown(container,text,{onCopy,streaming=false}={}){
  const doc=container.ownerDocument;
  const root=doc.createDocumentFragment();
  const el=(tag,cls='',content)=>{
    const n=doc.createElement(tag);if(cls)n.className=cls;if(content!==undefined)n.textContent=content;return n;
  };
  const blocks=parseChatBlocks(text,{streaming});
  const previous=renderedBlocks.get(container),keys=blocks.map(block=>JSON.stringify(block));
  let reused=0;
  const hasCopy=typeof onCopy==='function';
  if(previous&&previous.hasCopy===hasCopy&&previous.items.length===container.childNodes.length){
    while(reused<keys.length&&previous.items[reused]?.key===keys[reused]&&
      previous.items[reused].node===container.childNodes[reused])++reused;
  }
  const items=previous?.items.slice(0,reused)??[];
  for(let index=reused;index<blocks.length;++index){
    const block=blocks[index];
    let rendered;
    if(block.type==='code'){
      const figure=el('figure','chat-md-code');
      const bar=el('figcaption','chat-md-code-bar');
      const language=languageNames.get(block.language.toLowerCase())||block.language||'纯文本';
      bar.append(el('span','chat-md-language',language));
      if(block.pending)bar.append(el('span','chat-md-code-pending','正在生成…'));
      else if(hasCopy&&block.source.trim()){
        const actions=el('div','chat-md-code-actions'), button=el('button','chat-md-copy','复制代码'), status=el('span','chat-md-copy-status');
        button.type='button';status.setAttribute('role','status');
        button.addEventListener('click',async()=>{
          if(button.disabled)return;
          button.disabled=true;status.textContent='';
          try{
            if(await renderedBlocks.get(container)?.onCopy?.(block.source)===false)throw Error('copy unsuccessful');
            status.textContent='已复制';
          }catch{status.textContent='复制失败，可手动选中';}
          finally{button.disabled=false;}
        });
        actions.append(status,button);bar.append(actions);
      }
      const pre=el('pre','chat-md-scroll');pre.tabIndex=0;pre.setAttribute('aria-label',language+'代码');
      pre.append(el('code','',block.source));figure.append(bar,pre);rendered=figure;
    }else if(block.type==='list'){
      const list=el(block.ordered?'ol':'ul','chat-md-list');
      if(block.ordered)list.start=block.start;
      for(const text of block.items){const item=el('li');inline(item,text);list.append(item);}
      rendered=list;
    }else if(block.type==='table'){
      const wrapper=el('div','chat-md-table-wrap'),table=el('table','chat-md-table'),head=el('thead'),header=el('tr'),body=el('tbody');
      wrapper.tabIndex=0;wrapper.setAttribute('role','region');wrapper.setAttribute('aria-label','表格');
      for(const text of block.columns){const col=el('th');col.scope='col';inline(col,text);header.append(col);}
      head.append(header);
      for(const row of block.rows){
        const tr=el('tr');
        for(const text of row){const cell=el('td');inline(cell,text);tr.append(cell);}
        body.append(tr);
      }
      table.append(head,body);wrapper.append(table);rendered=wrapper;
    }else if(block.type==='literal'){
      rendered=el('div','chat-md-literal',block.text);
    }else{
      rendered=block.type==='heading'?el('h'+Math.min(6,block.level+1),'chat-md-heading'):
        block.type==='quote'?el('blockquote','chat-md-quote'):el('p','chat-md-paragraph');
      inline(rendered,block.text);
    }
    root.append(rendered);
    items.push({key:keys[index],node:rendered});
  }
  container.classList.add('chat-md');
  if(!reused)container.replaceChildren(root);
  else{
    while(container.childNodes.length>reused)container.removeChild(container.lastChild);
    if(reused<items.length)container.append(root);
  }
  renderedBlocks.set(container,{items,hasCopy,onCopy});
}
