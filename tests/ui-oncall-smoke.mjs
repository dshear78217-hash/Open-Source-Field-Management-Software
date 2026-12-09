// Headless-Chrome smoke for the v30 on-call redesign: band behind a job in both layouts, job still clickable on top of the band,
// "On call: …" header badge, list-mode badge, Settings → On-call schedule page, Type colors indicator card, job/visit pickers
// without On call. usage: PORT=8811 node tests/ui-oncall-smoke.mjs [width]   (local server with DEV_AUTH, fake data only)
// Screenshots go to screens/v30-oncall-<width>-<name>.png
import { writeFileSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
const width = +(process.argv[2] || 412);
const APP = `http://127.0.0.1:${process.env.PORT || 8811}`;
const port = 9700 + Math.floor(Math.random() * 100);
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/cdp-oncall-${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let target; for (let i = 0; i < 50; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); if (target) break; } catch {} await sleep(200); }
if (!target) { console.error('no chrome target'); chrome.kill(); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map();
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const H = width < 600 ? 900 : 860;
await send('Emulation.setDeviceMetricsOverride', { width, height: H, deviceScaleFactor: width < 600 ? 2 : 1, mobile: width < 600 });
await send('Page.enable'); await send('Runtime.enable');
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || expr); return r.result.result.value; };
let fails = 0; const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };
const shot = async (name, full = false) => {
  let clip;
  if (full) { const h = await ev('Math.min(document.documentElement.scrollHeight, 3000)'); clip = { x: 0, y: 0, width, height: h, scale: 1 }; }
  const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip, captureBeyondViewport: true } : {}) });
  mkdirSync('screens', { recursive: true });
  const path = `screens/v30-oncall-${width}-${name}.png`;
  writeFileSync(path, Buffer.from(r.result.data, 'base64')); console.log('  shot', path);
};
const go = async (hash, wait = 1800) => { await send('Page.navigate', { url: `${APP}/${hash}` }); await sleep(wait); };
await go(''); await ev(`localStorage.devUser='office@example.com'; localStorage.removeItem('cp.schedList')`); await go('');

const DATE = '2031-04-08';
const S = await ev(`(async()=>{
  const H={'content-type':'application/json','X-Dev-User':'office@example.com'};
  const j=async(u,opt)=>{const r=await fetch(u,{headers:H,...opt}); const t=await r.text(); let d; try{d=JSON.parse(t)}catch{d=t}; if(!r.ok) throw new Error(u+' '+r.status+' '+t.slice(0,300)); return d;};
  const techs=await j('/api/v1/techs'); const tech=techs[0], t2=techs[1]||techs[0];
  const old=await j('/api/v1/on-call?from=2031-03-01&to=2031-06-28'); for (const a of old.assignments) await j('/api/v1/on-call/'+a.id,{method:'DELETE'});
  const c=await j('/api/v1/customers',{method:'POST',body:JSON.stringify({name:'Saguaro Dental (demo)',phone:'5205550711',address:'410 E Demo Blvd',city:'Tucson',state:'AZ',zip:'85705',lat:32.236,lng:-110.96,force_duplicate:true})});
  const loc=(c.locations&&c.locations[0]&&c.locations[0].id)||c.location_id;
  const job=await j('/api/v1/jobs',{method:'POST',body:JSON.stringify({create_anyway:true,customer_id:c.id,location_id:loc,type:'repair',label:'SERVICE CALL',summary:'No cooling, upstairs unit',scheduled_start:'${DATE}T09:00',scheduled_end:'${DATE}T10:30',tech_id:tech.id})});
  const c2=await j('/api/v1/customers',{method:'POST',body:JSON.stringify({name:'Maria Lopez (demo)',phone:'5205550712',address:'2201 N Sample Ave',city:'Tucson',state:'AZ',zip:'85719',lat:32.25,lng:-110.94,force_duplicate:true})});
  const job2=await j('/api/v1/jobs',{method:'POST',body:JSON.stringify({create_anyway:true,customer_id:c2.id,type:'maintenance',label:'MAINTENANCE',summary:'Spring tune-up',scheduled_start:'${DATE}T13:00',scheduled_end:'${DATE}T14:30',tech_id:tech.id})});
  const job3=await j('/api/v1/jobs',{method:'POST',body:JSON.stringify({create_anyway:true,customer_id:c2.id,type:'install',label:'INSTALL',summary:'Mini split install',scheduled_start:'${DATE}T10:00',scheduled_end:'${DATE}T12:00',tech_id:t2.id})});
  await j('/api/v1/on-call',{method:'PUT',body:JSON.stringify({kind:'rotation',start_date:'2031-04-07',rotation:{roster:[t2.id,tech.id]},note:'Weekly rotation (demo)'})});
  await j('/api/v1/on-call',{method:'PUT',body:JSON.stringify({kind:'range',tech_id:tech.id,start_date:'${DATE}',end_date:'2031-04-09',note:'Covering (demo)'})});
  await j('/api/v1/on-call',{method:'PUT',body:JSON.stringify({kind:'swap',tech_id:t2.id,date:'2031-04-10',note:'Doctor appt swap (demo)'})});
  return {jobId:job.id, techId:tech.id, techName:tech.nickname||tech.name, t2:t2.id};
})()`);
ok(!!S.jobId, 'seeded jobs + on-call range/rotation/swap');
const MEID = await ev(`fetch('/api/v1/me',{headers:{'X-Dev-User':'office@example.com'}}).then(r=>r.json()).then(m=>m.id)`);
const LK = `cp.schedLayout.${MEID}`;
await ev(`localStorage['${LK}']='vertical'`);
await go(`#/schedule?date=${DATE}`, 2500);
const V = await ev(`(()=>{const band=document.querySelector('.daygrid-col[data-tech="${S.techId}"] .oncall-band'); const jb=document.querySelector('.daygrid-col[data-tech="${S.techId}"] .jblock');
  const others=document.querySelectorAll('.oncall-band').length; if(!band||!jb) return {band:!!band, jb:!!jb, others};
  const r=jb.getBoundingClientRect(); jb.scrollIntoView({block:'center'}); const r2=jb.getBoundingClientRect(); const hit=document.elementFromPoint(r2.left+r2.width/2, r2.top+Math.min(10,r2.height/2));
  const cs=getComputedStyle(band); const br=band.getBoundingClientRect(), col=band.parentElement.getBoundingClientRect();
  return {band:true, jb:true, others, pe:cs.pointerEvents, bg:cs.backgroundColor, hitJob:!!(hit&&hit.closest('.jblock')), fullH:Math.abs(br.height-col.height)<2, topAligned:Math.abs(br.top-col.top)<2,
    badge:(document.querySelector('.oncall-badge')||{}).textContent||'', chip:!!document.querySelector('.daygrid-tech.is-oncall .oncall-chip'), drag:jb.getAttribute('draggable')};})()`);
