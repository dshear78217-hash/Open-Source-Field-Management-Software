// Headless-Chrome smoke for the Schedule page: Service Queue panel (sidebar / phone tray), drag and drop (mouse at desktop widths, press-and-hold touch at phone widths),
// tap-to-schedule dialog, move a scheduled block, snap to 15 min, Undo, and the Vertical/Horizontal layout toggle (saved per user).
// usage: node tests/ui-schedule-dnd-smoke.mjs [width]     SHOTS_DIR=dir for screenshots.  Needs the local server on :8811 with DEV_AUTH.
import { writeFileSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
const width = +(process.argv[2] || 412), phone = width <= 900;
const SHOTS = process.env.SHOTS_DIR || 'test-artifacts';
const port = 9900 + Math.floor(Math.random() * 100);
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/cdp-dnd-${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let target; for (let i = 0; i < 50; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); if (target) break; } catch {} await sleep(200); }
if (!target) { console.error('no chrome target'); chrome.kill(); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map(); const errs = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } if (d.method === 'Runtime.exceptionThrown') errs.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: phone });
if (phone) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await send('Page.enable'); await send('Runtime.enable');
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text); return r.result.result.value; };
let fails = 0; const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };
const shot = async name => { const r = await send('Page.captureScreenshot', { format: 'png' }); mkdirSync(SHOTS, { recursive: true }); const p = `${SHOTS}/schedule-${width}-${name}.png`; writeFileSync(p, Buffer.from(r.result.data, 'base64')); console.log('  shot', p); };
const H = `{'content-type':'application/json','X-Dev-User':'office@example.com'}`;
const api = (path, opt = '{}') => ev(`fetch('/api/v1${path}',{headers:${H},...${opt}}).then(r=>r.json())`);
await send('Page.navigate', { url: 'http://127.0.0.1:8811/' }); await sleep(1800);
await ev(`localStorage.devUser='office@example.com'`);
await send('Page.navigate', { url: 'http://127.0.0.1:8811/' }); await sleep(1800);
const DATE = '2026-12-18';
const S = await ev(`(async()=>{
  const H=${H};
  const j=async(u,opt)=>{const r=await fetch(u,{headers:H,...opt}); const t=await r.text(); let d; try{d=JSON.parse(t)}catch{d=t}; if(!r.ok) throw new Error(u+' '+r.status+' '+t.slice(0,300)); return d;};
  const techs=(await j('/api/v1/techs')).filter(t=>t.id); const t1=techs[0], t2=techs[1]||techs[0];
  const mkc=(name,phone,addr)=>j('/api/v1/customers',{method:'POST',body:JSON.stringify({name,phone,customer_type:'residential',address:addr,city:'Tucson',state:'AZ',zip:'85701',lat:32.22,lng:-110.97,force_duplicate:true})});
  const job=b=>j('/api/v1/jobs',{method:'POST',body:JSON.stringify({create_anyway:true,type:'repair',...b})});
  const c=await Promise.all([mkc('DnD Alpha','5205550201','1 Drag Ln'),mkc('DnD Bravo','5205550202','2 Drop Dr'),mkc('DnD Charlie','5205550203','3 Block Ave'),mkc('DnD Delta','5205550204','4 Overlap Ct'),mkc('DnD Echo','5205550205','5 Visit Way')]);
  const A=await job({customer_id:c[0].id,summary:'Unscheduled long job',duration_min:120});
  const B=await job({customer_id:c[1].id,summary:'Unscheduled no duration'});
  const Cj=await job({customer_id:c[2].id,summary:'Scheduled block one',scheduled_start:'${DATE}T09:00',scheduled_end:'${DATE}T10:30',tech_id:t1.id});
  const D=await job({customer_id:c[3].id,summary:'Overlapping block',scheduled_start:'${DATE}T09:30',scheduled_end:'${DATE}T11:00',tech_id:t1.id});
  const E=await job({customer_id:c[4].id,summary:'Two visit job',scheduled_start:'${DATE}T13:00',scheduled_end:'${DATE}T14:00',tech_id:t2.id});
  const ev2=await j('/api/v1/jobs/'+E.id+'/visits',{method:'POST',body:JSON.stringify({date:'${DATE}',start:'15:30',duration_min:60,tech_ids:[t2.id]})});
  const ev3=await j('/api/v1/jobs/'+E.id+'/visits',{method:'POST',body:JSON.stringify({unscheduled:true,duration_min:45})});
  const F=await job({customer_id:c[0].id,summary:'Finished job',scheduled_start:'${DATE}T07:30',scheduled_end:'${DATE}T08:30',tech_id:t2.id});
  await j('/api/v1/jobs/'+F.id+'/status',{method:'POST',body:JSON.stringify({status:'en_route',confirm:true})});
  await j('/api/v1/jobs/'+F.id+'/status',{method:'POST',body:JSON.stringify({status:'complete',confirm:true})});
  return {t1:t1.id,t2:t2.id,A:A.id,B:B.id,C:Cj.id,D:D.id,E:E.id,F:F.id,ev3:ev3.id};
})()`);
console.log('  seeded', JSON.stringify(S));
const job = id => api('/jobs/' + id);

