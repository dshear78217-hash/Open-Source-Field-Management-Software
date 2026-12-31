import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync,readFileSync} from 'node:fs';
import {parseReceipt} from '../public/receipt-parser.js';
import * as I from '../functions/lib/inventory.js';

const items=[
 {id:1,name:'Secondary Condensate Drain Pan'},
 {id:2,name:'Capacitor 45/5 MFD',supplier_sku:'SIG-455',aliases:'Titan HD run cap'},
 {id:3,name:'Capacitor 40/5 MFD'},
 {id:4,name:'Capacitor 7.5 MFD'},
 {id:5,name:'Disconnect Box 30 Amp',aliases:'pullout disconnect'},
 {id:6,name:'Condenser Fan Motor 208/230v 1075RPM 48FRM'},
 {id:7,name:'Generic fixture',aliases:'capacitor'},
];
const one=(line,list=items)=>parseReceipt('SIGLER WHOLESALE SUPPLY\n'+line+'\nTOTAL 10.00',list).rows[0];

// The reported false match becomes a suggestion only.
const tablet=one('2 QB-NEW-88 Condensate Drain Pan Tablet 4.00 8.00');
assert.equal(tablet.price_book_id,null);
assert.equal(tablet.suggestion?.id,1);
assert.equal(tablet.suggestion?.name,'Secondary Condensate Drain Pan');

// A distinguishing word on only one side blocks an automatic match, in either direction.
assert.equal(one('1 Condensate Drain Pan 4.00 4.00').price_book_id,null);
assert.equal(one('1 Condensate Drain Pan Tablet 4.00 4.00',[{id:20,name:'Condensate Drain Pan'}]).price_book_id,null);
assert.equal(one('1 Capacitor 45/5 MFD 4.00 4.00',[{id:21,name:'Capacitor 40/5 MFD'}]).price_book_id,null);
assert.equal(one('1 Capacitor 5 MFD 4.00 4.00').price_book_id,null);
assert.equal(one('1 Disconnect Box 60 Amp 4.00 4.00').price_book_id,null);

// True positives: different capacitor formats.
for(const text of ['Capacitor 45/5 uF','45/5µF Capacitor','CAPACITOR 45 + 5 MF','Dual Run Capacitor 45/5MFD','Cap 7.5 microfarad']){
 const r=one('1 '+text+' 10.00 10.00');
 assert.equal(r.price_book_id,text.includes('7.5')?4:2,text);
 assert.equal(r.match_how,'name',text);
}
assert.equal(one('1 Condenser Fan Motor 208/230 1075 RPM 48 FRM 80.00 80.00').price_book_id,6);
assert.equal(one('1 Capacitur 7.5 MFD 10.00 10.00').price_book_id,4);

// Exact supplier part number or alias wins even if the description differs.
const byCode=one('1 SIG-455 Secondary Condensate Drain Pan 10.00 10.00');
assert.equal(byCode.price_book_id,2);assert.equal(byCode.match_how,'code');
const byAlias=one('1 titan hd run cap 10.00 10.00');
assert.equal(byAlias.price_book_id,2);assert.equal(byAlias.match_how,'alias');
assert.equal(one('1 Secondary Condensate Drain Pan 10.00 10.00',[...items.filter(i=>i.id!==1),{id:30,name:'Original drain pan',aliases:'Secondary Condensate Drain Pan'}]).price_book_id,30);

// A generic alias that is only part of the description does not override the full name.
assert.equal(one('1 Capacitor 40/5 MFD 10.00 10.00').price_book_id,3);
assert.equal(one('1 Capacitor 10.00 10.00').price_book_id,7);

// No reasonable candidate: no match and no suggestion.
const unknown=one('1 ZZ-NEW-77 Mystery Widget Bracket 9.00 9.00');
assert.equal(unknown.price_book_id,null);assert.equal(unknown.suggestion,null);

// Ambiguous identical names are suggested, not auto-matched.
const ambiguous=one('1 Disconnect Box 30 Amp 9.00 9.00',[{id:40,name:'Disconnect Box 30 Amp'},{id:41,name:'Disconnect Box 30 Amp'}]);
assert.equal(ambiguous.price_book_id,null);assert.ok(ambiguous.suggestion);

// Confirming a suggested-but-unaccepted line creates a new part under New from receipts.
const db=new DatabaseSync(':memory:');
for(const f of readdirSync(new URL('../migrations/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+f,import.meta.url),'utf8'));
db.exec(readFileSync(new URL('../seed/demo.sql',import.meta.url),'utf8'));
db.exec('PRAGMA foreign_keys=ON');
const DB={prepare(sql){const stmt=db.prepare(sql);const bind=(args=[])=>{const numbered=[...sql.matchAll(/\?(\d+)/g)].map(x=>+x[1]);const z=numbered.length?[Object.fromEntries([...new Set(numbered)].map(i=>['?'+i,args[i-1]]))]:args.map(v=>v===undefined?null:typeof v==='boolean'?+v:v);const run=()=>{const r=stmt.run(...z);return {meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}}};return {bind(...a){return bind(a)},async first(){return stmt.get(...z)??null},async all(){return {results:stmt.all(...z)}},async run(){return run()},runSync:run}};return bind()},async batch(xs){db.exec('BEGIN');try{const out=xs.map(s=>s.runSync());db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}};
const env={DB};
const office={type:'user',role:'admin',id:1,email:'office@example.test'};
const job=db.prepare("SELECT id FROM jobs WHERE tech_id=2 AND status!='canceled' LIMIT 1").get().id;
const existing=db.prepare("INSERT INTO price_book(name,kind,regular_price) VALUES('Secondary Condensate Drain Pan','part',20) RETURNING id").get().id;
for(const [n,r] of [[1,tablet],[2,unknown]]){
 await I.learnJobReceipt(env,office,{request_key:'receipt-'+String(n).repeat(64),job_id:job,supplier:'SIGLER',lines:[{price_book_id:r.price_book_id,add_new:!r.price_book_id,name:r.description,description:r.description,quantity:r.quantity||1,unit_cost:r.unit_cost}]});
 const created=db.prepare('SELECT id,category FROM price_book WHERE name=?').get(r.description);
 assert.ok(created,'created '+r.description);
 assert.notEqual(created.id,existing);
 assert.equal(created.category,'Price Book > HVAC > Parts > New from receipts');
}
assert.equal(db.prepare('SELECT aliases FROM price_book WHERE id=?').get(existing).aliases,null);
console.log('strict receipt matching tests passed');
