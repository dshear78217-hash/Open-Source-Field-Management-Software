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

// Freeze pre-upgrade (and disabled-period) quantities. Only the new automatic
// estimate is reversible; manual physical usage is never returned by an invoice edit.
async function resetBaseline(env,jobId,pid) {
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO inventory_invoice_baselines(job_id,price_book_id,billed_milli,manual_credit_milli,through_movement_id)
      SELECT ?1,?2,coalesce(b.billed_milli,0),min(coalesce(b.billed_milli,0),max(0,coalesce(m.manual_milli,0))),
      coalesce((SELECT max(id) FROM inventory_movements),0)
      FROM (SELECT 1) z LEFT JOIN inventory_live_billed b ON b.job_id=?1 AND b.price_book_id=?2
      LEFT JOIN inventory_manual_net m ON m.job_id=?1 AND m.price_book_id=?2
      ON CONFLICT(job_id,price_book_id) DO UPDATE SET billed_milli=excluded.billed_milli,manual_credit_milli=excluded.manual_credit_milli,through_movement_id=excluded.through_movement_id`).bind(jobId,pid),
    env.DB.prepare('UPDATE inventory_shortages SET review_required=1 WHERE job_id=? AND price_book_id=?').bind(jobId,pid)
  ]);
}
const enabledSql=`coalesce((SELECT CASE WHEN json_valid(value) THEN coalesce(json_extract(value,'$.inventory'),1) ELSE 0 END FROM settings WHERE key='operations_modules'),1)<>0`;
async function reconcilePart(env, actor, jobId, pid) {
  const who=await actorId(env,actor);
  if(!who)return {price_book_id:pid,skipped:'no actor'};
  for(let attempt=0;attempt<5;attempt++){
    const {moduleFlags}=await import('./inventory.js');
    const flags=await moduleFlags(env);
    const tracked=await one(env,"SELECT i.active FROM inventory_items i JOIN price_book p ON p.id=i.price_book_id WHERE i.price_book_id=? AND p.kind='part'",pid);
    if(!tracked)return {price_book_id:pid,skipped:'untracked'};
    if(!flags.inventory||!tracked.active){await resetBaseline(env,jobId,pid);return {price_book_id:pid,skipped:'tracking disabled'};}
    const base=await one(env,'SELECT * FROM inventory_invoice_baselines WHERE job_id=? AND price_book_id=?',jobId,pid);
    const cut=base?.through_movement_id||0;
    const lines=await all(env,`SELECT l.qty,d.id doc_id,d.number,d.visit_id FROM line_items l JOIN documents d ON d.id=l.document_id
      WHERE d.job_id=? AND l.price_book_id=? AND ${LIVE} AND l.wex_line_id IS NULL AND l.qty>0 ORDER BY d.id,l.id`,jobId,pid);
    const billed=Math.round(lines.reduce((n,l)=>n+Number(l.qty||0),0)*1000);
    const ledger=await one(env,`SELECT coalesce(max(id),0) revision,
      coalesce(sum(CASE WHEN movement_type IN ('consume','return') AND request_key NOT LIKE 'inv:%' AND request_key NOT LIKE 'inv2:%' THEN CASE WHEN movement_type='consume' THEN quantity_milli ELSE -quantity_milli END ELSE 0 END),0) manual,
      coalesce(sum(CASE WHEN id>? AND request_key LIKE 'inv2:%' THEN CASE WHEN movement_type='consume' THEN quantity_milli WHEN movement_type='return' THEN -quantity_milli ELSE 0 END ELSE 0 END),0) automatic
      FROM inventory_movements WHERE job_id=? AND price_book_id=?`,cut,jobId,pid);
    const manual=Math.max(0,Number(ledger.manual)-(base?.manual_credit_milli||0));
    const automatic=Math.max(0,Number(ledger.automatic));
    const target=Math.max(0,billed-(base?.billed_milli||0)-manual);
    const delta=target-automatic;
    const doc=lines[0]||null;
    const site=await sourceSite(env,jobId,doc?.visit_id);
    const label=doc?`from invoice ${doc.number}`:'invoice lines removed';
    let posted=0;
    // All observed quantities and the movement revision must still match inside the atomic batch.
    const check=env.DB.prepare(`INSERT INTO inventory_write_guard(ok) SELECT CASE WHEN ${enabledSql}
      AND (SELECT active FROM inventory_items WHERE price_book_id=?1)=1
      AND coalesce((SELECT max(id) FROM inventory_movements WHERE job_id=?2 AND price_book_id=?1),0)=?3
      AND coalesce((SELECT billed_milli FROM inventory_live_billed WHERE job_id=?2 AND price_book_id=?1),0)=?4
      AND coalesce((SELECT billed_milli FROM inventory_invoice_baselines WHERE job_id=?2 AND price_book_id=?1),0)=?5
      AND coalesce((SELECT manual_credit_milli FROM inventory_invoice_baselines WHERE job_id=?2 AND price_book_id=?1),0)=?6
      AND coalesce((SELECT through_movement_id FROM inventory_invoice_baselines WHERE job_id=?2 AND price_book_id=?1),0)=?7
      THEN 1 ELSE 0 END`).bind(pid,jobId,ledger.revision,billed,base?.billed_milli||0,base?.manual_credit_milli||0,cut);
    const stmts=[check];
    if(delta>0&&site){
      const avail=Number((await one(env,'SELECT quantity_milli q FROM inventory_balances WHERE site_id=? AND price_book_id=?',site,pid))?.q||0);
      const take=Math.min(delta,Math.max(0,avail));
      if(take>0){
        stmts.push(env.DB.prepare(`INSERT INTO inventory_movements(request_key,price_book_id,movement_type,from_site_id,quantity_milli,job_id,actor_id,note,document_id)
          VALUES(?,?,'consume',?,?,?,?,?,?)`).bind(`inv2:${jobId}:${pid}:${ledger.revision}:c:${site}`,pid,site,take,jobId,who,label,doc?.doc_id||null));
        posted=take;
      }
    }else if(delta<0){
      // Return only previously automatic deductions, and to their original stock sites.
      const sites=await all(env,`SELECT coalesce(from_site_id,to_site_id) site_id,sum(CASE WHEN movement_type='consume' THEN quantity_milli ELSE -quantity_milli END) q
        FROM inventory_movements WHERE job_id=? AND price_book_id=? AND id>? AND request_key LIKE 'inv2:%' AND movement_type IN ('consume','return')
        GROUP BY coalesce(from_site_id,to_site_id) HAVING q>0 ORDER BY max(id) DESC`,jobId,pid,cut);
      let left=-delta;
      for(const x of sites){
        const back=Math.min(left,Number(x.q));if(!back)continue;
        stmts.push(env.DB.prepare(`INSERT INTO inventory_movements(request_key,price_book_id,movement_type,to_site_id,quantity_milli,job_id,actor_id,note,document_id)
          VALUES(?,?,'return',?,?,?,?,?,?)`).bind(`inv2:${jobId}:${pid}:${ledger.revision}:r:${x.site_id}`,pid,x.site_id,back,jobId,who,label+' · returned automatic estimate',doc?.doc_id||null));
        posted-=back;left-=back;if(!left)break;
      }
    }
    const deductedNow=automatic+posted;
    const short=Math.max(0,target-deductedNow);
    if(short>0)stmts.push(env.DB.prepare(`INSERT INTO inventory_shortages(job_id,price_book_id,target_milli,deducted_milli,short_milli,site_id,document_id,review_required,updated_at)
       VALUES(?,?,?,?,?,?,?,0,strftime('%Y-%m-%dT%H:%M:%SZ','now')) ON CONFLICT(job_id,price_book_id) DO UPDATE SET target_milli=excluded.target_milli,deducted_milli=excluded.deducted_milli,short_milli=excluded.short_milli,site_id=excluded.site_id,document_id=excluded.document_id,review_required=0,updated_at=excluded.updated_at`).bind(jobId,pid,target,deductedNow,short,site,doc?.doc_id||null));
    else stmts.push(env.DB.prepare('DELETE FROM inventory_shortages WHERE job_id=? AND price_book_id=? AND review_required=0').bind(jobId,pid));
    if(lines.length)stmts.push(env.DB.prepare('INSERT OR IGNORE INTO inventory_invoice_links(job_id,price_book_id) VALUES(?,?)').bind(jobId,pid));
    stmts.push(env.DB.prepare('DELETE FROM inventory_write_guard'));
    try{
      await env.DB.batch(stmts);
      return {price_book_id:pid,target:target/1000,deducted:deductedNow/1000,posted:posted/1000,short:short/1000};
    }catch(e){
      if(attempt===4||!/(CHECK constraint|UNIQUE|insufficient inventory)/i.test(e.message))throw e;
    }
  }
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
    const rows = await all(env, 'SELECT job_id FROM inventory_shortages WHERE price_book_id=? AND short_milli>0 AND review_required=0', pid);
    for (const r of rows) await reconcileJobStock(env, actor, r.job_id, [pid]);
  } catch { /* never block stock writes */ }
}

export async function jobStockSummary(env, jobId) {
  const shortages = await all(env, `SELECT s.price_book_id, p.name, s.short_milli/1000.0 short, s.review_required, s.target_milli/1000.0 target, s.deducted_milli/1000.0 deducted FROM inventory_shortages s JOIN price_book p ON p.id=s.price_book_id WHERE s.job_id=? AND s.short_milli>0`, jobId);
  const movements = await all(env, `SELECT m.id, m.movement_type, m.quantity_milli/1000.0 quantity, m.note, m.created_at, m.document_id, d.number document_number, p.name FROM inventory_movements m JOIN price_book p ON p.id=m.price_book_id LEFT JOIN documents d ON d.id=m.document_id WHERE m.job_id=? AND m.movement_type IN ('consume','return') ORDER BY m.id DESC LIMIT 100`, jobId);
  const errors = await all(env, 'SELECT id, price_book_id, message, created_at FROM inventory_reconcile_errors WHERE job_id=? AND resolved_at IS NULL ORDER BY id DESC LIMIT 20', jobId);
  return { shortages, movements, errors };
}