// ---- helpers: real pointer input (mouse at desktop widths, touch at phone widths)
const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
const touch = (type, x, y) => send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
async function drag(from, to, { hold = 0, shotName = '' } = {}) {
  const down = phone ? touch : mouse, mv = phone ? touch : mouse;
  await down(phone ? 'touchStart' : 'mousePressed', from.x, from.y);
  if (hold) await sleep(hold);
  const steps = 14;
  for (let i = 1; i <= steps; i++) { await mv(phone ? 'touchMove' : 'mouseMoved', from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps); await sleep(25); }
  await sleep(120);
  if (shotName) await shot(shotName);
  await down(phone ? 'touchEnd' : 'mouseReleased', to.x, to.y);
  await sleep(1700);
}
// viewport point for "this tech's lane at minute m": scrolls the grid so it is visible. kind=card -> ghost grab offset (24,14); block -> given grab offset.
const laneXY = (techId, m, gx, gy, cm = m) => ev(`(()=>{
  const lane=document.querySelector('[data-lane][data-tech="${techId}"]'); const sc=document.querySelector('.daygrid-scroll'); const h=lane.dataset.o==='h';
  const GS=7*60, PXH=2; const off=(${m}-GS)*(h?PXH:1), coff=(${cm}-GS)*(h?PXH:1);
  if(h){ sc.scrollLeft=Math.max(0,coff-(window.innerWidth<900?80:260)); const rows=[...document.querySelectorAll('.hgrid-row')]; const a=lane.parentElement.offsetTop, b=(document.querySelector('[data-lane][data-tech="${S.t2}"]')||lane).parentElement.offsetTop; sc.scrollTop=Math.max(0,Math.min(a,b)-36); } else { sc.scrollTop=Math.max(0,coff-160); sc.scrollLeft=0; }
  const r=lane.getBoundingClientRect(), s=sc.getBoundingClientRect();
  const x=h? r.left+off+${gx} : Math.min(r.left+r.width/2, s.right-30), y=h? r.top+r.height/2 : r.top+off+${gy};
  return {x:Math.round(x),y:Math.round(y)}; })()`);
