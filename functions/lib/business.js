import {parseTaxRate} from './validate.js';

const defaults = { city:'Tucson', state:'AZ', area:'', start:'08:00', end:'17:00', radius:75,
  timeZone:'America/Phoenix', tax:0, terms:'', displayName:'' };

export async function business(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key='business_defaults'").first();
  if (!row?.value) return { ...defaults };
  try {
    const parsed = JSON.parse(row.value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...defaults, ...parsed } : { ...defaults };
  } catch {
    return { ...defaults };
  }
}

export async function saveBusiness(env,actor,input) {
  function fail(message,status=400) { throw Object.assign(new Error(message),{status}); }
  if (actor.type!=='user' || actor.role!=='admin') fail('Office administrator required',403);
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Invalid settings payload.');
  const current=await business(env);
  const next={};
  for(const key of Object.keys(defaults)) next[key]=String(input[key]??current[key]).trim();
  next.state=next.state.toUpperCase();
  if(!next.city || next.city.length>80 || !/^[A-Z]{2}$/.test(next.state)) fail('Enter a city and two-letter state.');
  if(next.area.length>200 || next.displayName.length>60) fail('Shorten the company name or service area.');
  const time=/^([01]\d|2[0-3]):[0-5]\d$/;
  if(!time.test(next.start)||!time.test(next.end)||next.start>=next.end) fail('Closing time must follow opening time.');
  next.tax=parseTaxRate(next.tax);
  next.radius=Number(next.radius);
  if(!Number.isInteger(next.radius)||next.radius<30||next.radius>2000) fail('Enter a geofence radius from 30 to 2000 meters.');
  if(!['','Due on receipt','Net 15','Net 30','Net 45','Net 60'].includes(next.terms)) fail('Choose a payment term from the list.');
  if(!next.timeZone || next.timeZone.length>80 || /^[+-]/.test(next.timeZone)) fail('Enter a named time zone.');
  try { new Intl.DateTimeFormat('en',{timeZone:next.timeZone}); }
  catch { fail('Unknown time zone.'); }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO settings(key,value) VALUES ('business_defaults',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(next)),
    env.DB.prepare("INSERT INTO audit_log(actor_type,actor_name,via,action,entity,detail) VALUES ('user',?,'ui','settings.business','settings',?)").bind(actor.email||actor.name||String(actor.id),JSON.stringify(next))
  ]);
  return next;
}
