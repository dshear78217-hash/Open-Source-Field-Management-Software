// v40.33.0: reconcile stock for tracked parts on a job's customer invoices.
// Never throws to the caller: invoice writes must not fail because of inventory.
import { one, all } from './core.js';

const LIVE = "d.kind='invoice' AND d.status NOT IN ('void','canceled') AND d.wex_id IS NULL";

export async function jobTruckSite(env, jobId, visitId) {
  const room = (await one(env, "SELECT id FROM inventory_sites WHERE kind='warehouse' ORDER BY id LIMIT 1"))?.id || null;
  if (visitId) {
    const v = await one(env, `SELECT s.id FROM job_visit_techs vt JOIN users u ON u.id=vt.user_id JOIN inventory_sites s ON s.truck_id=u.truck_id
      JOIN trucks t ON t.id=u.truck_id AND t.active=1 WHERE vt.visit_id=? ORDER BY vt.user_id LIMIT 1`, visitId);
    if (v) return v.id;
  }
  const vt = await one(env, `SELECT s.id FROM job_visits v JOIN job_visit_techs vt ON vt.visit_id=v.id JOIN users u ON u.id=vt.user_id
    JOIN inventory_sites s ON s.truck_id=u.truck_id JOIN trucks t ON t.id=u.truck_id AND t.active=1 WHERE v.job_id=? AND v.deleted_at IS NULL ORDER BY v.seq DESC, vt.user_id LIMIT 1`, jobId);
  if (vt) return vt.id;
  const j = await one(env, 'SELECT tech_id, truck_id FROM jobs WHERE id=?', jobId);
  if (j?.truck_id) {
    const s = await one(env, 'SELECT s.id FROM inventory_sites s JOIN trucks t ON t.id=s.truck_id AND t.active=1 WHERE s.truck_id=?', j.truck_id);
    if (s) return s.id;
  }
  if (j?.tech_id) {
    const s = await one(env, 'SELECT s.id FROM users u JOIN inventory_sites s ON s.truck_id=u.truck_id JOIN trucks t ON t.id=u.truck_id AND t.active=1 WHERE u.id=?', j.tech_id);
    if (s) return s.id;
  }
  return room;
}

async function sourceSite(env, jobId, visitId) {
  const flags = await one(env, "SELECT value FROM settings WHERE key='operations_modules'");
  let on = false;
  try { on = flags ? JSON.parse(flags.value).track_trucks === true : false; } catch { on = false; }
  if (on) return jobTruckSite(env, jobId, visitId);
  return (await one(env, "SELECT id FROM inventory_sites WHERE kind='warehouse' ORDER BY id LIMIT 1"))?.id || null;
}

async function actorId(env, actor) {
  if (actor?.type === 'user' && actor.id) return actor.id;
  const u = await one(env, "SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1") || await one(env, 'SELECT id FROM users ORDER BY id LIMIT 1');
  return u?.id || null;
}

async function partsForJob(env, jobId, extra = []) {
  const rows = await all(env, `SELECT DISTINCT l.price_book_id id FROM line_items l JOIN documents d ON d.id=l.document_id
    JOIN inventory_items i ON i.price_book_id=l.price_book_id WHERE d.job_id=? AND l.price_book_id IS NOT NULL
    UNION SELECT price_book_id id FROM inventory_invoice_links WHERE job_id=?
    UNION SELECT price_book_id id FROM inventory_shortages WHERE job_id=?`, jobId, jobId, jobId);
  return [...new Set([...rows.map(r => r.id), ...extra.filter(Boolean)])];
}

