const escRE=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const number=s=>Number(String(s).replace(/[$,]/g,''));
const codeMatch=(line,code)=>code&&new RegExp('(^|[^a-z0-9-])'+escRE(String(code).trim())+'(?=$|[^a-z0-9-])','i').test(line);
const amountPattern=/\$?\d[\d,]*\.\d{2}\b/g;
const SYNONYMS={cap:'capacitor',caps:'capacitor',capacitors:'capacitor',cond:'condenser',cont:'contactor',thermostat:'thermostat',tstat:'thermostat',amps:'amp',amperes:'amp',amperage:'amp',poles:'pole',p:'p',volts:'volt',inches:'in',inch:'in',feet:'ft',foot:'ft',lbs:'lb',pounds:'lb',dryer:'drier',hv:'high voltage',lv:'low voltage'};
const FILLER=new Set(['the','of','and','for','with','a','an','ea','each','pcs','pc','qty','quantity']);
function receiptDescription(line){
  let s=String(line||'');
  const prices=[...s.matchAll(amountPattern)];
  if(prices.length)s=s.slice(0,prices[0].index);
  s=s.replace(/\b(?:qty|quantity)\s*[:=]?\s*\d+(?:\.\d+)?/ig,' ').trim();
  const lead=s.match(/^(\d+(?:\.\d+)?)\s+(?:(?:x|@)\s+)?(.*)$/i);
  if(lead&&!/^(?:mfd|mf|uf|µf|μf|microfarads?|amps?|v|vac|hp|ft|lbs?|pole|tons?|in|inch|inches|rpm)\b/i.test(lead[2]))s=lead[2];
  else if(prices.length>=2&&!(prices.length>=2&&lead))s=s.replace(/\s+\d+(?:\.\d+)?\s*$/,'');
  if(lead&&prices.length>=2){
    // If the line has both a leading quantity and a quantity column, drop the trailing column.
    const q=Number(lead[1]),u=number(prices[prices.length-2][0]),tot=number(prices[prices.length-1][0]);
    const tail=s.match(/\s+(\d+(?:\.\d+)?)\s*$/);
    if(tail&&Number(tail[1])===q&&prices.length>2)s=s.slice(0,tail.index);
  }
  return s.replace(/\b\d+(?:\.\d+)?\s*(?:ea|each|pcs)\b/ig,' ').trim();
}
function nameTokens(raw,context=''){
  let t=String(raw||'').toLowerCase().replace(/[µμ]/g,'u');
  const ctx=(t+' '+String(context||'').toLowerCase());
  const isCap=/\bcap(?:acitor)?s?\b/.test(ctx)||/\d\s*(?:mfd|uf)\b/.test(t);
  t=t.replace(/\br[-\s]?(\d{2,3}[a-z]?)\b/g,'r$1');
  if(isCap){
    t=t.replace(/(\d+(?:\.\d+)?)\s*[/+-]\s*(\d+(?:\.\d+)?)(?=\s*(?:mfd|mf|uf|microfarads?)\b)/g,'$1/$2');
    t=t.replace(/(^|[^\w./-])(\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?)\s*(?:mfd|mf|uf|microfarads?)\b/g,'$1$2mfd');
    t=t.replace(/(^|[^\w./-])(\d+(?:\.\d+)?)\s*[/+]\s*(\d+(?:\.\d+)?)(?![\w./]|mfd)/g,(m,pre,x,y)=>pre+x+'/'+y+'mfd');
  }
  t=t.replace(/(\d)\s*-?\s*(?:vac|volts?|v)\b/g,'$1v');
  t=t.replace(/(\d+)\+(\d+)/g,'$1/$2');
  t=t.replace(/(\d)\s*-?\s*(?:amps?|amperes?)\b/g,'$1 amp');
  t=t.replace(/(\d)\s*-?\s*(?:poles?|p)\b/g,'$1 pole');
  t=t.replace(/(\d)\s*(?:rpm|frm|ft|feet|lbs?|hp|va|cfm)\b/g,m=>m.replace(/(\d)\s*/,'$1 '));
  t=t.replace(/(\d+(?:\/\d+)?)\s*["”]/g,'$1 in');
  t=t.replace(/(\d)v\b/g,'$1v');
  // Voltage written with or without the unit is the same value.
  t=t.replace(/\b(\d+(?:\/\d+)?)v\b/g,'$1');
  const out=[];
  for(let w of (t.match(/[a-z0-9]+(?:[./][a-z0-9]+)*/g)||[])){
    w=SYNONYMS[w]||w;
    for(let x of w.split(' ')){
      if(FILLER.has(x))continue;
      if(x.length>4&&/[^s]s$/.test(x)&&!/ss$/.test(x)&&!/\d/.test(x))x=x.replace(/s$/,'');
      out.push(x);
    }
  }
  if(isCap){
    // "Dual" and "Run" are generic descriptors; the capacitance value identifies the capacitor.
    return out.filter(w=>w!=='dual'&&w!=='run');
  }
  return out;
}
function editDistance(a,b){
  if(Math.abs(a.length-b.length)>2)return 3;
  let prev=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){
    const cur=[i];
    for(let j=1;j<=b.length;j++)cur[j]=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));
    prev=cur;
  }
  return prev[b.length];
}
function tokenSimilarity(a,b){
  if(a===b)return 1;
  if(/\d/.test(a)||/\d/.test(b))return 0;
  if(a.length>=5&&b.length>=5){
    const d=editDistance(a,b);
    if(d<=1||(d<=2&&Math.min(a.length,b.length)>=8))return 0.9;
  }
  return 0;
}
function supplierCodeLike(w){
  if(/^r[-\s]?\d{2,3}[a-z]?$/i.test(w))return false;
  if(/^\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)*(?:mfd|mf|uf|µf|v|vac|amp|a|rpm|hp)$/i.test(w))return false;
  return /^[a-z0-9][a-z0-9./-]*$/i.test(w)&&/[a-z]/i.test(w)&&/\d/.test(w);
}
export function nameSimilarity(line,name){
  const desc=receiptDescription(line);
  const raw=desc.split(/\s+/).filter(Boolean);
  let text=desc;
  const target=nameTokens(name,desc);
  if(raw.length>1&&supplierCodeLike(raw[0])){
    const first=nameTokens(raw[0],desc+' '+name);
    if(!first.every(f=>target.includes(f)))text=raw.slice(1).join(' ');
  }
  const left=nameTokens(text,name),right=nameTokens(name,desc);
  if(!left.length||!right.length)return {score:0,differences:[...left,...right]};
  const remaining=[...right];
  let matched=0;const differences=[];
  for(const w of left){
    let best=-1,bs=0;
    remaining.forEach((x,i)=>{const v=tokenSimilarity(w,x);if(v>bs){bs=v;best=i;}});
    if(best>=0){matched+=bs;remaining.splice(best,1);}else differences.push(w);
  }
  differences.push(...remaining);
  return {score:Math.round((2*matched)/(left.length+right.length)*1000)/1000,differences};
}
const AUTO_MATCH=0.9,SUGGEST_MATCH=0.4;
const flatText=s=>String(s||'').toLowerCase().replace(/[^\p{L}\p{N}./]+/gu,' ').replace(/\s+/g,' ').trim();
function findMatches(line,items){
  const bySupplier=items.filter(i=>i.supplier_sku&&codeMatch(line,i.supplier_sku));
  if(bySupplier.length)return {matched:bySupplier,how:'code'};
  // An alias must describe the whole receipt item, not just one generic word inside it.
  const desc=receiptDescription(line),raw=desc.split(/\s+/);
  const candidates=new Set([flatText(desc)]);
  if(raw.length>1&&(supplierCodeLike(raw[0])||/^\d{3,}$/.test(raw[0])))candidates.add(flatText(raw.slice(1).join(' ')));
  const aliases=items.map(i=>({i,len:Math.max(0,...String(i.aliases||'').split(',').map(flatText).filter(x=>x&&candidates.has(x)).map(x=>x.length))})).filter(x=>x.len>0);
  const bySku=items.filter(i=>i.sku&&codeMatch(line,i.sku));
  if(aliases.length){
    const max=Math.max(...aliases.map(x=>x.len));
    return {matched:aliases.filter(x=>x.len===max).map(x=>x.i),how:'alias'};
  }
  if(bySku.length)return {matched:bySku,how:'code'};
  const scored=items.filter(i=>i.name).map(i=>({i,...nameSimilarity(line,i.name)})).sort((a,b)=>b.score-a.score);
  const exactName=scored.filter(x=>x.score>=AUTO_MATCH&&x.differences.length===0);
  if(exactName.length===1)return {matched:[exactName[0].i],how:'name',score:exactName[0].score};
  const best=exactName[0]||scored[0];
  if(best&&best.score>=SUGGEST_MATCH)return {matched:[],how:null,suggestion:{id:best.i.id,name:best.i.name,score:best.score}};
  return {matched:[],how:null,suggestion:null};
}
function lineCode(line,item){
  const toks=line.split(/\s+/).filter(t=>/^[A-Za-z0-9][A-Za-z0-9./-]{2,}$/.test(t)&&/\d/.test(t)&&!/^\d+\.\d{2}$/.test(t));
  const known=[item?.sku,item?.supplier_sku].filter(Boolean).map(x=>String(x).toLowerCase());
  return toks.find(t=>!known.includes(t.toLowerCase()))||toks[0]||'';
}
function cleanDesc(line){
  return line.replace(amountPattern,' ').replace(/^\s*\d+(?:\.\d+)?\s+/,'').replace(/\s+/g,' ').trim();
}
export function parseReceipt(text,items) {
  const lines=String(text||'').split(/\r?\n/).map(l=>l.trim()).filter(Boolean).slice(0,250).reduce((acc,l)=>{if(acc.length&&/^\$?\d[\d,]*\.\d{2}$/.test(l)&&/\d/.test(acc[acc.length-1])&&!/^(sub\s*total|total|tax)/i.test(acc[acc.length-1]))acc[acc.length-1]+=' '+l;else acc.push(l);return acc;},[]);
  const ref=lines.find(l=>/\b(?:receipt|invoice|order|ticket)\s*(?:#|no\.?|number|:)\s*\w+/i.test(l))||'';
  const supplier=lines.find(l=>/[a-z]{3}/i.test(l)&&!/(receipt|invoice|date|tax|total|phone)/i.test(l))||'';
  const date=lines.map(l=>l.match(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})\b/)?.[0]).find(Boolean)||'';
  const rows=[];
  for(const line of lines) {
    if(/^(sub\s*total|total|sales tax|tax|change|cash|visa|mastercard|payment|balance|amount due|discount|shipping|receipt|invoice|order|date|thank)/i.test(line))continue;
    const found=findMatches(line,items),matched=found.matched;
    const prices=[...line.matchAll(amountPattern)].map(m=>number(m[0]));
    if(!matched.length&&!prices.length)continue;
    const item=matched.length===1?matched[0]:null;
    let reduced=line;
    if(item)for(const code of [item.sku,item.supplier_sku].filter(Boolean))reduced=reduced.replace(new RegExp('(^|[^a-z0-9-])'+escRE(String(code))+'(?=$|[^a-z0-9-])','ig'),'$1 ');
    const explicit=reduced.match(/\b(?:qty|quantity)\s*[:=]?\s*(\d+(?:\.\d{1,3})?)/i)||reduced.match(/\b(\d+(?:\.\d{1,3})?)\s*(?:x|@|ea\b|each\b)/i);
    const beforePrice=reduced.split(/\$?\d[\d,]*\.\d{2}\b/)[0];
    const column=beforePrice.match(/(?:^|\s)(\d+(?:\.\d{1,3})?)\s*$/)||beforePrice.match(/^\s*(\d+(?:\.\d{1,3})?)\s+(?=[A-Za-z0-9])/);
    let quantity=explicit?Number(explicit[1]):(prices.length>=2&&column?Number(column[1]):null);
    if(!(quantity>0&&quantity<=1000000))quantity=null;
    let unit_cost=prices.length>=2?prices[prices.length-2]:explicit&&prices.length===1?prices[0]:null;
    const consistent=quantity!=null&&unit_cost!=null&&prices.length>=2&&Math.abs(unit_cost*quantity-prices.at(-1))<=.03;
    if(!explicit&&!consistent)quantity=null;
    if(!item&&!prices.length)continue;
    rows.push({source:line,price_book_id:item?.id||null,quantity,unit_cost,confidence:item&&quantity&&consistent?'matched':'review',supplier_sku:lineCode(line,item),description:cleanDesc(line),match_how:item?found.how:null,suggestion:found.suggestion||null,warning:matched.length>1?'Multiple price-book matches':!item?'Not in inventory yet':quantity===null?'Confirm quantity':!consistent?'Verify unit cost and line total':''});
    if(rows.length>=20)break;
  }
  return {supplier:supplier.slice(0,120),reference:[supplier,ref,date].filter(Boolean).join(' · ').slice(0,200),rows};
}
