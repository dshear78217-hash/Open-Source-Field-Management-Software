// Office navigation, search and daily work. Only record IDs are kept in tab history.
const icons = {
 overview:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
 schedule:'M3 5h18v16H3z M7 3v4m10-4v4M3 10h18m-14 5h3m4 0h3',
 jobs:'M3 7h18v13H3z M8 7V4h8v3M3 12h18m-9-1v3',
 customers:'M14 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2 M12 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M16 4q6 3 0 7m1 3q5 0 5 7',
 documents:'M5 3h9l5 5v13H5z M14 3v6h5M9 13h6m-6 4h4',
 proposals:'M4 4h10M4 4v16h16v-9M9 15l1-4 9-9 3 3-9 9z',
 money:'M2 5h20v14H2z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5 12h.1m14 0h.1',
 flags:'M5 22V4q3-3 7 0t7 0v10q-3 3-7 0t-7 0',
 map:'M20 10q0 5-8 12Q4 15 4 10a8 8 0 0 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
 'smart-dispatch':'M3 10 21 3l-7 18-3-8z',
 inventory:'M12 2 2 7v10l10 5 10-5V7zM2 7l10 5 10-5M12 12v10M7 5l10 5',
 settings:'M3 6h6m4 0h8M3 12h12m4 0h2M3 18h3m4 0h11M9 4h4v4H9zM15 10h4v4h-4zM6 16h4v4H6z',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
 agreements:'M20 9a8 8 0 1 0 0 6M20 4v5h-5M12 8v5l3 1'
};
const icon = key => '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="'+icons[key]+'"/></svg>';
const groups = [
 ['Work',['overview','schedule','jobs','smart-dispatch','map']],
 ['Customers',['customers','agreements','flags']],
 ['Billing',['proposals','documents','money']],
 ['Manage',['inventory','settings']]
];
const titles = {flags:'Follow-ups',agreements:'Maintenance',money:'Money',documents:'Invoices'};
const cleanPath = hash => hash.split('?')[0].slice(2) || 'schedule';
const rows = data => Array.isArray(data) ? data : data?.items || [];
const records = {jobs:'Job',documents:'Document',customers:'Customer'};
const status = {idle:'Scheduled',at_job:'On site',complete:'Complete',en_route:'En route',canceled:'Canceled'};
export function officeTools({api,esc,money,setApp,me,active,closeMenu,formatDate,clock}) {
  const key = k => 'office41.'+location.pathname+'.'+me().id+'.'+k;
  const read = (k,local=false) => {
    try { const a=JSON.parse((local?localStorage:sessionStorage).getItem(key(k))); return Array.isArray(a)?a:[]; }
    catch { return []; }
  };
  const save = (k,list,local=false) => {
    try { (local?localStorage:sessionStorage).setItem(key(k),JSON.stringify(list)); } catch {}
  };
  const allowed = id => !['smart-dispatch','inventory'].includes(id) || me().operations_modules?.[id==='inventory'?id:'dispatch'] !== false;
  let pages = {};
  const search = () => {
    if (me()?.role!=='admin' || document.querySelector('dialog[open],.dlg-back,.pbm-back')) return;
    closeMenu();
    const box = document.createElement('dialog');
    box.className='finder';
    box.setAttribute('aria-label','Find records and pages');
    box.innerHTML='<div class="find-input">'+icon('search')+'<input type="search" placeholder="Find a customer, job or invoice" aria-label="Search records" autofocus><button aria-label="Close search" type="button">×</button></div><div class="find-results" aria-live="polite"></div>';
    document.body.append(box);
    const field=box.querySelector('input'), out=box.querySelector('.find-results');
    const link = (href,label,detail='') => '<a href="'+esc(href)+'"><b>'+esc(label)+'</b><small>'+esc(detail)+'</small></a>';
    const section = (name,html) => html ? '<h3>'+name+'</h3>'+html : '';
    const recent = read('recent').filter(h=>/^#\/(jobs|customers|documents)\/\d+$/.test(h));
    let seq=0, timer;
    const update = () => {
      const q=field.value.trim(), id=++seq;
      clearTimeout(timer);
      const pageLinks = Object.values(pages).filter(p=>p.label.toLowerCase().includes(q.toLowerCase())).map(p=>link(p.href,p.label)).join('');
      out.innerHTML=section('Pages',pageLinks)+(q.length<2 ? section('Recent records',recent.map(h=>link(h,records[h.split('/')[1]]+' #'+h.split('/')[2])).join(''))+'<p>Enter at least two characters to find records.</p>':'<p>Searching…</p>');
      if(q.length<2) return;
      timer=setTimeout(async()=>{
        const query=encodeURIComponent(q);
        const data=await Promise.allSettled(['/customers?paged=1&limit=50','/jobs?compact=1&limit=50','/documents?list_view=invoices&list_filter=all&limit=50'].map(path=>api(path+'&q='+query)));
        if (!box.open || id!==seq) return;
        const lists=['customers','jobs','documents'].map((k,i)=>{
          const result=data[i];
          const items=result.status==='fulfilled' ? rows(result.value) : null;
          if (!items) return '<p>Could not load '+k+'.</p>';
          const html=items.slice(0,5).map(r=>link('#/'+k+'/'+r.id,r.name||r.number||r.job_no||r.job_number||records[k]+' #'+r.id,r.customer||r.address||r.phone||'')).join('');
          return section(pages[k].label,html+(items.length>5?link('#/'+k+'?q='+query+(k==='jobs'?'&f=all':''),'All matches →'):''));
        }).join('');
        out.innerHTML=lists+section('Pages',pageLinks)||'<p>No matches. Try a name or record number.</p>';
      },230);
    };
    box.onclose=()=>{ clearTimeout(timer); box.remove(); };
    box.onclick=e=>{if(e.target.closest('a,button'))box.close();};
    box.onkeydown=e=>{if(e.key==='Enter' && e.target===field){e.preventDefault();out.querySelector('a')?.click();}};
    field.oninput=update;
    update();box.showModal();
  };
  window.addEventListener('keydown',e=>{
    if ((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&me()?.role==='admin') { e.preventDefault();search(); }
  });
  window.addEventListener('hashchange',()=>document.querySelector('dialog.finder')?.close());
  function nav(root,links,h,on) {
    if(me().role!=='admin')return;
    pages={};
    for (const [href,title] of [...links,['#/agreements','Maintenance']]) {
      const id=cleanPath(href);
      if(allowed(id))pages[id]={href,label:titles[id]||title};
    }
    const path=h.split('?')[0];
    if(/^#\/(jobs|documents|customers)\/\d+$/.test(path))save('recent',[path,...read('recent').filter(x=>x!==path)].slice(0,6));
    const favorites=read('pinned',true).filter(x=>Object.hasOwn(pages,x));
    const row = id=>{
      const {href,label}=pages[id];
      const current=id==='settings' ? on(href,h)&&!h.startsWith('#/agreements') : on(href,h);
      return '<a href="'+href+'"'+(current?' class="on" aria-current="page"':'')+'>'+icon(id)+label+'</a>';
    };
    root.classList.add('office-nav');
    root.innerHTML='<button class="find-open" type="button">'+icon('search')+'Search <kbd>Ctrl K</kbd></button>'+[['Pinned',favorites],...groups].map(([label,keys])=>{
      const list=keys.filter(k=>pages[k]&&(label==='Pinned'||!favorites.includes(k)));
      return list.length?'<span class="nav-section">'+label+'</span>'+list.map(row).join(''):'';
    }).join('');
    root.querySelector('.find-open').onclick=search;
  }
  async function overview(tok) {
    if(me().role!=='admin')throw new Error('Office sign-in required');
    setApp('<p role="status">Loading today’s work…</p>',tok);
    const d=await api('/dashboard');
    if(!active(tok))return;
    const c=d.counts, inv=d.open_invoices;
    const sections={agenda:'Today’s schedule',attention:'Needs attention',billing:'Billing'};
    const hidden=read('hidden',true);
    const metric=(key,title,n,hint,href)=>'<a class="metric" href="'+href+'"><span>'+icon(key)+title+'</span><strong>'+esc(n||0)+'</strong><small>'+esc(hint)+' →</small></a>';
    const jobs=d.agenda || rows(d.jobs).filter(j=>j.status!=='canceled');
    const done=jobs.filter(j=>j.status==='complete').length;
    const slot=j=>'<a class="agenda-slot" href="#/jobs/'+j.id+'"><time>'+esc(clock(j.scheduled_start)||'—')+'</time><span><b>'+esc(j.customer||j.job_no)+'</b><small>'+esc([j.job_no,j.tech||'Unassigned',j.summary].filter(Boolean).join(' · '))+'</small></span><em class="pill s-'+esc(j.status)+'">'+esc(status[j.status]||j.status)+'</em></a>';
    const task=(href,title,desc)=>'<a class="office-task" href="'+href+'"><span><b>'+esc(title)+'</b><small>'+esc(desc)+'</small></span>›</a>';
    const tasks=[
      ...d.pending_jobs.map(j=>task('#/jobs/'+j.id,'Booking approval',j.customer)),
      ...d.pending_documents.map(j=>task('#/documents/'+j.id,'Draft approval',j.customer)),
      ...d.suggestions.map(j=>task('#/schedule','Review GPS update',j.customer)),
      ...d.flags_due.map(j=>task('#/flags',j.customer,j.note||'Follow-up due')),
      ...d.invoice_prompts.map(j=>task('#/jobs/'+j.id,'Invoice needed',j.customer))
    ];
    const customize=(k,label,checked)=>'<label><input type="checkbox" value="'+k+'" '+(checked?'checked':'')+'> '+esc(label)+'</label>';
    const show=k=>hidden.includes(k)?' hidden':'';
    if(!setApp(`<div class="office-view">
      <header><div><div class="eyebrow">Office overview</div><h1>${esc(formatDate(d.date))}</h1></div>
      <div class="row"><button type="button" class="btn ghost" id="organize">Customize</button><a class="btn ghost" href="#/customers/new?quick=1">+ Customer</a><a class="btn blue" href="#/jobs/new">+ New request</a></div></header>
      <form id="organizer" class="card" hidden><h2>Show on overview</h2><div class="row">${Object.entries(sections).map(([k,t])=>customize(k,t,!hidden.includes(k))).join('')}</div>
      <h2>Pin to the top of navigation</h2><div class="row">${Object.entries(pages).map(([k,p])=>customize('pin-'+k,p.label,read('pinned',true).includes(k))).join('')}</div><button class="btn">Save on this device</button></form>
      <div class="metrics">${metric('schedule','Scheduled',jobs.length,done+' complete','#/schedule')}${metric('jobs','Service queue',c.queue,'Assign work','#/queue')}${metric('flags','Follow-ups',d.flags_due.length===30?'30+':d.flags_due.length,'Due now','#/flags')}${metric('smart-dispatch','Unassigned',jobs.filter(j=>!j.tech_id).length,'Review today','#/schedule')}</div>
      <div class="office-panes"><section class="card"${show('agenda')}><div class="row"><h2>Today’s schedule${me().business?.timeZone==='America/Phoenix'?'':' · AZ'}</h2><span class="sp"></span><a href="#/schedule">View board →</a></div>
      ${jobs.length?'<progress max="'+jobs.length+'" value="'+done+'" aria-label="Completed jobs"></progress><small>'+done+' of '+jobs.length+' complete</small>':''}
      ${jobs.map(slot).join('')||'<p>No jobs scheduled today.</p>'}</section>
      <div><section class="card"${show('attention')}><h2>Needs attention</h2>${tasks.join('')||'<p>No outstanding alerts.</p>'}</section>
      <section class="card"${show('billing')}><h2>Billing</h2>${task('#/documents?f=open',money(inv.amount),inv.n+' open invoices')}${task('#/documents?f=overdue',money(inv.overdue_amount),inv.overdue_n+' overdue')}${task('#/jobs?f=unbilled','Ready to invoice','Completed jobs without invoices')}</section></div></div></div>`,tok))return;
    const form=document.getElementById('organizer');
    document.getElementById('organize').onclick=()=>form.hidden=!form.hidden;
    form.onsubmit=e=>{
      e.preventDefault();
      const values=[...form.querySelectorAll(':checked')].map(x=>x.value);
      save('hidden',Object.keys(sections).filter(k=>!values.includes(k)),true);
      save('pinned',values.filter(k=>k.startsWith('pin-')).map(k=>k.slice(4)),true);
      form.hidden=true;
      window.dispatchEvent(new Event('hashchange'));
    };
  }
  return {nav,overview,search,clearRecent(){save('recent',[]);}};
}
