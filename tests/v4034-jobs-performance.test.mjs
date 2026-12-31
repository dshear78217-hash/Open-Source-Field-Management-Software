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
let dbCalls=0;const DB={prepare(sql){dbCalls++;const stmt=db.prepare(sql);const bind=(args=[])=>{const numbered=[...sql.matchAll(/\?(\d+)/g)].map(x=>+x[1]);const z=numbered.length?[Object.fromEntries([...new Set(numbered)].map(i=>['?'+i,args[i-1]]))]:args.map(v=>v===undefined?null:typeof v==='boolean'?+v:v);const run=()=>{const r=stmt.run(...z);return {meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}}};return {bind(...a){return bind(a)},async first(){return stmt.get(...z)??null},async all(){return {results:stmt.all(...z)}},async run(){return run()},runSync:run}};return bind()},async batch(xs){db.exec('BEGIN');try{const out=xs.map(s=>s.runSync());db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}};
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

// Large synthetic job history. Full details remain available; compact Jobs rows
// avoid loading note/visit/contact payloads and counts unless requested.
const owner=db.prepare('SELECT customer_id,location_id FROM jobs WHERE location_id IS NOT NULL LIMIT 1').get();
const insert=db.prepare("INSERT INTO jobs(customer_id,location_id,type,summary,status,tech_id,notes) VALUES(?,?,'repair',?,'idle',2,?) RETURNING id");
const note=db.prepare("INSERT INTO notes(customer_id,location_id,job_id,type,body) VALUES(?,?,?,'job',?)");
db.exec('BEGIN');
for(let i=0;i<2000;i++){
 const id=insert.get(owner.customer_id,owner.location_id,'Performance job '+i,'Fixture history '.repeat(300)).id;
 note.run(owner.customer_id,owner.location_id,id,'Tenant phone: 555-555-0191\n'+'Synthetic historical notes. '.repeat(100));
}
db.exec('COMMIT');
const options={paged:'1',limit:'50',open:'1',sort:'work_desc'};
let start=performance.now();dbCalls=0;
const full=await C.listJobs(env,office,{...options,facets:'1'});
const old={calls:dbCalls,bytes:Buffer.byteLength(JSON.stringify(full)),ms:Math.round(performance.now()-start)};
start=performance.now();dbCalls=0;
const fast=await C.listJobs(env,office,{...options,compact:'1'});
const current={calls:dbCalls,bytes:Buffer.byteLength(JSON.stringify(fast)),ms:Math.round(performance.now()-start)};
assert.deepEqual(fast.items.map(x=>x.id),full.items.map(x=>x.id));assert.equal(fast.total,full.total);
assert.ok(fast.items.every(x=>!Object.hasOwn(x,'notes')&&!Object.hasOwn(x,'visits')&&!Object.hasOwn(x,'contacts')));
assert.ok(current.calls<old.calls&&current.bytes<old.bytes);
const counts=await C.listJobs(env,office,{...options,compact:'1',facets_only:'1'});
assert.deepEqual(counts.facets,full.facets);
const detail=await C.getJob(env,office,{id:db.prepare("SELECT id FROM jobs WHERE summary='Performance job 0'").get().id});assert.ok(detail.notes.includes('Fixture history'));
const compactTech=await C.listJobs(env,tech,{...options,compact:'1'});
assert.equal(compactTech.total,fast.total,'team-wide job list preserved');
console.log(JSON.stringify({syntheticJobs:2000,full,old,current},(k,v)=>k==='full'?undefined:v));
