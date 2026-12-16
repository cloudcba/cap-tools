export const MAX_ROWS = 20_000;
export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_COLUMNS = 64;
export const currencies = ['CNY','USD','EUR','GBP','JPY','HKD'];
export const digits = currency => currency === 'JPY' ? 0 : 2;
const MAX_MINOR = 9_999_999_999;
const MAX_FIELD = 4096;
const currencyHeaders = ['币种','金额币种','结算币种','货币','currency','currency_code','currency code','settlement_currency'];
const columns = {
  id: ['订单号','订单编号','订单单号','order_id','orderid','order_no'],
  date: ['订单日期','下单日期','下单时间','创建时间','日期','order_date','date'],
  store: ['店铺','店铺名称','store','shop'],
  channel: ['渠道','销售渠道','销售平台','channel','platform'],
  product: ['商品','商品名称','产品名称','货品名称','sku','product'],
  sales: ['销售额','销售金额','实付金额','sales','amount','paid_amount'],
  refund: ['退款额','退款金额','refund','refund_amount']
};
const clean = value => String(value ?? '').trim();
const normal = value => clean(value).toLowerCase();
const numbers = new Intl.NumberFormat('zh-CN');
export const countText = value => numbers.format(value);
export const moneyText = (value,currency) => new Intl.NumberFormat('zh-CN',{
  style:'currency',currency,currencyDisplay:'narrowSymbol'
}).format(value / 10 ** digits(currency));
export function fromCsv(text) {
  const table=[]; let row=[], field='', quoted=false, closed=false;
  const cell=()=>{
    if(field.length>MAX_FIELD) throw Error('存在超过 4096 字符的单元格。');
    row.push(field); if(row.length>MAX_COLUMNS)throw Error('表格最多支持 64 列。');
    field=''; closed=false;
  };
  const line=()=>{
    cell();
    if(row.some(x=>x.trim())){
      table.push(row); if(table.length>MAX_ROWS+1)throw Error('表格最多支持 20,000 行明细。');
    }
    row=[];
  };
  const source=text.replace(/^\uFEFF/,'');
  for(let i=0;i<source.length;i++){
    const c=source[i];
    if(quoted){
      if(c!=='"')field+=c;
      else if(source[i+1]==='"'){field+='"';i++;}
      else{closed=true;quoted=false;}
    } else if(c===',')cell();
    else if(c==='\r'||c==='\n'){line();if(c==='\r'&&source[i+1]==='\n')i++;}
    else if(c==='"'&&!closed&&!field)quoted=true;
    else if(c==='"'||closed)throw Error(`CSV 第 ${table.length+1} 条记录的引号格式无效。`);
    else field+=c;
    if(field.length>MAX_FIELD)throw Error('存在超过 4096 字符的单元格。');
  }
  if(quoted)throw Error('CSV 中的引号未闭合。');
  if(row.length||field||closed)line();
  return table;
}
export function layout(table){
  const headers=table[0]?.map(clean)??[];
  if(!headers.length||table.length<2)throw Error('文件需要包含表头和至少一行订单明细。');
  if(headers.length>MAX_COLUMNS || table.length>MAX_ROWS+1)throw Error('最多支持 64 列和 20,000 行明细。');
  if(headers.some(h=>h.length>MAX_FIELD))throw Error('表头中存在超长列名。');
  const labels=headers.map(normal).filter(Boolean);
  if(new Set(labels).size!==labels.length)throw Error('表头有重名，请先调整后再导入。');
  const mapping={};
  for(const [key,aliases] of Object.entries(columns)){
    const candidates=headers.flatMap((h,i)=>aliases.includes(normal(h))?[i]:[]);
    mapping[key]=candidates.length===1?candidates[0]:-1;
  }
  return {headers,mapping};
}
export function isoDate(value){
  const raw=value instanceof Date ? (Number.isFinite(value.getTime())?value.toISOString().slice(0,10):'') : clean(value);
  const match=/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(raw);
  if(!match) return null;
  const [,year,month,day]=match;
  const result=[year,month.padStart(2,'0'),day.padStart(2,'0')].join('-');
  const instant=new Date(result+'T00:00:00Z');
  return Number(year)>=1900&&Number.isFinite(instant.getTime())&&instant.toISOString().slice(0,10)===result?result:null;
}
function amount(value,currency){
  const raw=clean(value);
  const scale=digits(currency);
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw))return null;
  const [whole,decimal='']=raw.replaceAll(',','').split('.');
  if(scale===0&&/[1-9]/.test(decimal))return null;
  const number=Number(whole)*10**scale+(scale===0?0:Number(decimal.padEnd(scale,'0')));
  return Number.isSafeInteger(number)&&number<=MAX_MINOR?number:null;
}
export function dataset(table,mapping,currency){
  if(!currencies.includes(currency))throw Error('请选择源数据的币种。');
  const {headers}=layout(table);
  const currencyIndices=headers.flatMap((h,i)=>currencyHeaders.includes(normal(h))?[i]:[]);
  if(currencyIndices.length>1)throw Error('源文件有多列币种，请只保留与金额对应的币种列。');
  const currencyIndex=currencyIndices[0];
  const ids=Object.keys(columns);
  const picked=ids.map(k=>mapping[k]);
  if(picked.slice(0,6).some(i=>!Number.isInteger(i)||!headers[i]) || (mapping.refund!==-1&&!headers[mapping.refund])
    || new Set(picked.filter(i=>i!==-1)).size!==picked.filter(i=>i!==-1).length) throw Error('请为每个必填字段选择不同的列。');
  const refundKnown=mapping.refund!==-1;
  const rows=[];
  for(const [idx,cells] of table.slice(1).entries()){
    if(cells.every(c=>!clean(c)))continue;
    const record=idx+2, get=key=>cells[mapping[key]];
    if(cells.slice(headers.length).some(c=>clean(c)))throw Error(`第 ${record} 条记录超出了表头范围。`);
    if(currencyIndex!==undefined){
      const code=clean(cells[currencyIndex]).toUpperCase();
      if(!code)throw Error(`第 ${record} 条记录的币种为空，请填写源币种代码。`);
      if(code!==currency)throw Error(`第 ${record} 条记录的币种与所选金额币种 ${currency} 不一致。请按源币种拆分文件；不进行汇率换算。`);
    }
    const [id,store,channel,product]=['id','store','channel','product'].map(k=>clean(get(k)));
    const date=isoDate(get('date')), sales=amount(get('sales'),currency);
    const refund=refundKnown?amount(get('refund'),currency):null;
    if(!date||!id||!store||!channel||!product || Math.max(id.length,store.length,channel.length,product.length)>160)throw Error(`第 ${record} 条记录的日期或维度为空、格式不正确或超过 160 字符。`);
    if(sales===null || (refundKnown&&refund===null))throw Error(`第 ${record} 条记录的金额无效。请使用非负数字，未退款填 0，勿混用币种。`);
    rows.push({id,store,channel,product,date,sales,refund});
  }
  if(!rows.length)throw Error('文件没有可分析的订单明细。');
  let from=rows[0].date,to=from;
  for(const r of rows){if(r.date<from)from=r.date;if(r.date>to)to=r.date;}
  return {rows,currency,refundKnown,range:[from,to]};
}
export function filterRows(rows,f){
  return rows.filter(r=>(!f.from||r.date>=f.from)&&(!f.to||r.date<=f.to)&&(!f.day||r.date===f.day)&&
    (!f.store||r.store===f.store)&&(!f.channel||r.channel===f.channel)&&(!f.product||r.product===f.product));
}
export function summarize(rows,refundKnown){
  let sales=0,refund=0;const ids=new Set();
  for(const r of rows){sales+=r.sales;refund+=r.refund??0;ids.add(JSON.stringify([r.channel,r.store,r.id]));}
  return {sales,refund:refundKnown?refund:null,net:refundKnown?sales-refund:null,orders:ids.size};
}
export function group(rows,key){
  const agg=new Map();
  for(const r of rows)agg.set(r[key],(agg.get(r[key])??0)+r.sales);
  return [...agg.entries()];
}
export function demo(){
  const stores=['HAIRVANE','LOOM STUDIO','NORTHLINE'], channels=['SHEIN 全托','SHEIN 半托'];
  const products=['海盐波浪卷','轻盈空气刘海','自然直发片','柔雾挑染束','法式短卷','摩卡锁骨发','焦糖长卷','黑茶发顶片'];
  const rows=[];
  let seed=82;
  const next=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed / 4294967296 * n);};
  for(let day=1;day<=30;day++){
    const volume=18+Math.round(day*.7)+next(14)+(day%7===5?15:0);
    for(let n=0;n<volume;n++){
      const channel=channels[next(100)<65?0:1], store=stores[next(100)<55?0:next(3)];
      const product=products[next(100)<30?0:next(products.length)];
      const sales=(10000+next(35000))*(product===products[0]?2:1);
      rows.push({id:`DEMO-${10001+rows.length}`,date:`2026-11-${String(day).padStart(2,'0')}`,
        store,channel,product,sales,refund:next(100)<7?Math.floor(sales/2):0});
    }
  }
  return {rows,currency:'CNY',refundKnown:true,range:['2026-11-01','2026-11-30']};
}
