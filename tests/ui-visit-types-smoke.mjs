// Headless-Chrome smoke for visit types + colors: first visit inherits job type, Callback is black, Service call is bright green,
// type picker on add visit, Settings color page, schedule/queue tags. usage: node tests/ui-visit-types-smoke.mjs [width]
// Needs the local server on :8811 with DEV_AUTH.
import { writeFileSync, mkdirSync } from 'node:fs';
const width = +(process.argv[2] || 412);
const port = 9900 + Math.floor(Math.random() * 100);
import { spawn } from 'node:child_process';
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/cdp-vtypes-${port}`, 'about:blank'], { stdio: 'ignore' });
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
const shot = async name => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  mkdirSync('test-artifacts', { recursive: true });
  const path = `test-artifacts/visit-types-${width}-${name}.png`;
  writeFileSync(path, Buffer.from(r.result.data, 'base64'));
  console.log('  shot', path);
};
await send('Page.navigate', { url: 'http://127.0.0.1:8811/' }); await sleep(1500);
await ev(`localStorage.devUser='office@example.com'`);
await send('Page.navigate', { url: 'http://127.0.0.1:8811/' }); await sleep(2000);

const DATE = '2026-12-16';
const S = await ev(`(async()=>{
  const H={'content-type':'application/json','X-Dev-User':'office@example.com'};
  const j=async(u,opt)=>{const r=await fetch(u,{headers:H,...opt}); const t=await r.text(); let d; try{d=JSON.parse(t)}catch{d=t}; if(!r.ok) throw new Error(u+' '+r.status+' '+t.slice(0,300)); return d;};
  const techs=await j('/api/v1/techs'); const tech=techs[0];
  const c=await j('/api/v1/customers',{method:'POST',body:JSON.stringify({name:'UI Type Colors',phone:'5205550611',address:'21 Color Way',city:'Tucson',state:'AZ',zip:'85701',lat:32.22,lng:-110.97,force_duplicate:true})});
  const loc=(c.locations&&c.locations[0]&&c.locations[0].id)||c.location_id;
  const job=await j('/api/v1/jobs',{method:'POST',body:JSON.stringify({create_anyway:true,customer_id:c.id,location_id:loc,type:'install',label:'INSTALL',summary:'Color install + callback',scheduled_start:'${DATE}T09:30',scheduled_end:'${DATE}T11:00',tech_id:tech.id})});
  const cb=await j('/api/v1/jobs/'+job.id+'/visits',{method:'POST',body:JSON.stringify({date:'${DATE}',start:'13:00',duration_min:60,tech_ids:[tech.id],visit_type:'callback'})});
  const me=await j('/api/v1/me');
  const svc=(me.type_colors.job||[]).find(t=>t.key==='service');
  const callb=(me.type_colors.visit||[]).find(t=>t.key==='callback');
  return {jobId:job.id, v1:job.visits[0].visit_type, cb:cb.visit_type, service:svc&&svc.color, callback:callb&&callb.color, callbackFg:callb&&callb.fg, cssService:getComputedStyle(document.documentElement).getPropertyValue('--jt-service').trim(), cssCb:getComputedStyle(document.documentElement).getPropertyValue('--vt-callback').trim()};
})()`);
ok(S.v1 === 'install', 'seeded first visit is install');
ok(S.cb === 'callback', 'seeded later visit is callback');
ok(/^#22c55e$/i.test(S.service) && /^#22c55e$/i.test(S.cssService), 'Service call token is bright green (API + CSS)');
ok(/^#111111$/i.test(S.callback) && /^#fff(fff)?$/i.test(S.callbackFg), 'Callback default is black / white');

await send('Page.navigate', { url: `http://127.0.0.1:8811/#/schedule?date=${DATE}` }); await sleep(2000);
const board = await ev(`(()=>{
  const blocks=[...document.querySelectorAll('.jblock')];
  const inst=blocks.find(b=>b.className.includes('vt-install'));
  const cb=blocks.find(b=>b.className.includes('vt-callback'));
  const tag=cb&&cb.querySelector('.vtag');
  const cs=cb&&getComputedStyle(cb);
  return {hasInstall:!!inst, hasCallback:!!cb, tag:tag&&tag.textContent.trim(), bg:cs&&cs.getPropertyValue('--jt').trim(), fg:cs&&cs.getPropertyValue('--jt-fg').trim(), html:(cb&&cb.outerHTML||'').slice(0,240)};
})()`);
ok(board.hasInstall && board.hasCallback, 'schedule shows Install and Callback blocks');
ok(/callback/i.test(board.tag || ''), 'Callback block has a Callback type tag');
ok(/^#111111$/i.test(board.bg) && /^#fff(fff)?$/i.test(board.fg), 'Callback block uses black / white (visit color overrides job)');
await shot('schedule');

await send('Page.navigate', { url: `http://127.0.0.1:8811/#/jobs/${S.jobId}` }); await sleep(2000);
const jobp = await ev(`(()=>{
  const tags=[...document.querySelectorAll('#job-visits .vtag')].map(t=>t.textContent.trim());
  const add=document.querySelector('#vadd');
  return {tags, hasAdd:!!add};
})()`);
ok(jobp.tags.includes('Install') && jobp.tags.includes('Callback'), 'job visits card shows Install and Callback tags: ' + jobp.tags.join(','));
if (jobp.hasAdd) {
  await ev(`document.querySelector('#vadd').click()`); await sleep(400);
  const form = await ev(`(()=>{
    const sel=document.querySelector('#vform [name=visit_type]');
    const opts=sel?[...sel.options].map(o=>o.value):[];
    const def=sel&&sel.value;
    return {opts, def, hasReturn:opts.includes('return_with_part'), hasCb:opts.includes('callback')};
  })()`);
  ok(form.hasReturn && form.hasCb, 'visit type picker includes Callback and Return with part');
  ok(form.def === 'callback', 'new later visit defaults to callback in the picker');
  await ev(`document.querySelector('#vform [data-dismiss]')?.click()`);
}
await shot('job');

await send('Page.navigate', { url: 'http://127.0.0.1:8811/#/colors' }); await sleep(1500);
const colors = await ev(`(()=>{
  const rows=[...document.querySelectorAll('.color-row')].map(r=>({key:r.dataset.key,hex:(r.querySelector('input[type=text]')||{}).value,desc:(r.querySelector('.color-desc')||{}).textContent||''}));
  const svc=rows.find(r=>r.key==='service');
  const h2s=[...document.querySelectorAll('.color-page h2')].map(e=>e.textContent.trim());
  const grids=document.querySelectorAll('.color-grid').length;
  const labels=rows.map(r=>r.desc.toLowerCase());
  return {n:rows.length, keys:rows.map(r=>r.key), svc:svc&&svc.hex, hasReturn:rows.some(r=>r.key==='return_with_part'), hasCb:rows.some(r=>r.key==='callback'),
    h2s, grids, splitLabel:labels.some(d=>/shared with job|visit only|job type/.test(d))};
})()`);
ok(colors.n >= 15 && colors.hasReturn && colors.hasCb, 'colors page is one combined list including Return with part and Callback: '+colors.n);
ok(colors.grids === 1 && !colors.h2s.includes('Job types') && !colors.h2s.includes('Visit types'), 'no separate job/visit color sections');
ok(!colors.splitLabel, 'color descriptions do not say Shared / Visit only / Job type');
ok(/^#22c55e$/i.test(colors.svc || ''), 'colors page shows Service call as bright green');
const colorLayout = await ev(`(()=>{
  const desc=document.querySelector('.color-row .color-desc');
  const card=document.querySelector('.color-row');
  const ctrl=document.querySelector('.color-row .color-controls');
  const grid=document.querySelector('.color-grid');
  const d=desc&&desc.getBoundingClientRect();
  const c=card&&card.getBoundingClientRect();
  const k=ctrl&&ctrl.getBoundingClientRect();
  const cs=grid&&getComputedStyle(grid);
  const sample=[...document.querySelectorAll('.color-desc')].map(el=>el.textContent.trim()).slice(0,2);
  const letterWrap=!!(desc && d && d.width>0 && desc.scrollHeight>d.height*3 && d.width<80);
  return {
    descW:d?Math.round(d.width):0,
    cardW:c?Math.round(c.width):0,
    overflow:!!(c&&k&&k.right>c.right+2),
    letterWrap,
    sample,
    gridTpl:cs&&cs.gridTemplateColumns
  };
})()`);
ok(colorLayout.descW > 120, `color description width ${colorLayout.descW}px > 120 at ${width}`);
ok(!colorLayout.overflow, `color controls stay inside the card at ${width}`);
ok(!colorLayout.letterWrap, `color description does not wrap one letter per line at ${width}: ${JSON.stringify(colorLayout.sample)}`);
await shot('colors');

await send('Page.navigate', { url: 'http://127.0.0.1:8811/#/jobs/new' }); await sleep(1500);
const jobPick = await ev(`(()=>{
  const sel=document.querySelector('#jf [name=label], select[name=label]');
  const opts=sel?[...sel.options].map(o=>({v:o.value,t:o.textContent.trim()})): [];
  return {hasCb:opts.some(o=>/callback/i.test(o.v)||/callback/i.test(o.t)), hasReturn:opts.some(o=>/return with part/i.test(o.t)||/RETURN WITH PART/i.test(o.v)), n:opts.length, hasOncall:opts.some(o=>/^ON CALL/i.test(o.v))};
})()`);
ok(!jobPick.hasCb, 'new job type picker does not offer Callback');
ok(jobPick.hasReturn && jobPick.n >= 13 && !jobPick.hasOncall, 'new job type picker includes Return with part and the unified list');
await shot('new-job-types');

chrome.kill();
console.log(fails ? `${fails} failed` : `ui-visit-types-smoke ${width}: all passed`);
process.exit(fails ? 1 : 0);
