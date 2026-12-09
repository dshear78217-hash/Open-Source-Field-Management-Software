// Headless-Chrome smoke for v31: Job at a glance card (no Duration dropdown / Save / job-time line, tenant tel + mailto, Start route,
// last note) and Jobs filter "Completed, not invoiced". usage: PORT=8811 node tests/ui-glance-smoke.mjs [width]
// Seeds idempotently (reuses the fixture if it already exists) so repeated runs do not duplicate data. Fake data only.
import { writeFileSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
const width = +(process.argv[2] || 412);
const APP = `http://127.0.0.1:${process.env.PORT || 8811}`;
const port = 9600 + Math.floor(Math.random() * 100);
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/cdp-glance-${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let target; for (let i = 0; i < 50; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); if (target) break; } catch {} await sleep(200); }
if (!target) { console.error('no chrome target'); chrome.kill(); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map();
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Emulation.setDeviceMetricsOverride', { width, height: width < 600 ? 900 : 860, deviceScaleFactor: width < 600 ? 2 : 1, mobile: width < 600 });
await send('Page.enable'); await send('Runtime.enable');
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || expr); return r.result.result.value; };
let fails = 0; const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };
const shot = async (name, full = false) => {
  let clip; if (full) { const h = await ev('Math.min(document.documentElement.scrollHeight, 2600)'); clip = { x: 0, y: 0, width, height: h, scale: 1 }; }
  const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip, captureBeyondViewport: true } : {}) });
  mkdirSync('screens', { recursive: true }); const path = `screens/v31-${width}-${name}.png`;
  writeFileSync(path, Buffer.from(r.result.data, 'base64')); console.log('  shot', path);
};
const go = async (hash, wait = 2000) => { await send('Page.navigate', { url: `${APP}/${hash}` }); await sleep(wait); };
await go(''); await ev(`localStorage.devUser='office@example.com'`); await go('');

const S = await ev(`(async()=>{
  const H={'content-type':'application/json','X-Dev-User':'office@example.com'};
  const j=async(u,opt)=>{const r=await fetch(u,{headers:H,...opt}); const t=await r.text(); let d; try{d=JSON.parse(t)}catch{d=t}; if(!r.ok) throw new Error(u+' '+r.status+' '+t.slice(0,300)); return d;};
  const ex=await j('/api/v1/jobs?q=Glance%20Demo&limit=50');
  if (ex.length) { const g=ex.find(x=>/glance card/i.test(x.summary)); const ids={}; for (const x of ex) ids[x.summary]=x.id; return {jobId:g.id, reused:true}; }
  const techs=await j('/api/v1/techs'); const tech=techs[0]; const doneTech=techs[techs.length-1];
  const c=await j('/api/v1/customers',{method:'POST',body:JSON.stringify({name:'Glance Demo Properties (demo)',phone:'5205550910',address:'1480 W Placeholder Rd',city:'Tucson',state:'AZ',zip:'85745',lat:32.25,lng:-110.99,force_duplicate:true})});
  const job=await j('/api/v1/jobs',{method:'POST',body:JSON.stringify({create_anyway:true,customer_id:c.id,type:'repair',label:'SERVICE CALL',summary:'No cooling - glance card demo',scheduled_start:'2031-06-10T09:00',scheduled_end:'2031-06-10T10:30',tech_id:tech.id,tenant_name:'Tina Tenant',tenant_phone:'(520) 555-0188',contacts:[{role:'tenant',name:'Tina Tenant',phone:'(520) 555-0188',email:'tina.tenant@example.com'}]})});
  await j('/api/v1/jobs/'+job.id+'/notes',{method:'POST',body:JSON.stringify({body:'Gate code is on the lockbox.'})});
  await j('/api/v1/jobs/'+job.id+'/notes',{method:'POST',body:JSON.stringify({body:'Tenant says the upstairs unit trips the breaker. Bring a 40A breaker and a capacitor.'})});
  await j('/api/v1/jobs/'+job.id+'/visits',{method:'POST',body:JSON.stringify({date:'2031-06-11',start:'10:00',duration_min:60,tech_ids:[tech.id]})});
  const mkDone=async(summary,lines)=>{ const x=await j('/api/v1/jobs',{method:'POST',body:JSON.stringify({create_anyway:true,customer_id:c.id,summary,scheduled_start:'2031-06-09T09:00',duration_min:60,tech_id:doneTech.id})});
    for (const s of ['en_route','at_job','complete']) await j('/api/v1/jobs/'+x.id+'/status',{method:'POST',body:JSON.stringify({status:s,confirm:true})});
    if (lines) { const d=await j('/api/v1/documents',{method:'POST',body:JSON.stringify({kind:'invoice',job_id:x.id})}); for (const l of lines) await j('/api/v1/documents/'+d.id+'/lines',{method:'POST',body:JSON.stringify(l)}); }
    return x.id; };
  await mkDone('Glance Demo - finished, never invoiced',null);
  await mkDone('Glance Demo - finished, $0 invoice',[{description:'Courtesy visit',qty:1,unit_price:0}]);
  await mkDone('Glance Demo - finished and invoiced',[{description:'Capacitor',qty:1,unit_price:185}]);
  return {jobId:job.id, reused:false};
})()`);
ok(!!S.jobId, 'fixture ready (' + (S.reused ? 'reused' : 'seeded') + ')');