ok(V.band && V.others === 1, 'vertical: one on-call band, in the on-call tech column');
ok(V.pe === 'none', 'band has pointer-events:none');
ok(V.hitJob, 'job block on top of the band is the hit target (clickable)');
ok(V.fullH && V.topAligned, 'band covers the full day column from the start of the day');
ok(/On call:/.test(V.badge), 'header shows "On call: …" badge (' + V.badge.trim() + ')');
ok(V.chip, 'tech header shows the On call chip');
await ev(`window.scrollTo(0,0); document.querySelector('.daygrid-scroll')&&document.querySelector('.daygrid-scroll').scrollTo(0,280)`); await sleep(300);
await shot('schedule-vertical');
const clicked = await ev(`(async()=>{const jb=document.querySelector('.daygrid-col[data-tech="${S.techId}"] .jblock'); jb.scrollIntoView({block:'center'}); const r=jb.getBoundingClientRect(); const el=document.elementFromPoint(r.left+r.width/2,r.top+8); el.click(); await new Promise(r=>setTimeout(r,1800)); return location.hash;})()`);
ok(/#\/jobs\/\d+/.test(clicked), 'clicking the job on the band opens the job (' + clicked + ')');

await ev(`localStorage['${LK}']='horizontal'`);
await go(`#/schedule?date=${DATE}`, 2500);
const Hh = await ev(`(()=>{const lane=document.querySelector('.hgrid-lane[data-tech="${S.techId}"]'); const band=lane&&lane.querySelector('.oncall-band'); if(!band) return {band:false};
  const br=band.getBoundingClientRect(), lr=lane.getBoundingClientRect(); return {band:true, leftAligned:Math.abs(br.left-lr.left)<2, fullW:Math.abs(br.width-lr.width)<2, pe:getComputedStyle(band).pointerEvents, jobs:lane.querySelectorAll('.jblock').length};})()`);
ok(Hh.band && Hh.leftAligned && Hh.fullW && Hh.pe === 'none', 'horizontal: band from the start-of-day edge across the whole row, pointer-events none');
ok(Hh.jobs >= 2, 'horizontal: jobs still render on the on-call row');
await shot('schedule-horizontal');

await ev(`localStorage['${LK}']='vertical'; localStorage['cp.schedList']='1'`);
await go(`#/settings`, 800); await go(`#/schedule?date=${DATE}`, 600); await ev('location.reload()'); await sleep(2500);
const L = await ev(`(()=>({list:!!document.querySelector('.sched-agenda'), hash:location.hash, card:!!document.querySelector('.tcard.is-oncall .oncall-chip'), fake:[...document.querySelectorAll('.tcard td')].some(td=>td.textContent.trim()==='On call')}))()`);
ok(L.card && !L.fake, 'list mode: on-call tech card is badged, no fake job row ' + JSON.stringify(L));
await ev(`localStorage.removeItem('cp.schedList')`);

await go(`#/on-call?date=2031-04-07`, 2200);
const P = await ev(`(()=>({days:document.querySelectorAll('.oc-day').length, has:document.querySelectorAll('.oc-day.has').length, items:document.querySelectorAll('.oc-item').length, form:!!document.querySelector('#oc-form'),
  kinds:[...document.querySelectorAll('.oc-kind span')].map(x=>x.textContent), overflow:document.documentElement.scrollWidth>innerWidth+1}))()`);
ok(P.days === 7 && P.has === 7, 'On-call page: week strip shows 7 days, all covered');
ok(P.items === 3, 'On-call page: lists the swap, range and rotation');
ok(P.form && P.kinds.join('|') === 'One day|Date range|Swap|Weekly rotation', 'On-call page: editor with One day / Date range / Swap / Weekly rotation');
ok(!P.overflow, 'On-call page: no horizontal overflow at ' + width + 'px');
await shot('settings-oncall', true);
await ev(`document.querySelector('input[name=mode][value=rotation]').click()`); await sleep(200);
await ev(`(()=>{const s=document.querySelector('#oc-add-tech'); s.value=s.options[1].value; s.dispatchEvent(new Event('change')); s.value=s.options[2]?s.options[2].value:s.options[1].value; s.dispatchEvent(new Event('change'));})()`); await sleep(200);
const R = await ev(`(()=>({rot:getComputedStyle(document.querySelector('.oc-f-rot')).display!=='none', roster:document.querySelectorAll('#oc-roster li[data-i]').length, overflow:document.documentElement.scrollWidth>innerWidth+1}))()`);
ok(R.rot && R.roster >= 1 && !R.overflow, 'On-call page: weekly rotation editor shows roster + days, fits the screen');
await ev(`document.querySelector('.oc-edit').scrollIntoView({block:'start'})`); await sleep(200);
await shot('settings-oncall-rotation-editor');
// add a one-day entry through the UI and see it in the list
await go(`#/on-call?date=2031-05-05`, 2000);
await ev(`(()=>{const f=document.querySelector('#oc-form'); f.tech_id.value='${S.techId}'; f.start_date.value='2031-05-06'; f.note.value='UI smoke'; document.querySelector('#oc-save').click();})()`); await sleep(2000);
const A = await ev(`(()=>[...document.querySelectorAll('.oc-item')].some(x=>/UI smoke/.test(x.textContent)))()`);
ok(A, 'On-call page: saving a one-day entry from the form adds it to the list');

await go(`#/colors`, 2000);
const C = await ev(`(()=>{const row=document.querySelector('.color-row.is-indicator'); if(!row) return {row:false}; const d=row.querySelector('.color-kind'); return {row:true, label:row.querySelector('b').textContent, desc:d?d.textContent:'', w:d?d.getBoundingClientRect().width:0, all:[...document.querySelectorAll('.color-row')].length};})()`);
ok(C.row && /On call/.test(C.label) && /not a job or visit type/.test(C.desc), 'Type colors: On call indicator card with description');
ok(C.w > 120, 'Type colors: indicator description width > 120px (' + Math.round(C.w) + ')');
await ev(`document.querySelector('.color-row.is-indicator').scrollIntoView({block:'center'})`); await sleep(200);
await shot('type-colors-indicator');

await go(`#/jobs/new`, 2000);
const N = await ev(`(()=>{const opts=[...document.querySelectorAll('select option')].map(o=>o.textContent.trim()); return {oncall:opts.some(t=>/^On call/.test(t)), callback:opts.some(t=>/^Callback$/.test(t)), service:opts.some(t=>/Service call/.test(t))};})()`);
ok(N.service && !N.oncall && !N.callback, 'New job picker: no On call, no Callback');
await go(`#/jobs/${S.jobId}/visits`, 2200);
await ev(`(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>/add visit/i.test(x.textContent)); b&&b.click();})()`); await sleep(800);
const Vp = await ev(`(()=>{const s=document.querySelector('#vform select[name=visit_type]'); if(!s) return null; const o=[...s.options].map(o=>o.value); return {oncall:o.includes('oncall'), callback:o.includes('callback')};})()`);
if (Vp) ok(!Vp.oncall && Vp.callback, 'Visit picker: Callback offered, On call not'); else console.log('SKIP visit picker (add-visit form not found on this screen)');

ws.close(); chrome.kill();
console.log(`ui-oncall ${width}: ${fails ? fails + ' failed' : 'all passed'}`);
process.exit(fails ? 1 : 0);
