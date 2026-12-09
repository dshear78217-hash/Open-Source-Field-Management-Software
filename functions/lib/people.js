// Admin pages for users/techs and trucks, customer call/text log, and "assign nearest tech".
import { must, err, audit, one, all, num, actorLabel, aiSuffix, sigOf, getJob, geocode, listTechs } from './core.js';
import { truckPositions } from './trucks.js';
import { jobNo } from './numbers.js';
import { lookupAddress, DEFAULT_RADIUS_M } from './geocode.js';
import { hashPassword, validUsername, normalizeUsername } from './auth.js';

const SKILLS = ['repair', 'maintenance', 'install', 'swamp_cooler', 'water_heater', 'emergency', 'commercial'];
const ROLES = ['admin', 'tech'];
const cleanSkills = s => (Array.isArray(s) ? s : String(s || '').split(',')).map(x => x.trim()).filter(Boolean);
const okColor = c => c == null || c === '' || /^#[0-9a-fA-F]{6}$/.test(c);

// ---------------- users / techs ----------------
export async function listUsers(env, actor) {
  must(actor, 'admin');
  return all(env, 'SELECT u.id,u.email,u.username,u.wex_id,u.name,u.nickname,u.role,u.phone,u.skills,u.color,u.on_schedule,u.active,u.truck_id,t.name truck, CASE WHEN u.password_hash IS NOT NULL AND u.password_hash != \'\' THEN 1 ELSE 0 END AS has_password, CASE WHEN u.photo_r2_key IS NOT NULL OR u.photo_data IS NOT NULL THEN 1 ELSE 0 END AS has_photo, u.photo_at FROM users u LEFT JOIN trucks t ON t.id=u.truck_id ORDER BY u.active DESC, u.role, u.name');
}
async function activeAdmins(env, exceptId) { return (await one(env, "SELECT count(*) n FROM users WHERE role='admin' AND active=1 AND id!=?", exceptId ?? -1)).n; }
function validate(a, partial) {
  if (!partial || a.email !== undefined) { if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(a.email || ''))) throw err('A valid email is required'); }
  if (!partial || a.name !== undefined) { if (!String(a.name || '').trim()) throw err('name is required'); }
  if (a.role !== undefined && !ROLES.includes(a.role)) throw err(`role must be one of ${ROLES.join(', ')}`);
  if (a.color !== undefined && !okColor(a.color)) throw err('color must look like #1A73E8');
  if (a.username !== undefined && a.username !== null && String(a.username).trim() !== '') {
    if (!validUsername(a.username)) throw err('Username must be 2–64 letters, numbers, dots, hyphens or underscores');
  }
  if (a.password) { if (String(a.password).length < 8) throw err('Password must be at least 8 characters'); }
  if (a.nickname !== undefined && a.nickname !== null && String(a.nickname).trim().length > 40) throw err('Nickname must be 40 characters or less');
  const bad = cleanSkills(a.skills).filter(x => !SKILLS.includes(x));
  if (bad.length) throw err(`unknown skill(s): ${bad.join(', ')}. Skills: ${SKILLS.join(', ')}`);
}
const userPublic = env => id => one(env, `SELECT id,email,username,wex_id,name,nickname,role,phone,skills,color,on_schedule,active,truck_id,
  CASE WHEN password_hash IS NOT NULL AND password_hash != '' THEN 1 ELSE 0 END AS has_password FROM users WHERE id=?`, id);

