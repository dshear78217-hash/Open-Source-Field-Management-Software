import {getSchedule,all,one,err,isIsoDay} from './core.js';
import {getWorkQueue} from './wex.js';
import {placeItem} from './visits.js';
import {getSettings,distanceM} from './engine.js';
import {azToday} from './trucks.js';
import {inventoryAdmin,moduleFlags,requireModule} from './inventory.js';

const minute=t=>{const m=String(t||'').match(/(?:T|^)(\d{2}):(\d{2})/);return m?Number(m[1])*60+Number(m[2]):null;};
const time=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
const point=p=>p&&p.lat!==null&&p.lng!==null&&p.lat!==undefined&&p.lng!==undefined&&Number.isFinite(Number(p.lat))&&Number.isFinite(Number(p.lng))&&Math.abs(p.lat)<=90&&Math.abs(p.lng)<=180;
export const travel=(a,b)=>point(a)&&point(b)?Math.ceil(distanceM({lat:+a.lat,lng:+a.lng},{lat:+b.lat,lng:+b.lng})/1000*1.35/38*60):null;
const buffer=(a,b)=>travel(a,b)??30;
const matchSkill=(skills,type)=>{
  const list=String(skills||'').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean);
  return !list.length?'unknown':list.includes(type)||(type==='emergency'&&list.includes('repair'))?'match':'mismatch';
};
const durationOf=j=>Math.min(600,Math.max(15,Math.round(Number(j.duration_min)||90)));
const busy=j=>j.status!=='canceled'&&j.status!=='complete';
function blocks(jobs){
  return jobs.filter(busy).map(j=>({...j,s:minute(j.scheduled_start),e:minute(j.scheduled_end)})).filter(j=>j.s!==null).map(j=>({...j,e:j.e!==null&&j.e>j.s?j.e:j.s+durationOf(j)})).sort((a,b)=>a.s-b.s);
}
function stockFor(requirements,stock,truckId) {
  if(!requirements.length)return {state:'not_specified',shortages:[]};
  if(!truckId)return {state:'no_truck',shortages:requirements.map(r=>({name:r.name,needed:r.quantity_milli/1000,available:0}))};
  const shortages=requirements.flatMap(r=>{
    const on=stock.get(truckId+':'+r.price_book_id)||0;
    return on<r.quantity_milli?[{name:r.name,needed:r.quantity_milli/1000,available:on/1000}]:[];
  });
  return {state:shortages.length?'short':'ready',shortages};
}
/** Pure ranking. Never alters scheduled work. Unknown drive pins use a visible 30-minute placeholder. */
export function recommendInsertions({date,target,techs,requirements=[],stock=new Map(),shop,positions=new Map(),now=Date.now(),windowStart=420,windowEnd=1020}) {
  const duration=durationOf(target),today=new Date(now-7*3600000).toISOString();
  const earliest=date===today.slice(0,10)?Math.max(windowStart,Math.ceil((minute(today)+15)/15)*15):windowStart;
  const locked=target.scheduled_start?minute(target.scheduled_start):null;
  if(target.scheduled_start&&target.scheduled_start.slice(0,10)!==date)return [];
  const out=[];
  for(const tech of techs){
    const existing=blocks((tech.jobs||[]).filter(j=>!(j.id===target.id&&j.visit_id===target.visit_id)));
    const active=existing.some(j=>['at_job','en_route'].includes(j.status));
    // An active job whose scheduled end has passed must not be assumed finished.
    if(date===today.slice(0,10)&&existing.some(j=>['at_job','en_route'].includes(j.status)&&j.e<minute(today)))continue;
    const p=positions.get(tech.truck_id);
    const fresh=date===today.slice(0,10)&&p&&point(p)&&!/(sample|simulat)/i.test(p.source||'')&&Number.isFinite(Date.parse(p.at))&&now-Date.parse(p.at)<=300000&&now-Date.parse(p.at)>=-60000;
    const startPoint=fresh&&!active?p:shop;
    const stockState=stockFor(requirements,stock,tech.truck_id);
    const skill=matchSkill(tech.skills,target.type);
    const options=[];
    for(let s=locked??earliest;s+duration<=windowEnd&&(locked===null||s===locked);s+=15) {
      if(s<earliest)continue;
      const e=s+duration;
      if(existing.some(j=>j.s<e&&j.e>s))continue;
      const prev=existing.filter(j=>j.e<=s).sort((a,b)=>b.e-a.e)[0];
      const next=existing.find(j=>j.s>=e);
      const from=prev||startPoint;
      const to=next||null;
      const inbound=travel(from,target),outbound=to?travel(target,to):0;
      const prevEnd=prev?prev.e:earliest;
      if(prevEnd+buffer(from,target)>s)continue;
      if(next&&e+buffer(target,next)>next.s)continue;
      const direct=next?travel(from,next):0;
      const added=inbound!==null&&outbound!==null&&direct!==null?Math.max(0,inbound+outbound-direct):null;
      const score=(skill==='mismatch'?500:skill==='unknown'?30:0)+(stockState.state==='short'||stockState.state==='no_truck'?280:0)+(added??60)*3+(s-earliest)/12+existing.length*3;
      const warnings=[];
      if(inbound===null||outbound===null)warnings.push('Missing map pin; 30-minute travel assumption');
      if(skill!=='match')warnings.push(skill==='unknown'?'Skills not configured':'Skill mismatch');
      if(stockState.state==='short'||stockState.state==='no_truck')warnings.push('Truck stock does not cover listed requirements');
      options.push({date,start:time(s),end:time(e),duration_min:duration,tech_id:tech.id,tech:tech.name,truck_id:tech.truck_id,truck:tech.truck,skill,stock:stockState.state,shortages:stockState.shortages,
        drive_in_min:inbound,drive_out_min:outbound,added_drive_min:added,from:prev?'Previous appointment':fresh&&!active?'Fresh truck GPS':'Shop',warnings,score});
    }
    options.sort((a,b)=>a.score-b.score||a.start.localeCompare(b.start));
    out.push(...options.slice(0,3));
  }
  return out.sort((a,b)=>a.score-b.score||a.tech_id-b.tech_id||a.start.localeCompare(b.start)).slice(0,30);
}
function sumRoute(jobs, origin){
  let current=origin,total=0,unknown=0;
  for(const j of jobs){const t=travel(current,j);if(t===null)unknown++;else total+=t;current=j;}
  return {drive_min:unknown?null:total,known_drive_min:total,unknown_legs:unknown};
}
export function previewRoute(jobs,shop) {
  const scheduled=blocks(jobs);
  const route=scheduled.map(j=>({id:j.id,visit_id:j.visit_id,job_no:j.job_no,customer:j.customer,start:time(j.s),end:time(j.e),status:j.status,confirmed:!!j.confirmed}));
  const estimate=sumRoute(scheduled,shop);
  const conflicts=[];
  for(let i=1;i<scheduled.length;i++){
    const a=scheduled[i-1],b=scheduled[i],d=travel(a,b),gap=b.s-a.e;
    if(gap<0||(d!==null&&gap<d))conflicts.push({from:a.job_no,to:b.job_no,gap_min:gap,drive_min:d});
  }
  // Only propose a hypothetical distance order; appointment times remain fixed.
  const remaining=scheduled.filter(j=>!j.confirmed&&j.status==='idle'&&point(j));
  const order=[], pool=[...remaining];let current=shop;
  while(pool.length){pool.sort((a,b)=>(travel(current,a)??999)-(travel(current,b)??999));current=pool.shift();order.push(current);}
  const canCompare=point(shop)&&remaining.length>=2&&remaining.length===scheduled.length;
  return {route,...estimate,conflicts,illustrative:canCompare?{order:order.map(j=>({job_no:j.job_no,customer:j.customer})),...sumRoute(order,shop)}:null};
}
const summary=j=>({id:j.id,visit_id:j.visit_id||null,job_no:j.job_no,customer:j.customer,summary:j.summary,type:j.type,priority:j.priority,requested_window:j.requested_window,scheduled_start:j.scheduled_start,duration_min:durationOf(j),address:j.address,do_not_service:!!j.do_not_service});
export async function dispatchBoard(env,a,b) {
  inventoryAdmin(a);await requireModule(env,'dispatch');
  const date=b.date||azToday();
  if(!isIsoDay(date)||date<azToday())throw err('Choose today or a future date',400);
  const [queue,sch,settings]=await Promise.all([getWorkQueue(env,a,{sort:'priority'}),getSchedule(env,a,{date}),getSettings(env)]);
  const techs=sch.techs||[];
  const routes=techs.map(t=>({tech_id:t.id,tech:t.name,truck:t.truck,...previewRoute(t.jobs||[],settings.shop)}));
  const available=(queue.items||[]).slice(0,300);
  if(!b.job_id)return {date,queue:available.map(summary),routes,note:'Estimates use straight-line distance × 1.35 at 38 km/h; appointment times are never moved automatically.'};
  const matches=available.filter(j=>j.id===Number(b.job_id));
  const target=b.visit_id?matches.find(j=>j.visit_id===Number(b.visit_id)):matches.length===1?matches[0]:null;
  if(!target)throw err('Choose an available queue item / visit',409);
  if(target.do_not_service)throw err('This customer is marked Do Not Service; use the normal office workflow',409);
  const flags=await moduleFlags(env);
  const requirements=flags.inventory?await all(env,'SELECT r.*,p.name FROM inventory_job_requirements r JOIN price_book p ON p.id=r.price_book_id WHERE r.job_id=?',target.id):[];
  const inv=flags.inventory?await all(env,'SELECT s.truck_id,b.price_book_id,b.quantity_milli FROM inventory_balances b JOIN inventory_sites s ON s.id=b.site_id JOIN trucks t ON t.id=s.truck_id JOIN inventory_items i ON i.price_book_id=b.price_book_id WHERE t.active=1 AND i.active=1 AND b.price_book_id IN (SELECT price_book_id FROM inventory_job_requirements WHERE job_id=?)',target.id):[];
  const gps=await all(env,'SELECT truck_id,lat,lng,at,source FROM truck_positions');
  const stock=new Map(inv.map(x=>[x.truck_id+':'+x.price_book_id,x.quantity_milli]));
  const positions=new Map(gps.map(x=>[x.truck_id,x]));
  return {date,queue:available.map(summary),routes,job:summary(target),requirements:requirements.map(r=>({price_book_id:r.price_book_id,name:r.name,quantity:r.quantity_milli/1000})),recommendations:recommendInsertions({date,target,techs,requirements,stock,shop:settings.shop,positions}),note:'Drive estimates are approximate, not live traffic. Existing appointments and customer commitments remain fixed. Review before dispatch.'};
}
export async function applyDispatch(env,a,b,ctx) {
  inventoryAdmin(a);await requireModule(env,'dispatch');
  if(b.confirm!==true)throw err('Confirm the proposed appointment first',400);
  // Refresh ranking against current calendar and stock immediately before placement.
  const board=await dispatchBoard(env,a,b);
  const r=board.recommendations?.find(x=>x.tech_id===Number(b.tech_id)&&x.start===b.start);
  if(!r)throw err('That recommendation is no longer available; refresh',409);
  return placeItem(env,a,{job_id:board.job.id,visit_id:board.job.visit_id,date:r.date,start:r.start,tech_id:r.tech_id,duration_min:r.duration_min},ctx);
}
