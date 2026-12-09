// One phone + one desktop screenshot of v40.1.3 schedule cards.
// usage: BASE=http://127.0.0.1:8873 node tests/shoot-v40-1-3.mjs
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const base = (process.env.BASE || 'http://127.0.0.1:8873').replace(/\/$/, '');
const outdir = process.argv[2] || '/workspace/test-app6/shots-v40-1-3';
const DATE = '2026-12-11';
mkdirSync(outdir, { recursive: true });

const cdpPort = 9400 + Math.floor(Math.random() * 400);
const chrome = spawn('google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${cdpPort}`, `--user-data-dir=/tmp/cdp-v4013-${cdpPort}`, 'about:blank'
], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let target;
for (let i = 0; i < 50; i++) {
  try {
    target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find(t => t.type === 'page');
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
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
  return r.result?.result?.value;
};

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: base + '/' }); await sleep(1500);
await ev(`localStorage.devUser='office@example.com'; localStorage['cp.phoneSchedView']='board';`);
await ev(`(async()=>{
  const H={'content-type':'application/json','X-Dev-User':'office@example.com'};
  const j=async(u,opt)=>{const r=await fetch(u,{headers:H,...opt}); const t=await r.text(); let d; try{d=JSON.parse(t)}catch{d=t}; if(!r.ok) throw new Error(u+' '+r.status+' '+t.slice(0,300)); return d;};
  const techs=await j('/api/v1/techs');
  const tech=techs.find(t=>t.on_schedule)||techs[0];
  const pm=await j('/api/v1/customers',{method:'POST',body:JSON.stringify({name:'Summit Residential Shot',customer_type:'property_manager',address:'100 N Office St',city:'Tucson',state:'AZ',zip:'85701',phone:'5205550210',force_duplicate:true})});
  const loc=await j('/api/v1/customers/'+pm.id+'/locations',{method:'POST',body:JSON.stringify({address:'8500 E Demo Ridge Dr',city:'Tucson',zip:'85750',label:'Demo Ridge'})});
  const jane=await j('/api/v1/customers',{method:'POST',body:JSON.stringify({name:'Jane Homeowner Shot',customer_type:'residential',address:'12 W Oak St',city:'Tucson',state:'AZ',zip:'85705',phone:'5205550211',force_duplicate:true})});
  await j('/api/v1/jobs',{method:'POST',body:JSON.stringify({customer_id:pm.id,location_id:loc.id,type:'repair',label:'SERVICE CALL',summary:'AC at Demo Ridge',create_anyway:true,scheduled_start:'${DATE}T09:00',scheduled_end:'${DATE}T10:30',tech_id:tech.id})});
  await j('/api/v1/jobs',{method:'POST',body:JSON.stringify({customer_id:jane.id,use_main:true,type:'maintenance',label:'MAINTENANCE',summary:'Filter change',create_anyway:true,scheduled_start:'${DATE}T11:00',scheduled_end:'${DATE}T12:30',tech_id:tech.id})});
  return 'ok';
})()`);

let fails = 0;
const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };

const shot = async (name, width, height, mobile) => {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
  await ev(`localStorage.devUser='office@example.com'; localStorage['cp.phoneSchedView']='board';`);
  await send('Page.navigate', { url: base + '/#/schedule?date=' + DATE });
  await sleep(2500);
  const info = await ev(`(()=>{
    const blocks=[...document.querySelectorAll('a.jblock')].map(el=>({
      name:(el.querySelector('.jname')||{}).textContent||'',
      addr:(el.querySelector('.jaddr')||{}).textContent||'',
      text:el.textContent.replace(/\\s+/g,' ').trim(),
      hasVtag:!!el.querySelector('.vtag'),
      font:getComputedStyle(el.querySelector('.jname')||el).fontSize,
      weight:getComputedStyle(el.querySelector('.jname')||el).fontWeight
    }));
    return {hash:location.hash, n:blocks.length, blocks, hasTypeCol:!!document.querySelector('.sched-agenda th') && [...document.querySelectorAll('.sched-agenda th')].some(th=>th.textContent==='Type')};
  })()`);
  console.log(name, JSON.stringify(info));
  ok(info && info.n >= 2, name + ' has schedule cards');
  const names = (info.blocks || []).map(b => b.name);
  ok(names.includes('Demo Ridge'), name + ' shows property name Demo Ridge');
  ok(!names.includes('Summit Residential Shot'), name + ' does not show PM name when property name exists');
  ok(names.includes('Jane Homeowner Shot'), name + ' falls back to customer name');
  ok((info.blocks || []).every(b => !b.hasVtag && !/SERVICE CALL|MAINTENANCE/i.test(b.text)), name + ' has no job type label text');
  ok((info.blocks || []).every(b => parseFloat(b.font) >= 12), name + ' name font is at least 12px');
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const path = `${outdir}/${name}.png`;
  writeFileSync(path, Buffer.from(r.result.data, 'base64'));
  console.log('shot', path);
};

await shot('v40-1-3-412-schedule', 412, 900, true);
await shot('v40-1-3-1366-schedule', 1366, 900, false);
chrome.kill();
if (fails) { console.log(fails + ' UI checks failed'); process.exit(1); }
console.log('screenshots ok');