export async function createUser(env, actor, a, ctx) {
  must(actor, 'admin'); a.role = a.role || 'tech'; validate(a, false);
  if (await one(env, 'SELECT id FROM users WHERE email=?', a.email)) throw err('A user with that email already exists', 409);
  const username = a.username != null && String(a.username).trim() !== '' ? validUsername(a.username) : null;
  if (username && await one(env, 'SELECT id FROM users WHERE username=? COLLATE NOCASE', username)) throw err('That username is already taken', 409);
  const onSched = a.on_schedule === undefined ? (a.role === 'tech' ? 1 : 0) : (a.on_schedule ? 1 : 0);
  const pwHash = a.password ? await hashPassword(a.password) : null;
  const nickname = a.nickname != null && String(a.nickname).trim() ? String(a.nickname).trim() : null;
  const r = await env.DB.prepare('INSERT INTO users (email,name,role,phone,skills,color,truck_id,active,on_schedule,username,password_hash,nickname,wex_id) VALUES (?,?,?,?,?,?,?,1,?,?,?,?,?) RETURNING id')
    .bind(a.email.trim(), a.name.trim(), a.role, a.phone ?? null, cleanSkills(a.skills).join(',') || null, a.color || null, a.truck_id ? +a.truck_id : null, onSched, username, pwHash, nickname, String(a.wex_id ?? '').trim() || null).first();
  await audit(env, actor, ctx, 'user.create', 'user', r.id, { email: a.email, role: a.role, on_schedule: onSched, username, nickname, has_password: !!pwHash });
  return userPublic(env)(r.id);
}
export async function updateUser(env, actor, a, ctx) {
  must(actor, 'admin'); validate(a, true);
  const u = await one(env, 'SELECT * FROM users WHERE id=?', a.id);
  if (!u) throw err('User not found', 404);
  const nextRole = a.role ?? u.role, nextActive = a.active === undefined ? u.active : (a.active ? 1 : 0);
  if (u.role === 'admin' && u.active && (nextRole !== 'admin' || !nextActive) && (await activeAdmins(env, u.id)) === 0) throw err('You must keep at least one active office admin', 409);
  if (a.email && a.email !== u.email && await one(env, 'SELECT id FROM users WHERE email=? AND id!=?', a.email, a.id)) throw err('A user with that email already exists', 409);
  const nextUser = a.username === undefined ? u.username : (String(a.username || '').trim() === '' ? null : validUsername(a.username));
  if (a.username !== undefined && a.username !== null && String(a.username).trim() && !nextUser) throw err('Username must be 2–64 letters, numbers, dots, hyphens or underscores');
  if (nextUser && await one(env, 'SELECT id FROM users WHERE username=? COLLATE NOCASE AND id!=?', nextUser, a.id)) throw err('That username is already taken', 409);
  const nextSched = a.on_schedule === undefined ? (u.on_schedule ?? (nextRole === 'tech' ? 1 : 0)) : (a.on_schedule ? 1 : 0);
  const nextHash = a.password ? await hashPassword(a.password) : u.password_hash;
  const nextNick = a.nickname === undefined ? u.nickname : (String(a.nickname || '').trim() || null);
  const nextWex = a.wex_id === undefined ? u.wex_id : (String(a.wex_id ?? '').trim() || null);
  if (nextWex && nextWex !== u.wex_id && await one(env, 'SELECT id FROM users WHERE wex_id=? AND id!=?', nextWex, a.id)) throw err('Another user already has that WEX id', 409);
  await env.DB.prepare('UPDATE users SET email=?,name=?,role=?,phone=?,skills=?,color=?,active=?,truck_id=?,on_schedule=?,username=?,password_hash=?,nickname=?,wex_id=? WHERE id=?').bind(
    a.email ?? u.email, a.name ?? u.name, nextRole, a.phone === undefined ? u.phone : (a.phone || null),
    a.skills === undefined ? u.skills : (cleanSkills(a.skills).join(',') || null), a.color === undefined ? u.color : (a.color || null), nextActive,
    a.truck_id === undefined ? u.truck_id : (a.truck_id ? +a.truck_id : null), nextSched, nextUser, nextHash, nextNick, nextWex, a.id).run();
  const fields = ['email','name','nickname','role','phone','skills','active','truck_id','color','on_schedule','username','wex_id'];
  const changes = fields.filter(k => a[k] !== undefined && String(a[k] ?? '') !== String(u[k] ?? '')).map(k => ({ field: k, from: u[k], to: a[k] }));
  if (a.password) changes.push({ field: 'password', from: u.password_hash ? '(set)' : '(none)', to: '(reset)' });
  await audit(env, actor, ctx, 'user.update', 'user', a.id, { email: a.email ?? u.email, changes });
  return userPublic(env)(a.id);
}

