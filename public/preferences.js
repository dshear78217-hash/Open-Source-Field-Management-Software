export function clockText(timeZone, date = new Date()) {
  return date.toLocaleTimeString('en-US', { timeZone, hour:'numeric', minute:'2-digit', timeZoneName:'short' });
}

export function officeSettings({el,company,esc,api,update,admin}) {
  const groups=[
    ['Company and scheduling',['colors','tech-order','on-call','agreements','automation','trucks','operations-modules']],
    ['People and communication',['users','time','email','chat']],
    ['Services and billing',['pricebook','checklists','payments','money','quickbooks']],
    ['Access and integrations',['agents','webhooks','activity','callbacks']],
    ['Device preferences and data',[]]
  ];
  const cards=[...el.querySelectorAll(':scope > .card,.setcard')];
  const wrap=document.createElement('div');
  wrap.className='settings-sections';
  el.append(wrap);
  const sections=groups.map(([name])=>{
    const section=document.createElement('section');
    section.innerHTML='<h2>'+name+'</h2><div class="grid g2"></div>';
    wrap.append(section);
    return section;
  });
  for (const card of cards) {
    const path=card.getAttribute('href')?.slice(2);
    const ix=groups.findIndex(g=>g[1].includes(path));
    const group=ix>=0?ix:card.querySelector('#access-settings')?3:4;
    sections[group].querySelector('.grid').append(card);
  }
  if(admin) {
    const details=document.createElement('details');
    details.className='card defaults';
    const options=(list,k)=>list.map(opt=>'<option value="'+esc(opt)+'" '+(company[k]===opt?'selected':'')+'>'+esc(opt||'None')+'</option>').join('');
    const field=(label,k,type='text',attrs='')=>'<label>'+label+'<input name="'+k+'" type="'+type+'" value="'+esc(company[k])+'" '+attrs+'></label>';
    const localZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
    const zones=[...new Set(['America/Phoenix','America/Los_Angeles','America/Denver','America/Chicago','America/New_York','America/Anchorage','Pacific/Honolulu','UTC',localZone,company.timeZone,...(Intl.supportedValuesOf?.('timeZone') || [])])];
    const clock=document.createElement('form');
    clock.className='card clock-settings';
    clock.id='clock-settings';
    clock.innerHTML=`<div class="row">
      <label>Clock time zone<select required name="timeZone">${options(zones,'timeZone')}</select></label>
      <output id="zone-example" aria-label="Preview"></output>
      <button type="button" class="btn ghost" id="use-local">Use device time zone</button>
      <button class="btn">Save clock</button>
    </div>
    <p class="small muted">Sets the clock and activity times for the whole team. Appointments and report dates stay on Arizona time.</p>
    <span role="status"></span>`;
    details.innerHTML=`<summary>Company defaults</summary>
    <form id="business-form">
    <h3>Workspace</h3><div class="f">
    ${field('Name shown in the app','displayName','text','maxlength="60"')}
    ${field('Service area','area','text','maxlength="200"')}
    ${field('Default city','city','text','required maxlength="80"')}
    ${field('State','state','text','required maxlength="2" pattern="[A-Za-z]{2}"')}
    ${field('Geofence in meters','radius','number','required min="30" max="2000"')}</div>
    <h3>Dispatch hours</h3><p class="small muted">Appointments use Arizona time. Hours appear on the schedule for reference.</p>
    <div class="f">${field('Opens','start','time','required')}${field('Closes','end','time','required')}
    </div>
    <h3>New billing documents</h3><div class="f">${field('Default tax (%)','tax','number','required step="0.001" min="0" max="25"')}
    <label>Invoice payment terms<select name="terms">${options(['','Due on receipt','Net 15','Net 30','Net 45','Net 60'],'terms')}</select></label></div>
    <div class="row"><button class="btn">Save defaults</button><span role="status"></span></div></form>`;
    sections[0].querySelector('h2').after(clock,details);
    const zone=clock.elements.timeZone;
    function preview(){
      clock.querySelector('#zone-example').textContent=clockText(zone.value);
      clock.querySelector('[role=status]').textContent='';
    }
    zone.onchange=preview;
    preview();
    clock.querySelector('#use-local').onclick=()=>{zone.value=localZone;preview();};
    const defaultsForm=details.querySelector('form');
    for (const form of [clock,defaultsForm]) {
      form.onsubmit=async e=>{
        e.preventDefault();
        const status=form.querySelector('[role=status]');
        const body=Object.fromEntries(new FormData(form));
        const buttons=sections[0].querySelectorAll('#business-form button,#clock-settings button');
        buttons.forEach(btn=>btn.disabled=true);
        status.textContent='Saving…';
        try {
          const config=await api('/settings/business',{method:'PUT',body});
          update(config);
          status.textContent=form===clock ? 'Clock saved for '+config.timeZone+'.' : 'Company defaults saved.';
        } catch(err){status.textContent=err.message;}
        finally {buttons.forEach(btn=>btn.disabled=false);}
      };
    }
  }
  el.querySelector('#find-setting').oninput=e=>{
    const q=e.target.value.trim().toLowerCase().replace('timezone','time zone');
    for(const section of sections) {
      const matches=section.querySelector('h2').textContent.toLowerCase().includes(q);
      const all=[...section.querySelectorAll('.card')];
      for(const item of all) {
        const label=item.id==='clock-settings' ? 'Clock time zone use device time '+item.elements.timeZone.value : item.classList.contains('defaults') ? [...item.querySelectorAll('summary,h3,label')].map(x=>x.firstChild.textContent).join(' ') : item.textContent;
        item.hidden=!matches && !label.toLowerCase().includes(q);
      }
      section.hidden=all.every(c=>c.hidden);
    }
    el.querySelector('#no-settings').hidden=sections.some(s=>!s.hidden);
  };
}
