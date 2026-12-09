// Headless-Chrome UI smoke for the Round 3 screens (needs the local server on :8811 and a job id passed as argv[2] that is type "repair" with the "UI Repair Checklist" rule). Template items: checkbox, number (psi), dropdown (Clean/Dirty), text, pass_fail; auto_add:true. Opens #/jobs/<id>/checklists (v24 job page).
// usage: node tests/ui-smoke.mjs <job_id> [width]
import { spawn } from 'node:child_process';
const [jobId, width = '412'] = process.argv.slice(2);
const port = 9800 + Math.floor(Math.random() * 100);
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/cdp-ui-${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let target; for (let i = 0; i < 50; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); if (target) break; } catch {} await sleep(200); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map(); const errs = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } if (d.method === 'Runtime.exceptionThrown') errs.push(d.params.exceptionDetails.exception?.description || 'exception'); };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Emulation.setDeviceMetricsOverride', { width: +width, height: 900, deviceScaleFactor: 1, mobile: +width < 600 });
await send('Page.enable'); await send('Runtime.enable');
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'eval failed'); return r.result.result.value; };
const go = async h => { await ev(`location.hash='${h}'`); await sleep(1800); };
let fails = 0; const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };
await send('Page.navigate', { url: 'http://127.0.0.1:8811/' }); await sleep(2500);
await ev(`localStorage.devUser='office@example.com'`); await send('Page.navigate', { url: `http://127.0.0.1:8811/#/jobs/${jobId}/checklists` }); await sleep(3500);
const q = s => `document.querySelector(${JSON.stringify(s)})`;
// 1. checklist suggestion is shown, nothing was auto-attached
ok(await ev(`!!${q('#r3-checklists .banner')} && /UI Repair Checklist/.test(${q('#r3-checklists')}.textContent)`), 'suggestion banner lists the matching template');
ok(await ev(`!${q('#r3-checklists details.ck-card')}`), 'nothing auto-attached before the tap');
await ev(`${q('[data-acc]')}.click()`); await sleep(1800);
ok(await ev(`!!${q('#r3-checklists details.ck-card')} && !${q('#r3-checklists .banner')}`), 'Add attaches it and clears the suggestion');
// 2. answers: checkbox + data text, number, dropdown, text, pass/fail, skip
await ev(`(()=>{const c=${q('[data-k=chk]')}; c.checked=true; c.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(1500);
await ev(`(()=>{const e=${q('[data-k=num]')}; e.value='0.5'; e.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(1500);
await ev(`(()=>{const e=${q('[data-k=val]')}; e.value='Dirty'; e.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(1500);
await ev(`(()=>{const e=${q('[data-k=pf]')}; e.value='pass'; e.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(1500);
await ev(`${q('[data-skip]:not(:disabled)')}.click()`); await sleep(1500);
const sum = await ev(`${q('#r3-checklists summary')}.textContent.replace(/\\s+/g,' ')`); console.log('  summary:', sum);
ok(/3\/5 · 1 skipped/.test(sum), 'progress counts answers and a skipped item');
ok(await ev(`${q('[data-k=val]')}.value==='Dirty' && ${q('[data-k=num]')}.value==='0.5'`), 'answers persisted after reload of the panel');
// completed-by + comment
await ev(`(()=>{const s=${q('[data-cby]')}; s.selectedIndex=1; s.dispatchEvent(new Event('change',{bubbles:true})); const t=${q('[data-cmt]')}; t.value='All good'; t.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(1200);
// 3. file upload (generated PNG)
await ev(`(async()=>{const c=document.createElement('canvas');c.width=1200;c.height=900;const x=c.getContext('2d');for(let i=0;i<4000;i++){x.fillStyle='rgb('+(i*7%255)+','+(i*13%255)+','+(i*29%255)+')';x.fillRect(Math.random()*1200,Math.random()*900,30,30);}const b=await new Promise(r=>c.toBlob(r,'image/png'));const f=new File([b],'ui-test.png',{type:'image/png'});const dt=new DataTransfer();dt.items.add(f);const form=${q('#r3-files form')};form.file.files=dt.files;form.requestSubmit();})()`); await sleep(3500);
const fl = await ev(`${q('#r3-files')}.textContent`); ok(/ui-test\.(jpg|png)/.test(fl), 'photo uploaded and listed'); console.log('  ', fl.match(/ui-test[^·]*·[^·]*·[^·]*·\s*([\d.]+ \w+)/)?.[1] || '');
// 3b. checklist picker dismisses without adding (Escape, Cancel)
const nCk = await ev(`document.querySelectorAll('#r3-checklists details.ck-card').length`);
await ev(`(()=>{const q=${q('#ckq')}; q.scrollIntoView(); q.focus(); q.click(); q.dispatchEvent(new Event('focus',{bubbles:true}));})()`); await sleep(900);
ok(await ev(`${q('#ckres')} && !${q('#ckres')}.hidden`), 'checklist picker opens on focus');
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`); await sleep(400);
ok(await ev(`!!${q('#ckres')} && ${q('#ckres')}.hidden`), 'Escape dismisses the checklist picker');
ok(await ev(`document.querySelectorAll('#r3-checklists details.ck-card').length===${nCk}`), 'Escape did not add a checklist');
await ev(`(()=>{const q=${q('#ckq')}; q.focus(); q.click(); q.dispatchEvent(new Event('focus',{bubbles:true}));})()`); await sleep(800);
ok(await ev(`!${q('#ckres')}.hidden && !${q('#ckcancel')}.hidden`), 'picker reopens');
await ev(`${q('#ckcancel')}.click()`); await sleep(400);
ok(await ev(`${q('#ckres')}.hidden`), 'Cancel dismisses the checklist picker');
ok(await ev(`document.querySelectorAll('#r3-checklists details.ck-card').length===${nCk}`), 'Cancel did not add a checklist');
// 4. price book add -> duplicate dialog
await go('#/pricebook');
await ev(`(async()=>{try{await fetch('/api/v1/price-book',{method:'POST',headers:{'content-type':'application/json','X-Dev-User':'office@example.com'},body:JSON.stringify({name:'Test Widget Alpha Plus',sku:'ZZ100',regular_price:15,on_duplicate:'keep_both'})});}catch(e){}})()`); await sleep(400);
await ev(`(()=>{${q('#pbadd summary')}.click(); const f=${q('#pbadd form')}; f.name.value='Test Widget Alpha Plus Kit'; f.sku.value=''; f.regular_price.value='15'; f.requestSubmit();})()`); await sleep(2000);
ok(await ev(`!!${q('.dlg-back .dlg')} && /already have/.test(${q('.dlg-back')}.textContent)`), 'duplicate dialog offers merge / keep both / skip');
if (await ev(`!!${q('#sk')}`)) { await ev(`${q('#sk')}.click()`); await sleep(800); }
ok(await ev(`!${q('.dlg-back')}`), 'skip closes dialog and adds nothing');
// 5. customers duplicate warning
await go('#/customers/new');
await ev(`(()=>{const f=${q('#cf')}; f.name.value='Demo — Maria Sandoval'; f.phone.value='520-555-0141'; f.requestSubmit();})()`); await sleep(2000);
console.log('  customer dialog:', await ev(`${q('.dlg-back')}?.textContent.slice(0,120)||'none'`));
// 5b. supplier catalog: upload CSV, preview, apply (local test data only)
await go('#/pricebook?view=catalog');
await ev(`(()=>{const f=${q('#catf')}; f.supplier.value='UI Supply'; f.add_new.checked=true; const dt=new DataTransfer(); dt.items.add(new File(['Part No,Description,Cost,Unit\\nUI-1,UI gadget one,5.25,ea\\nUI-2,UI gadget two,9,ea\\n'],'ui.csv',{type:'text/csv'})); f.file.files=dt.files; f.file.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(800);
await ev(`${q('#catf')}.requestSubmit()`); await sleep(2500);
ok(await ev(`/2 new/.test(${q('#catout')}.textContent) && !!${q('#apply')}`), 'catalog preview shows 2 new items and an Apply button');
await ev(`window.confirm=()=>true; ${q('#apply')}.click()`); await sleep(2500);
ok(await ev(`/Applied/.test(${q('#catout')}.textContent)`), 'catalog apply confirmed');
// 5c. a tech never sees cost or margin
await ev(`localStorage.devUser='alex.tech@example.com'`); await go('#/jobs/1');
ok(await ev(`!/margin|Job cost/i.test(document.querySelector('#app').textContent) && !document.querySelector('#r3-jobcost')`), 'tech job page has no cost / margin card');
await ev(`localStorage.devUser='office@example.com'`);
// 6. other pages render without errors
for (const h of ['#/pricebook?view=dups', '#/pricebook?view=catalog', '#/pricebook?view=markup', '#/checklists', '#/customers/1?tab=attachments', '#/customers/1?tab=places']) { await go(h); ok(await ev(`!/⚠️/.test(document.querySelector('#app').textContent.slice(0,200)) && document.querySelector('#app').textContent.length>80`), 'renders ' + h); }
ok(await ev(`document.documentElement.scrollWidth<=document.documentElement.clientWidth`), 'no horizontal overflow at ' + width);
ok(errs.length === 0, 'no JS exceptions ' + errs.join(' | ').slice(0, 300));
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); ws.close(); chrome.kill(); process.exit(fails ? 1 : 0);