// ---------------- trucks ----------------
export async function createTruck(env, actor, a, ctx) {
  must(actor, 'admin');
  if (!String(a.name || '').trim()) throw err('name is required');
  const r = await env.DB.prepare('INSERT INTO trucks (name,vehicle_no,plate,active) VALUES (?,?,?,1) RETURNING id').bind(a.name.trim(), a.vehicle_no ?? null, a.plate ?? null).first();
  if (a.tech_id) { await env.DB.prepare('UPDATE users SET truck_id=NULL WHERE truck_id=?').bind(r.id).run(); await env.DB.prepare('UPDATE users SET truck_id=? WHERE id=?').bind(r.id, +a.tech_id).run(); }
  await audit(env, actor, ctx, 'truck.create', 'truck', r.id, a);
  return one(env, 'SELECT * FROM trucks WHERE id=?', r.id);
}
export async function saveTruck(env, actor, a, ctx) {
  must(actor, 'admin');
  const t = await one(env, 'SELECT * FROM trucks WHERE id=?', a.id);
  if (!t) throw err('Truck not found', 404);
  await env.DB.prepare('UPDATE trucks SET name=?,vehicle_no=?,plate=?,active=? WHERE id=?').bind(a.name ?? t.name, a.vehicle_no === undefined ? t.vehicle_no : (a.vehicle_no || null),
    a.plate === undefined ? t.plate : (a.plate || null), a.active === undefined ? t.active : (a.active ? 1 : 0), a.id).run();
  if (a.tech_id !== undefined) {
    await env.DB.prepare('UPDATE users SET truck_id=NULL WHERE truck_id=?').bind(a.id).run();
    if (a.tech_id) await env.DB.prepare('UPDATE users SET truck_id=? WHERE id=?').bind(a.id, +a.tech_id).run();
  }
  await audit(env, actor, ctx, 'truck.update', 'truck', a.id, a);
  return one(env, 'SELECT t.*, u.id tech_id, u.name tech FROM trucks t LEFT JOIN users u ON u.truck_id=t.id AND u.active=1 WHERE t.id=?', a.id);
}

// ---------------- call / text log ----------------
export const CONTACT_CHANNELS = ['call', 'text', 'email'];
export async function logContact(env, actor, a, ctx) {
  must(actor, 'schedule');
  const c = await one(env, 'SELECT id FROM customers WHERE id=?', a.customer_id);
  if (!c) throw err('Customer not found', 404);
  const channel = a.channel || 'call', direction = a.direction || 'in';
  if (!CONTACT_CHANNELS.includes(channel)) throw err(`channel must be one of ${CONTACT_CHANNELS.join(', ')}`);
  if (!['in', 'out'].includes(direction)) throw err('direction must be "in" (customer contacted us) or "out" (we contacted them)');
  if (!String(a.body || '').trim()) throw err('body is required: what was said or decided');
  if (a.job_id && !(await one(env, 'SELECT id FROM jobs WHERE id=? AND customer_id=?', a.job_id, a.customer_id))) throw err('job_id does not belong to this customer', 404);
  const body = actor.type === 'agent' ? aiSuffix(String(a.body).trim(), sigOf(actor)) : String(a.body).trim();   // agent entries end with the agent signature
  const r = await env.DB.prepare('INSERT INTO customer_messages (customer_id,job_id,channel,direction,body,created_by) VALUES (?,?,?,?,?,?) RETURNING *').bind(a.customer_id, a.job_id ?? null, channel, direction, body, actorLabel(actor)).first();
  await audit(env, actor, ctx, 'contact.log', 'customer', a.customer_id, { channel, direction, id: r.id });
  return r;
}

