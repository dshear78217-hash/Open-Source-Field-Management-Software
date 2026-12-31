import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync,readFileSync} from 'node:fs';
import * as I from '../functions/lib/inventory.js';
import {parseReceipt} from '../public/receipt-parser.js';
const db=new DatabaseSync(':memory:');
for(const f of readdirSync(new URL('../migrations/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+f,import.meta.url),'utf8'));
db.exec(readFileSync(new URL('../seed/demo.sql',import.meta.url),'utf8'));
db.exec('PRAGMA foreign_keys=ON');
const DB={prepare(sql){const stmt=db.prepare(sql);const bind=(args=[])=>{const numbered=[...sql.matchAll(/\?(\d+)/g)].map(x=>+x[1]);const z=numbered.length?[Object.fromEntries([...new Set(numbered)].map(i=>['?'+i,args[i-1]]))]:args.map(v=>v===undefined?null:typeof v==='boolean'?+v:v);const run=()=>{const r=stmt.run(...z);return {meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}}};return {bind(...a){return bind(a)},async first(){return stmt.get(...z)??null},async all(){return {results:stmt.all(...z)}},async run(){return run()},runSync:run}};return bind()},async batch(xs){db.exec('BEGIN');try{const out=xs.map(s=>s.runSync());db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}};
const env={DB};
const office={type:'user',role:'admin',id:1,email:'office@example.test'},tech={type:'user',role:'tech',id:2,email:'tech@example.test'};
const job=db.prepare("SELECT id FROM jobs WHERE tech_id=2 AND status!='canceled' LIMIT 1").get().id;
const shop=db.prepare("SELECT id FROM inventory_sites WHERE kind='warehouse'").get().id;
const truck=db.prepare('SELECT truck_id FROM users WHERE id=2').get()?.truck_id;
const techSite=db.prepare('SELECT id FROM inventory_sites WHERE truck_id=?').get(truck)?.id;

// Receipt parser: supplier_sku, sku, aliases, fuzzy name
const items=[{id:1,name:'Capacitor 45/5 MFD',sku:'CAP455',supplier_sku:'S-100'},{id:2,name:'Contactor 2-Pole 40-Amp 24v',aliases:'contactor 2 pole'},{id:3,name:'Condenser Fan Motor 208/230v 1075RPM 48FRM'}];
let pr=parseReceipt('SIGLER WHOLESALE SUPPLY\n1 S-100 something 18.50 18.50\n2 contactor 2 pole 24.00 48.00\n1 Condenser Fan Motor 208/230 1075RPM 48FRM 80.00 80.00\nTOTAL 146.50',items);
assert.equal(pr.supplier,'SIGLER WHOLESALE SUPPLY');
assert.equal(pr.rows[0].price_book_id,1);
assert.equal(pr.rows[1].price_book_id,2);
assert.equal(pr.rows[2].price_book_id,3);

// Quick start suggestions
assert.equal(I.suggestUnit('Nitrogen',''),'bottle');
assert.equal(I.suggestUnit('6 in Flex Duct',''),'ft');
assert.equal(I.suggestUnit('Refrigerant- R410A',''),'lb');
assert.equal(I.suggestUnit('Capacitor 7.5 MFD',''),'ea');
assert.equal(I.suggestMinimum(0),1);
const qs=await I.quickStartList(env,office);
assert.ok(Array.isArray(qs.items));
await assert.rejects(I.quickStartList(env,tech),e=>e.status===403);

// Inventory receipt: matched + new, with job link, idempotent
const cap=db.prepare("INSERT INTO price_book(name,kind,sku,regular_price,price_locked) VALUES('Capacitor 45/5 MFD','part','CAP455',40,1) RETURNING id").get().id;
await I.trackItem(env,office,{price_book_id:cap,minimum:1});
const key='receipt-'+'a'.repeat(64);
const body={request_key:key,site_id:shop,job_id:job,supplier:'SIGLER WHOLESALE SUPPLY',reference:'SIGLER #99812',lines:[
  {price_book_id:cap,quantity:2,unit_cost:18.5,supplier_sku:'CAP-45-5',description:'CAP-45-5 Dual Run Capacitor 45/5 MFD'},
  {add_new:true,name:'ZZ-NEW-77 Mystery Widget Bracket',description:'ZZ-NEW-77 Mystery Widget Bracket',supplier_sku:'ZZ-NEW-77',quantity:1,unit_cost:9}
]};
const r1=await I.confirmReceipt(env,office,body);
assert.equal(r1.replayed,false);assert.equal(r1.created.length,1);assert.equal(r1.updated.length,1);
const capRow=db.prepare('SELECT * FROM price_book WHERE id=?').get(cap);
assert.equal(capRow.vendor,'SIGLER WHOLESALE SUPPLY');assert.equal(capRow.supplier_sku,'CAP-45-5');assert.equal(capRow.cost,18.5);assert.equal(capRow.cost_source,'receipt');
assert.equal(capRow.regular_price,40); // locked price unchanged
assert.match(capRow.aliases,/Dual Run Capacitor/);
const np=db.prepare("SELECT * FROM price_book WHERE name='ZZ-NEW-77 Mystery Widget Bracket'").get();
assert.equal(np.kind,'part');assert.equal(np.category,'Price Book > HVAC > Parts > New from receipts');assert.equal(np.note,'needs price');assert.equal(np.regular_price,null);
assert.ok(db.prepare('SELECT 1 FROM inventory_items WHERE price_book_id=?').get(np.id));
const bal=(site,pid)=>db.prepare('SELECT quantity_milli FROM inventory_balances WHERE site_id=? AND price_book_id=?').get(site,pid)?.quantity_milli||0;
assert.equal(bal(shop,cap),2000); // receipt adds 2; no auto use on job
const moves=db.prepare('SELECT movement_type,job_id FROM inventory_movements WHERE request_key LIKE ? ORDER BY id').all(key+':%');
assert.equal(moves.filter(m=>m.movement_type==='receive').length,2);assert.equal(moves.filter(m=>m.movement_type==='consume').length,0);
const updatesBefore=db.prepare('SELECT count(*) n FROM receipt_price_updates').get().n;
const r2=await I.confirmReceipt(env,office,body);
assert.equal(r2.replayed,true);
assert.equal(db.prepare('SELECT count(*) n FROM receipt_price_updates').get().n,updatesBefore);
assert.equal(db.prepare("SELECT count(*) n FROM price_book WHERE name='ZZ-NEW-77 Mystery Widget Bracket'").get().n,1);

// Same photo uploaded on the job: no second learning, no stock change
const partsBefore=db.prepare('SELECT count(*) n FROM price_book').get().n;
const jl=await I.learnJobReceipt(env,tech,{request_key:key,job_id:job,supplier:'SIGLER WHOLESALE SUPPLY',lines:body.lines});
assert.equal(jl.replayed,true);
assert.equal(db.prepare('SELECT count(*) n FROM price_book').get().n,partsBefore);

// Job upload first (tech), then inventory scan of same photo: learning once, stock applied once
const key2='receipt-'+'b'.repeat(64);
const fuse=db.prepare("INSERT INTO price_book(name,kind,regular_price) VALUES('ATC Blade Type Fuse 5 Amp','part',5) RETURNING id").get().id;
const jlines=[{price_book_id:fuse,quantity:3,unit_cost:1.25,description:'ATC fuse 5A'},{add_new:true,name:'Tech New Part XYZ',description:'Tech New Part XYZ',quantity:1,unit_cost:3}];
const j1=await I.learnJobReceipt(env,tech,{request_key:key2,job_id:job,supplier:'JOHNSTONE',reference:'JOHNSTONE 55',lines:jlines});
assert.equal(j1.replayed,false);assert.equal(j1.created.length,1);assert.equal(j1.updated.length,1);
assert.equal(db.prepare('SELECT vendor FROM price_book WHERE id=?').get(fuse).vendor,'JOHNSTONE');
assert.equal(db.prepare('SELECT count(*) n FROM inventory_movements WHERE request_key LIKE ?').get(key2+':%').n,1); // job upload adds the new (auto-tracked) part; untracked fuse is not added
assert.equal(db.prepare('SELECT job_id FROM receipt_scans WHERE photo_hash=?').get(key2).job_id,job);
const scan2=await I.confirmReceipt(env,office,{request_key:key2,site_id:shop,reference:'JOHNSTONE 55',supplier:'JOHNSTONE',lines:jlines});
assert.equal(scan2.replayed,true); // job upload already applied this photo's stock
assert.equal(db.prepare("SELECT count(*) n FROM price_book WHERE name='Tech New Part XYZ'").get().n,1);
const xyz=db.prepare("SELECT id FROM price_book WHERE name='Tech New Part XYZ'").get().id;
assert.equal(bal(shop,xyz),1000);assert.equal(bal(shop,fuse),0);
assert.equal((await I.confirmReceipt(env,office,{request_key:key2,site_id:shop,reference:'JOHNSTONE 55',supplier:'JOHNSTONE',lines:jlines})).replayed,true);
assert.equal(bal(shop,xyz),1000);

// Review list + undo
const list=await I.receiptUpdates(env,office);
assert.ok(list.items.length>=4);
await assert.rejects(I.receiptUpdates(env,tech),e=>e.status===403);
const upd=list.items.find(u=>u.price_book_id===fuse&&u.action==='update');
await I.undoReceiptUpdate(env,office,upd.id);
const f2=db.prepare('SELECT vendor,cost FROM price_book WHERE id=?').get(fuse);
assert.equal(f2.vendor,null);assert.equal(f2.cost,null);
const cr=list.items.find(u=>u.action==='create'&&u.part_name==='Tech New Part XYZ');
await I.undoReceiptUpdate(env,office,cr.id);
assert.equal(db.prepare("SELECT active FROM price_book WHERE name='Tech New Part XYZ'").get().active,0);

// Edit dialog codes
await I.trackItem(env,office,{price_book_id:fuse,minimum:2,supplier_sku:'FUSE-5',aliases:'5 amp fuse'});
assert.equal(db.prepare('SELECT supplier_sku FROM price_book WHERE id=?').get(fuse).supplier_sku,'FUSE-5');
console.log('inventory receipts, quick start, job receipt learning, duplicate protection and undo passed.');
