// Optional local browser smoke test. Requires Playwright and local Chromium; fake data only.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync,readFileSync,existsSync,statSync} from 'node:fs';
import {createServer} from 'node:http';
import {resolve,extname} from 'node:path';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)('playwright');
import {onRequest} from '../functions/api/v1/[[path]].js';
import {trackItem,receiveBatch} from '../functions/lib/inventory.js';
import {azToday} from '../functions/lib/trucks.js';
const db=new DatabaseSync(':memory:');
for(const f of readdirSync(new URL('../migrations/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+f,import.meta.url),'utf8'));
db.exec(readFileSync(new URL('../seed/demo.sql',import.meta.url),'utf8'));
const DB={prepare(sql){const stmt=db.prepare(sql);const bind=(args=[])=>{const numbered=[...sql.matchAll(/\?(\d+)/g)].map(x=>+x[1]);const z=numbered.length?[Object.fromEntries([...new Set(numbered)].map(i=>['?'+i,args[i-1]]))]:args.map(v=>v===undefined?null:typeof v==='boolean'?+v:v);const run=()=>{const r=stmt.run(...z);return {meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}}};return {bind(...a){return bind(a)},async first(){return stmt.get(...z)??null},async all(){return {results:stmt.all(...z)}},async run(){return run()},runSync:run}};return bind()},async batch(xs){db.exec('BEGIN');try{const out=xs.map(s=>s.runSync());db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}};
const env={DB,DEV_AUTH:'1',PAYMENTS_PROVIDER:'off',SESSION_SECRET:'fixture-not-live'};
const admin={type:'user',role:'admin',id:1,email:'office@example.com'};
const part=db.prepare("INSERT INTO price_book(name,kind,sku,unit) VALUES('Fixture part','part','TEST-SKU','ea') RETURNING id").get().id;
await trackItem(env,admin,{price_book_id:part,minimum:2});
await receiveBatch(env,admin,{site_id:db.prepare("SELECT id FROM inventory_sites WHERE kind='warehouse'").get().id,request_key:'browser-fixture-0001',reference:'Fixture receipt',lines:[{price_book_id:part,quantity:10,unit_cost:2}]});
const fixtureJob=db.prepare("INSERT INTO jobs(customer_id,location_id,type,summary,status) VALUES(1,1,'repair','Dispatch browser fixture','idle') RETURNING id").get().id;

const root=resolve('public');const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.svg':'image/svg+xml','.wasm':'application/wasm','.gz':'application/gzip','.webmanifest':'application/manifest+json'};
const server=createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://127.0.0.1');
    if(url.pathname.startsWith('/api/v1/')){
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const request=new Request('http://127.0.0.1:'+server.address().port+req.url,{method:req.method,headers:req.headers,...(['GET','HEAD'].includes(req.method)?{}:{body:Buffer.concat(chunks)})});
      const r=await onRequest({request,env});res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));return;
    }
    const path=resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
    if(!path.startsWith(root+'/')||!existsSync(path)||!statSync(path).isFile()){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'content-type':mime[extname(path)]||'application/octet-stream'});res.end(readFileSync(path));
  }catch(e){console.error('fixture',e.message);res.writeHead(500);res.end(e.message);}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
  const page=await browser.newPage({viewport:{width:1280,height:800},serviceWorkers:'block'});
  const errors=[],ocrRequests=[];page.on('request',r=>{if(r.url().includes('/vendor/ocr/'))ocrRequests.push(r.url());});page.on('pageerror',e=>{errors.push(e.message);console.log('PAGE ERROR',e.message);});
  const base='http://127.0.0.1:'+server.address().port+'/?as=office@example.com';
  await page.goto(base+'#/inventory');await page.getByRole('heading',{name:/Inventory · Stock room/}).waitFor({timeout:15000});
  await page.getByText('Fixture part',{exact:true}).first().waitFor();
  await page.getByRole('button',{name:'Scan receipt'}).click();
  const receipt=page.locator('#receipt-text');
  await receipt.fill('Fixture Supply\nInvoice: TEST-001\nTEST-SKU 3 4.25 12.75\nTotal 12.75');
  await page.getByRole('button',{name:'Match parts'}).click();
  assert.equal(await page.locator('[data-qty]').inputValue(),'3');
  if(process.env.FSM_RECEIPT_IMAGE) {
    await receipt.fill('');
    await page.locator('#receipt-image').setInputFiles(process.env.FSM_RECEIPT_IMAGE);
    await page.getByRole('button',{name:'Extract text'}).click();
    await page.waitForFunction(()=>document.querySelector('#receipt-text').value.includes('TEST-SKU')&&document.querySelector('#ocr-state').textContent.includes('draft line'),{},{timeout:90000});
    console.log('OCR image recognition completed locally: '+(await receipt.inputValue()).replace(/\n/g,' | '));
    assert.ok((await receipt.inputValue()).includes('TEST-SKU'));
    assert.equal(await page.locator('[data-qty]').inputValue(),'3');
    assert.ok(ocrRequests.some(u=>u.includes('eng.traineddata.gz')));
    console.log('Local OCR requests:',ocrRequests.map(u=>new URL(u).pathname).join(', '));
  }
  page.on('dialog',d=>d.accept());
  await page.getByRole('button',{name:'Confirm and receive stock'}).click();
  await page.locator('#receipt-post').waitFor({state:'detached'});
  assert.equal(db.prepare('SELECT sum(quantity_milli) n FROM inventory_balances WHERE price_book_id=?').get(part).n,13000);
  await page.goto(base+'#/smart-dispatch');await page.getByRole('heading',{name:'Smart dispatch',exact:true}).waitFor({timeout:15000});
  await page.getByText('Daily technician routes').waitFor();
  const tomorrow=azToday(1);
  await page.locator('#dispatch-date').fill(tomorrow);
  await page.waitForTimeout(350);
  const choice=await page.locator('#dispatch-job option').evaluateAll(opts=>opts.find(x=>x.textContent.includes('Dispatch browser fixture'))?.value);
  assert.ok(choice);
  await page.locator('#dispatch-job').selectOption(choice);
  await page.locator('[data-dispatch]').first().waitFor({timeout:15000});
  await page.locator('[data-dispatch]').first().click();
  await page.locator('.daygrid-scroll').waitFor({timeout:15000});
  assert.ok(db.prepare('SELECT scheduled_start FROM jobs WHERE id=?').get(fixtureJob).scheduled_start);
  console.log('Browser receipt confirmed and dispatch recommendation placed through actual REST routes.');

  await page.goto(base+'#/operations-modules');await page.getByRole('heading',{name:'Operations modules'}).waitFor();
  await page.locator('[name=inventory]').uncheck();await page.getByRole('button',{name:'Save settings'}).click();
  await page.waitForTimeout(350);assert.equal(await page.locator('[name=inventory]').isChecked(),false);
  await page.locator('[name=inventory]').check();await page.getByRole('button',{name:'Save settings'}).click();await page.waitForTimeout(300);
  await page.goto(base+'#/schedule');await page.locator('.daygrid-scroll').waitFor({timeout:10000});
  console.log('Desktop schedule horizontal dimensions',await page.locator('.daygrid-scroll').evaluate(e=>({client:e.clientWidth,scroll:e.scrollWidth})));
  const fifth=await page.locator('.daygrid-scroll').evaluate(e=>{e.scrollLeft=0;const cols=[...e.querySelectorAll('.daygrid-head .daygrid-tech')];const r=cols[4]?.getBoundingClientRect(),b=e.getBoundingClientRect();return {count:cols.length,visible:!!r&&r.right<=b.right+2&&r.left>=b.left-2};});
  assert.ok(fifth.count>=5&&fifth.visible,'five technician columns should fit at 1280px with the queue closed');
  const last=await page.locator('.daygrid-scroll').evaluate(e=>{e.scrollLeft=e.scrollWidth;const columns=e.querySelectorAll('.daygrid-head .daygrid-tech');const r=columns[columns.length-1].getBoundingClientRect(),b=e.getBoundingClientRect();return {count:columns.length,visible:r.right<=b.right+2&&r.left>=b.left-2};});
  assert.ok(last.count>=5&&last.visible,'last schedule column must be reachable by scrolling');

  await page.goto(base+'#/jobs?f=all');await page.getByRole('heading',{name:'Jobs',exact:true}).waitFor({timeout:15000});
  assert.ok(await page.locator('tr[data-go]').count()>0);await page.getByRole('button',{name:'Show filter counts'}).click();await page.getByRole('button',{name:'Counts shown'}).waitFor({timeout:15000});
  await page.locator('tr[data-go] a').first().click();await page.waitForURL(/#\/jobs\/\d+/);
  console.log('Compact Jobs list, optional filter counts and job detail navigation passed.');
  await page.setViewportSize({width:390,height:844});
  await page.goto('http://127.0.0.1:'+server.address().port+'/?as=alex.tech@example.com#/tech');
  await page.getByRole('heading',{name:/Today ·/}).waitFor({timeout:15000});
  const rect=await page.locator('main').boundingBox();assert.ok(rect.width<=390);
  await page.goto('http://127.0.0.1:'+server.address().port+'/?as=alex.tech@example.com#/schedule');
  await page.locator('.sched-agenda').waitFor({timeout:15000});
  const duplicate=await page.locator('.sched-agenda tr[data-go]').evaluateAll(rows=>rows.some(r=>{const a=r.querySelector('a[href*="#/jobs/"]');const addr=r.querySelector('.muted.small');return a&&addr&&a.textContent.trim()&&addr.textContent.trim()&&addr.textContent.trim().startsWith(a.textContent.trim());}));
  assert.equal(duplicate,false,'agenda customer/property heading must not repeat street address');

  await page.goto('http://127.0.0.1:'+server.address().port+'/?as=alex.tech@example.com#/inventory');await page.getByRole('heading',{name:'Stock room',exact:true}).waitFor({timeout:15000});
  assert.deepEqual(errors,[]);
  console.log('Browser smoke passed: office inventory, receipt draft, dispatch, settings, desktop board, mobile Today, mobile truck stock.');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
