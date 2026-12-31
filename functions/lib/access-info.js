import { one, all, err, techAssignedToJob, techCanReadJob } from './core.js';
import { phonesIn } from './contact-picker.js';
import { notWexSql } from './wex-notes.js';

export const DEFAULT_FIELDS = [
  {key:'gate_code',label:'Gate code',type:'secret',aliases:['gate code','gate pin','gate'],visibility:'team'},
  {key:'lockbox',label:'Lockbox code',type:'secret',aliases:['lockbox code','lock box code','lockbox','lock box'],visibility:'team'},
  {key:'door_code',label:'Door code',type:'secret',aliases:['door code','door pin','keypad code'],visibility:'team'},
  {key:'access_code',label:'Other access code',type:'secret',aliases:['access code','entry code'],visibility:'team'},
  {key:'tenant_phone',label:'Tenant phone',type:'phone',aliases:['tenant phone','tenant number','resident phone','tenant'],visibility:'team'},
  {key:'access_notes',label:'Access instructions',type:'text',aliases:['access instructions','access notes','parking instructions'],visibility:'team'}
];
const admin = a => a.type==='user' && a.role==='admin';
const requireAdmin = a => { if(!admin(a)) throw err('Office administrator required',403); };
const keyRE = /^[a-z][a-z0-9_]{0,39}$/;
const vis = ['assigned','team','office'];
const types = ['secret','phone','text'];
export async function accessConfig(env, actor) {
  requireAdmin(actor); return config(env);
}
async function config(env) {
  const r = await one(env,"SELECT value FROM settings WHERE key='access_fields'");
  if (!r) return {fields:DEFAULT_FIELDS,team_job_read:true,show_unverified_secrets:false};
  const c=JSON.parse(r.value);
  return {fields:c.fields || DEFAULT_FIELDS,team_job_read:c.team_job_read!==false,show_unverified_secrets:c.show_unverified_secrets===true};
}
export async function saveAccessConfig(env,actor,b) {
  requireAdmin(actor);
  if(!Array.isArray(b.fields)||b.fields.length>40||typeof b.team_job_read!=='boolean') throw err('Invalid configuration',400);
  const keys=new Set();
  const fields=b.fields.map(f=>{
    if(!keyRE.test(f.key)||keys.has(f.key)||!types.includes(f.type)||!vis.includes(f.visibility)||!String(f.label||'').trim()||String(f.label).length>70||!Array.isArray(f.aliases)||f.aliases.length>15) throw err('Invalid field definition',400);
    // Built-in codes may not be reclassified as ordinary text.
    if(DEFAULT_FIELDS.some(d=>d.key===f.key&&d.type==='secret')&&f.type!=='secret') throw err('Code fields must be secret',400);
    keys.add(f.key);
    return {key:f.key,label:String(f.label).trim(),type:f.type,visibility:f.visibility,aliases:f.aliases.map(a=>String(a).trim()).filter(a=>a&&a.length<=70)};
  });
  const c={fields,team_job_read:b.team_job_read,show_unverified_secrets:b.show_unverified_secrets===true};
  await env.DB.prepare("INSERT INTO settings(key,value) VALUES('access_fields',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(c)).run();
  return c;
}
// Label-based extraction; no inference from arbitrary numbers. Multiple values are not silently resolved.
export function extractField(field, notes) {
  const found=new Map();
  for(const n of notes) for(const alias of field.aliases) {
    const escaped=alias.replace(/[.*+?^$${}()|[\]\\]/g,'\\$&');
    const pattern=new RegExp('(?:^|[\\n|;,])\\s*'+escaped+'\\s*(?:[:=]|\\bis\\b)\\s*([^\\n|;,]{1,180})','gi');
    for(const m of String(n.body||'').matchAll(pattern)) {
      let val=m[1].trim();
      if(/\b(?:old|invalid|wrong|changed|previous|not|expired|unknown)\b/i.test(val))continue;
      if(field.type==='secret'&&!/^[#*]?[a-z0-9][a-z0-9#*-]{1,15}$/i.test(val))continue;
      if(field.type==='phone'){const p=phonesIn(val);if(p.length!==1)continue;val=p[0].raw;}
      if(!val||found.has(val))continue;
      found.set(val,{value:val,source:n.source,at:n.at});
    }
  }
  return [...found.values()].slice(0,8);
}
async function job(env, actor,id) {
  if(actor.type!=='user'||(!admin(actor)&&actor.role!=='tech'))throw err('People only',403);
  const j=await one(env,'SELECT j.id,j.customer_id,j.location_id,j.access_code,j.access_notes,j.tenant_phone,l.gate_code,l.access_code loc_code,l.access_notes loc_notes FROM jobs j LEFT JOIN locations l ON l.id=j.location_id WHERE j.id=?',id);
  if(!j)throw err('Job not found',404);
  if(!admin(actor)&&!(await techCanReadJob(env,actor,id)))throw err('Not your job',403);
  return j;
}
export async function jobAccess(env,actor,{id}) {
  const j=await job(env,actor,id), c=await config(env), assigned=admin(actor)||await techAssignedToJob(env,actor,id);
  const values=await all(env,'SELECT field_key,value,job_id,updated_at FROM access_values WHERE job_id=? OR location_id=? ORDER BY job_id IS NOT NULL DESC',id,j.location_id);
  const notes=await all(env,"SELECT n.body,n.created_at at,'job note' source FROM notes n WHERE n.job_id=? AND n.deleted_at IS NULL"+await notWexSql(env)+" ORDER BY n.created_at DESC LIMIT 100",id);
  notes.push(...await all(env,"SELECT notes body,updated_at at,'visit note' source FROM job_visits WHERE job_id=? AND deleted_at IS NULL AND notes IS NOT NULL ORDER BY updated_at DESC LIMIT 50",id));
  // Location history, never codes from some other property belonging to the same customer.
  if(j.location_id){
    notes.push(...await all(env,"SELECT n.body,n.created_at at,'previous job note' source FROM notes n JOIN jobs h ON h.id=n.job_id WHERE h.location_id=? AND h.id<>? AND n.deleted_at IS NULL"+await notWexSql(env)+" ORDER BY n.created_at DESC LIMIT 100",j.location_id,id));
    notes.push(...await all(env,"SELECT v.notes body,v.updated_at at,'previous visit note' source FROM job_visits v JOIN jobs h ON h.id=v.job_id WHERE h.location_id=? AND h.id<>? AND v.deleted_at IS NULL AND v.notes IS NOT NULL ORDER BY v.updated_at DESC LIMIT 50",j.location_id,id));
    notes.push(...await all(env,"SELECT n.body,n.created_at at,'property customer note' source FROM notes n WHERE n.customer_id=? AND n.location_id=? AND n.type='customer' AND n.deleted_at IS NULL"+await notWexSql(env)+" ORDER BY n.created_at DESC LIMIT 50",j.customer_id,j.location_id));
  }
  if(j.access_notes)notes.push({body:j.access_notes,source:'job instructions'});
  if(j.loc_notes)notes.push({body:j.loc_notes,source:'location instructions'});
  const existing={gate_code:j.gate_code,access_code:j.access_code||j.loc_code,tenant_phone:j.tenant_phone,access_notes:j.access_notes||j.loc_notes};
  return {fields:c.fields.filter(f=>admin(actor)||f.visibility==='team'||(f.visibility==='assigned'&&assigned)).map(f=>{
    const v=values.find(x=>x.field_key===f.key);
    const saved=v?.value??existing[f.key]??null;
    const candidates=extractField(f,notes);
    return {...f,value:saved,source:v?(v.job_id?'job':'location'):saved?'existing record':null,
      candidates:admin(actor)||f.type!=='secret'||c.show_unverified_secrets?candidates:[],requires_review:f.type==='secret'&&candidates.length>0&&!saved,conflict:candidates.length>1};
  }),location_available:!!j.location_id};
}
export async function setJobAccess(env,actor,{id,...b}) {
  requireAdmin(actor);const j=await job(env,actor,id),c=await config(env);
  const f=c.fields.find(f=>f.key===b.field_key);
  if(!f||!['job','location'].includes(b.scope)||typeof b.value!=='string'||b.value.length>1000)throw err('Invalid field value',400);
  const field=b.scope==='job'?'job_id':'location_id', scopeId=b.scope==='job'?id:j.location_id;
  if(!scopeId)throw err('No service location',400);
  const val=b.value.trim();
  if(!val){await env.DB.prepare('DELETE FROM access_values WHERE '+field+'=? AND field_key=?').bind(scopeId,f.key).run();}
  else {
    if(f.type==='phone'&&phonesIn(val).length!==1)throw err('Enter a phone number',400);
    await env.DB.prepare('INSERT INTO access_values('+field+',field_key,value,updated_by) VALUES(?,?,?,?) ON CONFLICT('+field+',field_key) WHERE '+field+" IS NOT NULL DO UPDATE SET value=excluded.value,updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')").bind(scopeId,f.key,val,actor.email||actor.name).run();
  }
  return {ok:true};
}

export async function uiLayout(env) {
  const r = await one(env, "SELECT value FROM settings WHERE key='ui_layout'");
  const v = String(r?.value || '').trim().toLowerCase();
  return v === 'classic' ? 'classic' : 'new';
}
export async function saveUiLayout(env, actor, b) {
  requireAdmin(actor);
  const v = String(b?.layout || '').trim().toLowerCase();
  if (v !== 'classic' && v !== 'new') throw err('Layout must be classic or new', 400);
  await env.DB.prepare("INSERT INTO settings(key,value) VALUES('ui_layout',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(v).run();
  return { layout: v };
}
