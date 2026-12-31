import {parseReceipt} from './receipt-parser.js';

export function operationsUI(ctx) {
  const {api,post,esc,setApp,toast,qs,today,me,route,token,base,invalidate,setFlags}=ctx;
  const $=sel=>document.querySelector(sel);
  const admin=()=>me()?.role==='admin';
  const opt=(value,label,selected)=>`<option value="${esc(value)}" ${String(value)===String(selected)?'selected':''}>${esc(label)}</option>`;
  const numeric=x=>Number(x||0).toLocaleString('en-US',{maximumFractionDigits:3});
  const receiveKey=()=>crypto.randomUUID();
  const stockLabel=s=>s.name+(s.assigned_techs?' · '+s.assigned_techs:'')+(s.active?'':' (inactive)');
  const safeQuery=x=>new URLSearchParams(x).toString();
  const money=x=>x==null?'—':'$'+(x/100).toFixed(2);
  const movementLabel={receive:'Received',transfer:'Transfer',consume:'Job usage',adjust_in:'Count increase',adjust_out:'Count decrease',return:'Returned from job'};
  const jobRef=()=>qs().get('job')||'';
  const field=(label,html)=>`<label>${label}${html}</label>`;
  function options(items,selected,placeholder='Choose part…'){return opt('',placeholder,selected)+items.map(i=>opt(i.id,[i.sku||i.supplier_sku,i.name,i.unit].filter(Boolean).join(' · '),selected)).join('');}
  async function modulesPage(){
    const t=token(),m=await api('/settings/operations-modules');
    if(!setApp(`<div class="ops-page"><div class="ops-title"><h1>Operations modules</h1><a class="btn ghost" href="#/settings">Settings</a></div><form class="card ops-switches" id="ops-modules"><label class="ops-switch"><span><b>Inventory tracking</b><small>Turn off stock receipts, transfers, usage and inventory-based recommendations. Existing records are retained.</small></span><input type="checkbox" name="inventory" ${m.inventory?'checked':''}></label><label class="ops-switch"><span><b>Smart dispatch</b><small>Enable technician and appointment suggestions.</small></span><input type="checkbox" name="dispatch" ${m.dispatch?'checked':''}></label><label class="ops-switch"><span><b>Track stock on trucks</b><small>Off: only the Stock room holds stock, and trucks get a Used list. On: trucks hold counted stock, with truck tabs and Move to truck. Changing this never rewrites past movements.</small></span><input type="checkbox" name="track_trucks" ${m.track_trucks?'checked':''}</label><button class="btn blue" type="submit">Save settings</button></form></div>`,t))return;
    $('#ops-modules').onsubmit=async e=>{e.preventDefault();const f=e.currentTarget;try{await api('/settings/operations-modules',{method:'PUT',body:{inventory:f.inventory.checked,dispatch:f.dispatch.checked,track_trucks:f.track_trucks.checked}});setFlags({inventory:f.inventory.checked,dispatch:f.dispatch.checked});toast('Settings saved');}catch(er){toast(er.message);}};
  }
  let receiptDraft=null;
  async function inventoryPage(){
    const t=token(),q=qs().get('q')||'',siteParam=qs().get('site')||'',job=jobRef(),isAdmin=admin();
    const res=await api('/inventory?'+safeQuery({site_id:siteParam==='all'?'':siteParam,q,truck_id:qs().get('truck')||''}));
    const sites=res.sites||[];
    const allMode=!!res.track_trucks&&siteParam==='all'&&sites.length>0;
    const activeSite=sites.find(s=>s.id===res.site_id);
    const perSite=new Map();
    if(allMode){
      perSite.set(res.site_id,res);
      await Promise.all(sites.filter(s=>s.id!==res.site_id).map(async s=>{perSite.set(s.id,await api('/inventory?'+safeQuery({site_id:s.id,q})));}));
    }
    let rows;
    if(allMode){
      const map=new Map();
      for(const s of sites)for(const i of (perSite.get(s.id)?.items||[])){
        if(!map.has(i.id))map.set(i.id,{...i,bySite:{}});
        map.get(i.id).bySite[s.id]=i.quantity;
      }
      rows=[...map.values()].map(r=>{
        const total=sites.reduce((n,s)=>n+(Number(r.bySite[s.id])||0),0);
        const low=r.active===1&&sites.some(s=>r.minimum>0&&(Number(r.bySite[s.id])||0)<r.minimum);
        return {...r,quantity:total,low};
      }).sort((a,b)=>String(a.name).localeCompare(String(b.name)));
    }else rows=(res.items||[]).map(i=>({...i,bySite:{[res.site_id]:i.quantity}}));
    const tracked=rows.filter(i=>i.active&&i.price_book_active);
    const jobRequirements=job?await api('/jobs/'+encodeURIComponent(job)+'/inventory-requirements').catch(()=>[]):[];
    const jobStock=job?await api('/jobs/'+encodeURIComponent(job)+'/inventory-stock').catch(()=>null):null;
    const outCount=rows.filter(i=>Number(i.quantity)<=0).length;
    const lowCount=rows.filter(i=>i.low&&Number(i.quantity)>0).length;
    const badge=i=>Number(i.quantity)<=0?'<span class="stock-out-badge">Out</span>':i.low?'<span class="stock-low">Low</span>':'';
    const currentKey=allMode?'all':String(res.site_id||'');
    const tabHref=s=>'#/inventory?'+safeQuery({site:s,q,...(job?{job}:{})});
    const tabs=res.track_trucks?(sites.length?`<nav class="inv-tabs" aria-label="Stock location">${sites.map(s=>`<a class="inv-tab ${!allMode&&s.id===res.site_id?'on':''}" href="${tabHref(s.id)}" ${!allMode&&s.id===res.site_id?'aria-current="page"':''}>${s.kind==='warehouse'?'Stock room':esc(s.name)}${s.active?'':' (inactive)'}</a>`).join('')}${sites.length>1||isAdmin?`<a class="inv-tab ${allMode?'on':''}" href="${tabHref('all')}" ${allMode?'aria-current="page"':''}>All locations</a>`:''}</nav>`:''):'';
    const actionBtns=`${isAdmin?'<button class="btn inv-act inv-act-receive" data-inv-action="receive">📥 Receive parts</button>':''}<button class="btn inv-act inv-act-scan" id="open-receipt">📷 Scan receipt</button>${isAdmin&&res.track_trucks?'<button class="btn inv-act" data-inv-action="transfer">🚚 Move to truck</button>':''}<button class="btn inv-act" data-inv-action="consume">🔧 Use on job</button>${isAdmin?'<button class="btn inv-act" data-inv-action="adjust">✏️ Fix count</button>':''}<a class="btn inv-act" href="#/inventory/used-list">📋 Used list</a>`;
    const rowActions=i=>`<div class="inv-row-actions">${isAdmin?`<button class="btn ghost sm" data-row-action="receive" data-part="${i.id}">Receive</button>${res.track_trucks?`<button class="btn ghost sm" data-row-action="transfer" data-part="${i.id}">Move</button>`:''}`:''}<button class="btn ghost sm" data-row-action="consume" data-part="${i.id}">Use</button>${isAdmin?`<button class="btn ghost sm" data-part-edit="${i.id}">Edit</button>`:''}</div>`;
    const partCell=i=>`<b>${esc(i.name)}</b><small>${esc(i.sku||i.supplier_sku||'No SKU')}${!i.active?' · Tracking inactive':''}</small>`;
    const table=allMode
      ? `<table class="inv-stock inv-all"><thead><tr><th>Part</th>${sites.map(s=>`<th class="num">${s.kind==='warehouse'?'Stock room':esc(s.name)}</th>`).join('')}<th class="num">Total</th><th>Minimum</th><th></th></tr></thead><tbody>${rows.map(i=>`<tr><td data-label="Part">${partCell(i)}</td>${sites.map(s=>{const v=Number(i.bySite[s.id])||0;return `<td class="num" data-label="${esc(s.kind==='warehouse'?'Stock room':s.name)}"><b class="${v<=0?'inv-zero':''}">${numeric(v)}</b>${v<=0?' <span class="stock-out-badge">Out</span>':i.active===1&&i.minimum>0&&v<i.minimum?' <span class="stock-low">Low</span>':''}</td>`;}).join('')}<td class="num" data-label="Total"><b>${numeric(i.quantity)}</b> ${esc(i.unit||'ea')}</td><td data-label="Minimum">${numeric(i.minimum)}</td><td class="inv-actions-cell">${rowActions(i)}</td></tr>`).join('')||`<tr><td colspan="${sites.length+4}">No matching tracked parts. ${isAdmin?'Use + Track part to get started.':'Ask the office to add parts.'}</td></tr>`}</tbody></table>`
      : `<table class="inv-stock"><thead><tr><th>Part</th><th>On hand</th><th>Minimum</th><th></th></tr></thead><tbody>${rows.map(i=>`<tr><td data-label="Part">${partCell(i)}</td><td data-label="On hand"><b>${numeric(i.quantity)}</b> ${esc(i.unit||'ea')} ${badge(i)}</td><td data-label="Minimum">${numeric(i.minimum)}</td><td class="inv-actions-cell">${rowActions(i)}</td></tr>`).join('')||`<tr><td colspan="4">No matching tracked parts. ${isAdmin?'Use + Track part to get started.':'Ask the office to add parts.'}</td></tr>`}</tbody></table>`;
    let history=res.history||[];
    if(allMode){const seen=new Set();history=[...perSite.values()].flatMap(r=>r.history||[]).filter(h=>!seen.has(h.id)&&seen.add(h.id)).sort((a,b)=>b.id-a.id).slice(0,80);}
    const siteName=id=>sites.find(s=>s.id===id)?.name||'';
    const histLoc=h=>allMode?[h.from_site_id?siteName(h.from_site_id):'',h.to_site_id?siteName(h.to_site_id):''].filter(Boolean).join(' → '):(siteName(h.from_site_id===res.site_id?h.to_site_id:h.from_site_id));
    const histQty=h=>{const out=!allMode&&h.from_site_id===res.site_id;return `<td class="${allMode?'':out?'stock-out':'stock-in'}">${allMode?'':out?'−':'+'}${numeric(h.quantity)}${isAdmin&&h.unit_cost_cents!=null?' · '+money(h.unit_cost_cents)+'/unit':''}</td>`;};
    if(!setApp(`<div class="ops-page inv-page"><div class="ops-title"><div><h1>${isAdmin?'Inventory · Stock room':'Stock room'}</h1>${job?`<p class="muted">Job #${esc(job)} · parts and stock usage</p>`:!sites.length?'<p class="muted">No truck assigned</p>':''}</div><div class="ops-actions">${isAdmin?'<button class="btn blue" id="inv-quick" type="button">⚡ Quick start</button><a class="btn ghost" href="#/inventory/receipt-updates">Price book updates from receipts</a><a class="btn ghost" href="#/trucks">Fleet</a><a class="btn ghost" href="#/operations-modules">Settings</a>':''}${job?`<a class="btn ghost" href="#/jobs/${esc(job)}">Back to job</a>`:''}</div></div>
      <div class="inv-actions" role="group" aria-label="Stock actions">${actionBtns}</div>${tabs}${(res.truck_balances||[]).length?`<div class="card inv-truck-notice" id="truck-balance-notice"><b>Truck stock is turned off, but trucks still show stock:</b> ${res.truck_balances.map(x=>`${esc(x.name)} (${numeric(x.qty)})`).join(", ")}. <button class="btn blue sm" id="return-truck-stock">Move it back to the Stock room</button></div>`:''}
      ${false?`<section class="card ops-truck-info"><span>Assigned: ${esc(activeSite.assigned_techs||'Unassigned')}</span>${activeSite.plate?`<span>Plate: ${esc(activeSite.plate)}</span>`:''}${isAdmin&&activeSite.vehicle_no?`<span>Reveal: ${esc(activeSite.vehicle_no)}</span>`:''}</section>`:''}
      ${sites.length?`<form id="stock-search" class="inv-search"><label>Find part<input name="q" value="${esc(q)}" placeholder="Name or SKU"></label><button class="btn ghost">Search</button></form>`:''}
      ${activeSite?`<div class="ops-stats inv-stats"><div class="card"><span>Parts tracked</span><strong>${rows.length}</strong></div><div class="card"><span>Low stock</span><strong class="${lowCount?'inv-warn':''}">${lowCount}</strong></div><div class="card"><span>Out of stock</span><strong class="${outCount?'inv-bad':''}">${outCount}</strong></div></div>
      <section class="card"><div class="ops-section-title"><h2>Stock room · on hand</h2>${isAdmin?'<button class="btn blue sm" id="track-stock">+ Track part</button>':''}</div>
      <div class="ops-table inv-table">${table}</div></section>
      ${job?`<section class="card" id="job-stock"><h2>Stock used on job #${esc(job)}</h2>${(jobStock?.shortages||[]).map(x=>`<div class="ops-line"><b>${esc(x.name)}</b><span class="stock-low">${x.review_required?'Review historical shortfall':'short'} ${numeric(x.short)}</span></div>`).join('')}${(jobStock?.movements||[]).map(m=>`<div class="ops-line"><b>${esc(m.name)}</b><span>${m.movement_type==='return'?'Returned':'Used'} ${numeric(m.quantity)}${m.document_number?` <small class="muted">from invoice ${esc(m.document_number)}</small>`:(m.note?` <small class="muted">${esc(m.note)}</small>`:'')}</span></div>`).join('')||(!(jobStock?.shortages||[]).length?'<p class="muted">No stock used on this job yet.</p>':'')}${(jobStock?.errors||[]).length?`<p class="stock-low">${jobStock.errors.length} stock update(s) for this job need reconciliation.</p>`:''}</section>`:''}
      ${job?`<section class="card"><h2>Planned parts for job #${esc(job)}</h2>${jobRequirements.map(r=>`<div class="ops-line"><b>${esc(r.name)}</b><span>${numeric(r.quantity)}</span></div>`).join('')||'<p class="muted">No planned parts yet.</p>'}${isAdmin?`<form id="job-requirement" class="ops-inline"><select name="price_book_id" required>${options(tracked,'')}</select><input type="number" name="quantity" min="0" step=".001" placeholder="Qty; 0 removes"><button class="btn ghost">Save requirement</button></form>`:''}</section>`:''}
      ${(res.shortages||[]).length?`<section class="card" id="inv-shortages"><h2>Short from invoices</h2>${res.shortages.map(x=>`<div class="ops-line"><b>${esc(x.name)}</b><span class="stock-low">${x.review_required?'Review historical shortfall':'short'} ${numeric(x.short)}</span><a href="#/inventory?job=${x.job_id}">Job #${x.job_id}</a>${x.document_number?`<small class="muted">from invoice ${esc(x.document_number)}</small>`:''}</div>`).join('')}</section>`:''}
      ${isAdmin&&res.upgrade_review_count? `<section class="card"><h2>Pre-upgrade stock review (${res.upgrade_review_count})</h2><p class="small muted">Historical stock and invoice data were preserved. These items may need a physical count or receipt review; no automatic adjustments were made. Showing up to 200.</p><details><summary>Review historic differences</summary>${(res.upgrade_review||[]).map(x=>`<div class="ops-line"><b>${esc(x.name||x.category)}</b><span>${x.billed_milli==null?'':`Billed ${numeric(x.billed_milli/1000)} · recorded ${numeric((x.ledger_milli||0)/1000)}`}</span>${x.job_id?`<a href="#/jobs/${x.job_id}">${esc(x.job_number||('#'+x.job_id))}</a>`:''}<small>${esc(x.detail)}</small></div>`).join('')}</details></section>`:''}
      ${res.reconcile_errors?`<p class="stock-low">${res.reconcile_errors} invoice stock update(s) failed and need reconciliation.</p>`:''}
      <section class="card"><h2>Movement history${allMode?' · all locations':''}</h2><div class="ops-table"><table><thead><tr><th>Part / action</th><th>Quantity</th><th>Location / job</th><th>Recorded</th></tr></thead><tbody>${history.map(h=>`<tr><td><b>${esc(h.name)}</b><small>${esc(movementLabel[h.movement_type])} ${h.document_number?`<small class="muted">from invoice ${esc(h.document_number)}</small> `:''}${h.note?'· '+esc(h.note):''}</small></td>${histQty(h)}<td>${esc(histLoc(h))}${h.job_id?` <a href="#/jobs/${h.job_id}">Job #${h.job_id}</a>`:''}</td><td>${esc(h.created_at||'')}</td></tr>`).join('')||'<tr><td colspan="4">No stock movements yet.</td></tr>'}</tbody></table></div></section>`:''}</div>`,t))return;
    const go=(s,query)=>{location.hash='#/inventory?'+safeQuery({site:s||'',q:query||'',...(job?{job}:{})});};
    if($('#stock-search'))$('#stock-search').onsubmit=e=>{e.preventDefault();go(currentKey,e.currentTarget.q.value);};
    if($('#track-stock'))$('#track-stock').onclick=()=>trackDialog(null,inventoryPage);
    if($('#inv-quick'))$('#inv-quick').onclick=()=>quickStartDialog(inventoryPage);
    if($('#return-truck-stock'))$('#return-truck-stock').onclick=async()=>{if(!confirm('Move all truck stock back to the Stock room?'))return;try{const r=await post('/inventory/return-truck-stock',{request_key:'truckback-'+Date.now()});toast('Moved '+r.moved+' truck balance(s) back to the Stock room');inventoryPage();}catch(er){toast(er.message);}};
    document.querySelectorAll('[data-part-edit]').forEach(b=>b.onclick=()=>trackDialog(rows.find(i=>i.id===+b.dataset.partEdit),inventoryPage));
    const ctx={sites,res,allMode,activeSite,tracked,rows,job,isAdmin};
    document.querySelectorAll('[data-inv-action]').forEach(b=>b.onclick=()=>movementDialog(b.dataset.invAction,{},ctx));
    document.querySelectorAll('[data-row-action]').forEach(b=>b.onclick=()=>movementDialog(b.dataset.rowAction,{part:+b.dataset.part},ctx));
    if($('#job-requirement'))$('#job-requirement').onsubmit=async e=>{e.preventDefault();const r=e.currentTarget;try{await api('/jobs/'+job+'/inventory-requirements',{method:'PUT',body:{price_book_id:+r.price_book_id.value,quantity:r.quantity.value}});toast('Requirement saved');inventoryPage();}catch(er){toast(er.message);}};
    if($('#open-receipt'))$('#open-receipt').onclick=async()=>{try{const sid=allMode?(sites.find(s=>s.kind==='warehouse')?.id||res.site_id):res.site_id;const full=q||sid!==res.site_id?await api('/inventory?site_id='+sid):res;receiptDialog(sid,full.items.filter(i=>i.active&&i.price_book_active),inventoryPage,sites);}catch(e){toast(e.message);}};
  }
  const jobLabel=j=>[j.job_no||j.job_number||('#'+j.id),j.customer||j.customer_name||'',j.scheduled_start?String(j.scheduled_start).slice(0,10):''].filter(Boolean).join(' · ');
  async function movementDialog(action,prefill,ctx){
    const {sites,res,allMode,tracked,job,isAdmin}=ctx;
    const trucksOn=!!res.track_trucks;
    const usable=sites.filter(s=>s.active);
    const warehouse=sites.find(s=>s.kind==='warehouse');
    const here=allMode?(warehouse?.id||res.site_id):res.site_id;
    const siteOpts=sel=>opt('','Choose location…',sel)+usable.map(s=>opt(s.id,stockLabel(s),sel)).join('');
    const titles={receive:'Receive parts',transfer:'Move to truck',consume:'Use on job',adjust:'Fix count'};
    const submits={receive:'Receive parts',transfer:'Move stock',consume:'Record parts used',adjust:'Save count fix'};
    if(!isAdmin&&action!=='consume')return;
    const part=prefill.part||'';
    const truckDefault=usable.find(s=>s.kind==='truck'&&s.id!==here)?.id||usable.find(s=>s.id!==here)?.id||'';
    const locField=action==='transfer'
      ? `<label>From<select name="from_site" required>${siteOpts(here)}</select></label><label>To<select name="to_site" required>${siteOpts(truckDefault)}</select></label>`
      : `<label>${action==='receive'?'Receive into':action==='consume'?'Take from':'Location'}<select name="site" required>${siteOpts(here)}</select></label>`;
    const d=dialog(`<div class="ops-section-title"><h2>${titles[action]}</h2><button data-close class="btn ghost" type="button">Close</button></div>
      <form class="ops-form inv-move-form" id="inv-move-form">
        ${trucksOn?locField:''}
        <label>Part<select name="price_book_id" required>${options(tracked,part)}</select></label>
        ${action==='adjust'?`<label>Correction<select name="direction"><option value="adjust_in">Count was too low: add</option><option value="adjust_out">Count was too high: subtract</option></select></label>`:''}
        ${action==='consume'&&isAdmin?`<label class="ops-check"><input type="checkbox" name="is_return"> Returning unused parts from this job</label>`:''}
        <label>Quantity<input type="number" name="quantity" min=".001" step=".001" max="1000000" required inputmode="decimal"></label>
        ${action==='consume'?`<label>Job<input type="search" id="inv-job-search" placeholder="Search job # or customer" autocomplete="off"><select name="job_id" required><option value="">Loading jobs…</option></select></label>`:''}
        ${action==='receive'&&isAdmin?'<label>Unit cost (optional)<input type="number" name="unit_cost" min="0" step=".01" inputmode="decimal"></label>':''}
        <label>${action==='adjust'?'Reason (required)':action==='consume'&&isAdmin?'Note (required for returns)':'Reference / note (optional)'}<input name="note" maxlength="500" ${action==='adjust'?'required':''} placeholder="${action==='receive'?'Supplier or receipt #':action==='adjust'?'Why the count changed':'Optional'}"></label>
        <p class="inv-form-error" role="alert" hidden></p>
        <button class="btn blue inv-submit" ${!tracked.length?'disabled':''}>${submits[action]}</button>
        <small>Stock changes in the Stock room on confirmation. Price-book prices are unchanged.</small>
      </form>`);
    d.classList.add('inv-dialog');
    const f=d.querySelector('form'),errBox=d.querySelector('.inv-form-error');
    let key=receiveKey();
    if(action==='transfer'){
      const syncTo=()=>{const from=+f.from_site.value;[...f.to_site.options].forEach(o=>{o.disabled=!!o.value&&+o.value===from;});if(+f.to_site.value===from)f.to_site.value='';};
      f.from_site.onchange=syncTo;syncTo();
    }
    if(action==='consume'){
      const sel=f.job_id;let serial=0;
      const load=async term=>{const n=++serial;try{const r=await api('/jobs?'+safeQuery({limit:60,...(term?{q:term}:{open:1})}));const list=Array.isArray(r)?r:(r.jobs||r.items||[]);if(!d.isConnected||n!==serial)return;const want=sel.value||job;sel.innerHTML=opt('','Choose job…',want)+list.map(j=>opt(j.id,jobLabel(j),want)).join('')+(want&&!list.some(j=>String(j.id)===String(want))?opt(want,'Job #'+want,want):'');}catch(e){sel.innerHTML=opt('','Could not load jobs','');}};
      let timer;d.querySelector('#inv-job-search').oninput=e=>{clearTimeout(timer);timer=setTimeout(()=>load(e.target.value.trim()),250);};
      await load('');
    }
    f.onsubmit=async e=>{
      e.preventDefault();errBox.hidden=true;
      let x=action,from=null,to=null,jobId=null;
      if(action==='adjust')x=f.direction.value;
      if(action==='consume'&&isAdmin&&f.is_return?.checked)x='return';
      if(x==='transfer'){from=+f.from_site.value||null;to=+f.to_site.value||null;if(!from||!to||from===to){errBox.textContent='Choose two different locations.';errBox.hidden=false;return;}}
      else if(['consume','adjust_out'].includes(x))from=trucksOn?(+f.site?.value||null):null;
      else to=trucksOn?(+f.site?.value||null):null;
      if(['consume','return'].includes(x))jobId=f.job_id.value||null;
      const note=f.note.value;
      if(['adjust_in','adjust_out','return'].includes(x)&&!note.trim()){errBox.textContent='Enter a reason.';errBox.hidden=false;return;}
      const body={movement_type:x,price_book_id:+f.price_book_id.value,quantity:f.quantity.value,from_site_id:from,to_site_id:to,job_id:jobId,note,request_key:key,unit_cost:x==='receive'&&isAdmin?(f.unit_cost?.value||null):null};
      const b=f.querySelector('.inv-submit');b.disabled=true;
      try{await post('/inventory/move',body);toast(movementLabel[x]+' recorded');key=receiveKey();d.close();inventoryPage();}
      catch(er){errBox.textContent=er.message;errBox.hidden=false;b.disabled=false;}
    };
  }
  function dialog(html){
    const d=document.createElement('dialog');d.className='ops-dialog';d.innerHTML=html;document.body.append(d);d.showModal();d.addEventListener('close',()=>d.remove());d.querySelector('[data-close]')?.addEventListener('click',()=>d.close());return d;
  }
  async function trackDialog(item,refresh){
    const d=dialog(`<div class="ops-section-title"><h2>${item?'Edit tracked part':'Track a price-book part'}</h2><button data-close class="btn ghost" type="button">Close</button></div>
      <form id="track-form" class="ops-form">${item?`<p><b>${esc(item.name)}</b></p><input name="price_book_id" type="hidden" value="${item.id}">`:'<label>Search price book<input id="part-search" placeholder="Name or SKU"></label><label>Part<select name="price_book_id" required><option value="">Loading…</option></select></label>'}
      <label>Minimum stock per location<input type="number" name="minimum" min="0" step=".001" value="${item?.minimum||0}" required></label><label class="ops-check"><input type="checkbox" name="active" ${!item||item.active?'checked':''}> Active tracking</label>${item?`<label>Supplier part #<input name="supplier_sku" maxlength="120" value="${esc(item.supplier_sku||'')}" placeholder="As printed on supplier receipts"></label><label>Aliases (comma separated)<input name="aliases" maxlength="1000" value="${esc(item.aliases||'')}" placeholder="Other names or receipt descriptions"></label><p class="small muted">Receipt scans match on the supplier part #, aliases and the part name.</p>`:''}<button class="btn blue">Save part</button></form>`);
    const f=d.querySelector('form');
    if(!item){
      let timer,serial=0;const search=async()=>{const n=++serial;try{const a=await api('/inventory/catalog?q='+encodeURIComponent(d.querySelector('#part-search').value));if(d.isConnected&&n===serial)f.price_book_id.innerHTML=options(a,'');}catch(e){toast(e.message);}};
      d.querySelector('#part-search').oninput=()=>{clearTimeout(timer);timer=setTimeout(search,250);};await search();
    }
    f.onsubmit=async e=>{e.preventDefault();try{await post('/inventory/track',{price_book_id:+f.price_book_id.value,minimum:f.minimum.value,active:f.active.checked,...(item&&f.supplier_sku?{supplier_sku:f.supplier_sku.value,aliases:f.aliases.value}:{})});toast('Tracking updated');d.close();refresh();}catch(er){toast(er.message);}};
  }
  let ocrLoading;
  async function loadOCR(){
    if(window.Tesseract)return window.Tesseract;
    if(!ocrLoading)ocrLoading=new Promise((resolve,reject)=>{const s=document.createElement('script');s.src=base+'/vendor/ocr/tesseract.min.js';s.onload=()=>resolve(window.Tesseract);s.onerror=()=>{ocrLoading=null;reject(new Error('Could not load local OCR assets'));};document.head.append(s);});
    return ocrLoading;
  }
  async function receiptDialog(siteId,items,refresh,sites=[]){
    let key=receiptDraft?.site===siteId?receiptDraft.key:receiveKey(),draft=receiptDraft?.site===siteId?receiptDraft:null;
    const isAdmin=admin();
    const d=dialog(`<div class="ops-section-title"><h2>Review inventory receipt</h2><button class="btn ghost" data-close>Close</button></div>
      <p class="small muted">English image OCR runs locally. The original image stays on your device. Confirm every line once; confirming adds the stock at the selected location and updates the price book (supplier, supplier part #, aliases, cost, and new parts).</p>
      <div class="ops-form"><label>Photograph or upload receipt<input type="file" id="receipt-image" accept="image/jpeg,image/png,image/webp"></label>
      <button class="btn blue" id="receipt-scan">Extract text</button><div role="status" id="ocr-state" class="small muted"></div>
      <label>Extracted text (editable)<textarea id="receipt-text" rows="5" placeholder="Scan a receipt or paste its text here">${esc(draft?.text||'')}</textarea></label><button class="btn ghost" id="receipt-parse">Match parts</button>
      <label>Supplier<input id="receipt-supplier" value="${esc(draft?.supplier||'')}" maxlength="120" placeholder="Vendor from the receipt header"></label>
      <label>Receipt reference<input id="receipt-reference" value="${esc(draft?.reference||'')}" maxlength="200"></label>
      ${sites.length>1?`<label>Receive into<select id="receipt-site">${sites.filter(s=>s.active).map(s=>opt(s.id,stockLabel(s),siteId)).join('')}</select></label>`:''}
      <label>For job (optional, kept for reference)<input type="search" id="receipt-job-search" placeholder="Search job # or customer" autocomplete="off"><select id="receipt-job"><option value="">Not for a specific job</option></select></label>
      <div id="receipt-rows"></div><button class="btn ghost" id="receipt-add">+ Add manual line</button><button class="btn blue" id="receipt-post">Confirm and receive stock</button><p class="small muted">Receipts add stock. Parts billed on the job's invoice are taken out of stock by the invoice. Uncheck "Add to stock" for one-off items like a rental or tool.</p><div id="receipt-result" class="small"></div></div>`);
    d.classList.add('inv-receipt','inv-dialog');
    const host=d.querySelector('#receipt-rows'),state=d.querySelector('#ocr-state'),text=d.querySelector('#receipt-text');
    const rowHtml=r=>{const unmatched=!r.price_book_id;return `<div class="receipt-row ${unmatched?'receipt-new':''}"><div class="receipt-source">${esc(r.source||'Manual line')}${r.warning?`<small class="stock-low">${esc(r.warning)}</small>`:''}${r.match_how?`<small>Matched by ${esc(r.match_how)}</small>`:''}${unmatched&&r.suggestion?`<small class="receipt-suggestion" data-suggestion="${esc(r.suggestion.id)}" data-suggestion-name="${esc(r.suggestion.name)}">Did you mean ${esc(r.suggestion.name)}? <button type="button" class="btn ghost sm" data-use-suggestion>Use this part</button></small>`:''}</div><label class="receipt-part">Part<span class="receipt-part-wrap"><select data-part aria-label="Part">${options(items,r.price_book_id||'','Not in price book')}</select><span class="receipt-full-name" data-full-name aria-hidden="true"></span></span></label><label class="ops-check" data-newwrap ${unmatched?'':'hidden'}><input type="checkbox" data-new ${r.add_new===false?'':'checked'}> Add as new part</label><label data-namewrap ${unmatched?'':'hidden'}>New part name<textarea data-name rows="1" maxlength="200">${esc(r.name??r.description??'')}</textarea></label><label>Supplier part #<input data-ssku maxlength="120" value="${esc(r.supplier_sku??'')}"></label><label>Quantity<input data-qty type="number" step=".001" min=".001" max="1000000" value="${esc(r.quantity??'')}"></label><label>Unit cost<input data-cost type="number" min="0" step=".01" value="${esc(r.unit_cost??'')}"></label><label class="ops-check"><input type="checkbox" data-stock ${r.add_to_stock===false?'':'checked'}> Add to stock</label><button type="button" class="btn ghost sm" data-rem>Remove</button></div>`;};
    const readRows=()=>[...host.querySelectorAll('.receipt-row')].map(r=>({source:r.querySelector('.receipt-source').childNodes[0]?.textContent||'',price_book_id:r.querySelector('[data-part]').value,add_new:r.querySelector('[data-new]').checked,name:r.querySelector('[data-name]').value.replace(/[\r\n]+/g,' '),description:r.querySelector('[data-name]').value.replace(/[\r\n]+/g,' '),supplier_sku:r.querySelector('[data-ssku]').value,quantity:r.querySelector('[data-qty]').value,unit_cost:r.querySelector('[data-cost]').value,add_to_stock:r.querySelector('[data-stock]').checked,suggestion:r.querySelector('[data-suggestion]')?{id:r.querySelector('[data-suggestion]').dataset.suggestion,name:r.querySelector('[data-suggestion]').dataset.suggestionName}:null}));
    const storeDraft=()=>{receiptDraft={site:siteId,key,text:text.value,reference:d.querySelector('#receipt-reference').value,supplier:d.querySelector('#receipt-supplier').value,rows:readRows()};};
    const sizeName=el=>{if(el.closest('[hidden]'))return;el.style.height='auto';if(el.scrollHeight)el.style.height=Math.max(42,el.scrollHeight+el.offsetHeight-el.clientHeight)+'px';};
    const syncRow=row=>{
      const sel=row.querySelector('[data-part]'),full=row.querySelector('[data-full-name]');
      full.textContent=sel.selectedOptions[0]?.textContent||'Not in price book';
      sizeName(row.querySelector('[data-name]'));
    };
    const render=rows=>{host.innerHTML=rows.map(rowHtml).join('');host.querySelectorAll('.receipt-row').forEach(syncRow);};
    host.addEventListener('input',e=>{if(e.target.matches('[data-name]'))sizeName(e.target);});
    host.addEventListener('keydown',e=>{if(e.target.matches('[data-name]')&&e.key==='Enter')e.preventDefault();});
    const resizeNames=()=>host.querySelectorAll('[data-name]').forEach(sizeName);
    window.addEventListener('resize',resizeNames);
    d.addEventListener('close',()=>window.removeEventListener('resize',resizeNames));
    render(draft?.rows||[]);
    host.addEventListener('change',e=>{if(e.target.matches('[data-part]')){const row=e.target.closest('.receipt-row');const un=!e.target.value;row.querySelector('[data-newwrap]').hidden=!un;row.querySelector('[data-namewrap]').hidden=!un;row.classList.toggle('receipt-new',un);const sg=row.querySelector('[data-suggestion]');if(sg)sg.hidden=!un;syncRow(row);}});
    const parse=()=>{const r=parseReceipt(text.value,items);if(!d.querySelector('#receipt-reference').value)d.querySelector('#receipt-reference').value=r.reference;if(!d.querySelector('#receipt-supplier').value&&r.supplier)d.querySelector('#receipt-supplier').value=r.supplier;render(r.rows);state.textContent=r.rows.length?r.rows.length+' draft line(s). Review every line.':'No lines confidently detected — add manual lines.';storeDraft();};
    host.addEventListener('click',e=>{if(e.target.matches('[data-rem]'))e.target.closest('.receipt-row').remove();if(e.target.matches('[data-use-suggestion]')){const row=e.target.closest('.receipt-row'),sel=row.querySelector('[data-part]');sel.value=e.target.closest('[data-suggestion]').dataset.suggestion;sel.dispatchEvent(new Event('change',{bubbles:true}));}});
    d.querySelector('#receipt-parse').onclick=parse;
    d.querySelector('#receipt-add').onclick=()=>{if(host.children.length>=20)return toast('Maximum 20 lines per receipt batch');host.insertAdjacentHTML('beforeend',rowHtml({}));syncRow(host.lastElementChild);};
    {
      const sel=d.querySelector('#receipt-job');let serial=0;
      const load=async term=>{const n=++serial;try{const r=await api('/jobs?'+safeQuery({limit:60,...(term?{q:term}:{open:1})}));const list=Array.isArray(r)?r:(r.jobs||r.items||[]);if(!d.isConnected||n!==serial)return;const want=sel.value;sel.innerHTML='<option value="">Not for a specific job</option>'+list.map(j=>opt(j.id,jobLabel(j),want)).join('');}catch(e){}};
      let timer;d.querySelector('#receipt-job-search').oninput=e=>{clearTimeout(timer);timer=setTimeout(()=>load(e.target.value.trim()),250);};
      load('');
    }
    d.querySelector('#receipt-scan').onclick=async()=>{
      const file=d.querySelector('#receipt-image').files[0];if(!file)return toast('Choose a receipt image first');if(file.size>15*1024*1024)return toast('Image exceeds 15 MB');
      const btn=d.querySelector('#receipt-scan');btn.disabled=true;state.textContent='Loading local text recognition…';let worker;
      try{
        const bytes=await file.arrayBuffer(),hash=await crypto.subtle.digest('SHA-256',bytes);
        key='receipt-'+[...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,'0')).join('');
        const T=await loadOCR(),root=location.origin+base+'/vendor/ocr/';
        worker=await T.createWorker('eng',1,{workerPath:root+'worker.min.js',corePath:root+'tesseract-core-lstm.wasm.js',langPath:root,workerBlobURL:false,cacheMethod:'none',logger:m=>{if(d.isConnected)state.textContent=m.status+' '+Math.round((m.progress||0)*100)+'%';}});
        const result=await worker.recognize(file);
        if(d.isConnected){text.value=result.data.text||'';parse();}
      }catch(er){state.textContent='OCR could not read this image. Paste receipt text or add rows manually.';toast(er.message);}finally{if(worker)await worker.terminate().catch(()=>{});if(d.isConnected)btn.disabled=false;}
    };
    d.querySelector('[data-close]').addEventListener('click',storeDraft);
    d.querySelector('#receipt-post').onclick=async()=>{
      const rows=readRows();
      if(!rows.length||rows.length>20||rows.some(r=>(!r.price_book_id&&!r.add_new)||!(Number(r.quantity)>0)))return toast('Every row needs a part (or Add as new part) and a positive quantity.');
      const jobId=d.querySelector('#receipt-job').value;
      if(!confirm('Post '+rows.length+' reviewed line(s)?'))return;
      const btn=d.querySelector('#receipt-post');btn.disabled=true;storeDraft();
      try{
        const res=await post('/inventory/receipt-confirm',{request_key:key,site_id:+(d.querySelector('#receipt-site')?.value||siteId),job_id:jobId?+jobId:null,supplier:d.querySelector('#receipt-supplier').value,reference:d.querySelector('#receipt-reference').value,lines:rows.map(r=>({price_book_id:r.price_book_id?+r.price_book_id:null,add_new:!r.price_book_id&&r.add_new,name:r.name,description:r.description,supplier_sku:r.supplier_sku,quantity:r.quantity,unit_cost:r.unit_cost,add_to_stock:r.add_to_stock}))});
        receiptDraft=null;
        if(res.replayed)toast('This receipt was already applied; nothing was duplicated');
        else toast('Receipt posted'+(res.created?.length?' · '+res.created.length+' new part(s)':'')+(res.updated?.length?' · '+res.updated.length+' part(s) updated':''));
        d.close();refresh();
      }catch(er){toast(er.message);btn.disabled=false;}
    };
  }
  async function dispatchPage(){
    const t=token(),date=qs().get('date')||today(),job=qs().get('job')||'',visit=qs().get('visit')||'';
    const b=await api('/smart-dispatch?'+safeQuery({date,...(job?{job_id:job}:{}),...(visit?{visit_id:visit}:{})}));
    const selected=b.job,rec=b.recommendations||[];
    const stockState={ready:'Stock ready',short:'Stock short',no_truck:'No truck',not_specified:'Parts not specified'};
    if(!setApp(`<div class="ops-page"><div class="ops-title"><div><h1>Smart dispatch</h1><p class="muted">Find available appointments using your schedule and truck stock.</p></div><div class="ops-actions"><a class="btn ghost" href="#/schedule?date=${esc(date)}">Schedule board</a><a class="btn ghost" href="#/operations-modules">Settings</a></div></div>
      <section class="card ops-toolbar"><label>Appointment date<input id="dispatch-date" type="date" min="${today()}" value="${esc(date)}"></label><label>Service queue<select id="dispatch-job"><option value="">Choose job / visit…</option>${b.queue.map(j=>opt(j.id+':'+(j.visit_id||''),[j.job_no,j.customer,j.summary,j.scheduled_start?' · '+j.scheduled_start.slice(0,10):''].filter(Boolean).join(' · '),job+':'+visit)).join('')}</select></label></section>
      ${selected?`<section class="card"><div class="ops-section-title"><div><h2>${esc(selected.customer)}</h2><p>${esc(selected.summary)} · ${selected.duration_min} min · ${esc(selected.priority)}</p>${selected.requested_window?`<p class="stock-low">Requested window: ${esc(selected.requested_window)} — verify manually.</p>`:''}</div><a class="btn ghost" href="#/inventory?job=${selected.id}">Plan parts</a></div>
      <h3>Suggested appointments</h3><p class="small muted">Ranked by skills, available truck stock, drive estimates and scheduled work. Verify travel, customer window and parts before placing.</p><div class="dispatch-results">${rec.map((r,i)=>`<article class="dispatch-option ${i===0?'dispatch-best':''}"><div><div class="dispatch-time">${esc(r.start)} – ${esc(r.end)}</div><b>${esc(r.tech)}</b><small>${esc(r.truck||'No truck')} · ${esc(r.from)}</small></div><div><b>${r.added_drive_min==null?'Unknown travel':'+'+r.added_drive_min+' min added drive'}</b><small>${r.drive_in_min==null?'Unverified':r.drive_in_min+' min to job'} · ${esc(stockState[r.stock]||r.stock)}</small>${r.warnings.map(w=>`<small class="stock-low">${esc(w)}</small>`).join('')}${r.shortages.map(s=>`<small>${esc(s.name)}: ${numeric(s.available)}/${numeric(s.needed)}</small>`).join('')}</div><button class="btn blue" data-dispatch="${i}">Place</button></article>`).join('')||'<div class="ops-empty">No feasible suggested appointment. Try another date or use the manual schedule board.</div>'}</div></section>`:''}
      <section class="card"><h2>Daily technician routes</h2><p class="small muted">Drive estimates are approximate, not traffic-aware. The proposed order never moves a booked appointment.</p>
      <div class="route-cards">${b.routes.map(r=>`<details class="route-card" ${r.conflicts.length?'open':''}><summary><b>${esc(r.tech)}</b><span>${r.route.length} jobs · ${r.drive_min===null?'Unknown travel':r.drive_min+' min est.'} ${r.conflicts.length?'<span class="stock-low">'+r.conflicts.length+' tight gap(s)</span>':''}</span></summary><div class="route-list">${r.route.map(s=>`<a href="#/jobs/${s.id}" class="ops-line"><b>${esc(s.start)} – ${esc(s.end)}</b><span>${esc(s.customer)} · ${esc(s.job_no)}</span></a>`).join('')||'<p class="muted">No remaining appointments.</p>'}${r.conflicts.map(c=>`<p class="stock-low">Between ${esc(c.from)} and ${esc(c.to)}: ${c.gap_min} min gap, ${c.drive_min??'unknown'} min estimated travel.</p>`).join('')}${r.illustrative?`<p class="small muted">Illustrative distance-only route: ${r.illustrative.drive_min} min; existing slots unchanged.</p><p>${r.illustrative.order.map(j=>esc(j.job_no)).join(' → ')}</p>`:''}</div></details>`).join('')}</div></section></div>`,t))return;
    $('#dispatch-date').onchange=e=>{location.hash='#/smart-dispatch?'+safeQuery({date:e.target.value,...(job?{job,visit}:{})});};
    $('#dispatch-job').onchange=e=>{const [id,v]=e.target.value.split(':');location.hash='#/smart-dispatch?'+safeQuery({date,...(id?{job:id,visit:v}:{})});};
    document.querySelectorAll('[data-dispatch]').forEach(btn=>btn.onclick=async()=>{const r=rec[+btn.dataset.dispatch];if(!confirm('Place '+selected.job_no+' with '+r.tech+' on '+r.date+' at '+r.start+'?'+(r.warnings.length?'\n'+r.warnings.join('\n'):'')))return;btn.disabled=true;try{await post('/smart-dispatch/apply',{date:r.date,job_id:selected.id,visit_id:selected.visit_id,tech_id:r.tech_id,start:r.start,confirm:true});invalidate();toast('Appointment placed');location.hash='#/schedule?date='+r.date;}catch(er){toast(er.message);btn.disabled=false;}});
  }
  async function quickStartDialog(refresh){
    const d=dialog('<div class="ops-section-title"><h2>Quick start: most-used truck parts</h2><button data-close class="btn ghost" type="button">Close</button></div><p class="small muted">Ranked by how often each physical part appears on finalized invoices. Equipment, install-material bundles, labor, cranes and charges are left out. Starting quantities stay at 0 until you receive stock.</p><div id="quick-body">Loading…</div>');
    d.classList.add('inv-dialog','inv-quick-dialog');
    let data;
    try{data=await api('/inventory/quick-start');}catch(e){d.querySelector('#quick-body').textContent=e.message;return;}
    const items=data.items||[];
    d.querySelector('#quick-body').innerHTML=`<form id="quick-form"><div class="ops-table"><table class="inv-quick-table"><thead><tr><th></th><th>Part</th><th>Uses</th><th>Unit</th><th>Minimum</th></tr></thead><tbody>${items.map(i=>`<tr class="${i.tracked?'muted':''}"><td><input type="checkbox" data-q="${i.id}" ${i.tracked?'disabled':'checked'} aria-label="Track ${esc(i.name)}"></td><td><b>${esc(i.name)}</b><small>${esc((i.category||'').replace('Price Book > HVAC > ',''))}${i.tracked?' · already tracked':''}</small></td><td>${i.uses}</td><td><select data-unit="${i.id}" ${i.tracked?'disabled':''}>${['ea','ft','lb','bottle'].map(u=>`<option ${u===i.suggested_unit?'selected':''}>${u}</option>`).join('')}</select></td><td><input type="number" data-min="${i.id}" min="1" step="1" value="${i.suggested_minimum}" ${i.tracked?'disabled':''}></td></tr>`).join('')||'<tr><td colspan="5">No parts found.</td></tr>'}</tbody></table></div><div class="ops-inline"><button class="btn blue" ${items.some(i=>!i.tracked)?'':'disabled'}>Track selected parts</button></div></form>`;
    d.querySelector('#quick-form').onsubmit=async e=>{
      e.preventDefault();
      const chosen=[...d.querySelectorAll('[data-q]')].filter(c=>c.checked&&!c.disabled).map(c=>({price_book_id:+c.dataset.q,unit:d.querySelector(`[data-unit="${c.dataset.q}"]`).value,minimum:d.querySelector(`[data-min="${c.dataset.q}"]`).value}));
      if(!chosen.length)return toast('Select at least one part');
      const b=e.target.querySelector('button.blue');b.disabled=true;
      try{const r=await post('/inventory/quick-start',{items:chosen});toast(`Now tracking ${r.added.length} part(s)`+(r.skipped.length?` · ${r.skipped.length} skipped`:''));d.close();refresh();}catch(er){toast(er.message);b.disabled=false;}
    };
  }
  async function receiptUpdatesPage(){
    const t=token();
    if(!admin()){setApp('<div class="card">Office only.</div>',t);return;}
    const r=await api('/inventory/receipt-updates');
    const items=r.items||[];
    const fmt=o=>o?Object.entries(o).filter(([k,v])=>v!==null&&v!==''&&k!=='active').map(([k,v])=>esc(k)+': '+esc(v)).join(', '):'';
    if(!setApp(`<div class="ops-page"><div class="ops-title"><div><h1>Price book updates from receipts</h1><p class="muted">Every automatic price book change made from a scanned or uploaded receipt. Undo restores the old values, or deactivates a part the receipt created.</p></div><a class="btn ghost" href="#/inventory">Inventory</a></div>
      <section class="card"><div class="ops-table"><table class="inv-updates"><thead><tr><th>When</th><th>Part</th><th>Change</th><th>Source</th><th></th></tr></thead><tbody>${items.map(u=>`<tr><td>${esc(u.created_at||'')}</td><td><b>${esc(u.part_name||'')}</b><small>${u.action==='create'?'New part from receipt':'Updated from receipt'}</small></td><td>${u.action==='create'?fmt(u.after):`<small>Before: ${fmt(u.before)||'—'}</small><small>After: ${fmt(u.after)||'—'}</small>`}</td><td>${esc(u.source==='job'?'Job upload':'Inventory scan')}${u.job_id?` · <a href="#/jobs/${u.job_id}">Job ${esc(u.job_number||'#'+u.job_id)}</a>`:''}<small>${esc(u.reference||'')}</small><small>by ${esc(u.actor_name||'')}</small></td><td>${u.undone_at?'<span class="pill">Undone</span>':`<button class="btn ghost sm" data-undo="${u.id}">Undo</button>`}</td></tr>`).join('')||'<tr><td colspan="5">No receipt updates yet.</td></tr>'}</tbody></table></div></section></div>`,t))return;
    document.querySelectorAll('[data-undo]').forEach(b=>b.onclick=async()=>{if(!confirm('Undo this price book change?'))return;b.disabled=true;try{await post('/inventory/receipt-updates/'+b.dataset.undo+'/undo',{});toast('Change undone');receiptUpdatesPage();}catch(e){toast(e.message);b.disabled=false;}});
  }
  let jobOcrLoading;
  async function ocrImage(file){
    if(!window.Tesseract){await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src=base+'/vendor/ocr/tesseract.min.js';s.onload=resolve;s.onerror=()=>reject(new Error('Could not load local OCR assets'));document.head.append(s);});}
    const root=location.origin+base+'/vendor/ocr/';
    const worker=await window.Tesseract.createWorker('eng',1,{workerPath:root+'worker.min.js',corePath:root+'tesseract-core-lstm.wasm.js',langPath:root,workerBlobURL:false,cacheMethod:'none'});
    try{const r=await worker.recognize(file);return r.data.text||'';}finally{await worker.terminate().catch(()=>{});}
  }
  function looksLikeReceipt(text){
    const t=String(text||'');
    const total=/\b(total|amount due|balance due|subtotal)\b/i.test(t);
    const prices=(t.match(/\$?\d[\d,]*\.\d{2}\b/g)||[]).length;
    const vendor=/\b(supply|wholesale|hardware|store|inc|llc|depot|receipt|invoice)\b/i.test(t);
    return total&&prices>=2&&vendor;
  }
  /** Called after a job photo upload. If the image reads as a receipt, show a short review; confirming teaches the price book, links the receipt to the job and adds stock. */
  async function scanJobReceipt(jobId,file,note){
    if(!file||!/^image\/(jpeg|png|webp)$/.test(file.type||''))return null;
    if(file.size>15*1024*1024)return null;
    const tagged=/receipt/i.test(String(note||'')+' '+String(file.name||''));
    let text='';
    try{text=await ocrImage(file);}catch(e){return null;}
    if(!tagged&&!looksLikeReceipt(text))return null;
    const parts=await api('/inventory/receipt-parts');
    const parsed=parseReceipt(text,Array.isArray(parts)?parts:[]);
    const rows=parsed.rows.filter(r=>r.price_book_id||r.description);
    if(!rows.length)return null;
    const bytes=await file.arrayBuffer(),hash=await crypto.subtle.digest('SHA-256',bytes);
    const key='receipt-'+[...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,'0')).join('');
    const list=Array.isArray(parts)?parts:[];
    const d=dialog(`<div class="ops-section-title"><h2>Receipt found on this job</h2><button class="btn ghost" data-close>Skip</button></div>
      <p class="small muted">Supplier: <b>${esc(parsed.supplier||'unknown')}</b>. Confirming updates the price book, links this receipt to the job, and adds tracked or new parts to stock (your truck, then the job's truck, then Main warehouse). Parts billed on the invoice come out of stock later. Uncheck "Add to stock" for one-off items.</p>
      <div id="jr-rows">${rows.map((r,i)=>`<div class="receipt-row" data-i="${i}"><div><b>${esc(r.description||r.source||'Line')}</b><small data-jr-state>Qty ${esc(r.quantity||1)}${r.price_book_id?' · matched':' · new part'}</small>${!r.price_book_id&&r.suggestion?`<small class="receipt-suggestion">Did you mean ${esc(r.suggestion.name)}? <button type="button" class="btn ghost sm" data-jr-use="${i}">Use this part</button></small>`:''}</div><label class="ops-check"><input type="checkbox" data-stock checked> Add to stock</label></div>`).join('')}</div>
      <button class="btn blue" id="jr-post">Confirm receipt</button>`);
    d.querySelectorAll('[data-jr-use]').forEach(btn=>btn.onclick=()=>{const r=rows[+btn.dataset.jrUse];r.price_book_id=r.suggestion.id;btn.closest('.receipt-row').querySelector('[data-jr-state]').textContent='Qty '+(r.quantity||1)+' · '+r.suggestion.name;btn.parentElement.remove();});
    d.classList.add('inv-dialog','inv-receipt');
    return await new Promise(resolve=>{
      d.addEventListener('close',()=>resolve(null),{once:true});
      d.querySelector('#jr-post').onclick=async()=>{
        const lines=rows.map((r,i)=>({price_book_id:r.price_book_id||null,add_new:!r.price_book_id,name:r.description,description:r.description,supplier_sku:r.supplier_sku,quantity:r.quantity||1,unit_cost:r.unit_cost,add_to_stock:d.querySelector(`#jr-rows [data-i="${i}"] [data-stock]`).checked}));
        try{
          const res=await post('/inventory/receipt-learn',{request_key:key,job_id:+jobId,supplier:parsed.supplier||'',reference:parsed.reference||'Job receipt',lines});
          if(res.replayed)toast('Receipt already applied earlier; nothing duplicated');
          else toast(res.stock_skipped?'Receipt saved to price book; inventory tracking is off.':'Receipt saved: '+(res.received||0)+' line(s) added to stock, '+(res.created?.length||0)+' new part(s)');
          d.close();resolve(res);
        }catch(er){toast(er.message);}
      };
    });
  }
  async function usedListPage(){
    const t=token(),isAdmin=admin(),range=qs().get('range')||'restock',from=qs().get('from')||'',to=qs().get('to')||'';
    const res=await api('/inventory/used-list?'+safeQuery({range,from,to}));
    const groups=res.groups||[];
    const label=g=>g.truck?`${esc(g.truck)} · ${esc(g.tech)}`:esc(g.tech);
    const body=groups.map(g=>`<section class="card used-group"><div class="ops-section-title"><h2>${label(g)}</h2><span class="small muted">${g.last_restock?'Last restocked '+esc(String(g.last_restock).slice(0,10)):'Not restocked yet'}${g.from?' · since '+esc(g.from):''}</span></div>
      <div class="ops-table"><table><thead><tr><th>Part</th><th>Qty</th><th>Jobs</th></tr></thead><tbody>${g.parts.map(p=>`<tr><td data-label="Part"><b>${esc(p.name)}</b></td><td data-label="Qty">${numeric(p.qty)} ${esc(p.unit||'ea')}</td><td data-label="Jobs">${p.jobs.map(j=>`<a href="#/jobs/${j.job_id}">${esc(j.job_number)}</a> (${numeric(j.qty)}${j.sources?.length?', '+esc(j.sources.join(', ')):''})`).join(', ')}</td></tr>`).join('')||'<tr><td colspan="3">Nothing used in this period.</td></tr>'}</tbody></table></div>
      <div class="ops-actions used-actions"><button class="btn blue sm" data-restock="${esc(g.key)}">Mark restocked</button>${res.track_trucks&&g.truck_id?`<label class="ops-check"><input type="checkbox" data-load="${esc(g.key)}"> Load from stock room</label>`:''}</div></section>`).join('')||'<section class="card"><p class="muted">No parts used in this period.</p></section>';
    if(!setApp(`<div class="ops-page inv-page used-list"><div class="ops-title"><div><h1>Used list</h1><p class="muted">${isAdmin?'Parts used per truck or tech':'Your parts used'}</p></div><div class="ops-actions"><a class="btn ghost" href="#/inventory">Inventory</a><button class="btn ghost" id="used-print">Print</button></div></div>
      <form class="inv-search used-range" id="used-range"><label>Period<select name="range"><option value="restock" ${range==='restock'?'selected':''}>Since last restock</option><option value="today" ${range==='today'?'selected':''}>Today</option><option value="week" ${range==='week'?'selected':''}>This week</option><option value="custom" ${range==='custom'?'selected':''}>Custom</option></select></label><label>From<input type="date" name="from" value="${esc(from)}"></label><label>To<input type="date" name="to" value="${esc(to)}"></label><button class="btn ghost">Show</button></form>${body}</div>`,t))return;
    $('#used-print').onclick=()=>window.print();
    $('#used-range').onsubmit=e=>{e.preventDefault();const f=e.currentTarget;location.hash='#/inventory/used-list?'+safeQuery({range:f.range.value,from:f.from.value,to:f.to.value});};
    document.querySelectorAll('[data-restock]').forEach(b=>b.onclick=async()=>{const key=b.dataset.restock;const load=!!document.querySelector(`[data-load="${key}"]`)?.checked;if(!confirm('Mark this list restocked? Stock counts are not changed'+(load?', except the optional load from the Stock room.':'')+'.'))return;try{const r=await post('/inventory/used-list/restocked',{group_key:key,load});toast(r.outstanding?.length?`Loaded ${r.loaded?.length||0} part type(s); ${r.outstanding.length} still outstanding.`:'Marked restocked'+(r.loaded?.length?` · loaded ${r.loaded.length} part(s) from the Stock room`:''));usedListPage();}catch(er){toast(er.message);}});
  }
  return {inventoryPage,dispatchPage,modulesPage,receiptUpdatesPage,scanJobReceipt,usedListPage};
}