const rectOf = sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return null; e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),l:Math.round(r.left),t:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height)};})()`);
const openTray = async () => { if (phone) { const open = await ev(`document.querySelector('#sched-queue').classList.contains('open')`); if (!open) { await ev(`document.querySelector('#sq-fab').click()`); await sleep(500); } } };
const cardGrab = async jid => { await openTray(); await ev(`document.querySelector('.sq-list').scrollTop=0`); const r = await rectOf(`.sq-card[data-q="${jid}"]:not([data-kind=unscheduled_visit]) .sq-grip`); const card = await rectOf(`.sq-card[data-q="${jid}"]:not([data-kind=unscheduled_visit])`); return { grip: r, card }; };
const blocksOn = () => ev(`[...document.querySelectorAll('.jblock')].map(el=>{const r=el.getBoundingClientRect(); return {job:+(el.dataset.job||el.getAttribute('href').split('/').pop()),l:Math.round(r.left),t:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),tag:el.querySelector('.jvis')?.textContent||'',done:el.classList.contains('done'),drag:el.classList.contains('dragok'),hz:el.classList.contains('hz'),split:el.classList.contains('split')}})`);

async function layoutRound(layout) {
  const H_ = layout === 'horizontal';
  console.log(`--- ${layout} @ ${width}`);
  await ev(`localStorage['cp.schedList']=''; localStorage['cp.schedMode']='full'; localStorage.removeItem('cp.schedHideDone'); location.hash='#/schedule?date=${DATE}'`); await sleep(1800);
  const cur = await ev(`!!document.querySelector('.hgrid')`);
  if (cur !== H_) { await ev(`document.querySelector('[data-layout="${layout}"]').click()`); await sleep(1800); }
  ok(await ev(`!!document.querySelector('${H_ ? '.hgrid' : '.daygrid'}') && !document.querySelector('${H_ ? '.daygrid' : '.hgrid'}')`), `${layout}: the right grid is showing`);
  ok(await ev(`(()=>{const heads=[...document.querySelectorAll('.daygrid-tech b')].map(e=>e.textContent.trim()); const lanes=[...document.querySelectorAll('[data-lane][data-tname]')].map(e=>e.dataset.tname); return heads.includes('Due Today') && lanes.includes('Due Today') && !heads.includes('Office Follow-up');})()`), `${layout}: Due Today is the no-tech lane (not Office Follow-up)`);

  ok(await ev(`document.querySelector('[data-layout="${layout}"]').classList.contains('on') && document.querySelector('[data-layout="${layout}"]').getAttribute('aria-pressed')==='true'`), `${layout}: toggle shows it selected`);
  // queue panel
  const q = await ev(`(()=>{const a=document.querySelector('#sched-queue'); const r=a.getBoundingClientRect(); const cs=getComputedStyle(a); return {cards:a.querySelectorAll('.sq-card').length, vis:cs.visibility!=='hidden' && r.width>0 && r.left<window.innerWidth, fab:!!document.querySelector('#sq-fab') && getComputedStyle(document.querySelector('#sq-fab')).display!=='none', kinds:[...a.querySelectorAll('.sq-card')].map(c=>c.dataset.kind).join(',')};})()`);
  console.log('  queue', JSON.stringify(q));
  ok(q.cards >= 3 && /service_request/.test(q.kinds) && /unscheduled_visit/.test(q.kinds), `${layout}: queue panel lists the unscheduled jobs and the unscheduled visit`);
  ok(phone ? (q.fab && !q.vis) : (q.vis && !q.fab), phone ? 'phone: queue is a tray behind a Queue button' : 'desktop: queue is a sidebar');
  // blocks: V tags, overlap, gray when complete, drag flags
  const bl = await blocksOn();
  const cB = bl.find(b => b.job === S.C), dB = bl.find(b => b.job === S.D), fB = bl.find(b => b.job === S.F);
  const eTags = bl.filter(b => b.job === S.E).map(b => b.tag).sort().join(',');
  ok(eTags === 'V1,V2', `${layout}: V1 and V2 tags show on the two-visit job (${eTags})`);
  ok(cB && dB && cB.split && dB.split, `${layout}: overlapping blocks shrink and share the space`);
  ok(H_ ? (cB.t !== dB.t && cB.hz) : (cB.l !== dB.l), `${layout}: overlap is ${H_ ? 'stacked in the row' : 'side by side'}`);
  ok(fB && fB.done && !fB.drag && cB.drag, `${layout}: completed job is gray and not draggable; idle blocks are draggable`);
  await shot(layout);
  if (phone) { await openTray(); await sleep(400); await shot(layout + '-tray'); await ev(`document.querySelector('#sched-queue').close && document.querySelector('#sched-queue').close()`); await sleep(400); }

  // ---- drag a queue card A (120 min) onto tech 1 at 13:00
  let g = await cardGrab(S.A);
  const pt = await laneXY(S.t1, 13 * 60, 24, 14);
  console.log('  grab', JSON.stringify(g.grip), 'to', JSON.stringify(pt));
  await drag({ x: g.grip.x, y: g.grip.y }, pt, { hold: phone ? 520 : 0, shotName: 'dragging-' + layout });
  let a = await job(S.A);
  ok(a.scheduled_start === `${DATE}T13:00` && a.scheduled_end === `${DATE}T15:00` && a.tech_id === S.t1, `${layout}: drop sets date, start, tech; end = start + duration_min 120 (${a.scheduled_start}→${a.scheduled_end})`);
  ok((a.visits || []).length === 1 && a.visits[0].start === '13:00' && a.visits[0].tech_ids.includes(S.t1), `${layout}: it went through the visits model (visit #1 created)`);
  ok(await ev(`!!document.querySelector('#undo-bar')`), `${layout}: confirm toast with Undo shows`);
  ok(await ev(`!document.querySelector('.sq-card[data-q="${S.A}"]')`), `${layout}: card left the queue`);
  ok(await ev(`!!document.querySelector('.jblock[data-job="${S.A}"]')`), `${layout}: block is on the board`);
  // Undo
  await ev(`document.querySelector('#undo-bar .ub-undo').click()`); await sleep(1700);
  a = await job(S.A);
  ok(!a.scheduled_start && !a.tech_id, `${layout}: Undo puts it back (${a.scheduled_start})`);
  ok(await ev(`!!document.querySelector('.sq-card[data-q="${S.A}"]')`), `${layout}: back in the queue after Undo`);

  // ---- snap: drop B (no duration -> 90) at 10:08 -> 10:15 on tech 2
  g = await cardGrab(S.B);
  const p2 = await laneXY(S.t2, 10 * 60 + 8, 24, 14);
  await drag({ x: g.grip.x, y: g.grip.y }, p2, { hold: phone ? 520 : 0 });
  let b = await job(S.B);
  ok(b.scheduled_start === `${DATE}T10:15` && b.tech_id === S.t2, `${layout}: snaps to 15 minutes (10:08 -> ${b.scheduled_start})`);
  ok(b.scheduled_end === `${DATE}T11:45`, `${layout}: no duration stored -> 90 minute fallback (${b.scheduled_end})`);

  // ---- move the scheduled block B to tech 1 at 15:00 by dragging it (keeps its 90 min length)
  const bw = { gx: 14, gy: 10 };
  const p3 = await laneXY(S.t1, 11 * 60, bw.gx, bw.gy, 10 * 60 + 30);
  const from2 = await ev(`(()=>{const e=document.querySelector('.jblock[data-job="${S.B}"]'); const r=e.getBoundingClientRect(); return {x:Math.round(r.left+${bw.gx}),y:Math.round(r.top+${bw.gy}),vis:r.top>0&&r.bottom<window.innerHeight&&r.left>=0&&r.right<=window.innerWidth}})()`);
  if (!from2.vis) console.log('  (block not fully visible at grab)');
  await drag(from2, p3, { hold: phone ? 520 : 0 });
  b = await job(S.B);
  ok(b.scheduled_start === `${DATE}T11:00` && b.scheduled_end === `${DATE}T12:30` && b.tech_id === S.t1, `${layout}: dragging a scheduled block moves it (${b.scheduled_start}→${b.scheduled_end}, tech ${b.tech_id})`);
  ok(await ev(`!!document.querySelector('#undo-bar')`), `${layout}: move shows the Undo toast`);
  await ev(`document.querySelector('#undo-bar .ub-undo').click()`); await sleep(1700);
  b = await job(S.B);
  ok(b.scheduled_start === `${DATE}T10:15` && b.tech_id === S.t2, `${layout}: Undo of the move restores it (${b.scheduled_start})`);
  // put B back in the queue state for the next round via API (unschedule) so each layout starts equal
  await ev(`fetch('/api/v1/jobs/${S.B}',{method:'PATCH',headers:${H},body:JSON.stringify({scheduled_start:null,confirm_unschedule:true})}).then(r=>r.status)`);
}

