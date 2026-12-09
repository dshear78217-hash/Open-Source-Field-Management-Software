// Headless-Chrome smoke for v40.2: Proposals list, tech Sign now pad, signed state, tech convert, signed PDF.
// usage: node tests/ui-proposals-smoke.mjs   (DEV_AUTH server on BASE, default :8806; shots to SHOTS)
import { writeFileSync, mkdirSync } from 'node:fs';
import { spawn, execSync } from 'node:child_process';
const base = (process.env.BASE || 'http://127.0.0.1:8806').replace(/\/$/, '');
const SH = process.env.SHOTS || '/workspace/test-app6/shots-v40-2'; mkdirSync(SH, { recursive: true });
const port = 9900 + Math.floor(Math.random() * 100);
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/cdp-prop-${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let target; for (let i = 0; i < 50; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); if (target) break; } catch {} await sleep(200); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map(); const errs = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } if (d.method === 'Runtime.exceptionThrown') errs.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 860, deviceScaleFactor: 2, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true });
await send('Page.enable'); await send('Runtime.enable');
ws.addEventListener('message', m => { const d = JSON.parse(m.data); if (d.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true }); });
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300)); return r.result.result.value; };
let fails = 0; const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };
const shot = async name => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${SH}/${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('  shot', `${SH}/${name}.png`); };
const go = async (hash, user) => { await send('Page.navigate', { url: 'about:blank' }); await send('Page.navigate', { url: `${base}/?as=${encodeURIComponent(user)}${hash}` }); await sleep(2500); };
await go('', 'office@example.com');
const seed = await ev(`(async()=>{
  const H={'content-type':'application/json','X-Dev-User':'office@example.com'};
  const j=async(u,o)=>{const r=await fetch('/api/v1'+u,{headers:H,...o}); const d=await r.json(); if(!r.ok) throw new Error(u+' '+r.status); return d};
  const mk=async(fin)=>{const d=await j('/documents',{method:'POST',body:JSON.stringify({kind:'estimate',job_id:4})}); await j('/documents/'+d.id+'/lines',{method:'POST',body:JSON.stringify({item:'Wiring Repair'})}); if(fin) await j('/documents/'+d.id+'/finalize',{method:'POST',body:'{}'}); return d.id};
  const sent=await mk(true); await j('/documents/'+sent+'/mark',{method:'POST',body:JSON.stringify({status:'sent'})}); return {draft:await mk(false), ready:await mk(true), presented:sent, toSign:await mk(true)};
})()`);
await go('#/proposals', 'office@example.com');
ok(await ev(`document.querySelector('h1')?.textContent==='Proposals'`), 'Proposals page renders');
ok(await ev(`document.querySelectorAll('.qchip').length===5`), 'five filter chips');
ok(await ev(`!![...document.querySelectorAll('.pc')].find(e=>e.textContent==='Ready to send')`), 'Ready to send chip on unsent final');
ok(await ev(`!!document.querySelector('.pc-draft') && !!document.querySelector('.pc-presented')`), 'Draft and Presented chips shown');
await shot('proposals-list-412');
await go('#/proposals?f=presented', 'office@example.com');
ok(await ev(`[...document.querySelectorAll('tr[data-go] .pc')].every(e=>e.classList.contains('pc-presented')) && document.querySelectorAll('tr[data-go]').length>=1`), 'Presented filter shows only Presented');
// tech: Sign now
await go('#/documents/' + seed.toSign, 'alex.tech@example.com');
ok(await ev(`!!document.querySelector('#sign-now')`), 'tech sees Sign now');
ok(await ev(`!document.querySelector('#conv')`), 'tech has no Convert before signing');
await ev(`document.querySelector('#sign-now').click()`); await sleep(500);
ok(await ev(`!!document.querySelector('.sigpad-full canvas')`), 'full-screen signature pad opens');
const rect = await ev(`(()=>{const r=document.querySelector('#sp-pad').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()`);
const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
await mouse('mousePressed', rect.x + rect.w * .1, rect.y + rect.h * .6);
for (let i = 1; i <= 24; i++) await mouse('mouseMoved', rect.x + rect.w * (.1 + i * .035), rect.y + rect.h * (.5 + .3 * Math.sin(i / 2.5)));
await mouse('mouseReleased', rect.x + rect.w * .95, rect.y + rect.h * .5);
await ev(`(()=>{const i=document.querySelector('#sp-name'); i.value='Pat Customer'; i.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#sp-agree').click();})()`);
await sleep(200); await shot('signature-pad-412');
await ev(`document.querySelector('#sp-go').click()`); await sleep(1800);
ok(await ev(`!document.querySelector('.sigpad-full')`), 'pad closes after signing');
ok(await ev(`document.body.textContent.includes('Signed by customer') && document.body.textContent.includes('Pat Customer')`), 'signed block with name shown');
ok(await ev(`!!document.querySelector('.sigbox img.sigimg')`), 'signature image shown');
ok(await ev(`!document.querySelector('#sign-now')`), 'no Sign now once signed');
ok(await ev(`!!document.querySelector('#conv')`), 'tech sees Convert to invoice on a signed proposal');
await ev(`document.querySelector('#conv').click()`); await sleep(1500);
ok(await ev(`location.hash.startsWith('#/documents/') && location.hash!=='#/documents/${seed.toSign}' && document.body.textContent.includes('Invoice')`), 'tech converted to a new invoice');
// signed PDF
const pdfB64 = await ev(`(async()=>{const r=await fetch('/api/v1/documents/${seed.toSign}/invoice-pdf',{headers:{'X-Dev-User':'office@example.com'}}); const b=new Uint8Array(await r.arrayBuffer()); let s=''; for(const x of b) s+=String.fromCharCode(x); return btoa(s)})()`);
writeFileSync('/tmp/v402-ui-signed.pdf', Buffer.from(pdfB64, 'base64'));
execSync(`pdftoppm -png -r 70 -f 1 -l 1 /tmp/v402-ui-signed.pdf ${SH}/signed-proposal-pdf`);
console.log('  pdf shot', execSync(`ls ${SH}`).toString().replace(/\n/g, ' '));
ok(errs.length === 0, 'no page errors ' + errs.join(' | ').slice(0, 300));
chrome.kill(); console.log(fails ? 'FAILED ' + fails : 'ALL PASS'); process.exit(fails ? 1 : 0);
