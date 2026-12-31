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

// Draft add / edit / delete
{
  const job=jobs[0],stockSite=siteOf(jobs[0]);const p=part('Stock Test Capacitor A');stock(p,10);
  const doc=await invoice(job);
  await C.addLine(env,office,{document_id:doc,price_book_id:p,qty:2},{});
  assert.equal(bal(siteOf(job),p),8000,'draft add deducts 2');
  const lid=lineOf(doc,p);
  await C.updateLine(env,office,{document_id:doc,line_id:lid,qty:3},{});
  assert.equal(bal(siteOf(job),p),7000,'edit to 3 deducts one more');
  await C.updateLine(env,office,{document_id:doc,line_id:lid,qty:1},{});
  assert.equal(bal(siteOf(job),p),9000,'edit down returns 2');
  await C.removeLine(env,office,{document_id:doc,line_id:lid,user_requested:true},{});
  assert.equal(bal(siteOf(job),p),10000,'delete returns the rest');
  const m=mv(job,p);
  assert.ok(m.some(x=>x.document_id===doc&&/from invoice/.test(x.note)),'movement notes invoice source');
}

// Void returns stock
{
  const job=jobs[1],stockSite=siteOf(jobs[1]);const p=part('Stock Test Capacitor B');stock(p,5);
  const doc=await invoice(job);
  await C.addLine(env,office,{document_id:doc,price_book_id:p,qty:2},{});
  assert.equal(bal(siteOf(job),p),3000);
  db.prepare("UPDATE documents SET status='sent' WHERE id=?").run(doc);
  await C.markDocument(env,office,{id:doc,status:'void'},{});
  assert.equal(bal(siteOf(job),p),5000,'void returns stock');
}

// Manual use followed by invoice line: no double
{
  const job=jobs[2],stockSite=siteOf(jobs[2]);const p=part('Stock Test Capacitor C');stock(p,5);
  await I.moveStock(env,office,{request_key:'manual-use-c-0001',price_book_id:p,movement_type:'consume',from_site_id:shop,quantity:1,job_id:job});
  assert.equal(bal(siteOf(job),p),4000);
  const doc=await invoice(job);
  await C.addLine(env,office,{document_id:doc,price_book_id:p,qty:1},{});
  assert.equal(bal(siteOf(job),p),4000,'manual use already counted');
  await C.addLine(env,office,{document_id:doc,price_book_id:p,qty:1},{});
  assert.equal(bal(siteOf(job),p),3000,'second billed unit deducts one');
}

// Manual use on a job with no invoice lines stays (warranty / no charge)
{
  const job=jobs[3],stockSite=siteOf(jobs[3]);const p=part('Stock Test Warranty Part');stock(p,5);
  await I.moveStock(env,office,{request_key:'manual-use-w-0001',price_book_id:p,movement_type:'consume',from_site_id:shop,quantity:1,job_id:job});
  await S.reconcileJobStock(env,office,job,[p]);
  assert.equal(bal(siteOf(job),p),4000,'warranty manual use not returned');
}

// Imported invoice lines never move stock
{
  const job=jobs[4],stockSite=siteOf(jobs[4]);const p=part('Stock Test Imported Part');stock(p,5);
  const doc=await invoice(job);
  db.prepare("UPDATE documents SET wex_id='WEX-1' WHERE id=?").run(doc);
  db.prepare("INSERT INTO line_items(document_id,description,qty,unit_price,price_book_id,wex_line_id) VALUES(?,'imported',2,10,?,'WL-1')").run(doc,p);
  await C.updateDocument(env,office,{id:doc,notes:'x'},{}).catch(()=>{});
  await S.reconcileDocumentStock(env,office,doc);
  assert.equal(bal(siteOf(job),p),5000,'import does not move stock');
  const doc2=await invoice(job);
  db.prepare("INSERT INTO line_items(document_id,description,qty,unit_price,price_book_id,wex_line_id) VALUES(?,'imported line',1,10,?,'WL-2')").run(doc2,p);
  await S.reconcileDocumentStock(env,office,doc2);
  assert.equal(bal(siteOf(job),p),5000,'imported line on live doc does not move stock');
}

// Shortage: invoice still saves, deducts what is available, records short
{
  const job=jobs[5],stockSite=siteOf(jobs[5]);const p=part('Stock Test Short Part');stock(p,1);
  const doc=await invoice(job);
  const res=await C.addLine(env,office,{document_id:doc,price_book_id:p,qty:3},{});
  assert.ok(res,'invoice save returned');
  assert.equal(db.prepare('SELECT count(*) n FROM line_items WHERE document_id=?').get(doc).n,1);
  assert.equal(bal(siteOf(job),p),0);
  const sh=db.prepare('SELECT short_milli FROM inventory_shortages WHERE job_id=? AND price_book_id=?').get(job,p);
  assert.equal(sh.short_milli,2000,'short 2 recorded');
  stock(p,5);
    await S.retryShortages(env,office,p);
  assert.equal(db.prepare('SELECT count(*) n FROM inventory_shortages WHERE job_id=? AND price_book_id=?').get(job,p).n,0,'shortage cleared after restock');
  assert.equal(bal(siteOf(job),p),3000,'restock 5 on the truck minus short 2');
}