for (const layout of ['vertical', 'horizontal']) await layoutRound(layout);

// ---- persistence: the choice is remembered per user and survives a reload
await ev(`document.querySelector('[data-layout="horizontal"]').click()`); await sleep(1500);
ok(await ev(`Object.keys(localStorage).some(k=>/^cp\\.schedLayout\\.\\d+$/.test(k) && localStorage[k]==='horizontal')`), 'layout choice is saved in localStorage under the user id');
await ev(`location.reload()`); await sleep(2500);
ok(await ev(`!!document.querySelector('.hgrid')`), 'horizontal layout is remembered after reload');
await ev(`document.querySelector('[data-layout="vertical"]').click()`); await sleep(1500);
ok(await ev(`!!document.querySelector('.daygrid') && !document.querySelector('.hgrid')`), 'toggle back to vertical');

// ---- tap-to-schedule fallback (dialog), Escape closes it
await ev(`location.hash='#/schedule?date=${DATE}'`); await sleep(1500);
await openTray();
await ev(`document.querySelector('.sq-card[data-q="${S.B}"]:not([data-kind=unscheduled_visit]) .sq-sched').click()`); await sleep(500);
ok(await ev(`!!document.querySelector('.dlg-back #sd-form')`), 'tap Schedule… opens the tech/time dialog');
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(400);
ok(await ev(`!document.querySelector('.dlg-back')`), 'Escape closes the dialog (attachDismiss)');
await openTray();
await ev(`document.querySelector('.sq-card[data-q="${S.B}"]:not([data-kind=unscheduled_visit]) .sq-sched').click()`); await sleep(500);
await ev(`(()=>{const f=document.querySelector('#sd-form'); f.tech_id.value='${S.t2}'; f.date.value='${DATE}'; f.start.value='14:30'; f.duration_min.value=f.duration_min.querySelector('option[value="60"]')?'60':f.duration_min.value; f.requestSubmit();})()`); await sleep(1800);
let b2 = await job(S.B);
ok(b2.scheduled_start === `${DATE}T14:30` && b2.tech_id === S.t2 && b2.scheduled_end === `${DATE}T15:30`, `tap-to-schedule picks tech and time (${b2.scheduled_start}→${b2.scheduled_end})`);
ok(await ev(`!document.querySelector('.dlg-back') && !!document.querySelector('#undo-bar')`), 'dialog closed and the Undo toast shows');

