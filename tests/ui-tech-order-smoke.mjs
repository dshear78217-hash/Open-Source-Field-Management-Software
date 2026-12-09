// Headless-Chrome smoke for Settings → Schedule tech order + Due Today on the board.
// usage: node tests/ui-tech-order-smoke.mjs [width]     SHOTS_DIR=dir for screenshots. Needs :8811 with DEV_AUTH.
import { writeFileSync, mkdirSync } from 'node:fs';
const width = +(process.argv[2] || 412);
const port = 9900 + Math.floor(Math.random() * 100);
import { spawn } from 'node:child_process';
const SHOTS = process.env.SHOTS_DIR || 'test-artifacts';
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/cdp-torder-${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let target; for (let i = 0; i < 50; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); if (target) break; } catch {} await sleep(200); }
if (!target) { console.error('no chrome target'); chrome.kill(); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map();
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
await send('Page.enable'); await send('Runtime.enable');
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || expr); return r.result.result.value; };
let fails = 0; const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };
const shot = async name => { const r = await send('Page.captureScreenshot', { format: 'png' }); mkdirSync(SHOTS, { recursive: true }); const p = `${SHOTS}/tech-order-${width}-${name}.png`; writeFileSync(p, Buffer.from(r.result.data, 'base64')); console.log('  shot', p); };

await send('Page.navigate', { url: 'http://127.0.0.1:8811/' }); await sleep(1500);
await ev(`localStorage.devUser='office@example.com'`);
await ev(`(async()=>{ const r=await fetch('/api/v1/schedule/tech-order/reset',{method:'POST',headers:{'content-type':'application/json','X-Dev-User':'office@example.com'},body:'{}'}); if(!r.ok) throw new Error('reset '+r.status); })()`);
await send('Page.navigate', { url: 'http://127.0.0.1:8811/#/tech-order' }); await sleep(2000);

const page = await ev(`(()=>{
  const rows=[...document.querySelectorAll('.tech-order-row')].map(r=>({id:+r.dataset.id, name:(r.querySelector('b')||{}).textContent||''}));
  const hasDue=rows.some(r=>/due today/i.test(r.name));
  const ups=document.querySelectorAll('[data-up]').length;
  const downs=document.querySelectorAll('[data-down]').length;
  const save=document.querySelector('#to-save');
  const reset=document.querySelector('#to-reset');
  const grips=document.querySelectorAll('.to-grip').length;
  return {n:rows.length, names:rows.map(r=>r.name), hasDue, ups, downs, grips, hasSave:!!save, saveDisabled:!!(save&&save.disabled), hasReset:!!reset};
})()`);
ok(page.n >= 2, `tech-order list has at least 2 techs (${page.n})`);
ok(!page.hasDue, 'Due Today is not in the tech-order list');
ok(page.ups === page.n && page.downs === page.n && page.grips === page.n, 'each row has up, down, and a drag handle');
ok(page.hasSave && page.saveDisabled && page.hasReset, 'Save starts disabled and Reset to A-Z is present');
await shot('settings');

// Move the last tech to the top with the up arrows, then Save.
const moved = await ev(`(async()=>{
  const last=document.querySelector('.tech-order-row:last-child');
  const lastName=(last.querySelector('b')||{}).textContent;
  const id=last.dataset.id;
  const n=document.querySelectorAll('.tech-order-row').length;
  for(let i=0;i<n-1;i++){
    const btn=document.querySelector('.tech-order-row[data-id="'+id+'"] [data-up]');
    if(!btn || btn.disabled) throw new Error('up button missing after '+i+' moves');
    btn.click();
    await new Promise(r=>setTimeout(r,60));
  }
  const first=(document.querySelector('.tech-order-row b')||{}).textContent;
  const save=document.querySelector('#to-save');
  if(save.disabled) throw new Error('Save still disabled after reorder');
  save.click();
  await new Promise(r=>setTimeout(r,800));
  const names=[...document.querySelectorAll('.tech-order-row b')].map(e=>e.textContent);
  const disabled=!!document.querySelector('#to-save')?.disabled;
  return {lastName, first, names, disabled};
})()`);
ok(moved.first === moved.lastName, `up arrows moved ${moved.lastName} to the top (first=${moved.first})`);
ok(moved.disabled, 'Save is disabled again after a successful save');
await shot('reordered');

// Board: first tech column/row follows the saved order; Due Today is last / present.
const DATE = '2026-12-21';
await ev(`(async()=>{
  const H={'content-type':'application/json','X-Dev-User':'office@example.com'};
  const j=async(u,opt)=>{const r=await fetch(u,{headers:H,...opt}); const t=await r.text(); let d; try{d=JSON.parse(t)}catch{d=t}; if(!r.ok) throw new Error(u+' '+r.status+' '+t.slice(0,200)); return d;};
  localStorage.schedLayout='vertical';
  // Jump the board date without depending on the date picker widget.
  const s=await j('/api/v1/schedule?date=${DATE}');
  window.__techOrderExpected=s.techs.map(t=>t.nickname||t.name);
})()`);
await send('Page.navigate', { url: `http://127.0.0.1:8811/#/?date=${DATE}` }); await sleep(2000);
const board = await ev(`(()=>{
  const heads=[...document.querySelectorAll('.daygrid-tech b')].map(e=>e.textContent.trim());
  const lanes=[...document.querySelectorAll('[data-lane][data-tname]')].map(e=>e.dataset.tname);
  const expected=window.__techOrderExpected||[];
  return {heads, lanes, expected, first:heads[0], last:heads[heads.length-1], due:heads.includes('Due Today')||lanes.includes('Due Today')};
})()`);
ok(board.due, `${width}: schedule shows Due Today`);
ok(board.last === 'Due Today' || (board.heads.length && board.heads[board.heads.length-1]==='Due Today'), `${width}: Due Today is last (${board.heads.join(' | ')})`);
ok(!board.expected.length || board.first === board.expected[0], `${width}: first tech column is ${board.expected[0]} (got ${board.first})`);
await shot('schedule');

// Reset so later smokes see A-Z.
await ev(`(async()=>{ await fetch('/api/v1/schedule/tech-order/reset',{method:'POST',headers:{'content-type':'application/json','X-Dev-User':'office@example.com'},body:'{}'}); })()`);

chrome.kill();
console.log(fails ? `${fails} failed` : `ui-tech-order-smoke ${width}: all passed`);
process.exit(fails ? 1 : 0);