// Concurrent retry: same reconcile twice / parallel posts once
{
  const job=jobs[6],stockSite=siteOf(jobs[6]);const p=part('Stock Test Retry Part');stock(p,5);
  const doc=await invoice(job);
  db.prepare('INSERT INTO line_items(document_id,description,qty,unit_price,price_book_id) VALUES(?,?,2,10,?)').run(doc,'retry',p);
  await Promise.all([S.reconcileJobStock(env,office,job,[p]),S.reconcileJobStock(env,office,job,[p]),S.reconcileJobStock(env,office,job,[p])]);
  await S.reconcileJobStock(env,office,job,[p]);
  assert.equal(bal(siteOf(job),p),3000,'concurrent retries deduct once');
  assert.equal(mv(job,p).filter(m=>m.movement_type==='consume').length,1);
}

// Untracked parts and labor do not move stock
{
  const job=jobs[7];stockSite=siteOf(job);
  const u=Number(db.prepare("INSERT INTO price_book(name,kind,regular_price) VALUES('Stock Test Untracked','part',10) RETURNING id").run().lastInsertRowid);
  const doc=await invoice(job);
  await C.addLine(env,office,{document_id:doc,price_book_id:u,qty:1},{});
  assert.equal(db.prepare('SELECT count(*) n FROM inventory_movements WHERE price_book_id=?').get(u).n,0);
}

// Receipts add, invoices subtract
const key=(c)=>'receipt-'+c.repeat(64);
// Bought for the job and billed: +1 then -1 = 0
{
  const job=jobs[8],stockSite=siteOf(jobs[8]);const p=part('Stock Test Receipt Part A');
  const r=await I.learnJobReceipt(env,office,{request_key:key('c'),job_id:job,supplier:'SIGLER',lines:[{price_book_id:p,quantity:1,unit_cost:5}]});
  assert.equal(r.received,1);
  assert.equal(bal(siteOf(job),p),1000,'job receipt adds 1');
  assert.equal(mv(job,p).filter(m=>m.movement_type==='consume').length,0,'no auto use on job');
  const doc=await invoice(job);
  await C.addLine(env,office,{document_id:doc,price_book_id:p,qty:1},{});
  assert.equal(bal(siteOf(job),p),0,'billed 1 nets to 0');
  const again=await I.confirmReceipt(env,office,{request_key:key('c'),site_id:shop,lines:[{price_book_id:p,quantity:1}]});
  assert.equal(again.replayed,true);
  assert.equal(bal(siteOf(job),p),0,'same photo via inventory does not add again');
}
// Bought 2 and billed 1: 1 left
{
  const job=jobs[9],stockSite=siteOf(jobs[9]);const p=part('Stock Test Receipt Part B');
  await I.confirmReceipt(env,office,{request_key:key('d'),site_id:shop,job_id:job,lines:[{price_book_id:p,quantity:2}]});
  assert.equal(bal(siteOf(job),p),2000,'inventory scan with job adds 2, no use');
  const doc=await invoice(job);
  await C.addLine(env,office,{document_id:doc,price_book_id:p,qty:1},{});
  assert.equal(bal(siteOf(job),p),1000,'one left');
}
// Billed with no receipt: existing stock, or short
{
  const job=jobs[10],stockSite=siteOf(jobs[10]);const p=part('Stock Test Receipt Part C');stock(p,2);
  const doc=await invoice(job);
  await C.addLine(env,office,{document_id:doc,price_book_id:p,qty:1},{});
  assert.equal(bal(siteOf(job),p),1000,'comes out of existing stock');
  const q=part('Stock Test Receipt Part D');
  await C.addLine(env,office,{document_id:doc,price_book_id:q,qty:1},{});
  assert.equal(db.prepare('SELECT short_milli FROM inventory_shortages WHERE job_id=? AND price_book_id=?').get(job,q)?.short_milli,1000,'shows short 1');
}
// Add to stock unchecked, and untracked matched part
{
  const job=jobs[11],stockSite=siteOf(jobs[11]);const p=part('Stock Test Rental');
  await I.confirmReceipt(env,office,{request_key:key('e'),site_id:shop,lines:[{price_book_id:p,quantity:1,add_to_stock:false}]});
  assert.equal(bal(siteOf(job),p),0,'unchecked line not added');
  const u=Number(db.prepare("INSERT INTO price_book(name,kind,regular_price) VALUES('Stock Test Untracked Receipt','part',10) RETURNING id").run().lastInsertRowid);
  await I.learnJobReceipt(env,office,{request_key:key('f'),job_id:job,lines:[{price_book_id:u,quantity:1}]});
  assert.equal(db.prepare('SELECT count(*) n FROM inventory_items WHERE price_book_id=?').get(u).n,0,'untracked matched part not auto-tracked');
  const nn=await I.learnJobReceipt(env,office,{request_key:key('0'),job_id:job,lines:[{add_new:true,name:'Stock Test New From Job Receipt',quantity:2}]});
  const np=db.prepare("SELECT id FROM price_book WHERE name='Stock Test New From Job Receipt'").get().id;
  assert.ok(db.prepare('SELECT 1 FROM inventory_items WHERE price_book_id=?').get(np),'new part tracked');
  assert.equal(bal(siteOf(job),np),2000,'new part from job receipt added');
}
console.log('invoice stock reconciliation and receipt stock rules passed');