async function reconcilePart(env, actor, jobId, pid) {
  const tracked = await one(env, "SELECT i.price_book_id FROM inventory_items i JOIN price_book p ON p.id=i.price_book_id WHERE i.price_book_id=? AND i.active=1 AND p.kind='part'", pid);
  const lines = tracked ? await all(env, `SELECT l.qty, d.id doc_id, d.number, d.visit_id FROM line_items l JOIN documents d ON d.id=l.document_id
    WHERE d.job_id=? AND l.price_book_id=? AND ${LIVE} AND l.wex_line_id IS NULL AND l.qty>0`, jobId, pid) : [];
  const target = Math.round(lines.reduce((n, l) => n + Number(l.qty || 0), 0) * 1000);
  if (!lines.length) {
    const linked = await one(env, 'SELECT 1 x FROM inventory_invoice_links WHERE job_id=? AND price_book_id=?', jobId, pid);
    const posted = await one(env, 'SELECT 1 x FROM inventory_movements WHERE job_id=? AND price_book_id=? AND document_id IS NOT NULL LIMIT 1', jobId, pid);
    if (!linked && !posted) {
      await env.DB.prepare('DELETE FROM inventory_shortages WHERE job_id=? AND price_book_id=?').bind(jobId, pid).run();
      return { price_book_id: pid, skipped: 'no invoice lines' };
    }
  }
  const ded = await one(env, `SELECT coalesce(sum(CASE WHEN movement_type='consume' THEN quantity_milli WHEN movement_type='return' THEN -quantity_milli ELSE 0 END),0) q
    FROM inventory_movements WHERE job_id=? AND price_book_id=? AND movement_type IN ('consume','return')`, jobId, pid);
  const deducted = Number(ded?.q || 0);
  if (target > 0) await env.DB.prepare('INSERT OR IGNORE INTO inventory_invoice_links(job_id,price_book_id) VALUES(?,?)').bind(jobId, pid).run();
  const delta = target - deducted;
  const doc = lines[0] || null;
  let site = null, last = null;
  if (delta !== 0) {
    last = await one(env, `SELECT from_site_id, to_site_id FROM inventory_movements WHERE job_id=? AND price_book_id=? AND movement_type IN ('consume','return') ORDER BY id DESC LIMIT 1`, jobId, pid);
    site = await sourceSite(env, jobId, doc?.visit_id);
  }
  const label = doc ? `from invoice ${doc.number}` : 'invoice lines removed';
  let posted = 0, short = 0;
  const who = await actorId(env, actor);
  if (!who) return { price_book_id: pid, skipped: 'no actor' };
  if (delta > 0 && site) {
    const avail = Number((await one(env, 'SELECT quantity_milli q FROM inventory_balances WHERE site_id=? AND price_book_id=?', site, pid))?.q || 0);
    const take = Math.min(delta, Math.max(0, avail));
    short = delta - take;
    if (take > 0) {
      const key = `inv:${jobId}:${pid}:c:${deducted}:${take}`;
      const note = `${label}${short ? ` · short ${short / 1000}` : ''}`;
      try {
        await env.DB.prepare("INSERT INTO inventory_movements(request_key,price_book_id,movement_type,from_site_id,to_site_id,quantity_milli,job_id,actor_id,note,document_id) VALUES(?,?,'consume',?,NULL,?,?,?,?,?)")
          .bind(key, pid, site, take, jobId, who, note, doc?.doc_id || null).run();
        posted = take;
      } catch (e) {
        if (!/UNIQUE/i.test(e.message)) throw e;
      }
    }
  } else if (delta < 0) {
    const back = -delta;
    site = last?.from_site_id || last?.to_site_id || await sourceSite(env, jobId, doc?.visit_id);
    const key = `inv:${jobId}:${pid}:r:${deducted}:${back}`;
    try {
      await env.DB.prepare("INSERT INTO inventory_movements(request_key,price_book_id,movement_type,from_site_id,to_site_id,quantity_milli,job_id,actor_id,note,document_id) VALUES(?,?,'return',NULL,?,?,?,?,?,?)")
        .bind(key, pid, site, back, jobId, who, `${label} · returned`, doc?.doc_id || null).run();
      posted = -back;
    } catch (e) {
      if (!/UNIQUE/i.test(e.message)) throw e;
    }
  }
  const ded2 = await one(env, `SELECT coalesce(sum(CASE WHEN movement_type='consume' THEN quantity_milli WHEN movement_type='return' THEN -quantity_milli ELSE 0 END),0) q
    FROM inventory_movements WHERE job_id=? AND price_book_id=? AND movement_type IN ('consume','return')`, jobId, pid);
  const deductedNow = Number(ded2?.q || 0);
  short = Math.max(0, target - deductedNow);
  if (short > 0) {
    await env.DB.prepare(`INSERT INTO inventory_shortages(job_id,price_book_id,target_milli,deducted_milli,short_milli,site_id,document_id,updated_at) VALUES(?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now'))
      ON CONFLICT(job_id,price_book_id) DO UPDATE SET target_milli=excluded.target_milli,deducted_milli=excluded.deducted_milli,short_milli=excluded.short_milli,site_id=excluded.site_id,document_id=excluded.document_id,updated_at=excluded.updated_at`)
      .bind(jobId, pid, target, deductedNow, short, site, doc?.doc_id || null).run();
  } else {
    await env.DB.prepare('DELETE FROM inventory_shortages WHERE job_id=? AND price_book_id=?').bind(jobId, pid).run();
  }
  return { price_book_id: pid, target: target / 1000, deducted: deductedNow / 1000, posted: posted / 1000, short: short / 1000 };
}

