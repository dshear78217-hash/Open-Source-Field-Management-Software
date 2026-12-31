import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync,readFileSync} from 'node:fs';
import * as I from '../functions/lib/inventory.js';
import * as C from '../functions/lib/core.js';
const db=new DatabaseSync(':memory:');
for(const f of readdirSync(new URL('../migrations/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+f,import.meta.url),'utf8'));
db.exec(readFileSync(new URL('../seed/demo.sql',import.meta.url),'utf8'));
db.exec('PRAGMA foreign_keys=ON');
const DB={prepare(sql){const stmt=db.prepare(sql);const bind=(args=[])=>{const numbered=[...sql.matchAll(/\?(\d+)/g)].map(x=>+x[1]);const z=numbered.length?[Object.fromEntries([...new Set(numbered)].map(i=>['?'+i,args[i-1]]))]:args.map(v=>v===undefined?null:typeof v==='boolean'?+v:v);const run=()=>{const r=stmt.run(...z);return {meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}}};return {bind(...a){return bind(a)},async first(){return stmt.get(...z)??null},async all(){return {results:stmt.all(...z)}},async run(){return run()},runSync:run}};return bind()},async batch(xs){db.exec('BEGIN');try{const out=xs.map(s=>s.runSync());db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}};
const env={DB};
const office={type:'user',role:'admin',id:1,email:'office@example.test'},tech={type:'user',role:'tech',id:2,email:'tech@example.test'};
const room=db.prepare("SELECT id FROM inventory_sites WHERE kind='warehouse'").get().id;
assert.equal(db.prepare('SELECT name FROM inventory_sites WHERE id=?').get(room).name,'Stock room');
const trucks=db.prepare('SELECT count(*) n FROM trucks WHERE active=1').get().n;
const setTrucks=on=>db.prepare("INSERT INTO settings(key,value) VALUES('operations_modules',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({inventory:true,dispatch:true,track_trucks:on}));
const bal=(site,pid)=>db.prepare('SELECT quantity_milli FROM inventory_balances WHERE site_id=? AND price_book_id=?').get(site,pid)?.quantity_milli||0;
const p=Number(db.prepare("INSERT INTO price_book(name,kind,regular_price) VALUES('Used List Capacitor','part',10) RETURNING id").run().lastInsertRowid);
db.prepare('INSERT INTO inventory_items(price_book_id,minimum_milli,active) VALUES(?,0,1)').run(p);
db.prepare("INSERT INTO inventory_movements(request_key,price_book_id,movement_type,to_site_id,quantity_milli,actor_id,note) VALUES('seed-used-1',?,'receive',?,10000,1,'seed')").run(p,room);
const job=db.prepare("SELECT id FROM jobs WHERE tech_id=2 AND status!='canceled' ORDER BY id LIMIT 1").get().id;

// OFF: every truck listed, button data present, invoice deducts from stock room
setTrucks(false);
const ov=await I.inventoryOverview(env,office,{});
assert.equal(ov.track_trucks,false);assert.equal(ov.sites.length,1);assert.equal(ov.sites[0].name,'Stock room');
const doc=(await C.createDocument(env,office,{kind:'invoice',job_id:job},{})).id;
await C.addLine(env,office,{document_id:doc,price_book_id:p,qty:2},{});
assert.equal(bal(room,p),8000,'invoice deducts from stock room when trucks off');
let ul=await I.usedList(env,office,{range:'week'});
assert.equal(ul.track_trucks,false);
assert.ok(ul.groups.filter(g=>g.truck_id).length>=trucks,'every truck has a used list');
const mine=ul.groups.find(g=>g.parts.some(x=>x.price_book_id===p));
assert.ok(mine,'used part appears');assert.equal(mine.parts.find(x=>x.price_book_id===p).qty,2);
assert.ok(mine.parts.find(x=>x.price_book_id===p).jobs.some(j=>j.job_id===job&&j.sources.some(s=>/from invoice/.test(s))));
const techList=await I.usedList(env,tech,{range:'week'});
assert.ok(techList.groups.length>=1&&techList.groups.every(g=>g.tech_id===2||g.truck_id===db.prepare('SELECT truck_id FROM users WHERE id=2').get().truck_id),'tech sees own list');
const before=bal(room,p);
await I.restockUsedList(env,office,{group_key:mine.key});
assert.equal(bal(room,p),before,'mark restocked does not change stock');
ul=await I.usedList(env,office,{range:'restock'});
assert.equal(ul.groups.find(g=>g.key===mine.key).parts.length,0,'period restarts after restock');
assert.ok(ul.groups.filter(g=>g.truck_id).length>=trucks,'trucks still listed after restock');

// ON: truck tabs available, invoice deducts from tech truck, restock can load from stock room
setTrucks(true);
const ov2=await I.inventoryOverview(env,office,{});
assert.equal(ov2.track_trucks,true);assert.ok(ov2.sites.length>1);
const truckSite=db.prepare('SELECT s.id FROM inventory_sites s JOIN users u ON u.truck_id=s.truck_id WHERE u.id=2').get()?.id;
if(truckSite){
  db.prepare("INSERT INTO inventory_movements(request_key,price_book_id,movement_type,from_site_id,to_site_id,quantity_milli,actor_id,note) VALUES('seed-used-2',?,'transfer',?,?,3000,1,'load')").run(p,room,truckSite);
  const job2=db.prepare("SELECT id FROM jobs WHERE tech_id=2 AND status!='canceled' AND id!=? ORDER BY id LIMIT 1").get(job).id;
  const d2=(await C.createDocument(env,office,{kind:'invoice',job_id:job2},{})).id;
  await C.addLine(env,office,{document_id:d2,price_book_id:p,qty:1},{});
  assert.equal(bal(truckSite,p),2000,'invoice deducts from tech truck when trucks on');
  const u3=await I.usedList(env,office,{range:'week'});
  const g=u3.groups.find(x=>x.truck_id&&x.parts.some(y=>y.price_book_id===p));
  assert.ok(g);
  const roomBefore=bal(room,p);
  if(false)console.log('G',JSON.stringify(u3.groups.map(x=>[x.key,x.parts.map(y=>[y.price_book_id,y.qty])])), JSON.stringify((await I.usedList(env,office,{range:'restock'})).groups.map(x=>[x.key,x.last_restock,x.parts.map(y=>[y.price_book_id,y.qty])])));
  const rr=await I.restockUsedList(env,office,{group_key:g.key,load:true});console.log('RR',JSON.stringify(rr));
  assert.ok(rr.loaded.length>=1,'optional load from stock room');
  assert.ok(bal(room,p)<roomBefore);
  // turning off shows truck balances notice data, no automatic move
  setTrucks(false);
  const ov3=await I.inventoryOverview(env,office,{});
  assert.ok(ov3.truck_balances.length>=1,'notice lists truck balances');
  const tb=bal(truckSite,p);
  const back=await I.returnTruckStock(env,office,{request_key:'back-1'});
  assert.ok(back.moved>=1);assert.equal(bal(truckSite,p),0);assert.equal(bal(room,p),roomBefore-rr.loaded.reduce((n,x)=>n+x.quantity*1000,0)+tb);
}
console.log('used list, restock marker, truck option on/off passed');
