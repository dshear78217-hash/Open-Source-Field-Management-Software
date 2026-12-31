import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync,readFileSync} from 'node:fs';
import * as I from '../functions/lib/inventory.js';
import * as C from '../functions/lib/core.js';
import * as S from '../functions/lib/invoice-stock.js';
const db=new DatabaseSync(':memory:');
for(const f of readdirSync(new URL('../migrations/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+f,import.meta.url),'utf8'));
db.exec(readFileSync(new URL('../seed/demo.sql',import.meta.url),'utf8'));
db.exec('PRAGMA foreign_keys=ON');
const DB={prepare(sql){const stmt=db.prepare(sql);const bind=(args=[])=>{const numbered=[...sql.matchAll(/\?(\d+)/g)].map(x=>+x[1]);const z=numbered.length?[Object.fromEntries([...new Set(numbered)].map(i=>['?'+i,args[i-1]]))]:args.map(v=>v===undefined?null:typeof v==='boolean'?+v:v);const run=()=>{const r=stmt.run(...z);return {meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}}};return {bind(...a){return bind(a)},async first(){return stmt.get(...z)??null},async all(){return {results:stmt.all(...z)}},async run(){return run()},runSync:run}};return bind()},async batch(xs){db.exec('BEGIN');try{const out=xs.map(s=>s.runSync());db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}};
const env={DB};
const office={type:'user',role:'admin',id:1,email:'office@example.test'},tech={type:'user',role:'tech',id:2,email:'tech@example.test'};
const jobs=db.prepare("SELECT id FROM jobs WHERE status!='canceled' ORDER BY id LIMIT 12").all().map(j=>j.id);
const shop=db.prepare("SELECT id FROM inventory_sites WHERE kind='warehouse'").get().id;
const wh=db.prepare("SELECT id FROM inventory_sites WHERE kind='warehouse'").get().id;
const siteOf=(job)=>wh;
const bal=(site,pid)=>db.prepare('SELECT quantity_milli FROM inventory_balances WHERE site_id=? AND price_book_id=?').get(site,pid)?.quantity_milli||0;
const mv=(job,pid)=>db.prepare("SELECT movement_type,quantity_milli,note,document_id,to_site_id,from_site_id FROM inventory_movements WHERE job_id=? AND price_book_id=? ORDER BY id").all(job,pid);
let n=0;
const part=(name)=>{const id=db.prepare("INSERT INTO price_book(name,kind,regular_price) VALUES(?,'part',10) RETURNING id").run(name).lastInsertRowid;db.prepare('INSERT INTO inventory_items(price_book_id,minimum_milli,active) VALUES(?,0,1)').run(id);return Number(id);};
let stockSite=shop;
const stock=(pid,q)=>db.prepare("INSERT INTO inventory_movements(request_key,price_book_id,movement_type,to_site_id,quantity_milli,actor_id,note) VALUES(?,?,'receive',?,?,1,'seed')").run('seed-'+(++n),pid,stockSite,q*1000);
const invoice=async job=>(await C.createDocument(env,office,{kind:'invoice',job_id:job},{})).id;
const lineOf=(doc,pid)=>db.prepare('SELECT id FROM line_items WHERE document_id=? AND price_book_id=? ORDER BY id DESC').get(doc,pid)?.id;

import * as A from '../functions/lib/access-info.js';
import * as P from '../functions/lib/contact-picker.js';
import {offlineStatusAt} from '../functions/lib/status.js';
const modules=(inventory,track_trucks=false)=>I.saveOperationModules(env,office,{inventory,dispatch:true,track_trucks});
const cost=p=>db.prepare('SELECT cost FROM price_book WHERE id=?').get(p).cost;
const key=c=>'regression-'+c.repeat(64);
const base=db.prepare('SELECT customer_id,location_id FROM jobs WHERE location_id IS NOT NULL LIMIT 1').get();
const newJob=(tech_id=2)=>db.prepare("INSERT INTO jobs(customer_id,location_id,type,summary,status,tech_id) VALUES(?,?,'repair','Regression fixture','idle',?) RETURNING id").get(base.customer_id,base.location_id,tech_id).id;
const count=(table)=>db.prepare('SELECT count(*) n FROM '+table).get().n;

// I01: no balance or movement writes while inventory is disabled, even on a job receipt.
{
 const j=newJob(),p=part('Disabled fixture');stock(p,10);await modules(false);
 const before=count('inventory_movements');
 await assert.rejects(I.inventoryOverview(env,office,{}),e=>e.status===403);
 const d=await invoice(j);await C.addLine(env,office,{document_id:d,price_book_id:p,qty:2},{});
 const r=await I.learnJobReceipt(env,office,{request_key:key('a'),job_id:j,lines:[{price_book_id:p,quantity:3,unit_cost:5},{add_new:true,name:'Disabled price learning',quantity:1,unit_cost:3}]});
 assert.equal(r.received,0);assert.equal(r.stock_skipped,true);assert.equal(cost(p),5);
 assert.equal(count('inventory_movements'),before);assert.equal(bal(shop,p),10000);
 assert.equal(db.prepare("SELECT count(*) n FROM inventory_items i JOIN price_book p ON p.id=i.price_book_id WHERE p.name='Disabled price learning'").get().n,0);
 await assert.rejects(I.returnTruckStock(env,office,{}),e=>e.status===403);
 assert.equal(db.prepare('SELECT billed_milli FROM inventory_invoice_baselines WHERE job_id=? AND price_book_id=?').get(j,p).billed_milli,2000);
 await modules(true);await S.reconcileJobStock(env,office,j,[p]);assert.equal(bal(shop,p),10000,'do not catch up disabled-period billing');
 await C.updateLine(env,office,{document_id:d,line_id:lineOf(d,p),qty:3},{});assert.equal(bal(shop,p),9000,'only new invoice quantity is deducted');
 console.log('I01 inventory disabled and safe re-enable passed');
}
// I02 repeated edits, no false shortage, concurrent retries
{
 const j=newJob(),p=part('Repeated edits fixture');stock(p,10);const d=await invoice(j);
 for(let i=0;i<3;i++){
  await C.addLine(env,office,{document_id:d,price_book_id:p,qty:1},{});assert.equal(bal(shop,p),9000);
  await C.removeLine(env,office,{document_id:d,line_id:lineOf(d,p),user_requested:true},{});assert.equal(bal(shop,p),10000);
 }
 await C.addLine(env,office,{document_id:d,price_book_id:p,qty:1},{});
 await Promise.all(Array.from({length:4},()=>S.reconcileJobStock(env,office,j,[p])));
 assert.equal(bal(shop,p),9000);assert.equal(db.prepare('SELECT count(*) n FROM inventory_shortages WHERE job_id=? AND price_book_id=?').get(j,p).n,0);
 console.log('I02 repeated invoice edits and retries passed');
}
// I03 manual physical use cannot be returned by invoice editing.
{
 const j=newJob(),p=part('Warranty fixture');stock(p,10);
 await I.moveStock(env,office,{request_key:'regression-physical-3',price_book_id:p,movement_type:'consume',from_site_id:shop,quantity:3,job_id:j});
 const d=await invoice(j);await C.addLine(env,office,{document_id:d,price_book_id:p,qty:1},{});
 assert.equal(bal(shop,p),7000);await C.removeLine(env,office,{document_id:d,line_id:lineOf(d,p),user_requested:true},{});assert.equal(bal(shop,p),7000);
 console.log('I03 non-billable physical usage passed');
}
// I04/I05 validate all, apply exactly once; failed receipt leaves no scan, price, stock or part.
{
 const p=part('Atomic receipt fixture');db.prepare('UPDATE price_book SET cost=5 WHERE id=?').run(p);
 const before=count('receipt_scans'),parts=count('price_book'),updates=count('receipt_price_updates'),moves=count('inventory_movements');
 await assert.rejects(I.confirmReceipt(env,office,{request_key:key('b'),site_id:shop,lines:[{price_book_id:p,quantity:0,unit_cost:20}]}),e=>e.status===400);
 assert.equal(cost(p),5);assert.equal(count('receipt_scans'),before);assert.equal(count('receipt_price_updates'),updates);assert.equal(count('inventory_movements'),moves);
 await assert.rejects(I.confirmReceipt(env,office,{request_key:key('c'),site_id:shop,lines:[{add_new:true,name:'Orphan regression',quantity:1,unit_cost:3},{quantity:1,unit_cost:2}]}),e=>e.status===400);
 assert.equal(count('price_book'),parts);assert.equal(count('receipt_scans'),before);
 const good={request_key:key('b'),site_id:shop,lines:[{price_book_id:p,quantity:2,unit_cost:12}]};
 const result=await Promise.all([I.confirmReceipt(env,office,good),I.confirmReceipt(env,office,good)]);
 assert.equal(result.filter(x=>!x.replayed).length,1);assert.equal(cost(p),12);assert.equal(bal(shop,p),2000);
 console.log('I04/I05 rejected receipt and concurrent duplicate atomicity passed');
}
// I06 conflict-aware undo; no stale overwrite.
{
 const p=part('Receipt undo fixture');db.prepare('UPDATE price_book SET cost=5 WHERE id=?').run(p);
 await I.confirmReceipt(env,office,{request_key:key('d'),site_id:shop,lines:[{price_book_id:p,quantity:1,unit_cost:10}]});
 const u=db.prepare('SELECT id FROM receipt_price_updates WHERE price_book_id=?').get(p).id;
 await I.confirmReceipt(env,office,{request_key:key('e'),site_id:shop,lines:[{price_book_id:p,quantity:1,unit_cost:15}]});
 await assert.rejects(I.undoReceiptUpdate(env,office,u,{}),e=>e.status===409);assert.equal(cost(p),15);assert.equal(db.prepare('SELECT undone_at FROM receipt_price_updates WHERE id=?').get(u).undone_at,null);
 console.log('I06 undo preserves newer prices passed');
}
// I07 partial load, carry, retry after new stock; I08 reassignment freezes historical attribution.
{
 await modules(true,true);const p=part('Partial truck fixture'),j=newJob();
 const t=db.prepare('SELECT s.id FROM inventory_sites s JOIN users u ON u.truck_id=s.truck_id WHERE u.id=2').get().id;
 stockSite=t;stock(p,5);stockSite=shop;stock(p,1);
 await I.moveStock(env,office,{request_key:'regression-truck-partial',price_book_id:p,movement_type:'consume',from_site_id:t,quantity:5,job_id:j});
 const where=async()=> (await I.usedList(env,office,{range:'week'})).groups.find(g=>g.parts.some(x=>x.price_book_id===p));
 const g=await where();db.prepare('UPDATE jobs SET tech_id=3 WHERE id=?').run(j);assert.equal((await where()).key,g.key);
 const r=await I.restockUsedList(env,office,{group_key:g.key,load:true});
 assert.equal(r.outstanding.find(x=>x.price_book_id===p).quantity,4);
 const outstanding=async()=> (await I.usedList(env,office,{range:'restock'})).groups.find(x=>x.key===g.key).parts.find(x=>x.price_book_id===p)?.qty||0;
 assert.equal(await outstanding(),4);assert.equal(bal(t,p),1000);
 stock(p,4);await I.restockUsedList(env,office,{group_key:g.key,load:true});assert.equal(await outstanding(),0);assert.equal(bal(t,p),5000);await modules(true);
 console.log('I07/I08 partial restock and stable attribution passed');
}
// I09 tenant visibility and same-property historical note suggestions
{
 const j=newJob(3),follow=newJob(3);db.prepare("UPDATE jobs SET tenant_phone='555-555-0199',tenant_name='Regression tenant' WHERE id=?").run(j);
 await A.saveAccessConfig(env,office,{team_job_read:true,fields:A.DEFAULT_FIELDS.map(f=>f.key==='tenant_phone'?{...f,visibility:'office'}:f)});
 const d=await C.getJob(env,tech,{id:j});assert.equal(d.tenant_phone,null);assert.equal(d.tenant_contact.phone,null);assert.ok(!JSON.stringify(d).includes('555-555-0199'));
 assert.ok(!(await P.jobContactPicker(env,tech,{id:j})).items.some(x=>x.tel==='5555550199'));
 db.prepare("INSERT INTO notes(customer_id,location_id,job_id,type,body) VALUES(?,?,?,'job','Lockbox code: TEST7719')").run(base.customer_id,base.location_id,j);
 await A.saveAccessConfig(env,office,{team_job_read:true,fields:A.DEFAULT_FIELDS,show_unverified_secrets:true});
 const a=await A.jobAccess(env,tech,{id:follow});assert.ok(a.fields.find(f=>f.key==='lockbox').candidates.some(c=>c.value==='TEST7719'&&c.source==='previous job note'));
 assert.equal(a.fields.find(f=>f.key==='lockbox').value,null,'suggest, never silently confirm');
 console.log('I09 tenant restriction and historical sniffing passed');
}
const moment=Date.now()-2000;
assert.equal(offlineStatusAt(moment,'en_route',null,null),new Date(moment).toISOString().replace(/\.\d+Z$/,'Z'));
assert.throws(()=>offlineStatusAt(moment,'idle',new Date().toISOString(),null),e=>e.status===409);
assert.throws(()=>offlineStatusAt(Date.now()-8*86400000,'idle',null,null),e=>e.status===409);
assert.equal(count('inventory_write_guard'),0);
assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
console.log('Offline event validation and database integrity passed.');