export async function reconcileJobStock(env, actor, jobId, extraParts = []) {
  if (!jobId) return [];
  const out = [];
  try {
    for (const pid of await partsForJob(env, jobId, extraParts)) {
      try { out.push(await reconcilePart(env, actor, jobId, pid)); }
      catch (e) {
        await env.DB.prepare('INSERT INTO inventory_reconcile_errors(job_id,price_book_id,message) VALUES(?,?,?)').bind(jobId, pid, String(e.message).slice(0, 500)).run().catch(() => {});
      }
    }
  } catch (e) {
    await env.DB.prepare('INSERT INTO inventory_reconcile_errors(job_id,message) VALUES(?,?)').bind(jobId, String(e.message).slice(0, 500)).run().catch(() => {});
  }
  return out;
}

export async function reconcileDocumentStock(env, actor, documentId, extraParts = [], knownJobId = null) {
  try {
    const d = knownJobId ? { job_id: knownJobId, kind: 'invoice' } : await one(env, 'SELECT job_id, kind FROM documents WHERE id=?', documentId);
    if (!d?.job_id || d.kind !== 'invoice') return [];
    return await reconcileJobStock(env, actor, d.job_id, extraParts);
  } catch (e) {
    await env.DB.prepare('INSERT INTO inventory_reconcile_errors(document_id,job_id,message) VALUES(?,?,?)').bind(documentId, knownJobId, String(e.message).slice(0, 500)).run().catch(() => {});
    return [];
  }
}

/** After stock is received or transferred in, retry open shortages for that part. */
export async function retryShortages(env, actor, pid) {
  try {
    const rows = await all(env, 'SELECT job_id FROM inventory_shortages WHERE price_book_id=? AND short_milli>0', pid);
    for (const r of rows) await reconcileJobStock(env, actor, r.job_id, [pid]);
  } catch { /* never block stock writes */ }
}

export async function jobStockSummary(env, jobId) {
  const shortages = await all(env, `SELECT s.price_book_id, p.name, s.short_milli/1000.0 short, s.target_milli/1000.0 target, s.deducted_milli/1000.0 deducted FROM inventory_shortages s JOIN price_book p ON p.id=s.price_book_id WHERE s.job_id=? AND s.short_milli>0`, jobId);
  const movements = await all(env, `SELECT m.id, m.movement_type, m.quantity_milli/1000.0 quantity, m.note, m.created_at, m.document_id, d.number document_number, p.name FROM inventory_movements m JOIN price_book p ON p.id=m.price_book_id LEFT JOIN documents d ON d.id=m.document_id WHERE m.job_id=? AND m.movement_type IN ('consume','return') ORDER BY m.id DESC LIMIT 100`, jobId);
  const errors = await all(env, 'SELECT id, price_book_id, message, created_at FROM inventory_reconcile_errors WHERE job_id=? AND resolved_at IS NULL ORDER BY id DESC LIMIT 20', jobId);
  return { shortages, movements, errors };
}
