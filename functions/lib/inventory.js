import {one,all,err,techCanReadJob,audit} from './core.js';
import {loadMatrices,priceItem} from './markup.js';

const office = a => a?.type==='user' && a.role==='admin';
const technician = a => a?.type==='user' && a.role==='tech';
const human=a=>{if(!office(a)&&!technician(a))throw err('Staff sign-in required',403);};
export const inventoryAdmin=a=>{if(!office(a))throw err('Office administrator required',403);};
export function quantityMilli(value) {
  if(value===null||value===''||typeof value==='boolean')throw err('Quantity required',400);
  const n=Number(value), m=Math.round(n*1000);
  if(!Number.isFinite(n)||n<0||n>1000000||Math.abs(n*1000-m)>1e-5)throw err('Quantity must be 0–1,000,000, with at most three decimals',400);
  return m;
}
const qty=m=>Number(m||0)/1000;
const posId=v=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<1)throw err('Invalid record ID',400);return n;};
const validKey=k=>typeof k==='string'&&/^[A-Za-z0-9_.:-]{12,100}$/.test(k);
export async function operationModules(env,a) {
  inventoryAdmin(a);return moduleFlags(env);
}
export async function trackTrucks(env){return (await moduleFlags(env)).track_trucks===true;}
export async function moduleFlags(env) {
  const r=await one(env,"SELECT value FROM settings WHERE key='operations_modules'");
  if(!r)return {inventory:true,dispatch:true,track_trucks:false};
  try{const x=JSON.parse(r.value);return {inventory:x.inventory!==false,dispatch:x.dispatch!==false,track_trucks:x.track_trucks===true};}catch{return {inventory:false,dispatch:false,track_trucks:false};}
}
export async function saveOperationModules(env,a,b) {
  inventoryAdmin(a);
  if(typeof b.inventory!=='boolean'||typeof b.dispatch!=='boolean')throw err('Both module flags must be boolean',400);
  if(b.track_trucks!==undefined&&typeof b.track_trucks!=='boolean')throw err('track_trucks must be boolean',400);
  const prev=await moduleFlags(env);
  const x={inventory:b.inventory,dispatch:b.dispatch,track_trucks:b.track_trucks===undefined?prev.track_trucks:b.track_trucks};
  const write=env.DB.prepare("INSERT INTO settings(key,value) VALUES('operations_modules',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(x));
  if(prev.inventory&&!x.inventory)await env.DB.batch([write,
    env.DB.prepare("INSERT INTO inventory_upgrade_review(job_id,price_book_id,category,billed_milli,ledger_milli,detail) SELECT job_id,price_book_id,'paused_shortage',target_milli,deducted_milli,'Tracking disabled; held for office review.' FROM inventory_shortages WHERE review_required=0"),
    env.DB.prepare('UPDATE inventory_shortages SET review_required=1 WHERE review_required=0')]);
  else await write.run();
  return x;
}
export async function requireModule(env,key) {
  if(!(await moduleFlags(env))[key])throw err('This module is disabled in Settings',403);
}
async function accessibleSites(env,a) {
  human(a);
  const base="SELECT s.id,s.kind,s.truck_id,coalesce(t.name,s.name) name,t.plate,t.vehicle_no,coalesce(t.active,1) active,(SELECT group_concat(u.name,', ') FROM users u WHERE u.truck_id=t.id AND u.active=1) assigned_techs FROM inventory_sites s LEFT JOIN trucks t ON t.id=s.truck_id";
  if(office(a))return all(env,base+" ORDER BY s.kind DESC,name");
  return all(env,base+" WHERE s.truck_id=(SELECT truck_id FROM users WHERE id=? AND active=1) AND t.active=1",a.id);
}
export async function inventoryOverview(env,a,b={}) {
  human(a);await requireModule(env,'inventory');
  human(a);
  const trucksOn=await trackTrucks(env);
  let sites,site;
  if(trucksOn){
    sites=(await accessibleSites(env,a)).map(s=>s.kind==='warehouse'?{...s,name:'Stock room'}:s);
    site=b.site_id?posId(b.site_id):b.truck_id?sites.find(s=>s.truck_id===posId(b.truck_id))?.id:(sites.find(s=>s.kind==='warehouse')?.id||sites[0]?.id);
    if(site&&!sites.some(s=>s.id===site))throw err('Stock location not available',403);
  }else{
    sites=await all(env,"SELECT s.id,s.kind,s.truck_id,'Stock room' name,1 active FROM inventory_sites s WHERE s.kind='warehouse' ORDER BY s.id LIMIT 1");
    site=sites[0]?.id;
  }
  let truck_balances=[];
  if(!trucksOn&&office(a))truck_balances=await all(env,"SELECT s.id site_id,coalesce(t.name,s.name) name,count(*) parts,sum(b.quantity_milli)/1000.0 qty FROM inventory_balances b JOIN inventory_sites s ON s.id=b.site_id LEFT JOIN trucks t ON t.id=s.truck_id WHERE s.kind='truck' AND b.quantity_milli>0 GROUP BY s.id");
  const term=String(b.q||'').trim().slice(0,100), like='%'+term+'%';
  const items=site?await all(env,`SELECT p.id,p.name,p.sku,p.supplier_sku,p.aliases,p.unit,p.active price_book_active,i.active,i.minimum_milli,coalesce(b.quantity_milli,0) quantity_milli
     FROM inventory_items i JOIN price_book p ON p.id=i.price_book_id LEFT JOIN inventory_balances b ON b.price_book_id=i.price_book_id AND b.site_id=?
     WHERE (p.name LIKE ? OR p.sku LIKE ? OR p.supplier_sku LIKE ?) ORDER BY p.name LIMIT 500`,site,like,like,like):[];
  const history=site?await all(env,`SELECT m.id,m.price_book_id,m.movement_type,m.quantity_milli,m.job_id,m.from_site_id,m.to_site_id,m.created_at,m.note,m.document_id,(SELECT number FROM documents WHERE id=m.document_id) document_number,${office(a)?'m.unit_cost_cents,':''}p.name,p.sku
     FROM inventory_movements m JOIN price_book p ON p.id=m.price_book_id WHERE m.from_site_id=? OR m.to_site_id=? ORDER BY m.id DESC LIMIT 80`,site,site):[];
  let shortages=[];
  try{shortages=await all(env,`SELECT s.job_id,s.price_book_id,p.name,s.short_milli/1000.0 short,s.review_required,d.number document_number FROM inventory_shortages s JOIN price_book p ON p.id=s.price_book_id LEFT JOIN documents d ON d.id=s.document_id WHERE s.short_milli>0 ORDER BY p.name LIMIT 200`);}catch{shortages=[];}
  let reconcile_errors=0;
  try{reconcile_errors=(await one(env,'SELECT count(*) n FROM inventory_reconcile_errors WHERE resolved_at IS NULL')).n;}catch{reconcile_errors=0;}
  const upgrade_review=office(a)?await all(env,"SELECT r.*,p.name,j.job_number FROM inventory_upgrade_review r LEFT JOIN price_book p ON p.id=r.price_book_id LEFT JOIN jobs j ON j.id=r.job_id ORDER BY r.id LIMIT 200"):[];
  const upgrade_review_count=office(a)?Number((await one(env,"SELECT count(*) n FROM inventory_upgrade_review")).n):0;
  return {track_trucks:trucksOn,truck_balances,shortages,reconcile_errors,upgrade_review,upgrade_review_count,sites,site_id:site||null,items:items.map(i=>({...i,quantity:qty(i.quantity_milli),minimum:qty(i.minimum_milli),low:i.active===1&&i.minimum_milli>0&&i.quantity_milli<i.minimum_milli})),history:history.map(h=>({...h,quantity:qty(h.quantity_milli)}))};
}
export async function catalogParts(env,a,b={}) {
  inventoryAdmin(a);await requireModule(env,'inventory');
  const term=String(b.q||'').trim().slice(0,100),like='%'+term+'%';
  return all(env,`SELECT p.id,p.name,p.sku,p.supplier_sku,p.unit,CASE WHEN i.price_book_id IS NULL THEN 0 ELSE 1 END tracked
  FROM price_book p LEFT JOIN inventory_items i ON i.price_book_id=p.id WHERE p.kind='part' AND p.active=1 AND (p.name LIKE ? OR p.sku LIKE ? OR p.supplier_sku LIKE ?) ORDER BY p.name LIMIT 200`,like,like,like);
}
export async function trackItem(env,a,b) {
  inventoryAdmin(a);await requireModule(env,'inventory');
  const id=posId(b.price_book_id),minimum=quantityMilli(b.minimum??0);
  const p=await one(env,"SELECT id FROM price_book WHERE id=? AND kind='part' AND active=1",id);
  if(!p)throw err('Only active physical price-book parts can be tracked',400);
  const active=b.active===false?0:1;
  await env.DB.prepare('INSERT INTO inventory_items(price_book_id,minimum_milli,active) VALUES(?,?,?) ON CONFLICT(price_book_id) DO UPDATE SET minimum_milli=excluded.minimum_milli,active=excluded.active').bind(id,minimum,active).run();
  if(b.supplier_sku!==undefined||b.aliases!==undefined)await saveItemCodes(env,a,b);
  return {ok:true};
}
async function verifyJob(env,a,jobId) {
  const j=await one(env,'SELECT id,status FROM jobs WHERE id=?',jobId);
  if(!j)throw err('Job not found',404);
  if(technician(a)&&!(await techCanReadJob(env,a,jobId)))throw err('Job access denied',403);
  if(j.status==='canceled')throw err('Canceled job cannot take stock',409);
  return j;
}
async function normalizeMovement(env,a,b,cache) {
  if(a.readonly)throw err('Sign in to change inventory',403);
  const price_book_id=posId(b.price_book_id),quantity_milli=quantityMilli(b.quantity);
  if(!quantity_milli)throw err('Quantity must be greater than zero',400);
  const movement_type=String(b.movement_type||'');
  if(!['receive','transfer','consume','adjust_in','adjust_out','return'].includes(movement_type))throw err('Invalid stock movement',400);
  const room=await stockRoomId(env);
  let from_site_id,to_site_id;
  if(!(await trackTrucks(env))){
    if(movement_type==='transfer')throw err('Trucks do not carry counted stock; everything stays in the Stock room',400);
    from_site_id=['consume','adjust_out'].includes(movement_type)?room:null;
    to_site_id=['receive','adjust_in','return'].includes(movement_type)?room:null;
  }else{
    from_site_id=b.from_site_id?posId(b.from_site_id):null;
    to_site_id=b.to_site_id?posId(b.to_site_id):null;
    const jobFor=b.job_id?posId(b.job_id):null;
    if(['consume','return'].includes(movement_type)&&jobFor&&!from_site_id&&!to_site_id){
      const {jobTruckSite}=await import('./invoice-stock.js');
      const src=await jobTruckSite(env,jobFor,null);
      if(movement_type==='consume')from_site_id=src;else to_site_id=src;
    }
    if(movement_type==='receive'&&!to_site_id)to_site_id=room;
    if(['adjust_in'].includes(movement_type)&&!to_site_id)to_site_id=room;
    if(movement_type==='adjust_out'&&!from_site_id)from_site_id=room;
  }
  const job_id=b.job_id?posId(b.job_id):null;
  const key=b.request_key;
  if(!validKey(key))throw err('Unique request key required',400);
  const note=String(b.note||'').trim().slice(0,500);
  if((['receive','adjust_in','return'].includes(movement_type)&&(!to_site_id||from_site_id))||(['consume','adjust_out'].includes(movement_type)&&(!from_site_id||to_site_id))||(movement_type==='transfer'&&(!from_site_id||!to_site_id||from_site_id===to_site_id)))throw err('Invalid source/destination',400);
  if(['adjust_in','adjust_out','return'].includes(movement_type)&&!note)throw err('Enter a reason for adjustments and returns',400);
  if(['consume','return'].includes(movement_type)&&!job_id)throw err('Job required',400);
  if(technician(a)&&!['consume','receive'].includes(movement_type))throw err('Technicians may only record part usage on jobs or receipts',403);
  if(!room)throw err('Stock room not found',500);
  if(await trackTrucks(env)){
    const sites=await accessibleSites(env,a);
    for(const x of [from_site_id,to_site_id].filter(Boolean))if(!sites.some(s=>s.id===x&&s.active))throw err('Stock location inaccessible or inactive',403);
  }
  if(job_id)await verifyJob(env,a,job_id);
  const tracked=cache?cache.tracked.get(price_book_id):await one(env,'SELECT active FROM inventory_items WHERE price_book_id=?',price_book_id);
  if(!tracked||(!tracked.active&&['receive','consume'].includes(movement_type)))throw err('Part is not actively tracked',400);
  let unit_cost_cents=null;
  if(b.unit_cost!==null&&b.unit_cost!==undefined&&b.unit_cost!==''){
    if(!office(a)||movement_type!=='receive')throw err('Only office receiving supports unit cost',403);
    const cost=Number(b.unit_cost);if(!Number.isFinite(cost)||cost<0||cost>1000000||Math.abs(cost*100-Math.round(cost*100))>1e-6)throw err('Invalid unit cost',400);
    unit_cost_cents=Math.round(cost*100);
  }
  return {request_key:key,price_book_id,movement_type,from_site_id,to_site_id,quantity_milli,job_id,actor_id:a.id,note,unit_cost_cents};
}
const fields=['request_key','price_book_id','movement_type','from_site_id','to_site_id','quantity_milli','job_id','actor_id','note','unit_cost_cents'];
const same=(a,b)=>fields.every(k=>a[k]===b[k]);
const stmt=(env,x)=>env.DB.prepare('INSERT INTO inventory_movements('+fields.join(',')+') VALUES('+fields.map(()=>'?').join(',')+')').bind(...fields.map(k=>x[k]));
export async function moveStock(env,a,b) {
  human(a);await requireModule(env,'inventory');
  const x=await normalizeMovement(env,a,b);
  const existing=await one(env,'SELECT * FROM inventory_movements WHERE request_key=?',x.request_key);
  if(existing){if(!same(existing,x))throw err('Request key already used for another stock movement',409);return {ok:true,replayed:true,id:existing.id};}
  try{await stmt(env,x).run();}
  catch(e){
    const duplicate=await one(env,'SELECT * FROM inventory_movements WHERE request_key=?',x.request_key);
    if(duplicate&&same(duplicate,x))return {ok:true,replayed:true,id:duplicate.id};
    if(/insufficient inventory/i.test(e.message))throw err('Insufficient stock; refresh the current inventory',409);
    if(duplicate)throw err('Request key already used',409);
    throw e;
  }
  const id=(await one(env,'SELECT id FROM inventory_movements WHERE request_key=?',x.request_key)).id;
  try{const S=await import('./invoice-stock.js');await S.retryShortages(env,a,x.price_book_id);if(x.job_id&&['consume','return'].includes(x.movement_type))await S.reconcileJobStock(env,a,x.job_id,[x.price_book_id]);}catch{/* stock bookkeeping never fails the movement */}
  return {ok:true,id};
}
// A receipt batch uses one D1 atomic batch; per-line keys make retries safe.
export async function receiveBatch(env,a,b) {
  inventoryAdmin(a);await requireModule(env,'inventory');
  if(!validKey(b.request_key)||!Array.isArray(b.lines)||!b.lines.length||b.lines.length>20)throw err('Receipt must have 1–20 reviewed lines and a unique key',400);
  const normalized=[];
  const ids=[...new Set(b.lines.map(l=>posId(l.price_book_id)))];
  const tracked=new Map((await all(env,'SELECT price_book_id,active FROM inventory_items WHERE price_book_id IN ('+ids.map(()=>'?').join(',')+')',...ids)).map(i=>[i.price_book_id,i]));
  const cache={sites:await accessibleSites(env,a),tracked};
  const prefix=b.request_key+':';
  for(let i=0;i<b.lines.length;i++){
    const x=await normalizeMovement(env,a,{...b.lines[i],movement_type:'receive',to_site_id:b.site_id,from_site_id:null,job_id:null,request_key:b.request_key+':'+i,note:String(b.reference||'Receipt').slice(0,500)},cache);
    normalized.push(x);
  }
  const prev=await all(env,'SELECT * FROM inventory_movements WHERE substr(request_key,1,?)=?',prefix.length,prefix);
  if(prev.length){if(prev.length===normalized.length&&normalized.every(x=>prev.some(y=>same(y,x))))return {ok:true,replayed:true,count:prev.length};throw err('Receipt key collision; check existing receipt',409);}
  try{await env.DB.batch(normalized.map(x=>stmt(env,x)));}
  catch(e){
    const now=await all(env,'SELECT * FROM inventory_movements WHERE substr(request_key,1,?)=?',prefix.length,prefix);
    if(now.length===normalized.length&&normalized.every(x=>now.some(y=>same(y,x))))return {ok:true,replayed:true,count:now.length};
    throw e;
  }
  return {ok:true,count:normalized.length};
}
export async function jobRequirements(env,a,id) {
  human(a);await requireModule(env,'inventory');await verifyJob(env,a,id);
  return all(env,'SELECT r.price_book_id,p.name,p.sku,r.quantity_milli,r.quantity_milli/1000.0 quantity FROM inventory_job_requirements r JOIN price_book p ON p.id=r.price_book_id WHERE r.job_id=? ORDER BY p.name',id);
}
export async function setRequirement(env,a,id,b) {
  inventoryAdmin(a);await requireModule(env,'inventory');await verifyJob(env,a,id);
  const item=posId(b.price_book_id), m=quantityMilli(b.quantity);
  if(!(await one(env,'SELECT price_book_id FROM inventory_items WHERE price_book_id=?',item)))throw err('Track this part first',400);
  if(!m)await env.DB.prepare('DELETE FROM inventory_job_requirements WHERE job_id=? AND price_book_id=?').bind(id,item).run();
  else await env.DB.prepare('INSERT INTO inventory_job_requirements(job_id,price_book_id,quantity_milli) VALUES(?,?,?) ON CONFLICT(job_id,price_book_id) DO UPDATE SET quantity_milli=excluded.quantity_milli').bind(id,item,m).run();
  return {ok:true};
}

// ---------- v40.33.0 inv2: Quick start, tracked-part supplier fields, receipt learning ----------
const clean=v=>String(v??'').trim();
const aliasList=v=>clean(v).split(',').map(x=>x.trim()).filter(Boolean);
function addAlias(existing,alias){
  const a=clean(alias).slice(0,120);if(!a)return existing??null;
  const list=aliasList(existing);
  if(list.some(x=>x.toLowerCase()===a.toLowerCase()))return existing??null;
  return [...list,a].join(', ').slice(0,1000);
}
const azDayNow=()=>new Date(Date.now()-7*3600e3).toISOString().slice(0,10);

/** Save supplier part # / aliases for a tracked part (office only). Audits old values. */
export async function saveItemCodes(env,a,b,ctx){
  inventoryAdmin(a);await requireModule(env,'inventory');
  const id=posId(b.price_book_id);
  const p=await one(env,'SELECT id,name,supplier_sku,aliases FROM price_book WHERE id=?',id);
  if(!p)throw err('Part not found',404);
  const sets=[],vals=[],changes=[];
  for(const k of ['supplier_sku','aliases'])if(b[k]!==undefined){const v=clean(b[k]).slice(0,k==='aliases'?1000:120)||null;if(String(v??'')!==String(p[k]??'')){sets.push(k+'=?');vals.push(v);changes.push({field:k,from:p[k]??null,to:v});}}
  if(sets.length){
    await env.DB.prepare(`UPDATE price_book SET ${sets.join(',')} WHERE id=?`).bind(...vals,id).run();
    await audit(env,a,ctx,'price_book.receipt_codes','price_book',id,{name:p.name,changes});
  }
  return {ok:true,changed:changes.length};
}

export function suggestUnit(name,category){
  const n=String(name||'').toLowerCase(),c=String(category||'').toLowerCase();
  if(/nitrogen/.test(n))return 'bottle';
  if(/flex\s*duct/.test(n)||/flex duct/.test(c)||/line\s*set/.test(n)||/line sets/.test(c))return 'ft';
  if(/\br[\s-]?410a\b|\br[\s-]?454b\b|\br[\s-]?32\b|\br[\s-]?22\b/.test(n)&&!/drier|dryer|recovery|gauge|hose|scale|leak/.test(n))return 'lb';
  return 'ea';
}
export function suggestMinimum(uses){return Math.max(1,Math.round(Number(uses||0)/25));}

const QUICK_EXCLUDE_SQL=`p.kind='part' AND p.active=1 AND p.merged_into IS NULL
  AND coalesce(p.category,'') NOT LIKE '%> Equipment%'
  AND coalesce(p.category,'') NOT LIKE '%Install Materials%'
  AND coalesce(p.category,'') NOT LIKE '%Labor%'
  AND coalesce(p.category,'') NOT LIKE '%Services%'
  AND coalesce(p.category,'') NOT LIKE '%Crane%'
  AND p.name NOT LIKE '%charge%'
  AND p.name NOT LIKE '%crane%'
  AND p.name NOT LIKE '%labor%'
  AND p.name NOT LIKE 'Install Materials%'`;

async function quickStartRows(env,limit=25){
  return all(env,`SELECT p.id,p.name,p.sku,p.category,p.unit,count(*) uses,CASE WHEN i.price_book_id IS NULL THEN 0 ELSE 1 END tracked
    FROM line_items l JOIN documents d ON d.id=l.document_id JOIN price_book p ON p.id=l.price_book_id
    LEFT JOIN inventory_items i ON i.price_book_id=p.id
    WHERE d.kind='invoice' AND d.status IN ('sent','partial','paid') AND ${QUICK_EXCLUDE_SQL}
    GROUP BY p.id ORDER BY uses DESC,p.name LIMIT ?`,limit);
}
export async function quickStartList(env,a){
  inventoryAdmin(a);await requireModule(env,'inventory');
  const rows=await quickStartRows(env,25);
  return {items:rows.map(r=>({...r,suggested_unit:clean(r.unit)||suggestUnit(r.name,r.category),suggested_minimum:suggestMinimum(r.uses)}))};
}
export async function quickStartApply(env,a,b,ctx){
  inventoryAdmin(a);await requireModule(env,'inventory');
  if(!Array.isArray(b.items)||!b.items.length||b.items.length>50)throw err('Choose 1–50 parts',400);
  const stmts=[],added=[],skipped=[];
  for(const it of b.items){
    const id=posId(it.price_book_id);
    const p=await one(env,`SELECT p.id,p.name,p.unit FROM price_book p WHERE p.id=? AND ${QUICK_EXCLUDE_SQL}`,id);
    if(!p){skipped.push({price_book_id:id,reason:'not an eligible physical part'});continue;}
    const existing=await one(env,'SELECT price_book_id FROM inventory_items WHERE price_book_id=?',id);
    if(existing){skipped.push({price_book_id:id,reason:'already tracked'});continue;}
    const minimum=quantityMilli(it.minimum??1);
    stmts.push(env.DB.prepare('INSERT OR IGNORE INTO inventory_items(price_book_id,minimum_milli,active) VALUES(?,?,1)').bind(id,minimum));
    const unit=clean(it.unit).slice(0,20);
    if(unit&&!clean(p.unit))stmts.push(env.DB.prepare("UPDATE price_book SET unit=? WHERE id=? AND (unit IS NULL OR trim(unit)='')").bind(unit,id));
    added.push({price_book_id:id,name:p.name,minimum:minimum/1000,unit:unit||null});
  }
  if(stmts.length)await env.DB.batch(stmts);
  if(added.length)await audit(env,a,ctx,'inventory.quick_start','inventory_items',null,{added,skipped});
  return {ok:true,added,skipped};
}

/** Existing markup rule: re-price only when the global matrix is active and "apply on cost change" is on, and the item is not price-locked. */
async function autoSell(env,item,cost){
  if(cost==null||item.price_locked)return null;
  const ms=await loadMatrices(env),g=ms.find(m=>m.scope==='global');
  if(!(g&&g.active&&g.auto_on_cost))return null;
  return priceItem(ms,item,cost);
}
const money2=v=>{if(v===null||v===undefined||v==='')return null;const n=Number(v);if(!Number.isFinite(n)||n<0||n>1000000)throw err('Invalid unit cost',400);return Math.round(n*100)/100;};


const actorLabel=a=>a?.email||a?.name||a?.username||'unknown';
function auditStmt(env,actor,ctx,action,entity,entity_id,detail){
  return env.DB.prepare('INSERT INTO audit_log (actor_type,actor_name,agent_id,via,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?,?,?)')
    .bind(actor?.type||'user',actorLabel(actor),actor?.agent_id??null,'inventory',action,entity,entity_id??null,detail?JSON.stringify(detail).slice(0,8000):null);
}
const snapshot=p=>({vendor:p.vendor??null,supplier_sku:p.supplier_sku??null,aliases:p.aliases??null,cost:p.cost??null,cost_updated_at:p.cost_updated_at??null,cost_source:p.cost_source??null,regular_price:p.regular_price??null,lower_price:p.lower_price??null,markup_pct:p.markup_pct??null,active:p.active??1,unit:p.unit??null});

// Construct and validate the whole receipt before writing. New IDs are resolved
// by the receipt's unique marker inside the same D1 batch, never via an early INSERT.
const priceFields=['vendor','supplier_sku','aliases','cost','cost_updated_at','cost_source','regular_price','lower_price','markup_pct','unit','active'];
const sqlAssert=(env,condition,...args)=>env.DB.prepare('INSERT INTO inventory_write_guard(ok) SELECT CASE WHEN '+condition+' THEN 1 ELSE 0 END').bind(...args);
const pidRef=x=>x.pid?{sql:'?',args:[x.pid]}:{sql:'(SELECT id FROM price_book WHERE internal_note=?)',args:[x.marker]};
const scanRef='(SELECT id FROM receipt_scans WHERE photo_hash=?)';
async function planReceipt(env,a,b,{source,job_id,reference,inventory,site_id}){
  const supplier=clean(b.supplier).slice(0,120);
  const stmts=[],created=[],updated=[],stock=[],planned=new Map(),newNames=new Set();
  for(let i=0;i<b.lines.length;i++){
    const l=b.lines[i];if(!l||typeof l!=='object')throw err('Invalid receipt line',400);
    const quantity=quantityMilli(l.quantity);if(!quantity)throw err('Quantity must be greater than zero',400);
    const cost=money2(l.unit_cost),desc=clean(l.description||l.source).slice(0,200);
    let pid=l.price_book_id?posId(l.price_book_id):null,p=null,ref=null,create=false,track=false;
    if(pid){p=planned.get(pid)||await one(env,"SELECT * FROM price_book WHERE id=? AND kind='part' AND active=1 AND merged_into IS NULL",pid);if(!p)throw err('Matched active part not found',400);}
    else if(l.add_new){
      const name=clean(l.name||desc).slice(0,200);if(!name)throw err('New parts need a name',400);
      if(newNames.has(name.toLowerCase()))throw err('Combine duplicate new part lines before confirming',400);
      newNames.add(name.toLowerCase());
      p=await one(env,'SELECT * FROM price_book WHERE lower(name)=lower(?) ORDER BY id LIMIT 1',name);
      if(p){if(p.kind!=='part'||!p.active||p.merged_into)throw err('Existing name belongs to an inactive or non-part item',409);pid=p.id;p=planned.get(pid)||p;track=inventory;}
      else{
        const marker='receipt-new:'+b.request_key+':'+i;ref={marker};create=true;track=inventory;
        const unit=clean(l.unit).slice(0,20)||suggestUnit(name,'');
        const cat='Price Book > HVAC > Parts > New from receipts';
        const r=cost!=null?await autoSell(env,{vendor:supplier,category:cat,price_locked:0},cost):null;
        stmts.push(sqlAssert(env,'NOT EXISTS(SELECT 1 FROM price_book WHERE lower(name)=lower(?) OR internal_note=?)',name,marker));
        stmts.push(env.DB.prepare(`INSERT INTO price_book(name,kind,regular_price,lower_price,markup_pct,category,cost,unit,vendor,supplier_sku,cost_updated_at,cost_source,taxable,active,internal_note,note)
          VALUES (?,'part',?,?,?,?,?,?,?,?,?,?,1,1,?,?)`).bind(name,r?r.sell:null,r?Math.round(r.sell*.95*100)/100:null,r?r.markup_pct:null,cat,cost,unit,supplier||null,clean(l.supplier_sku).slice(0,120)||null,cost!=null?azDayNow():null,cost!=null?'receipt':null,marker,r?null:'needs price'));
        const after=snapshot({name,cost,unit,vendor:supplier||null,supplier_sku:clean(l.supplier_sku).slice(0,120)||null,regular_price:r?.sell??null,lower_price:r?Math.round(r.sell*.95*100)/100:null,markup_pct:r?.markup_pct??null,cost_updated_at:cost!=null?azDayNow():null,cost_source:cost!=null?'receipt':null,active:1});
        stmts.push(env.DB.prepare(`INSERT INTO receipt_price_updates(scan_id,price_book_id,action,part_name,before_json,after_json,source,job_id,actor_name,reference)
          VALUES (${scanRef},(SELECT id FROM price_book WHERE internal_note=?),'create',?,NULL,?,?,?,?,?)`).bind(b.request_key,marker,name,JSON.stringify(after),source,job_id,actorLabel(a),reference));
        stmts.push(env.DB.prepare(`INSERT INTO audit_log(actor_type,actor_name,via,action,entity,entity_id,detail) VALUES (?,?,'inventory','price_book.receipt_new','price_book',(SELECT id FROM price_book WHERE internal_note=?),?)`).bind(a.type,actorLabel(a),marker,JSON.stringify({name,supplier,cost,reference,job_id,source})));
        created.push({marker,name,needs_price:!r});
      }
    }else throw err('Choose a part, or tick Add as new part, for every line',400);
    if(!create){
      ref={pid};const next={...p},sets=[],vals=[],changes=[];
      const set=(k,v)=>{if((next[k]??null)===(v??null))return;sets.push(k+'=?');vals.push(v);changes.push({field:k,from:next[k]??null,to:v});next[k]=v;};
      if(supplier&&!clean(p.vendor))set('vendor',supplier);
      if(clean(l.supplier_sku)&&!clean(p.supplier_sku))set('supplier_sku',clean(l.supplier_sku).slice(0,120));
      if(desc&&desc.toLowerCase()!==String(p.name).toLowerCase())set('aliases',addAlias(p.aliases,desc));
      if(clean(l.unit)&&!clean(p.unit))set('unit',clean(l.unit).slice(0,20));
      if(cost!=null&&(p.cost==null||Number(p.cost)!==cost)){
        set('cost',cost);set('cost_updated_at',azDayNow());set('cost_source','receipt');
        const r=await autoSell(env,{...p,vendor:supplier||p.vendor},cost);
        if(r){set('regular_price',r.sell);set('markup_pct',r.markup_pct);set('lower_price',Math.round(r.sell*.95*100)/100);}
      }
      if(sets.length){
        // Refuse to overwrite a concurrent edit, even if the receipt was already reviewed.
        stmts.push(sqlAssert(env,'EXISTS(SELECT 1 FROM price_book WHERE id=? AND '+priceFields.map(k=>k+' IS ?').join(' AND ')+' AND price_locked IS ?)',pid,...priceFields.map(k=>p[k]??null),p.price_locked??null));
        stmts.push(env.DB.prepare(`UPDATE price_book SET ${sets.join(',')} WHERE id=?`).bind(...vals,pid));
        stmts.push(auditStmt(env,a,null,'price_book.receipt_learn','price_book',pid,{name:p.name,supplier,reference,job_id,source,uploaded_by:actorLabel(a),changes}));
        stmts.push(env.DB.prepare(`INSERT INTO receipt_price_updates(scan_id,price_book_id,action,part_name,before_json,after_json,source,job_id,actor_name,reference)
          VALUES (${scanRef},?,'update',?,?,?,?,?,?,?)`).bind(b.request_key,pid,p.name,JSON.stringify(snapshot(p)),JSON.stringify(snapshot(next)),source,job_id,actorLabel(a),reference));
        updated.push({price_book_id:pid,name:p.name,changes});
      }
      planned.set(pid,next);
    }
    const r=pidRef(ref);
    if(track)stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO inventory_items(price_book_id,minimum_milli,active) VALUES(${r.sql},1000,1)`).bind(...r.args));
    if(inventory&&l.add_to_stock!==false&&l.add_to_stock!==0&&l.add_to_stock!=='false'){
      // Decide tracked status in the same transaction after any new item is created.
      const key=b.request_key+':r'+i;
      stmts.push(env.DB.prepare(`INSERT INTO inventory_movements(request_key,price_book_id,movement_type,to_site_id,quantity_milli,job_id,actor_id,note,unit_cost_cents)
        SELECT ?,i.price_book_id,'receive',?,?,?,?,?,? FROM inventory_items i WHERE i.price_book_id=${r.sql} AND i.active=1`)
        .bind(key,site_id,quantity,job_id,a.id,(source==='job'?'Job receipt · ':'')+reference,office(a)&&source==='inventory'&&cost!=null?Math.round(cost*100):null,...r.args));
      stock.push(key);
    }
  }
  return {stmts,created,updated,stock};
}

/** Job receipt location: the uploading tech's truck, then the job's truck, then Main warehouse. */
async function jobReceiptSite(env,a,job_id){
  const room=(await one(env,"SELECT id FROM inventory_sites WHERE kind='warehouse' ORDER BY id LIMIT 1"))?.id||null;
  if(!(await trackTrucks(env)))return room;
  if(a?.type==='user'&&a.id){
    const s=await one(env,'SELECT s.id FROM users u JOIN inventory_sites s ON s.truck_id=u.truck_id JOIN trucks t ON t.id=u.truck_id AND t.active=1 WHERE u.id=?',a.id);
    if(s)return s.id;
  }
  const {jobTruckSite}=await import('./invoice-stock.js');
  return (await jobTruckSite(env,job_id,null))||room;
}
async function stockRoomId(env){return jobReceiptSite(env);}
async function applyReceipt(env,a,b,source){
  human(a);if(a.readonly)throw err('Sign in to change inventory',403);
  const flags=await moduleFlags(env);
  if(source==='inventory'&&!flags.inventory)throw err('This module is disabled in Settings',403);
  if(!validKey(b.request_key)||!Array.isArray(b.lines)||!b.lines.length||b.lines.length>20)throw err('Receipt must have 1–20 reviewed lines and a unique key',400);
  const key=b.request_key,job_id=b.job_id?posId(b.job_id):null;
  if(source==='job'&&!job_id)throw err('Job required',400);
  if(job_id)await verifyJob(env,a,job_id);
  const prior=await one(env,'SELECT * FROM receipt_scans WHERE photo_hash=?',key);
  if(prior?.stock_applied)return {ok:true,replayed:true,received:0,count:0,created:[],updated:[],job_id};
  if(prior)throw err('This receipt has an incomplete legacy record. Office must review its existing price changes and stock before re-entering a corrected receipt.',409);
  let site_id=flags.inventory?(source==='job'?await jobReceiptSite(env,a,job_id):await stockRoomId(env)):null;
  if(flags.inventory&&source==='inventory'&&flags.track_trucks&&b.site_id){
    site_id=posId(b.site_id);const ss=await accessibleSites(env,a);if(!ss.some(s=>s.id===site_id&&s.active))throw err('Stock location inaccessible or inactive',403);
  }
  if(flags.inventory&&!site_id)throw err('Stock room not found',500);
  const reference=clean(b.reference).slice(0,500)||(source==='job'?'Job receipt':'Receipt');
  const plan=await planReceipt(env,a,b,{source,job_id,reference,inventory:flags.inventory,site_id});
  const gate=`coalesce((SELECT CASE WHEN json_valid(value) THEN coalesce(json_extract(value,'$.inventory'),1) ELSE 0 END FROM settings WHERE key='operations_modules'),1)`;
  const stmts=[sqlAssert(env,gate+'=?',flags.inventory?1:0),
    env.DB.prepare('INSERT INTO receipt_scans(photo_hash,source,job_id,actor_id,actor_name,supplier,reference,stock_applied) VALUES(?,?,?,?,?,?,?,1)')
      .bind(key,source,job_id,a.id??null,actorLabel(a),clean(b.supplier).slice(0,120)||null,reference),
    ...plan.stmts,env.DB.prepare('DELETE FROM inventory_write_guard')];
  try{await env.DB.batch(stmts);}catch(e){
    const now=await one(env,'SELECT stock_applied FROM receipt_scans WHERE photo_hash=?',key);
    if(now?.stock_applied)return {ok:true,replayed:true,received:0,created:[],updated:[],job_id};
    if(/CHECK constraint|UNIQUE/i.test(e.message))throw err('Receipt or price book changed while confirming. Refresh and review again; nothing was applied.',409);
    throw e;
  }
  const created=[];for(const c of plan.created){const x=await one(env,'SELECT id FROM price_book WHERE internal_note=?',c.marker);created.push({price_book_id:x.id,name:c.name,needs_price:c.needs_price});}
  const received=await all(env,"SELECT price_book_id FROM inventory_movements WHERE substr(request_key,1,?)=? AND movement_type='receive'",key.length+2,key+':r');
  if(flags.inventory){const {retryShortages}=await import('./invoice-stock.js');for(const pid of new Set(received.map(x=>x.price_book_id)))await retryShortages(env,a,pid);}
  return {ok:true,replayed:false,received:received.length,count:received.length,created,updated:plan.updated,job_id,site_id,used_on_job:0,stock_skipped:!flags.inventory};
}
export async function confirmReceipt(env,a,b,ctx){return applyReceipt(env,a,b,'inventory');}
export async function learnJobReceipt(env,a,b,ctx){return applyReceipt(env,a,b,'job');}

export async function receiptUpdates(env,a){
  inventoryAdmin(a);
  const rows=await all(env,`SELECT u.*,j.job_number FROM receipt_price_updates u LEFT JOIN jobs j ON j.id=u.job_id ORDER BY u.id DESC LIMIT 300`);
  return {items:rows.map(r=>({...r,before:r.before_json?JSON.parse(r.before_json):null,after:r.after_json?JSON.parse(r.after_json):null}))};
}
export async function undoReceiptUpdate(env,a,id,ctx){
  inventoryAdmin(a);if(a.readonly)throw err('Sign in to change prices',403);
  const u=await one(env,'SELECT * FROM receipt_price_updates WHERE id=?',+id);
  if(!u)throw err('Update not found',404);
  if(u.undone_at)return {ok:true,already_undone:true};
  const p=await one(env,'SELECT * FROM price_book WHERE id=?',u.price_book_id);
  if(!p)throw err('Part no longer exists',409);
  const before=JSON.parse(u.before_json||'{}'),after=JSON.parse(u.after_json||'{}');
  const stmts=[];
  if(u.action==='create'){
    // Do not deactivate a part somebody has subsequently changed or used on a new invoice.
    const later=await one(env,'SELECT id FROM receipt_price_updates WHERE price_book_id=? AND id>? AND undone_at IS NULL LIMIT 1',u.price_book_id,u.id);
    const used=await one(env,'SELECT id FROM line_items WHERE price_book_id=? LIMIT 1',u.price_book_id);
    if(later||used)throw err('Part has subsequent updates or invoice usage; review it manually instead of undoing creation.',409);
    const comparable=priceFields.filter(k=>Object.hasOwn(after,k));
    if(comparable.some(k=>(p[k]??null)!==(after[k]??null)))throw err('Part changed since this receipt; review it manually.',409);
    stmts.push(sqlAssert(env,'EXISTS(SELECT 1 FROM price_book WHERE id=? AND '+['active',...comparable.filter(k=>k!=='active')].map(k=>k+' IS ?').join(' AND ')+') AND NOT EXISTS(SELECT 1 FROM receipt_price_updates WHERE price_book_id=? AND id>? AND undone_at IS NULL) AND NOT EXISTS(SELECT 1 FROM line_items WHERE price_book_id=?)',p.id,p.active,...comparable.filter(k=>k!=='active').map(k=>p[k]??null),p.id,u.id,p.id));
    stmts.push(env.DB.prepare('UPDATE price_book SET active=0 WHERE id=?').bind(p.id),env.DB.prepare('UPDATE inventory_items SET active=0 WHERE price_book_id=?').bind(p.id));
  }else{
    const changed=priceFields.filter(k=>Object.hasOwn(before,k)&&Object.hasOwn(after,k)&&(before[k]??null)!==(after[k]??null));
    if(changed.some(k=>(p[k]??null)!==(after[k]??null)))throw err('A newer price-book change conflicts with this undo. Nothing was changed.',409);
    // Also detect a later receipt with the same resulting value.
    const newer=await all(env,'SELECT before_json,after_json FROM receipt_price_updates WHERE price_book_id=? AND id>? AND undone_at IS NULL',p.id,u.id);
    if(newer.some(x=>{const b=JSON.parse(x.before_json||'{}'),n=JSON.parse(x.after_json||'{}');return changed.some(k=>(b[k]??null)!==(n[k]??null));}))throw err('A newer receipt changed these fields. Nothing was changed.',409);
    if(changed.length){
      stmts.push(sqlAssert(env,'EXISTS(SELECT 1 FROM price_book WHERE id=? AND '+changed.map(k=>k+' IS ?').join(' AND ')+')',p.id,...changed.map(k=>p[k]??null)));
      stmts.push(env.DB.prepare('UPDATE price_book SET '+changed.map(k=>k+'=?').join(',')+' WHERE id=?').bind(...changed.map(k=>before[k]??null),p.id));
    }
  }
  stmts.unshift(sqlAssert(env,'EXISTS(SELECT 1 FROM receipt_price_updates WHERE id=? AND undone_at IS NULL)',u.id));
  stmts.push(env.DB.prepare("UPDATE receipt_price_updates SET undone_at=strftime('%Y-%m-%dT%H:%M:%SZ','now'),undone_by=? WHERE id=?").bind(actorLabel(a),u.id),
    auditStmt(env,a,ctx,'price_book.receipt_undo','price_book',p.id,{update_id:u.id,action:u.action}),env.DB.prepare('DELETE FROM inventory_write_guard'));
  try{await env.DB.batch(stmts);}catch(e){if(/CHECK constraint/i.test(e.message))throw err('Price book changed while undoing. Refresh and review.',409);throw e;}
  return {ok:true};
}
/** Price-book parts a receipt can match against (office and techs). */
export async function receiptMatchParts(env,a){
  human(a);
  return all(env,"SELECT id,name,sku,supplier_sku,aliases,unit FROM price_book WHERE kind='part' AND active=1 AND merged_into IS NULL ORDER BY name LIMIT 3000");
}

export async function jobStock(env,a,id){
  human(a);await requireModule(env,'inventory');await verifyJob(env,a,id);
  const {jobStockSummary}=await import('./invoice-stock.js');
  try{return await jobStockSummary(env,id);}catch{return {shortages:[],movements:[],errors:[]};}
}

/**
 * Used list: parts used per truck/tech for a date range.
 * Built from consume/return movements on jobs (invoice reconciliation and manual Use on job),
 * attributed to the visit's assigned tech and that tech's truck when there is one.
 */
export async function usedList(env,a,b={}){
  human(a);await requireModule(env,'inventory');
  const isTech=technician(a);
  const marks=await all(env,'SELECT group_key,max(marked_at) at,max(last_movement_id) mid FROM inventory_restock_marks GROUP BY group_key');
  const lastMark=new Map(marks.map(m=>[m.group_key,m.at])),lastMarkId=new Map(marks.map(m=>[m.group_key,m.mid||0]));
  const groups=new Map();
  const azDay=iso=>new Date(new Date(iso).getTime()-7*3600e3).toISOString().slice(0,10);
  const today=azDay(new Date().toISOString());
  const dow=new Date(today+'T12:00:00Z').getUTCDay();
  const weekStart=new Date(new Date(today+'T12:00:00Z').getTime()-((dow+6)%7)*86400e3).toISOString().slice(0,10);
  const range=String(b.range||'restock'),restock=!b.from&&!b.to&&range!=='today'&&range!=='week';
  const through=Number.isSafeInteger(b._through)?b._through:Number((await one(env,'SELECT coalesce(max(id),0) id FROM inventory_movements')).id);
  const ownTruck=isTech?(await one(env,'SELECT truck_id FROM users WHERE id=?',a.id))?.truck_id:null;
  const group=(key,truck_id,truck,tech_id,tech)=>{
    if(isTech&&tech_id!==a.id&&(!truck_id||ownTruck!==truck_id))return null;
    if(!groups.has(key))groups.set(key,{key,truck_id,truck,tech_id,tech:tech||'Unassigned',last_restock:lastMark.get(key)||null,parts:new Map()});
    return groups.get(key);
  };
  // Filter old history in SQL before loading. Stable attribution is joined, not recomputed from current assignments.
  const earliest=b.from||(b.to?'0001-01-01':restock?[weekStart,...marks.map(m=>azDay(m.at))].sort()[0]:range==='today'?today:weekStart);
  const moves=await all(env,`SELECT m.id,m.price_book_id,m.movement_type,m.quantity_milli,m.job_id,m.document_id,m.created_at,m.note,
    p.name,p.unit,j.job_number,d.number document_number,x.tech_id,x.truck_id,x.inferred,u.name tech,t.name truck
    FROM inventory_movements m JOIN price_book p ON p.id=m.price_book_id LEFT JOIN jobs j ON j.id=m.job_id
    LEFT JOIN documents d ON d.id=m.document_id JOIN inventory_movement_attribution x ON x.movement_id=m.id
    LEFT JOIN users u ON u.id=x.tech_id LEFT JOIN trucks t ON t.id=x.truck_id
    WHERE m.movement_type IN ('consume','return') AND m.job_id IS NOT NULL AND m.id<=?
    AND m.created_at>=? AND (? IS NULL OR m.created_at<?) ORDER BY m.id`,through,earliest+'T07:00:00Z',b.to||null,b.to?new Date(Date.parse(b.to+'T07:00:00Z')+86400000).toISOString():null);
  const item=(g,pid,name,unit)=>{
    if(!g.parts.has(pid))g.parts.set(pid,{price_book_id:pid,name,unit:unit||'ea',qty:0,jobs:new Map()});
    return g.parts.get(pid);
  };
  const job=(p,j,amount,sources)=>{
    if(!p.jobs.has(j.job_id))p.jobs.set(j.job_id,{job_id:j.job_id,job_number:j.job_number||('#'+j.job_id),qty:0,sources:new Set()});
    const jj=p.jobs.get(j.job_id);jj.qty+=amount;for(const src of sources)jj.sources.add(src);
  };
  for(const m of moves){
    const key=m.truck_id?'truck:'+m.truck_id:m.tech_id?'tech:'+m.tech_id:'none';
    const day=azDay(m.created_at),from=b.from||(!b.to?(range==='today'?today:range==='week'?weekStart:lastMark.has(key)?azDay(lastMark.get(key)):weekStart):null);
    if(restock&&m.id<=(lastMarkId.get(key)||0))continue;
    if(from&&day<from||b.to&&day>b.to)continue;
    const g=group(key,m.truck_id,m.truck,m.tech_id,m.tech);if(!g)continue;if(!g.from)g.from=from;
    const signed=(m.movement_type==='return'?-1:1)*m.quantity_milli/1000;
    const p=item(g,m.price_book_id,m.name,m.unit);p.qty+=signed;
    job(p,m,signed,[m.document_number?'from invoice '+m.document_number:'manual use']);
  }
  // Carry quantities survive a partial load and the week boundary.
  if(restock)for(const c of await all(env,`SELECT c.*,p.name,p.unit FROM inventory_restock_carry c JOIN price_book p ON p.id=c.price_book_id`)){
    const truck_id=c.group_key.startsWith('truck:')?Number(c.group_key.slice(6)):null;
    const tid=c.group_key.startsWith('tech:')?Number(c.group_key.slice(5)):null;
    const t=truck_id?await one(env,'SELECT id,name FROM trucks WHERE id=?',truck_id):null;
    const u=tid?await one(env,'SELECT id,name FROM users WHERE id=?',tid):truck_id?await one(env,'SELECT id,name FROM users WHERE truck_id=? AND active=1 ORDER BY id LIMIT 1',truck_id):null;
    const g=group(c.group_key,truck_id,t?.name,u?.id||null,u?.name);if(!g)continue;
    const p=item(g,c.price_book_id,c.name,c.unit);p.qty+=c.quantity_milli/1000;
    for(const j of JSON.parse(c.jobs_json||'[]'))job(p,j,j.qty,j.sources||[]);
  }
  for(const t of await all(env,"SELECT t.id,t.name,(SELECT u.id FROM users u WHERE u.truck_id=t.id AND u.active=1 ORDER BY u.id LIMIT 1) uid,(SELECT u.name FROM users u WHERE u.truck_id=t.id AND u.active=1 ORDER BY u.id LIMIT 1) uname FROM trucks t WHERE t.active=1"))
    group('truck:'+t.id,t.id,t.name,t.uid||null,t.uname);
  const out=[...groups.values()].map(g=>({key:g.key,truck_id:g.truck_id,truck:g.truck,tech_id:g.tech_id,tech:g.tech,last_restock:g.last_restock,from:g.from||null,
    parts:[...g.parts.values()].filter(p=>Math.abs(p.qty)>1e-9).map(p=>({...p,qty:Math.round(p.qty*1000)/1000,jobs:[...p.jobs.values()].map(j=>({...j,qty:Math.round(j.qty*1000)/1000,sources:[...j.sources]}))})).sort((x,y)=>x.name.localeCompare(y.name))}));
  return {track_trucks:await trackTrucks(env),range,today,week_start:weekStart,groups:out.sort((x,y)=>String(x.truck||x.tech).localeCompare(String(y.truck||y.tech)))};
}
async function restockAccess(env,a,key){
  human(a);await requireModule(env,'inventory');if(a.readonly)throw err('Sign in to change inventory',403);
  if(!/^(truck:\d+|tech:\d+|none)$/.test(key))throw err('Choose a truck or tech',400);
  if(technician(a)){
    const me=await one(env,'SELECT truck_id FROM users WHERE id=?',a.id);
    if(key!=='tech:'+a.id&&(!me?.truck_id||key!=='truck:'+me.truck_id))throw err('You can only mark your own used list',403);
  }
}
export async function markRestocked(env,a,b={}){
  const key=String(b.group_key||'');await restockAccess(env,a,key);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO inventory_restock_marks(group_key,actor_id,last_movement_id) VALUES(?,?,coalesce((SELECT max(id) FROM inventory_movements),0))').bind(key,a.id??null),
    env.DB.prepare('DELETE FROM inventory_restock_carry WHERE group_key=?').bind(key),
    auditStmt(env,a,null,'inventory.mark_restocked','inventory',null,{group_key:key})]);
  return {ok:true,group_key:key};
}

/** Office: move every truck balance back to the Stock room in one batch. Only offered after truck tracking is turned off. */
export async function returnTruckStock(env,a,b={}){
  inventoryAdmin(a);await requireModule(env,'inventory');
  if(a.readonly)throw err('Sign in to change inventory',403);
  if(await trackTrucks(env))throw err('Turn off "Track stock on trucks" first',409);
  const room=await stockRoomId(env);
  const rows=await all(env,"SELECT b.site_id,b.price_book_id,b.quantity_milli FROM inventory_balances b JOIN inventory_sites s ON s.id=b.site_id WHERE s.kind='truck' AND b.quantity_milli>0");
  const batch=String(b.request_key||Date.now()).slice(0,60);
  let moved=0;
  for(const r of rows){
    const key=`truckback:${batch}:${r.site_id}:${r.price_book_id}`;
    try{
      await env.DB.prepare("INSERT INTO inventory_movements(request_key,price_book_id,movement_type,from_site_id,to_site_id,quantity_milli,actor_id,note) VALUES(?,?, 'transfer',?,?,?,?,'Truck stock returned to Stock room')")
        .bind(key,r.price_book_id,r.site_id,room,r.quantity_milli,a.id).run();
      moved++;
    }catch(e){if(!/UNIQUE/i.test(e.message))throw e;}
  }
  if(moved)await audit(env,a,null,'inventory.return_truck_stock','inventory',null,{moved});
  return {ok:true,moved};
}

/** Used list restock. Marks the period. When truck tracking is on and load=true, also transfers the listed quantities from the Stock room to that truck. */
export async function restockUsedList(env,a,b={}){
  const key=String(b.group_key||'');await restockAccess(env,a,key);
  if(!b.load||!await trackTrucks(env))return {...await markRestocked(env,a,b),loaded:[],outstanding:[]};
  if(!key.startsWith('truck:'))throw err('Choose a truck to load stock',400);
  const site=await one(env,'SELECT s.id FROM inventory_sites s JOIN trucks t ON t.id=s.truck_id WHERE s.truck_id=? AND t.active=1',Number(key.slice(6)));
  const room=await stockRoomId(env);if(!site||!room)throw err('Stock location unavailable',409);
  const mark=Number((await one(env,'SELECT coalesce(max(id),0) id FROM inventory_restock_marks WHERE group_key=?',key)).id);
  const through=Number((await one(env,'SELECT coalesce(max(id),0) id FROM inventory_movements')).id);
  const before=await usedList(env,a,{range:'restock',_through:through}),g=before.groups.find(x=>x.key===key);
  const loaded=[],outstanding=[];
  const stmts=[sqlAssert(env,'coalesce((SELECT max(id) FROM inventory_restock_marks WHERE group_key=?),0)=?',key,mark),
    env.DB.prepare('DELETE FROM inventory_restock_carry WHERE group_key=?').bind(key)];
  for(const p of g?.parts||[]){
    const wanted=Math.max(0,Math.round(p.qty*1000));if(!wanted)continue;
    const avail=Number((await one(env,'SELECT quantity_milli q FROM inventory_balances WHERE site_id=? AND price_book_id=?',room,p.price_book_id))?.q||0);
    const q=Math.min(wanted,Math.max(0,avail));
    if(q>0){
      stmts.push(env.DB.prepare(`INSERT INTO inventory_movements(request_key,price_book_id,movement_type,from_site_id,to_site_id,quantity_milli,actor_id,note)
       VALUES(?,?,'transfer',?,?,?,?,'Loaded from Stock room (used list restock)')`).bind(`usedload2:${key}:${mark}:${through}:${p.price_book_id}`,p.price_book_id,room,site.id,q,a.id));
      loaded.push({price_book_id:p.price_book_id,quantity:q/1000});
    }
    const left=wanted-q;
    if(left){
      // Remaining demand is carried forward, including its job-level provenance.
      let remaining=left;const jobs=[];
      for(const j of p.jobs){const take=Math.min(remaining,Math.max(0,Math.round(j.qty*1000)));if(take){jobs.push({...j,qty:take/1000});remaining-=take;}if(!remaining)break;}
      stmts.push(env.DB.prepare('INSERT INTO inventory_restock_carry(group_key,price_book_id,quantity_milli,jobs_json) VALUES(?,?,?,?)').bind(key,p.price_book_id,left,JSON.stringify(jobs)));
      outstanding.push({price_book_id:p.price_book_id,quantity:left/1000});
    }
  }
  stmts.push(env.DB.prepare('INSERT INTO inventory_restock_marks(group_key,actor_id,last_movement_id) VALUES(?,?,?)').bind(key,a.id,through),
    auditStmt(env,a,null,'inventory.restock_load','inventory',null,{group_key:key,loaded,outstanding}),env.DB.prepare('DELETE FROM inventory_write_guard'));
  try{await env.DB.batch(stmts);}catch(e){if(/CHECK constraint|insufficient inventory|UNIQUE/i.test(e.message))throw err('Stock or restock list changed while loading; refresh and try again. Nothing was transferred.',409);throw e;}
  return {ok:true,group_key:key,loaded,outstanding};
}