await go(`#/jobs/${S.jobId}`, 2500);
const G = await ev(`(()=>{const card=document.querySelector('#job-schedule'); if(!card) return {card:false}; const txt=card.innerText;
  const rows=[...card.querySelectorAll('tr')].map(r=>(r.querySelector('th')||{}).textContent);
  const route=card.querySelector('a.route-btn'), tel=card.querySelector('a.tenant-tel'), mail=card.querySelector('a.tenant-mail');
  return {card:true, rows, hasDur:!!card.querySelector('select[name=duration_min]')||!!card.querySelector('#jdur')||rows.includes('Duration'), hasActual:rows.includes('Actual')||/job time/i.test(txt),
   route:route&&route.getAttribute('href'), routeText:route&&route.textContent.trim(), tel:tel&&tel.getAttribute('href'), telText:tel&&tel.textContent, mail:mail&&mail.getAttribute('href'),
   old:!![...card.querySelectorAll('a')].find(a=>a.textContent.trim()==='map'), last:(card.querySelector('.lastnote-body')||{}).textContent, who:(card.querySelector('.lastnote-row .small')||{}).textContent,
   overflow:document.documentElement.scrollWidth>innerWidth+1};})()`);
ok(G.card, 'Job at a glance card present');
ok(!G.hasDur, 'no Duration dropdown / Save button on the card');
ok(!G.hasActual, 'no job time / Actual line on the card');
ok(G.route && G.route.startsWith('https://www.google.com/maps/dir/?api=1&destination=') && /1480/.test(decodeURIComponent(G.route)), 'Start route button opens Google Maps directions: ' + G.route);
ok(/Start route/.test(G.routeText || '') && !G.old, 'map link replaced by a Start route button');
ok(G.tel === 'tel:5205550188' && /555-0188/.test(G.telText || ''), 'tenant phone is tap-to-call (' + G.tel + ')');
ok(G.mail === 'mailto:tina.tenant@example.com', 'tenant email is a mailto link');
ok(/40A breaker/.test(G.last || '') && /\d/.test(G.who || '') && / · /.test(G.who || ''), 'last note shows the newest note with who and when: ' + (G.who || ''));
ok(!G.overflow, 'no horizontal overflow at ' + width + 'px');
const V = await ev(`(async()=>{ const b=document.querySelector('#vadd'); if(!b) return null; b.click(); await new Promise(r=>setTimeout(r,500)); const s=document.querySelector('#vform [name=visit_type]'); const dur=document.querySelector('#vform [name=duration_min]'); const r={def:s&&s.value, dur:!!dur}; document.querySelector('#vform [data-dismiss]')&&document.querySelector('#vform [data-dismiss]').click(); return r; })()`);
if (V) ok(V.def === 'callback' && V.dur, 'Add visit dialog defaults to Callback and still has the visit length'); else console.log('SKIP add visit dialog');
await ev('window.scrollTo(0,0)'); await sleep(300);
await shot('job-at-a-glance');

await go('#/jobs?f=all', 2000);
const F0 = await ev(`[...document.querySelectorAll('.qchip')].map(c=>c.textContent.trim())`);
ok(F0.includes('Completed, not invoiced'), 'Jobs list has the "Completed, not invoiced" filter chip: ' + F0.join(' | '));
await go('#/jobs?f=unbilled', 2200);
const L = await ev(`(()=>({on:(document.querySelector('.qchip.on')||{}).textContent, rows:[...document.querySelectorAll('tr[data-go]')].map(r=>r.innerText.replace(/\\s+/g,' ')), tags:[...document.querySelectorAll('.unbilled-tag')].map(t=>t.textContent), overflow:document.documentElement.scrollWidth>innerWidth+1}))()`);
ok(L.on === 'Completed, not invoiced', 'filter chip is selected');
ok(L.rows.some(r => /never invoiced/.test(r)) && L.rows.some(r => /\$0 invoice/.test(r)), 'list shows the never-invoiced and the $0-invoice jobs');
ok(!L.rows.some(r => /finished and invoiced/.test(r)) && !L.rows.some(r => /glance card demo/.test(r)), 'list hides invoiced and unfinished jobs');
ok(L.tags.includes('No invoice') && L.tags.includes('Only a $0 invoice'), 'rows are tagged No invoice / Only a $0 invoice');
ok(!L.overflow, 'jobs list has no horizontal overflow');
await shot('jobs-filter-unbilled');
ws.close(); chrome.kill();
console.log(`ui-glance ${width}: ${fails ? fails + ' failed' : 'all passed'}`);
process.exit(fails ? 1 : 0);
