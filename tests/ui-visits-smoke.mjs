// Headless-Chrome smoke for multi-visit jobs: one block per visit, V n/N tag, gray when the visit is complete, overlap split, My schedule, job-detail visits card + dialogs.
// usage: node tests/ui-visits-smoke.mjs [width]
// Needs the local server on :8811 with DEV_AUTH.
import { writeFileSync, mkdirSync } from 'node:fs';
const width = +(process.argv[2] || 412);
const port = 9900 + Math.floor(Math.random() * 100);
import { spawn } from 'node:child_process';
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/cdp-visits-${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let target; for (let i = 0; i < 50; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); if (target) break; } catch {} await sleep(200); }
if (!target) { console.error('no chrome target'); chrome.kill(); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map(); const errs = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } if (d.method === 'Runtime.exceptionThrown') errs.push(d.params.exceptionDetails.exception?.description || 'exception'); };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
await send('Page.enable'); await send('Runtime.enable');
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || expr); return r.result.result.value; };
let fails = 0; const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };
const shot = async name => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const dir = 'test-artifacts';
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/visits-${width}-${name}.png`;
  writeFileSync(path, Buffer.from(r.result.data, 'base64'));
  console.log('  shot', path);
};
await send('Page.navigate', { url: 'http://127.0.0.1:8811/' }); await sleep(2000);
await ev(`localStorage.devUser='office@example.com'`);
await send('Page.navigate', { url: 'http://127.0.0.1:8811/' }); await sleep(2000);
const DATE = '2026-12-16', DATE2 = '2026-12-17';
const S = await ev(`(async()=>{
  const H={'content-type':'application/json','X-Dev-User':'office@example.com'};
  const j=async(u,opt)=>{const r=await fetch(u,{headers:H,...opt}); const t=await r.text(); let d; try{d=JSON.parse(t)}catch{d=t}; if(!r.ok) throw new Error(u+' '+r.status+' '+t.slice(0,300)); return d;};
  const techs=await j('/api/v1/techs'); const tech=techs[0];
  const mkc=(name,phone,type,addr)=>j('/api/v1/customers',{method:'POST',body:JSON.stringify({name,phone,customer_type:type,address:addr,city:'Tucson',state:'AZ',zip:'85701',lat:32.22,lng:-110.97,force_duplicate:true})});
  const ca=await mkc('UI Merritt Visits','5205550111','commercial','12 Visit Way'); const cb=await mkc('UI Other Job','5205550112','residential','14 Other St');
  const locOf=c=>(c.locations&&c.locations[0]&&c.locations[0].id)||c.location_id;
  const job=b=>j('/api/v1/jobs',{method:'POST',body:JSON.stringify({create_anyway:true,...b})});
  const a=await job({customer_id:ca.id,location_id:locOf(ca),type:'install',summary:'Three visit install',scheduled_start:'${DATE}T09:30',scheduled_end:'${DATE}T11:00',tech_id:tech.id});
  const v2=await j('/api/v1/jobs/'+a.id+'/visits',{method:'POST',body:JSON.stringify({date:'${DATE}',start:'13:00',duration:'1:30',tech_ids:[tech.id]})});
  const v3=await j('/api/v1/jobs/'+a.id+'/visits',{method:'POST',body:JSON.stringify({date:'${DATE2}',start:'09:00',duration_min:120,tech_ids:[tech.id]})});
  const b=await job({customer_id:cb.id,location_id:locOf(cb),type:'repair',summary:'Overlapping other job',scheduled_start:'${DATE}T10:00',scheduled_end:'${DATE}T11:30',tech_id:tech.id});
  const v1=a.visits[0];
  await j('/api/v1/jobs/'+a.id+'/visits/'+v1.id+'/status',{method:'POST',body:JSON.stringify({status:'en_route'})});
  await j('/api/v1/jobs/'+a.id+'/visits/'+v1.id+'/status',{method:'POST',body:JSON.stringify({status:'complete'})});
  return {techId:tech.id, a:a.id, b:b.id, v1:v1.id, v2:v2.id, v3:v3.id};
})()`);
console.log('  seeded', JSON.stringify(S));
const blocks = () => ev(`[...document.querySelectorAll('.jblock')].map(el=>{const r=el.getBoundingClientRect(); return {href:el.getAttribute('href'), left:Math.round(r.left), top:Math.round(r.top), w:Math.round(r.width), split:el.classList.contains('split'), done:el.classList.contains('done'), tag:(el.querySelector('.jvis')||{}).textContent||'', bg:getComputedStyle(el).backgroundColor}})`);
await ev(`localStorage['cp.schedList']=''; localStorage['cp.schedMode']='full'; localStorage.removeItem('cp.schedHideDone'); location.hash='#/schedule?date=${DATE}'`);
await sleep(2500);
let bs = (await blocks()).filter(b => b.href === '#/jobs/' + S.a || b.href === '#/jobs/' + S.b);
console.log('  full', JSON.stringify(bs));
const aB = bs.filter(b => b.href === '#/jobs/' + S.a);
ok(aB.length === 2, 'Full day: the 3-visit job shows one block per visit that day (2)');
ok(aB.map(b => b.tag).sort().join(',') === 'V1,V2', 'visit blocks carry V1 and V2');
ok(aB.find(b => b.tag === 'V1')?.done === true && aB.find(b => b.tag === 'V2')?.done === false, 'completed visit #1 is grayed, visit #2 is not');
const bB = bs.find(b => b.href === '#/jobs/' + S.b);
ok(bB && bB.split && aB.find(b => b.tag === 'V1').split, 'visit #1 and the overlapping job split side by side');
await shot('full');
await ev(`location.hash='#/schedule?date=${DATE2}'`); await sleep(2200);
bs = (await blocks()).filter(b => b.href === '#/jobs/' + S.a);
ok(bs.length === 1 && bs[0].tag === 'V3/3', 'next day shows visit #3 only');
// My schedule
await ev(`localStorage['cp.schedMode']='mine'; localStorage['cp.myTechPick']='${S.techId}'; location.hash='#/schedule?date=${DATE}'; location.reload()`);
await sleep(3000);
await ev(`(()=>{ if(!document.querySelector('.daygrid.mine') && document.querySelector('#my-tech')){ const s=document.querySelector('#my-tech'); s.value='${S.techId}'; s.dispatchEvent(new Event('change',{bubbles:true})); } })()`);
await sleep(1500);
bs = (await blocks()).filter(b => b.href === '#/jobs/' + S.a);
ok(bs.length === 2 && bs.some(b => b.done), 'My schedule: one block per visit, completed one gray');
await shot('mine');
// Job detail: visits card
await ev(`location.hash='#/jobs/${S.a}'`); await sleep(2600);
const card = await ev(`(()=>{const c=document.querySelector('#job-visits'); return c ? {rows:c.querySelectorAll('.visit').length, done:c.querySelectorAll('.visit.done').length, text:c.textContent.replace(/\\s+/g,' ')} : null})()`);
console.log('  card', JSON.stringify(card).slice(0, 400));
ok(card && card.rows === 3 && card.done === 1, 'job detail lists 3 visits, 1 complete');
ok(card && /3 visits/.test(card.text) && /Time on job/.test(card.text), 'roll-up shows visit count and time on job');
await ev(`document.querySelector('#job-visits').scrollIntoView()`); await sleep(400);
await shot('detail');
// Add visit dialog: Escape closes, nothing added
await ev(`document.querySelector('#vadd').click()`); await sleep(500);
ok(await ev(`!!document.querySelector('.dlg-back #vform')`), 'Add visit opens a dialog');
await shot('add-dialog');
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`); await sleep(500);
ok(await ev(`!document.querySelector('.dlg-back')`), 'Escape closes Add visit');
// tap outside (backdrop) closes Edit
await ev(`document.querySelector('[data-vedit="${S.v2}"]').click()`); await sleep(500);
ok(await ev(`document.querySelector('#vform [name=start]').value==='13:00'`), 'Edit dialog is prefilled');
await ev(`(()=>{const b=document.querySelector('.dlg-back'); b.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})); })()`); await sleep(500);
ok(await ev(`!document.querySelector('.dlg-back')`), 'tap outside closes Edit');
// Remove dialog: Cancel closes
await ev(`document.querySelector('[data-vdel="${S.v3}"]').click()`); await sleep(500);
await ev(`document.querySelector('.dlg-back [data-dismiss].btn')?.click()`); await sleep(500);
ok(await ev(`!document.querySelector('.dlg-back')`), 'Cancel closes Remove');
const after = await ev(`fetch('/api/v1/jobs/${S.a}',{headers:{'X-Dev-User':'office@example.com'}}).then(r=>r.json()).then(j=>({n:j.visit_count,st:j.status}))`);
ok(after.n === 3, 'closing dialogs added/removed nothing');
// per-visit status button: visit #2 En Route; job stays Idle
await ev(`document.querySelector('[data-vst="en_route"][data-vid="${S.v2}"]').click()`); await sleep(2200);
const st2 = await ev(`fetch('/api/v1/jobs/${S.a}',{headers:{'X-Dev-User':'office@example.com'}}).then(r=>r.json()).then(j=>({st:j.status, v:j.visits.find(v=>v.id===${S.v2}).status, prompt:!!j.invoice_prompt}))`);
ok(st2.v === 'en_route' && st2.st === 'idle' && !st2.prompt, 'visit En Route button moves only the visit (job stays Idle, no invoice prompt)');
const over = await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`);
ok(over, `no page horizontal overflow at ${width}`);
ok(errs.length === 0, 'no JS exceptions ' + errs.join(' | '));
console.log(fails ? `${fails} FAILED at ${width}` : `ALL PASS at ${width}`);
chrome.kill(); process.exit(fails ? 1 : 0);
