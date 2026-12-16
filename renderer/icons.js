const paths={
  brand:'M3 13 10 4h5L8 13h13l-7 7H9l6-7H3Z',
  home:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  history:'M3 12a9 9 0 1 1 3 6.7M3 6v6h6M12 7v5l3 2',
  manage:'M8 4h-4v7h7V4H8z M4 15h7v5H4z M15 13h5v7h-5z M16 3l5 5-5 5-4-5z',
  workshop:'M4 4h16v16H4z M4 9h16 M8 14l2 2-2 2m4 0h4',
  schedules:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z M12 7v5l3 2',
  compose:'M12 5H5v14h14v-7 M10 14l1-4 7-7 3 3-7 7-4 1Z',
  file:'M6 3h8l4 4v14H6z M13 3v5h5 M9 12h6M9 16h6',
  database:'M4 6c0-2 3.6-3 8-3s8 1 8 3-3.6 3-8 3-8-1-8-3v6c0 2 3.6 3 8 3s8-1 8-3V6 M4 12v6c0 2 3.6 3 8 3s8-1 8-3v-6',
  chat:'M4 5h16v11H9l-5 4z M8 9h8M8 12h5',
  automation:'M13 2 5 14h6l-1 8 9-12h-6z',
  close:'m6 6 12 12 M6 18 18 6',
  appearance:'M12 5a7 7 0 1 0 7 7 7 7 0 0 1-7-7z M16 4v4m-2-2h4',
  environment:'M4 6h16M4 12h16M4 18h16 M8 4v4M16 10v4M10 16v4',
  models:'M12 3 4 7v10l8 4 8-4V7z M4 7l8 4 8-4m-8 4v10',
  shortcuts:'M3 6h18v12H3z M7 10h1m3 0h1m3 0h1m3 0h1M7 14h1m3 0h6',
  troubleshoot:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z M12 7v6m0 4h.01',
  about:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z M12 11v5m0-8h.01',
  guide:'M4 4h11a3 3 0 0 1 3 3v13H7a3 3 0 0 1-3-3V4z M4 17a3 3 0 0 1 3-3h11 M8 8h6',
  'sidebar-list':'M3 4h18v16H3z M11 4v16 M5 8h4m-4 4h4m-4 4h4',
  rail:'M3 4h18v16H3z M9 4v16',
  spreadsheet:'M6 3h9l4 4v14H6z M14 3v5h5 M6 11h13 M6 16h13 M12 11v10',
  rename:'M5 4H3v16h2M19 4h2v16h-2M8 7h8M12 7v10m-2 0h4',
  code:'M8 4H6a2 2 0 0 0-2 2v4l-2 2 2 2v4a2 2 0 0 0 2 2h2 m8-16h2a2 2 0 0 1 2 2v4l2 2-2 2v4a2 2 0 0 1-2 2h-2',
  tool:'M12 3 4 7v10l8 4 8-4V7z M4 7l8 4 8-4m-8 4v10',
  search:'M10.8 4a6.8 6.8 0 1 0 0 13.6 6.8 6.8 0 0 0 0-13.6z M16 16l4 4',
  arrow:'M5 12h14m-6-6 6 6-6 6',
  chevron:'m9 5 7 7-7 7',
  plus:'M12 5v14M5 12h14',
  star:'m12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4L12 17.5l-5.7 3.1 1.1-6.4L2.8 9.7l6.4-.9z',
  local:'M3 4h18v12H3z M8 21h8m-4-5v5',
  shield:'M12 3 5 6v5c0 4.4 2.6 7.8 7 10 4.4-2.2 7-5.6 7-10V6z M9 12l2 2 4-4',
  bell:'M5 17h14l-2-3V9a5 5 0 0 0-10 0v5z M10 20a2 2 0 0 0 4 0',
  clock:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z M12 7v5l3 2'
};
export function icon(name,className=''){
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('class','icon '+className);
  svg.setAttribute('fill',name==='brand'?'currentColor':'none');
  if(name!=='brand'){svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.65');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');}
  path.setAttribute('d',paths[name]??paths.tool);svg.append(path);return svg;
}
