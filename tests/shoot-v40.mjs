// Local screenshots for v40: confirm sheet, Settings > Email, public invoice, PDF attach prompt.
// usage: node tests/shoot-v40.mjs [base] [outdir]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const base = (process.argv[2] || 'http://127.0.0.1:8860').replace(/\/$/, '');
const outdir = process.argv[3] || '/workspace/test-app6/shots-v40';
mkdirSync(outdir, { recursive: true });

const port = 9300 + Math.floor(Math.random() * 400);
const chrome = spawn('google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/cdp-v40-${port}`, 'about:blank'
], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let target;
for (let i = 0; i < 50; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`);
    target = (await r.json()).find(t => t.type === 'page');
    if (target) break;
  } catch {}
  await sleep(200);
}
if (!target) { console.error('no chrome target'); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => { ws.onopen = r; });
let id = 0; const pending = new Map();
ws.onmessage = ev => {
  const d = JSON.parse(ev.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
};
const send = (method, params = {}) => new Promise(r => {
  const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (expression, awaitPromise = true) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (r.result && r.result.exceptionDetails) console.log('EVAL ERR', JSON.stringify(r.result.exceptionDetails).slice(0, 400));
  if (r.exceptionDetails) console.log('EVAL EX', JSON.stringify(r.exceptionDetails).slice(0, 400));
  if (r.result && r.result.result) console.log('EVAL', String(r.result.result.value).slice(0, 200));
  return r.result;
};

await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Page.enable');
await send('Runtime.enable');

async function size(w, h) {
  const mobile = w < 800;
  await send('Emulation.setDeviceMetricsOverride', {
    width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile,
    screenWidth: w, screenHeight: h
  });
}

async function go(url) {
  await send('Page.navigate', { url });
  await send('Page.loadEventFired').catch(() => {});
  await sleep(2500);
}

async function shot(name, w) {
  const path = `${outdir}/${name}`;
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(path, Buffer.from(shot.result.data, 'base64'));
  const info = await ev(`JSON.stringify({
    h: document.documentElement.scrollHeight,
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
    phone: document.body.classList.contains('phone'),
    hash: location.hash,
    title: document.querySelector('h1,h2') && document.querySelector('h1,h2').textContent,
    dlg: !!document.querySelector('.dlg-back, .email-sheet, .pdf-attach-prompt')
  })`);
  const m = JSON.parse(info.result.value);
  console.log(name, m, m.sw > m.cw ? 'HORIZONTAL OVERFLOW' : 'ok');
}

// Mint a public view link for invoice 3 without marking it sent (preview only).
const pre = await fetch(base + '/api/v1/documents/3/email-preview?origin=' + encodeURIComponent(base), {
  headers: { 'X-Dev-User': 'office@example.com' }
}).then(r => r.json());
const token = (pre.link || '').split('/').pop();
if (!token || token.length !== 48) {
  console.error('preview failed', pre);
  process.exit(1);
}

const office = `${base}/?as=office@example.com`;
const widths = [
  { w: 412, h: 844 },
  { w: 1366, h: 900 }
];

async function clearSw() {
  await ev(`(async () => {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map(r => r.unregister()));
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
    return 'sw:' + regs.length;
  })()`);
}

for (const { w, h } of widths) {
  await size(w, h);

  await go(office + '&nocache=1#/email');
  await clearSw();
  if (w === 412) await size(412, 1200);
  await go(office + '&nocache=2#/email');
  await sleep(800);
  await shot(`v40-${w}-settings-email.png`, w);
  await size(w, h);

  await go(office + '#/documents/3');
  await sleep(1200);
  await ev(`(async () => {
    const b = document.querySelector('[data-mark="sent"]');
    if (b) b.click();
    else if (typeof presentEmailSheet === 'function') {
      const d = await (await fetch((location.pathname.startsWith('/customfsm')?'/customfsm':'') + '/api/v1/documents/3', { headers: { 'X-Dev-User': 'office@example.com', 'content-type': 'application/json' } })).json();
      presentEmailSheet(d);
    }
    await new Promise(r => setTimeout(r, 900));
    return !!document.querySelector('.email-sheet');
  })()`);
  await sleep(600);
  await shot(`v40-${w}-present-confirm.png`, w);

  await ev(`(() => {
    document.querySelectorAll('.dlg-back').forEach(d => d.remove());
    const box = document.createElement('div');
    box.className = 'dlg-back email-overlay';
    box.setAttribute('role', 'dialog');
    box.innerHTML = '<div class="dlg card email-sheet pdf-attach-prompt"><button type="button" class="dlg-x" aria-label="Close">x</button><h2>Download PDF, then attach it to the email</h2><p>Your email app on this device cannot take the file automatically. Download <b>Invoice-INV-10004.pdf</b>, then attach that file to the message that opens.</p><p class="small muted">The message is already filled in and includes the view/pay link. Remember to attach the PDF before you send.</p><div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap"><button type="button" class="btn red big">Download PDF and open email</button><button type="button" class="btn ghost">Just download PDF</button><button type="button" class="btn ghost">Open email without the file</button><button type="button" class="btn ghost">Cancel</button></div></div>';
    document.body.classList.add('dlg-open');
    document.body.appendChild(box);
    return document.querySelectorAll('.pdf-attach-prompt').length;
  })()`);
  await sleep(600);
  await shot(`v40-${w}-pdf-attach-prompt.png`, w);

  await go(base + '/invoice/' + token);
  await sleep(800);
  await shot(`v40-${w}-public-invoice.png`, w);
}

ws.close();
chrome.kill();
console.log('done', outdir);
