import { must, err, audit, one, all } from './core.js';

export async function hasProfileContacts(env) {
  try { await env.DB.prepare('SELECT maintenance_contact_phone FROM customers LIMIT 0').first(); return true; }
  catch (e) { if (/no such column/i.test(String(e?.message || e))) return false; throw e; }
}

const ROLES = ['homeowner', 'tenant', 'maintenance', 'manager', 'none'];
function clean(v, field) {
  if (v == null) return null;
  if (typeof v !== 'string') throw err(field + ' must be a string');
  const s = v.trim();
  if (s.length > 200) throw err(field + ' is too long');
  return s || null;
}

export async function saveProfileContacts(env, actor, a, ctx) {
  must(actor, 'schedule');
  if (!(await hasProfileContacts(env))) throw err('Profile contacts require database migration 0046_customer_profile_contacts.sql', 409);
  const c = await one(env, 'SELECT * FROM customers WHERE id=?', a.id);
  if (!c) throw err('Customer not found', 404);
  const statements = [], changes = {};
  const db = env.DB;
  for (const slot of ['main','tenant','maintenance','manager']) {
    if (a[slot] === undefined) continue;
    const input = a[slot];
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw err(slot + ' must be an object');
    const name = clean(input.name, slot + '.name'), phone = clean(input.phone, slot + '.phone');
    if (phone && !/^[0-9+(). #xX-]+$/.test(phone)) throw err(slot + '.phone is not a valid phone number');
    if (slot === 'main') {
      const role = clean(input.role, 'main.role');
      if (role && !ROLES.includes(role)) throw err('main.role must be homeowner, tenant, maintenance, manager, none or blank');
      changes.main = { from: { name: c.main_contact_name, phone: c.phone, role: c.main_contact_role }, to: { name, phone, role } };
      statements.push(db.prepare('UPDATE customers SET main_contact_name=?, phone=?, main_contact_role=? WHERE id=?').bind(name, phone, role, c.id));
    } else if (slot === 'maintenance') {
      changes.maintenance = { from: { name: c.maintenance_contact_name, phone: c.maintenance_contact_phone }, to: { name, phone } };
      statements.push(db.prepare('UPDATE customers SET maintenance_contact_name=?, maintenance_contact_phone=? WHERE id=?').bind(name, phone, c.id));
    } else {
      const role = slot === 'tenant' ? 'tenant' : 'property_manager';
      let old = null;
      if (input.contact_id != null) {
        old = await one(env, 'SELECT * FROM contacts WHERE id=? AND customer_id=? AND job_id IS NULL AND location_id IS NULL AND role=?', +input.contact_id, c.id, role);
        if (!old) throw err('This contact changed. Reload the customer and try again.', 409);
      }
      changes[slot] = { from: old ? { id: old.id, name: old.name, phone: old.phone, email: old.email, notes: old.notes } : null, to: { name, phone } };
      if (!name && !phone) {
        if (old) {
          if (old.email || old.notes || old.extra_phones) statements.push(db.prepare('UPDATE contacts SET phone=NULL WHERE id=?').bind(old.id));
          else statements.push(db.prepare('DELETE FROM contacts WHERE id=?').bind(old.id));
        }
      } else {
        const fallback = slot === 'tenant' ? 'Tenant' : 'Property manager';
        if (old) statements.push(db.prepare('UPDATE contacts SET name=?, phone=? WHERE id=?').bind(name || fallback, phone, old.id));
        else statements.push(db.prepare('INSERT INTO contacts (customer_id,role,name,phone) VALUES (?,?,?,?)').bind(c.id, role, name || fallback, phone));
      }
    }
  }
  if (!statements.length) throw err('Nothing to update');
  await db.batch(statements);
  await audit(env, actor, ctx, 'customer.update', 'customer', c.id, { profile_contacts: changes });
  return { ok: true };
}