// ---------------- nearest tech ----------------
const rad = d => d * Math.PI / 180;
export const miles = (a, b) => { const R = 3958.8, dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng); const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
/** Straight-line ranking of techs for a job: from the truck's current position, else from their most recent job's address. Skills respected (mismatch ranks last). Office confirms; nothing is assigned here. */
export async function nearestTechs(env, actor, { job_id }) {
  must(actor, 'schedule');
  const j = await one(env, 'SELECT j.id,j.job_number,j.type,j.priority,j.scheduled_start,l.lat,l.lng,l.address FROM jobs j LEFT JOIN locations l ON l.id=j.location_id WHERE j.id=?', job_id);
  if (!j) throw err('Job not found', 404);
  if (j.lat == null || j.lng == null) throw err('This job\'s location has no pin yet (latitude/longitude), so distance can\'t be measured. Set the pin on the customer\'s location first.', 409);
  const techs = await listTechs(env, actor);
  const pos = Object.fromEntries((await truckPositions(env)).filter(t => t.lat != null).map(t => [t.truck_id, t]));
  const out = [];
  for (const t of techs) {
    let from = null, source = 'unknown';
    if (t.truck_id && pos[t.truck_id]) { from = pos[t.truck_id]; source = pos[t.truck_id].sample ? 'truck position (sample GPS)' : 'truck GPS'; }
    else {
      const last = await one(env, `SELECT l.lat,l.lng FROM jobs jb JOIN locations l ON l.id=jb.location_id WHERE jb.tech_id=? AND jb.id!=? AND l.lat IS NOT NULL AND jb.status!='canceled'
        ORDER BY jb.scheduled_start DESC LIMIT 1`, t.id, job_id);
      if (last) { from = last; source = 'last job address'; }
    }
    const skills = cleanSkills(t.skills);
    out.push({ tech_id: t.id, name: t.name, has_photo: t.has_photo, distance_mi: from ? Math.round(miles(from, j) * 10) / 10 : null, from: source,
      skill_match: !skills.length || skills.includes(j.type) || (j.type === 'emergency' && skills.includes('repair')) });
  }
  out.sort((a, b) => (b.skill_match - a.skill_match) || ((a.distance_mi ?? 1e9) - (b.distance_mi ?? 1e9)));
  return { job_id, job_no: jobNo(j), address: j.address, items: out, recommended: out.find(x => x.distance_mi != null) || null,
    note: 'Straight-line distance, not drive time. Nothing is assigned until the office presses Schedule.' };
}

// ---------------- geocode on demand ----------------
export async function regeocodeLocation(env, actor, a, ctx) {
  must(actor, 'schedule');
  const l = await one(env, 'SELECT * FROM locations WHERE id=?', a.id);
  if (!l) throw err('Location not found', 404);
  const g = await lookupAddress(env, { address: a.address || l.address, city: a.city || l.city, zip: a.zip || l.zip, state: a.state || l.state });
  if (!g.found) return { id: l.id, found: false, warning: g.warning, lat: l.lat, lng: l.lng };
  const radius = a.geofence_radius_m != null ? Math.max(30, Math.min(2000, +a.geofence_radius_m)) : l.geofence_radius_m;
  await env.DB.prepare('UPDATE locations SET lat=?,lng=?,geofence_radius_m=COALESCE(?,geofence_radius_m) WHERE id=?').bind(g.lat, g.lng, radius ?? null, l.id).run();
  await audit(env, actor, ctx, 'location.geocode', 'location', l.id, { address: l.address, source: g.source, changes: [{ field: 'lat', from: l.lat, to: g.lat }, { field: 'lng', from: l.lng, to: g.lng }] });
  return { id: l.id, found: true, lat: g.lat, lng: g.lng, display_name: g.display_name, source: g.source, geofence_radius_m: radius ?? DEFAULT_RADIUS_M };
}
export async function geocodeAddress(env, actor, a) {
  must(actor, 'read');
  return lookupAddress(env, a);
}