// ---- the extra (unscheduled) visit of the two-visit job can be dropped too (visit-level)
await openTray();
const vg2 = await rectOf(`.sq-card[data-kind="unscheduled_visit"][data-q="${S.E}"] .sq-grip`);
const vp = await laneXY(S.t1, 16 * 60, 24, 14);
await drag({ x: vg2.x, y: vg2.y }, vp, { hold: phone ? 520 : 0 });
const e3 = await job(S.E);
const v3 = (e3.visits || []).find(v => v.id === S.ev3);
ok(v3 && v3.date === DATE && v3.start === '16:00' && v3.end === '16:45' && v3.tech_ids.includes(S.t1), `unscheduled visit dropped: only that visit is placed (${v3 && v3.start}–${v3 && v3.end}, 45 min)`);
ok(e3.scheduled_start === `${DATE}T13:00`, 'job window still mirrors the earliest visit');
await sleep(300);

// ---- #/queue still works (redirects to the schedule with the queue)
await ev(`location.hash='#/queue'`); await sleep(1800);
ok(await ev(`location.hash.startsWith('#/schedule') && !!document.querySelector('#sched-queue')`), '#/queue redirects to the schedule page with the queue');
ok(await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`), `no page horizontal overflow at ${width}`);
ok(errs.length === 0, 'no JS exceptions ' + errs.join(' | '));
console.log(fails ? `${fails} FAILED at ${width}` : `ALL PASS at ${width}`);
chrome.kill(); process.exit(fails ? 1 : 0);
