// Full-page screenshots via Chrome DevTools Protocol (no deps). usage: node shoot.mjs url width out.png [full]
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const [url, width, out, full='full'] = process.argv.slice(2);
const port = 9300 + Math.floor(Math.random()*500);
const chrome = spawn('google-chrome', ['--headless=new','--no-sandbox','--disable-gpu','--hide-scrollbars',`--remote-debugging-port=${port}`,`--user-data-dir=/tmp/cdp-${port}`,'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let target;
for (let i=0;i<50;i++){ try { const r = await fetch(`http://127.0.0.1:${port}/json/list`); target = (await r.json()).find(t=>t.type==='page'); if (target) break; } catch {} await sleep(200); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const pending = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
const send = (method, params={}) => new Promise(r => { const i=++id; pending.set(i, r); ws.send(JSON.stringify({ id:i, method, params })); });
const w = +width, mobile = w < 600;
await send('Emulation.setDeviceMetricsOverride', { width: w, height: mobile ? 844 : 900, deviceScaleFactor: mobile ? 2 : 1, mobile });
await send('Page.enable'); await send('Runtime.enable');
const errs=[]; const old=ws.onmessage; ws.onmessage = m => { old(m); const d=JSON.parse(m.data); if (d.method==='Runtime.exceptionThrown') errs.push(d.params.exceptionDetails.exception?.description||d.params.exceptionDetails.text); };
await send('Page.navigate', { url });
await sleep(+process.env.WAIT || 3500);
if (process.env.JS) { await send('Runtime.evaluate', { expression: process.env.JS, awaitPromise: true }); await sleep(1800); }
const res = await send('Runtime.evaluate', { expression: `JSON.stringify({h:document.documentElement.scrollHeight, sw:document.documentElement.scrollWidth, cw:document.documentElement.clientWidth})`, returnByValue: true });
const m = JSON.parse(res.result.result.value);
if (full==='full') { await send('Emulation.setDeviceMetricsOverride', { width: w, height: m.h, deviceScaleFactor: mobile ? 2 : 1, mobile }); await sleep(600); }
const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full==='full', clip: full==='full' ? { x:0, y:0, width:w, height:m.h, scale:1 } : undefined });
writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
console.log(out, JSON.stringify(m), m.sw > m.cw ? 'HORIZONTAL OVERFLOW' : 'no-overflow');
if (errs.length) console.log('JS ERRORS:', errs.join(' | ').slice(0,600));
ws.close(); chrome.kill();
