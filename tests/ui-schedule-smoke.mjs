// Headless-Chrome smoke for schedule overlap, completed-job gray, and My schedule contact/phone cards.
// usage: node tests/ui-schedule-smoke.mjs [width]
// Needs the local server on BASE (default http://127.0.0.1:8811) with DEV_AUTH.
import { writeFileSync, mkdirSync } from 'node:fs';
const base = (process.env.BASE || 'http://127.0.0.1:8811').replace(/\/$/, '');
const width = +(process.argv[2] || 412);
const port = 9900 + Math.floor(Math.random() * 100);
import { spawn } from 'node:child_process';
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/cdp-sched-${port}`, 'about:blank'], { stdio: 'ignore' });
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
  const path = `${dir}/schedule-${width}-${name}.png`;
  writeFileSync(path, Buffer.from(r.result.data, 'base64'));
  console.log('  shot', path);
};
await send('Page.navigate', { url: base + '/' }); await sleep(2000);
await ev(`localStorage.devUser='office@example.com'`);
await send('Page.navigate', { url: base + '/' }); await sleep(2000);

const DATE = '2026-12-15';
const seeded = await ev(`(async()=>{
  const H={'content-type':'application/json','X-Dev-User':'office@example.com'};
  const j=async(u,opt)=>{const r=await fetch(u,{headers:H,...opt}); const t=await r.text(); let d; try{d=JSON.parse(t)}catch{d=t}; if(!r.ok) throw new Error(u+' '+r.status+' '+t.slice(0,300)); return d;};
  const techs=await j('/api/v1/techs');
  const tech=techs[0];
  const mkc=(name,phone,type,addr,extra={})=>j('/api/v1/customers',{method:'POST',body:JSON.stringify({name,phone,customer_type:type,address:addr,city:'Tucson',state:'AZ',zip:'85701',lat:32.22,lng:-110.97,force_duplicate:true,...extra})});
  const c1=await mkc('UI Skate Country','5205550101','residential','100 Skate Rd');
  const c2=await mkc('UI J2 Design','5205550102','commercial','200 Design Ave');
  const c3=await mkc('UI Scruffy To Fluffy','5205550103','residential','300 Fluffy Ln');
  const locOf=c=>(c.locations&&c.locations[0]&&c.locations[0].id)||c.location_id;
  const job=(body)=>j('/api/v1/jobs',{method:'POST',body:JSON.stringify({create_anyway:true,...body})});
  const j1=await job({customer_id:c1.id,location_id:locOf(c1),type:'repair',summary:'Overlap A',scheduled_start:'${DATE}T10:00',scheduled_end:'${DATE}T12:00',tech_id:tech.id});
  const j2=await job({customer_id:c2.id,location_id:locOf(c2),type:'install',summary:'Overlap B',scheduled_start:'${DATE}T10:30',scheduled_end:'${DATE}T12:00',tech_id:tech.id,tenant_name:'Pat Tenant',contacts:[{role:'on_site',name:'Alex Site',phone:'5205550198'}]});
  const j3=await job({customer_id:c3.id,location_id:locOf(c3),type:'maintenance',summary:'Overlap C',scheduled_start:'${DATE}T11:00',scheduled_end:'${DATE}T13:00',tech_id:tech.id});
  await j('/api/v1/jobs/'+j3.id+'/status',{method:'POST',body:JSON.stringify({status:'complete',force:true,confirm:true})});
  return {techId:tech.id, techName:tech.name||tech.nickname, ids:[j1.id,j2.id,j3.id], nos:[j1.job_number||j1.job_no,j2.job_number||j2.job_no,j3.job_number||j3.job_no], loc2:locOf(c2)};
})()`);
console.log('  seeded', JSON.stringify(seeded));

await ev(`localStorage['cp.schedList']=''; localStorage['cp.phoneSchedView']='board'; localStorage['cp.schedMode']='full'; localStorage.removeItem('cp.schedHideDone'); location.hash='#/schedule?date=${DATE}'`);
await sleep(2200);
ok(await ev(`document.querySelectorAll('.jblock').length>=3`), 'Full day shows the overlapping jobs');
const pack = await ev(`(()=>{
  const linesOf = el => [...el.querySelectorAll('.jname,.jgate,.jtel,.jaddr,.jnum,.jtime')].map(n=>{
    const r=n.getBoundingClientRect();
    return {cls:n.className, t:+r.top.toFixed(1), b:+r.bottom.toFixed(1), h:+r.height.toFixed(1), txt:(n.textContent||'').trim()};
  });
  const overlap = lines => {
    for (let i=0;i<lines.length;i++) for (let j=i+1;j<lines.length;j++) {
      if (Math.min(lines[i].b, lines[j].b) - Math.max(lines[i].t, lines[j].t) > 1) return true;
    }
    return false;
  };
  return [...document.querySelectorAll('.jblock')].map(el=>{
    const r=el.getBoundingClientRect();
    const vis=el.querySelector('.jvis');
    const vr=vis&&vis.getBoundingClientRect();
    const lines=linesOf(el);
    const cs=getComputedStyle(el);
    return {
      left:+r.left.toFixed(1), width:+r.width.toFixed(1), top:+r.top.toFixed(1), height:+r.height.toFixed(1),
      text:el.textContent.replace(/\s+/g,' ').trim(), cls:el.className,
      jobNo:(el.querySelector('.jnum')||{}).textContent||'',
      name:(el.querySelector('.jname')||{}).textContent||'',
      addr:(el.querySelector('.jaddr')||{}).textContent||'',
      tel:(el.querySelector('.jtel')||{}).textContent||'',
      time:(el.querySelector('.jtime')||{}).textContent||'',
      gate:(el.querySelector('.jgate')||{}).textContent||'',
      vis:vis?vis.textContent.trim():'', visW:vr?+vr.width.toFixed(1):0,
      done:el.classList.contains('done'), split:el.classList.contains('split'), hz:el.classList.contains('hz'),
      bg:cs.backgroundColor, color:cs.color, lineOverlap:overlap(lines)
    };
  });
})()`);
console.log('  full blocks', JSON.stringify(pack, null, 0).slice(0, 2000));
ok(pack.filter(b => b.split).length >= 2, 'overlapping Full day cards are split side by side');
const lefts = [...new Set(pack.map(b => Math.round(b.left)))];
ok(lefts.length >= 2, 'overlap cards do not share the same left edge (not stacked)');
const done = pack.filter(b => b.done);
ok(done.length >= 1, 'completed job has .done');
const gray = (c) => { const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/); if (!m) return false; const [r,g,b]=m.slice(1).map(Number); const max=Math.max(r,g,b), min=Math.min(r,g,b); return max-min < 40 && min > 150; };
ok(done.every(b => gray(b.bg)), 'completed job background is muted gray (' + (done[0]?.bg||'') + ')');
ok(pack.every(b => b.name), 'cards show the property or customer name');
ok(pack.every(b => !b.jobNo && !b.addr && !b.time), 'cards do not show job #, address, or time');
ok(pack.every(b => b.height >= 62), 'cards are tall enough for stacked lines (min 62px, got ' + Math.min(...pack.map(b=>b.height)) + ')');
ok(pack.every(b => !b.lineOverlap), 'name/gate/phone lines do not overlap');
ok(pack.filter(b=>b.vis).every(b => b.visW > 0 && b.visW < b.width * 0.5 && !/^V\d+\//.test(b.vis)), 'visit badge is compact (V2, not V2/3) and not full width');
await shot('full');

await ev(`localStorage['cp.schedMode']='mine'; localStorage['cp.phoneSchedView']='board'; localStorage['cp.myTechPick']='${seeded.techId}'; location.hash='#/schedule?date=${DATE}'; location.reload()`);
await sleep(2800);
await ev(`if(localStorage.devUser!=='office@example.com'){localStorage.devUser='office@example.com'; location.reload();}`);
await sleep(2000);
const mine = await ev(`(()=>{
  if(!document.querySelector('.daygrid.mine') && document.querySelector('#my-tech')){ const s=document.querySelector('#my-tech'); s.value='${seeded.techId}'; s.dispatchEvent(new Event('change',{bubbles:true})); }
  return true;
})()`);
await sleep(1500);
const mineBlocks = await ev(`(()=>{ const bs=(()=>{
  const linesOf = el => [...el.querySelectorAll('.jname,.jgate,.jtel,.jaddr,.jnum,.jtime')].map(n=>{
    const r=n.getBoundingClientRect();
    return {cls:n.className, t:+r.top.toFixed(1), b:+r.bottom.toFixed(1), h:+r.height.toFixed(1), txt:(n.textContent||'').trim()};
  });
  const overlap = lines => {
    for (let i=0;i<lines.length;i++) for (let j=i+1;j<lines.length;j++) {
      if (Math.min(lines[i].b, lines[j].b) - Math.max(lines[i].t, lines[j].t) > 1) return true;
    }
    return false;
  };
  return [...document.querySelectorAll('.jblock')].map(el=>{
    const r=el.getBoundingClientRect();
    const vis=el.querySelector('.jvis');
    const vr=vis&&vis.getBoundingClientRect();
    const lines=linesOf(el);
    const cs=getComputedStyle(el);
    return {
      left:+r.left.toFixed(1), width:+r.width.toFixed(1), top:+r.top.toFixed(1), height:+r.height.toFixed(1),
      text:el.textContent.replace(/\s+/g,' ').trim(), cls:el.className,
      jobNo:(el.querySelector('.jnum')||{}).textContent||'',
      name:(el.querySelector('.jname')||{}).textContent||'',
      addr:(el.querySelector('.jaddr')||{}).textContent||'',
      tel:(el.querySelector('.jtel')||{}).textContent||'',
      time:(el.querySelector('.jtime')||{}).textContent||'',
      gate:(el.querySelector('.jgate')||{}).textContent||'',
      vis:vis?vis.textContent.trim():'', visW:vr?+vr.width.toFixed(1):0,
      done:el.classList.contains('done'), split:el.classList.contains('split'), hz:el.classList.contains('hz'),
      bg:cs.backgroundColor, color:cs.color, lineOverlap:overlap(lines)
    };
  });
})(); return {mode:document.querySelector('.daygrid.mine')||document.querySelector('.hgrid.mine')?'mine':(document.querySelector('.daygrid')?'full':'other'), count:bs.length, bs}; })()`);
console.log('  mine', JSON.stringify(mineBlocks).slice(0, 1800));
ok(mineBlocks.mode === 'mine' && mineBlocks.count >= 3, 'My schedule grid is showing');
ok(mineBlocks.bs.every(b => !b.jobNo && !b.addr && !b.time), 'My schedule cards have no job #, address, or time');
ok(mineBlocks.bs.every(b => b.tel), 'My schedule cards show a tap-to-call phone');
ok(mineBlocks.bs.every(b => b.name), 'My schedule cards show the property or customer name');
ok(mineBlocks.bs.filter(b => b.split).length >= 2, 'My schedule overlapping cards are side by side');
const mLeft = [...new Set(mineBlocks.bs.map(b => Math.round(b.left)))];
ok(mLeft.length >= 2, 'My schedule overlap cards are not stacked');
ok(mineBlocks.bs.some(b => b.done && gray(b.bg)), 'completed My schedule card is muted gray');
const overflow = await ev(`document.documentElement.scrollWidth<=document.documentElement.clientWidth+1`);
ok(overflow, 'no page horizontal overflow at ' + width);
await shot('mine');

await ev(`(()=>{ const id=(window.ME&&ME.id)||0; localStorage['cp.schedLayout.'+id]='horizontal'; localStorage['cp.schedMode']='full'; localStorage['cp.schedList']=''; localStorage['cp.phoneSchedView']='board'; location.hash='#/schedule?date=${DATE}'; })()`);
await ev(`const b=document.querySelector('[data-layout="horizontal"]'); if(b) b.click(); else location.reload();`);
await sleep(2500);
const hzPack = await ev(`(()=>{
  const linesOf = el => [...el.querySelectorAll('.jname,.jgate,.jtel,.jaddr,.jnum,.jtime')].map(n=>{
    const r=n.getBoundingClientRect();
    return {cls:n.className, t:+r.top.toFixed(1), b:+r.bottom.toFixed(1), h:+r.height.toFixed(1), txt:(n.textContent||'').trim()};
  });
  const overlap = lines => {
    for (let i=0;i<lines.length;i++) for (let j=i+1;j<lines.length;j++) {
      if (Math.min(lines[i].b, lines[j].b) - Math.max(lines[i].t, lines[j].t) > 1) return true;
    }
    return false;
  };
  return [...document.querySelectorAll('.jblock')].map(el=>{
    const r=el.getBoundingClientRect();
    const vis=el.querySelector('.jvis');
    const vr=vis&&vis.getBoundingClientRect();
    const lines=linesOf(el);
    const cs=getComputedStyle(el);
    return {
      left:+r.left.toFixed(1), width:+r.width.toFixed(1), top:+r.top.toFixed(1), height:+r.height.toFixed(1),
      text:el.textContent.replace(/\s+/g,' ').trim(), cls:el.className,
      jobNo:(el.querySelector('.jnum')||{}).textContent||'',
      name:(el.querySelector('.jname')||{}).textContent||'',
      addr:(el.querySelector('.jaddr')||{}).textContent||'',
      tel:(el.querySelector('.jtel')||{}).textContent||'',
      time:(el.querySelector('.jtime')||{}).textContent||'',
      gate:(el.querySelector('.jgate')||{}).textContent||'',
      vis:vis?vis.textContent.trim():'', visW:vr?+vr.width.toFixed(1):0,
      done:el.classList.contains('done'), split:el.classList.contains('split'), hz:el.classList.contains('hz'),
      bg:cs.backgroundColor, color:cs.color, lineOverlap:overlap(lines)
    };
  });
})()`);
const hzGrid = await ev(`!!document.querySelector('.hgrid') && document.querySelectorAll('.jblock.hz').length>=3`);
console.log('  horizontal', JSON.stringify(hzPack).slice(0, 2000));
ok(hzGrid && hzPack.length >= 3 && hzPack.every(b => b.hz), 'horizontal grid shows the jobs as .hz cards');
ok(hzPack.every(b => b.name && b.tel && !b.jobNo && !b.addr && !b.time), 'horizontal cards show name + phone only (no # / address / time)');
ok(hzPack.every(b => b.height >= 62), 'horizontal cards are tall enough (min 62px, got ' + Math.min(...hzPack.map(b=>b.height)) + ')');
ok(hzPack.every(b => !b.lineOverlap), 'horizontal name/gate/phone lines do not overlap');
const rowH = await ev(`Math.min(...[...document.querySelectorAll('.hgrid-row')].map(r=>r.getBoundingClientRect().height))`);
ok(rowH >= 70, 'horizontal rows auto-size to at least 70px (got ' + rowH + ')');
ok(errs.length === 0, 'no JS exceptions ' + errs.join(' | ').slice(0, 300));
console.log(fails ? `${fails} FAILED at ${width}` : `ALL PASS at ${width}`);
ws.close(); chrome.kill();
process.exit(fails ? 1 : 0);
