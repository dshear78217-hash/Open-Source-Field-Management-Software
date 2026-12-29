import { must, err, all } from './core.js';
import * as LS from './list-sort.js';

function office(actor) {
  must(actor, 'admin');
  if (actor.auth === 'anon') throw err('Sign in to see payments', 401);
}
function applySort(rows, sorts, sort, fallback = 'newest') {
  const [get, dir] = LS.own(sorts, sort) ? sorts[sort] : sorts[fallback];
  return LS.sortRows(rows, get, dir, sort === 'oldest' ? (a, b) => a.id - b.id : (a, b) => b.id - a.id);
}

export async function listRecordedPayments(env, actor, a = {}) {
  office(actor);
  const range = LS.dateRange(a);
  const c = LS.dayConditions(LS.sqlDay('p.paid_at'), range);
  const w = [], b = [];
  if (c.sql) { w.push(c.sql); b.push(...c.binds); }
  if (LS.given(a.q)) {
    const term = '%' + String(a.q).trim().slice(0, 80) + '%';
    w.push('(c.name LIKE ? OR d.number LIKE ? OR p.reference LIKE ? OR p.method LIKE ?)');
    b.push(term, term, term, term);
  }
  const rows = await all(env, `SELECT p.id, p.document_id, p.amount, coalesce(p.refunded_amount,0) refunded_amount,
      p.amount - coalesce(p.refunded_amount,0) net_amount, p.method, p.reference, p.paid_at, coalesce(p.mode,'live') mode, p.status,
      d.number, c.name customer
    FROM payments p LEFT JOIN documents d ON d.id=p.document_id
    LEFT JOIN customers c ON c.id=coalesce(p.customer_id,d.customer_id)
    ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY p.id DESC`, ...b);
  const sorts = {
    newest: [p => LS.timeKey(p.paid_at), 'desc'],
    oldest: [p => LS.timeKey(p.paid_at), 'asc'],
    amount_desc: [p => +p.net_amount, 'desc'],
    amount_asc: [p => +p.net_amount, 'asc'],
    customer: [p => p.customer, 'asc'],
    method: [p => p.method, 'asc'],
    invoice: [p => p.number, 'asc'],
    status: [p => p.mode === 'test' ? 'test' : (p.refunded_amount > 0 ? 'refunded' : (p.status || 'recorded')), 'asc']
  };
  const live = rows.filter(p => p.mode === 'live');
  return LS.paginate(applySort(rows, sorts, a.sort), a, range, {
    totals: { collected: LS.sumMoney(live, p => p.net_amount), refunded: LS.sumMoney(live, p => p.refunded_amount), live_count: live.length, test_count: rows.length - live.length }
  });
}

export async function listPaymentActivity(env, actor, a = {}) {
  office(actor);
  const range = LS.dateRange(a);
  const sc = LS.dayConditions(LS.sqlDay('s.created_at'), range);
  const ec = LS.dayConditions(LS.sqlDay('e.at'), range);
  const sessions = await all(env, `SELECT s.id, s.document_id, d.number, s.provider, s.amount, s.status, s.wallet, s.mode, s.created_at
    FROM payment_sessions s JOIN documents d ON d.id=s.document_id ${sc.sql ? 'WHERE ' + sc.sql : ''} ORDER BY s.id DESC`, ...sc.binds);
  const events = await all(env, `SELECT e.id, e.provider, e.type, e.mode, e.detail, e.at FROM payment_events e
    ${ec.sql ? 'WHERE ' + ec.sql : ''} ORDER BY e.id DESC`, ...ec.binds);
  const rows = [
    ...sessions.map(x => ({ id: x.id * 2, at: x.created_at, document_id: x.document_id, inv: x.number, provider: x.provider, kind: 'Link ' + x.status, status: x.status, mode: x.mode, wallet: x.wallet, detail: '', amount: x.amount })),
    ...events.map(x => ({ id: x.id * 2 + 1, at: x.at, document_id: null, inv: '', provider: x.provider, kind: x.type, status: x.type, mode: x.mode, wallet: null, detail: x.detail || '', amount: null }))
  ];
  const sorts = {
    newest: [x => LS.timeKey(x.at), 'desc'],
    oldest: [x => LS.timeKey(x.at), 'asc'],
    amount_desc: [x => x.amount == null ? null : +x.amount, 'desc'],
    amount_asc: [x => x.amount == null ? null : +x.amount, 'asc'],
    provider: [x => x.provider, 'asc'],
    status: [x => x.status, 'asc']
  };
  return LS.paginate(applySort(rows, sorts, a.sort), a, range);
}
