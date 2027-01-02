import { officeSettings, clockText } from './preferences.js?v=41.0.1';
import { officeTools } from './office.js?v=41.0.1';
import { recovery, purgeExpiredDrafts } from './recovery.js?v=41.0.1';
import { customerNavigateChoice } from './navigate.js?v=41.0.1';
let drafts;
import { operationsUI } from './operations-ui.js?v=41.0.1';
import { BRAND } from './brand.js?v=41.0.1';
import { listControl, phoenixDay, phoenixTime, changeHash, resolveRange, DATE_OPTIONS, compareJobs, jobWorkDay, jobSortLabel, saveJobSort } from './list-controls.js?v=41.0.1';
// FSM — dependency-free single-page app. Talks to /api/v1 (same API the AI agents use).
const UI_LAYOUT_KEY = 'fsm-ui-layout';
const SCHED_COLW_KEY = 'fsm-sched-colw';
function userLayoutPref() { const v = localStorage[UI_LAYOUT_KEY]; return v === 'classic' || v === 'new' ? v : ''; }
function companyLayout() { return ME?.ui_layout === 'classic' ? 'classic' : 'new'; }
function activeLayout() { return userLayoutPref() || companyLayout(); }
const isNewLayout = () => activeLayout() === 'new';
function applyLayout() {
  const mode = activeLayout();
  document.documentElement.dataset.layout = mode;
  document.body.classList.toggle('layout-new', mode === 'new');
}
function savedColWidth() { const n = +localStorage[SCHED_COLW_KEY]; return n >= 130 && n <= 280 ? n : 0; }
const QUEUE_SORT_KEY = 'fsm-sort-queue-v2';
const QUEUE_SORTS = ['work_desc', 'work_asc', 'priority'];
const BASE = location.pathname.startsWith('/customfsm') ? '/customfsm' : location.pathname.startsWith('/fsm') ? '/fsm' : '';
const appOrigin = () => location.origin + BASE;
const DUE_TODAY = 'Due Today';  // built-in lane for dated jobs with no tech — not the WEX staff user of a similar name
const $ = s => document.querySelector(s);

/** Job-type colors live in CSS (:root --jt-*). This map is the single JS index for those keys. */
const TYPE_CATALOG_UI = [
  ['service', 'Service call', 'SERVICE CALL'], ['emergency', 'Emergency call', 'EMERGENCY CALL'], ['overtime', 'Overtime call', 'OVERTIME CALL'],
  ['maintenance', 'Maintenance', 'MAINTENANCE'], ['install', 'Install', 'INSTALL'], ['proposal', 'Estimate / proposal', 'PROPOSAL'], ['warranty', 'Warranty', 'WARRANTY'],
  ['followup', 'Follow-up / recheck', 'FOLLOW UP'], ['oncall', 'On call', 'ON CALL'], ['checkup', 'System checkup', 'SYSTEM CHECKUP'],
  ['switchover', 'System switchover', 'SYSTEM SWITCHOVER'], ['callback', 'Callback', 'CALLBACK'], ['swamp', 'Swamp cooler', 'SWAMP COOLER'], ['water', 'Water heater', 'WATER HEATER'],
  ['return_with_part', 'Return with part', 'RETURN WITH PART'], ['measure_duct', 'Measure duct', 'MEASURE DUCT'],
  // v40.30.2: WEX job types kept as labels. Filter-only entries (job type filter); not offered as visit types.
  ['cancelled', 'Cancelled', 'CANCELLED'], ['no_charge', 'No charge', 'NO CHARGE'], ['low_priority', 'Low priority', 'LOW PRIORITY'], ['portable_pickup', 'Portable pickup', 'PORTABLE PICKUP']
];
const JOB_TYPES_UI = TYPE_CATALOG_UI.filter(t => t[0] !== 'return_with_part'); // back-compat alias (includes Callback for display)
// Callback is a visit type and (v40.22) a job type. On call is a schedule indicator (Settings → On-call schedule), not a job or visit type.
const WEX_LABEL_ONLY_UI = ['cancelled', 'no_charge', 'low_priority', 'portable_pickup'];
const JOB_CREATE_UI = TYPE_CATALOG_UI.filter(t => t[0] !== 'oncall' && !WEX_LABEL_ONLY_UI.includes(t[0]));
const VISIT_TYPES_UI = TYPE_CATALOG_UI.filter(t => t[0] !== 'oncall' && !WEX_LABEL_ONLY_UI.includes(t[0]));
function jobTypeKey(j) {
  const lab = String(j?.label || '').toUpperCase(), typ = String(j?.type || '').toLowerCase();
  if (/\bON CALL\b/.test(lab)) return 'oncall';
  if (lab.includes('OVERTIME')) return 'overtime';
  if (typ === 'emergency' || j?.priority === 'emergency' || lab.includes('EMERGENCY')) return 'emergency';
  if (lab.includes('FOLLOW')) return 'followup';
  if (lab.includes('WARRANTY')) return 'warranty';
  if (lab.includes('PROPOSAL') || lab.includes('ESTIMATE')) return 'proposal';
  if (typ === 'install' || lab.includes('INSTALL')) return 'install';
  if (lab.includes('CHECKUP')) return 'checkup';
  if (lab.includes('SWITCHOVER')) return 'switchover';
  if (lab.includes('CALLBACK')) return 'callback';
  if (lab.includes('RETURN WITH PART') || lab.includes('RETURN W/ PART') || typ === 'return_with_part') return 'return_with_part';
  if (typ === 'swamp_cooler' || lab.includes('SWAMP')) return 'swamp';
  if (typ === 'water_heater' || lab.includes('WATER HEATER')) return 'water';
  if (lab.includes('MEASURE') && lab.includes('DUCT')) return 'measure_duct';
  if (lab === 'CANCELLED' || lab === 'CANCELED') return 'cancelled';
  if (lab === 'NO CHARGE') return 'no_charge';
  if (lab === 'LOW PRIORITY') return 'low_priority';
  if (lab === 'PORTABLE PICKUP' || lab === 'PORTABLE PICK UP') return 'portable_pickup';
  if (typ === 'maintenance' || lab.includes('MAINTENANCE')) return 'maintenance';
  return 'service';
}
const jobTypeClass = j => 'jt-' + jobTypeKey(j);
const typeLbl = j => `<span class="lbl ${jobTypeClass(j)}">${esc(j.label || '')}</span>`;
const typeLegend = () => `<div class="jt-legend" aria-label="Type colors">${TYPE_CATALOG_UI.filter(([k]) => k !== 'oncall').map(([k, t]) => `<span class="jt-swatch jt-${k}">${t}</span>`).join('')}<span class="jt-swatch oncall-swatch" title="Schedule indicator, not a job type">On call band</span></div>`;
function visitTypeLabel(k) {
  const list = (ME && (ME.types || ME.visit_types)) || TYPE_CATALOG_UI.map(([key, label]) => ({ key, label }));
  return (list.find(t => t.key === k) || {}).label || k;
}
function visitTypeTag(x) {
  const k = x && x.visit_type; if (!k) return '';
  const lab = x.visit_type_label || visitTypeLabel(k);
  return `<span class="vtag vt-${k}${k === 'callback' ? ' vtag-callback' : ''}" title="${esc(lab)}">${esc(lab)}</span>`;
}
function visitLoggedOnSite(v) {
  if (!v) return false;
  const st = String(v.status || '').toLowerCase();
  if (st === 'at_job' || st === 'complete') return true;
  return !!v.actual_start && !v.en_route_at && st !== 'en_route';
}
function visitTypeClass(x) { return x && x.visit_type ? ' vt-' + x.visit_type : ''; }
/** Paint office-customized colors as CSS variables (job + visit). Shared types use the same color. */
function applyTypeColors(tc) {
  if (!tc) return;
  const r = document.documentElement;
  const paint = (row) => {
    if (!row || !row.key || !row.color) return;
    for (const prefix of ['jt', 'vt']) {
      r.style.setProperty(`--${prefix}-${row.key}`, row.color);
      r.style.setProperty(`--${prefix}-${row.key}-fg`, row.fg || '#fff');
    }
  };
  const seen = new Set();
  for (const row of (tc.types || tc.visit || tc.job || [])) {
    if (row && row.key && !seen.has(row.key)) { seen.add(row.key); paint(row); }
  }
  for (const kind of ['visit', 'job']) for (const row of (tc[kind] || [])) {
    if (row && row.key && !seen.has(row.key)) { seen.add(row.key); paint(row); }
  }
}
function jobTypeOptions(selectedLabel) {
  const types = (ME && ME.job_types && ME.job_types.length) ? ME.job_types : JOB_CREATE_UI.map(([key, label, jobLabel]) => ({ key, label, jobLabel }));
  const cur = selectedLabel ? String(selectedLabel).toUpperCase() : '';
  const opts = types.map(t => {
    const val = t.jobLabel || t.label;
    return `<option value="${esc(val)}" ${cur === String(val).toUpperCase() ? 'selected' : ''}>${esc(t.label)}</option>`;
  });
  // An EXISTING Callback / On call job keeps showing its stored type (so it is not silently relabeled); it can be changed TO a creatable type.
  for (const [lab, name] of [['ON CALL', 'On call']]) {
    if (cur === lab && !types.some(t => String(t.jobLabel || '').toUpperCase() === lab)) opts.unshift(`<option value="${lab}" selected>${name} (current — not offered for new jobs)</option>`);
  }
  return opts.join('');
}
/** Coarse API jobs.type (repair|maintenance|install|swamp_cooler|water_heater|emergency) from the catalog label. */
function typeFromJobLabel(label) {
  const k = jobTypeKey({ label });
  return ({ emergency: 'emergency', maintenance: 'maintenance', install: 'install', swamp: 'swamp_cooler', water: 'water_heater' })[k] || 'repair';
}


/** v34: Unit# is a separate field. Show it after the street: "1234 E Main St, Unit 2202" (a bare value like "4B" becomes "Unit# 4B"). */
const unitTxt = u => { const s = String(u ?? '').trim(); return s ? (/^#/.test(s) ? `Unit ${s}` : (/^(apt|apartment|unit|ste|suite|bldg|building|spc|space)\b/i.test(s) ? s : `Unit# ${s}`)) : ''; };
const withUnit = (street, unit) => [String(street ?? '').trim(), unitTxt(unit)].filter(Boolean).join(', ');
function compactJobAddress(j) {
  const address=String(j.address||'').trim();
  const norm=x=>String(x||'').toLowerCase().replace(/[^a-z0-9]/g,'');
  const unit=unitTxt(j.unit), parts=address.split(',').map(x=>x.trim()).filter(Boolean).filter((p,i,a)=>a.findIndex(q=>norm(q)===norm(p))===i);
  if(unit&&!parts.some(p=>norm(p).endsWith(norm(unit))))parts.push(unit);
  if(j.city&&!parts.some(p=>norm(p).includes(norm(j.city))))parts.push(j.city);
  return parts.join(', ');
}
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '$' + (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Live invoice totals in the browser (same rounding as functions/lib/invoice-math.js). Server totals still win after save. */
function computeClientTotals(lines, doc = {}, surchargePct = 0, paid = 0) {
  const cents = n => Math.round((+n || 0) * 100 + (n < 0 ? -1e-7 : 1e-7));
  const usd = c => Math.round(c) / 100;
  let sub_c = 0, taxable_c = 0;
  for (const l of lines || []) {
    const c = cents((+l.qty || 0) * (+l.unit_price || 0));
    sub_c += c;
    if (l.taxable === undefined || l.taxable === null || +l.taxable) taxable_c += c;
  }
  let disc_c = 0;
  const dv = +doc.discount_value || 0, dt = doc.discount_type;
  if (dt === 'percent') disc_c = Math.round(sub_c * Math.min(Math.max(dv, 0), 100) / 100);
  else if (dt === 'amount') disc_c = cents(Math.max(dv, 0));
  disc_c = sub_c > 0 ? Math.min(disc_c, sub_c) : 0;
  const taxableAfter_c = sub_c > 0 ? taxable_c - Math.round(disc_c * taxable_c / sub_c) : taxable_c;
  const rate = (doc.tax_exempt ? 0 : (+doc.tax_rate || 0));
  const tax_c = Math.max(0, Math.round(taxableAfter_c * rate / 100 + 1e-7));
  const base_c = sub_c - disc_c + tax_c;
  const sur_c = doc.pay_method === 'card' ? Math.round(base_c * (+surchargePct || 0) / 100 + 1e-7) : 0;
  const total_c = base_c + sur_c, paid_c = cents(paid);
  return { subtotal: usd(sub_c), discount: usd(disc_c), discount_type: dt && dt !== 'none' ? dt : null, discount_value: dv,
    taxable: usd(taxableAfter_c), tax_rate: rate, tax: usd(tax_c),
    card_surcharge_pct: doc.pay_method === 'card' ? (+surchargePct || 0) : 0, card_surcharge: usd(sur_c),
    total: usd(total_c), paid: usd(paid_c), balance: usd(total_c - paid_c) };
}

function invStickHtml(t, inv, draft, admin, present) {
  const finish = draft && admin ? 'Finish' : draft ? 'Save progress' : (present ? 'Present / send' : '');
  return `<div class="inv-stick-tot">
      <div><span>Total</span><b>${money(t.total)}</b></div>
      ${inv ? `<div><span>Amount paid</span><b>${money(t.paid || 0)}</b></div><div class="due"><span>Balance due</span><b>${money(t.balance)}</b></div>` : ''}
    </div>
    ${finish ? `<button type="button" class="btn red big" id="fin-phone">${finish}</button>` : ''}`;
}
function invoiceTotalsHtml(t, d, inv) {
  const exempt = !!(d.tax_exempt || t.tax_exempt);
  const taxRow = exempt
    ? `<tr><td>Tax exempt</td><td class="right">${money(0)}</td></tr>`
    : `<tr><td>Tax (${(+d.tax_rate || 0)}% on ${money(t.taxable)})</td><td class="right">${money(t.tax)}</td></tr>`;
  return `<table class="tot" id="inv-tot" style="width:320px;margin-left:auto;margin-top:12px"><tr><td>Subtotal</td><td class="right">${money(t.subtotal)}</td></tr>${t.discount ? `<tr><td>Discount${t.discount_type === 'percent' ? ` (${t.discount_value}%)` : ''}</td><td class="right">−${money(t.discount)}</td></tr>` : ''}${taxRow}${t.card_surcharge ? `<tr><td>Card +${t.card_surcharge_pct}%</td><td class="right">${money(t.card_surcharge)}</td></tr>` : ''}<tr><td><b>Total</b></td><td class="right"><b>${money(t.total)}</b></td></tr>${inv ? `<tr><td>Amount paid</td><td class="right">−${money(t.paid || 0)}</td></tr><tr><td><b>Balance due</b></td><td class="right"><b>${money(t.balance)}</b></td></tr>` : ''}</table>`;
}

const TECH = { idle: 'Idle', en_route: 'En Route', at_job: 'At Job', complete: 'Complete', canceled: 'Canceled' };
const pill = s => `<span class="pill s-${s}">${TECH[s] || s}</span>`;
const prio = p => p === 'emergency' || p === 'high' ? `<span class="pill p-${p}">${p}</span>` : '';
const pend = j => j.approval === 'pending' ? '<span class="pill pend">Agent booking · needs approval</span>' : '';
const TYPES = { repair: 'Repair', maintenance: 'Maintenance', install: 'Install', swamp_cooler: 'Swamp cooler', water_heater: 'Water heater', emergency: 'Emergency' };
const hm = t => t ? t.slice(11, 16) : '';
const azNow = () => new Date(Date.now() - 7 * 3600e3).toISOString();
const today = () => azNow().slice(0, 10);
const fmtAt = iso => iso ? new Date(iso).toLocaleString('en-US', { timeZone: clockZone(), timeZoneName: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

// Dev-only identity switch (ignored by the server unless DEV_AUTH=1). ?as=email sets it.
const qp = new URLSearchParams(location.search);
if (qp.get('as')) localStorage.devUser = qp.get('as');
async function api(path, opts = {}) {
  const headers = { 'content-type': 'application/json', ...(opts.headers || {}) };
  if (localStorage.devUser) headers['X-Dev-User'] = localStorage.devUser;
  const r = await fetch(BASE + '/api/v1' + path, { ...opts, headers, body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body }).catch(() => { throw Object.assign(new Error('Offline'), { offline: true }); });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error?.message || r.statusText), { data: d.error?.data, status: r.status });
  return d;
}
const post = (p, b) => api(p, { method: 'POST', body: b || {} });
/** Do Not Service: the server refuses with 409. An office admin can book anyway after an explicit confirmation; techs and agents never can. */
async function withDnsGuard(send, body) {
  try { return await send(body); }
  catch (er) {
    if (!er.data?.do_not_service) throw er;
    if (!er.data.can_override) { toast(er.message); throw Object.assign(er, { handled: true }); }
    if (!confirm(`${er.message}\n\nBook anyway? This is recorded in the audit log.`)) throw Object.assign(er, { handled: true });
    return send({ ...body, override_do_not_service: true });
  }
}
const patch = (p, b) => api(p, { method: 'PATCH', body: b });
const del = p => api(p, { method: 'DELETE' });
function toast(m) { const t = $('#toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(t._h); t._h = setTimeout(() => t.style.display = 'none', 2600); }
let ROUTE_GEN = 0;
function stale(tok) { return tok !== ROUTE_GEN; }
function setApp(html, tok) {
  if (tok !== ROUTE_GEN) return false;
  const page = location.hash.split('?')[0];
  if ($('#app').dataset.page !== page) window.scrollTo(0, 0);
  $('#app').dataset.page = page;
  $('#app').innerHTML = html;
  return true;
}
const SCHED_HASH = /^#\/?(\?.*)?$|^#\/(schedule|dispatch)/;
const SCHED_CACHE = new Map();
let SCHED_EXTRAS = null;
function bustSchedCache() { SCHED_CACHE.clear(); SCHED_EXTRAS = null; }
function prefetchSched(d) {
  if (!d || SCHED_CACHE.has(d)) return;
  api(`/schedule?date=${d}`).then(r => { if (!SCHED_CACHE.has(d)) SCHED_CACHE.set(d, r); }).catch(() => {});
}
const formData = f => Object.fromEntries([...new FormData(f)].filter(([, v]) => v !== ''));

let ME = null;
const clockZone = () => ME?.business?.timeZone || 'America/Phoenix';
let clockTimer;
function applyBusiness() {
  ME.business = { city:'Tucson', state:'AZ', area:'', start:'08:00', end:'17:00', radius:75, timeZone:'America/Phoenix', tax:0, terms:'', displayName:'', ...(ME.business || {}) };
  const title=$('.brand [data-brand="app"]');
  if (title) {
    title.textContent=ME.business.displayName || BRAND.appName;
    title.closest('.brand')?.classList.toggle('named',!!ME.business.displayName);
  }
  clearTimeout(clockTimer);
  function tick(){
    const el=$('#office-clock');
    if (el) {
      try { el.textContent=clockText(clockZone()); } catch { el.textContent=clockText('America/Phoenix'); }
      el.title=clockZone();
    }
    const preview=$('#zone-example'), sel=$('#clock-settings')?.elements?.timeZone;
    if(preview && sel) { try { preview.textContent=clockText(sel.value); } catch {} }
    clockTimer=setTimeout(tick,60000-Date.now()%60000+25);
  }
  tick();
}
const ADMIN_NAV = [['#/overview', 'Overview'], ['#/', 'Schedule'], ['#/jobs', 'Jobs'], ['#/customers', 'Customers'], ['#/documents', 'Invoices'], ['#/proposals', 'Proposals'], ['#/money', 'Money'], ['#/flags', 'Flags'], ['#/map', 'Map'], ['#/smart-dispatch', 'Dispatch'], ['#/inventory', 'Inventory'], ['#/settings', 'Settings']];
const SETTINGS_PAGES = ['#/settings', '#/time', '#/pricebook', '#/checklists', '#/automation', '#/agents', '#/webhooks', '#/quickbooks', '#/payments', '#/email', '#/chat', '#/agreements', '#/users', '#/trucks', '#/activity', '#/colors', '#/callbacks', '#/tech-order', '#/on-call'];
const TECH_NAV = [['#/tech', 'My day'], ['#/schedule', 'Schedule'], ['#/jobs', 'Jobs'], ['#/inventory', 'My stock'], ['#/chat', 'Chat']];

const PHONE_MQ = '(max-width: 700px)';
const isPhone = () => window.matchMedia(PHONE_MQ).matches;
function syncPhoneClass() { document.body.classList.toggle('phone', isPhone()); }

const ICO = {
  today: '<path fill="currentColor" d="M5 4h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm0 5v10h14V9H5zm2 3h4v4H7z"/>',
  schedule: '<path fill="currentColor" d="M7 2v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2V2h-2v2H9V2zm-2 8h14v10H5z"/>',
  customers: '<path fill="currentColor" d="M12 12a4 4 0 1 0-4-4 4 4 0 0 0 4 4zm0 2c-4 0-8 2-8 6v1h16v-1c0-4-4-6-8-6z"/>',
  invoice: '<path fill="currentColor" d="M6 2h9l5 5v15a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm8 1.5V8h4.5zM8 11h8v2H8zm0 4h8v2H8z"/>',
  more: '<circle cx="6" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="18" cy="12" r="2" fill="currentColor"/>',
  en_route: '<path fill="currentColor" d="M3 7h11v8H3zm11 2h3l3 3v3h-2.2a2.8 2.8 0 0 1-5.6 0H9.8a2.8 2.8 0 0 1-5.6 0H3v-2h11V9zm-8.5 8.2a1.3 1.3 0 1 0 0-2.6 1.3 1.3 0 0 0 0 2.6zm10 0a1.3 1.3 0 1 0 0-2.6 1.3 1.3 0 0 0 0 2.6z"/>',
  at_job: '<path fill="currentColor" d="M12 2C8.1 2 5 5.1 5 9c0 5.3 7 13 7 13s7-7.7 7-13c0-3.9-3.1-7-7-7zm0 9.5A2.5 2.5 0 1 1 12 6a2.5 2.5 0 0 1 0 5.5z"/>',
  complete: '<path fill="currentColor" d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm-1.2 14.2-4.2-4.2 1.4-1.4 2.8 2.8 6-6 1.4 1.4z"/>',
  navigate: '<path fill="currentColor" d="M12 2 4.5 20.3 12 16l7.5 4.3z"/>',
  call: '<path fill="currentColor" d="M6.6 10.8a15 15 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11 11 0 0 0 3.5.55 1 1 0 0 1 1 1V19a1 1 0 0 1-1 1A17 17 0 0 1 3 5a1 1 0 0 1 1-1h2.5a1 1 0 0 1 1 1 11 11 0 0 0 .55 3.5 1 1 0 0 1-.25 1z"/>',
  notes: '<path fill="currentColor" d="M5 3h11l3 3v15H5zm3 5h8v2H8zm0 4h8v2H8zm0 4h5v2H8z"/>',
  equipment: '<path fill="currentColor" d="M4 7h16v12H4zm2 2v8h12V9zm3-5h6v3H9z"/>',
  plus: '<path fill="currentColor" d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/>',
  minus: '<path fill="currentColor" d="M5 11h14v2H5z"/>',
  history: '<path fill="currentColor" d="M12 4a8 8 0 1 1-7.4 5H2l3.5-4L9 9H6.1A6 6 0 1 0 12 6v2.5l3.5-2.5L12 3.5V4zm.8 4v3.2l2.4 1.4-.8 1.3-3.2-1.9V8z"/>',
  list: '<path fill="currentColor" d="M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z"/>',
  key: '<path fill="currentColor" d="M8 14a5 5 0 1 1 4.9-6H21v3h-2v2h-2v2h-3.1A5 5 0 0 1 8 14zm0-2.5A1.5 1.5 0 1 0 8 8a1.5 1.5 0 0 0 0 3.5z"/>',
};
const ico = (name, s = 24) => `<svg class="ico" viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true">${ICO[name] || ''}</svg>`;
const ST_PHONE = { en_route: 'En route', at_job: 'On site', complete: 'Complete' };

function jobPhone(digits) { const t = telDigits(digits || ''); return t ? `tel:${t}` : ''; }
function firstJobPhone(j) {
  const ct = primaryContact(j);
  return (ct && ct.phone) || j.customer_phone || (j.contacts || []).map(c => c.phone).find(Boolean) || '';
}
function lastVisitLine(j) {
  const vs = (j.visits || []).filter(v => !v.deleted_at && v.status === 'complete').sort((a, b) => (a.date || a.scheduled_start || '').localeCompare(b.date || b.scheduled_start || ''));
  const v = vs[vs.length - 1];
  if (v) return `Visit ${v.seq || ''} · ${fmtVisitDay ? fmtVisitDay(v.date) : (v.date || '')} · ${VST[v.status] || v.status}`;
  const ns = (j.notes_list || []).filter(n => n.type !== 'invoice' && n.type !== 'customer');
  const n = ns[ns.length - 1];
  if (n) return `Last note · ${fmtAt(n.created_at)}`;
  return '';
}
async function goInvoice(jobId, visitId) {
  try {
    if (isPhone()) try { sessionStorage.setItem('fsmInvBack', '#/jobs/' + jobId); } catch (_) {}
    const j = await api(`/jobs/${jobId}`);
    const docs = (j.documents || []).filter(d => d.kind === 'invoice' && d.status !== 'void');
    const pick = docs.find(d => d.status === 'draft') || docs[0];
    if (pick) { location.hash = `#/documents/${pick.id}`; return; }
    const body = { kind: 'invoice', job_id: +jobId };
    if (visitId) body.visit_id = +visitId;
    const d = await post('/documents', body);
    location.hash = `#/documents/${d.id}`;
  } catch (e) {
    if (e && e.message) toast(e.message);
    else toast('Could not open the invoice');
    if (!String(location.hash).includes('/jobs/' + jobId)) location.hash = `#/jobs/${jobId}`;
  }
}
async function showWorkHistory(jobId) {
  try {
    const r = await api(`/jobs/${jobId}/work-history`);
    const items = r.items || [];
    const html = items.length ? items.map(it => {
      const lines = (it.lines || []).map(l => {
        const desc = [l.name, l.description].filter(Boolean).join(' — ');
        const qty = l.qty != null && Number(l.qty) !== 1 ? ' ×' + l.qty : '';
        return desc ? `<li>${esc(desc)}${esc(qty)}</li>` : '';
      }).filter(Boolean).join('');
      const notes = [it.invoice_notes, ...((it.notes || []).map(n => n.body))].map(s => (s || '').trim()).filter(Boolean);
      const noteHtml = [...new Set(notes)].map(b => `<p class="wh-note">${esc(b)}</p>`).join('');
      return `<article class="wh-item"><div class="wh-meta"><b>${esc(it.date || '')}</b> · ${esc(it.tech || '—')} · ${esc(it.job_type || 'Job')}${it.job_no ? ' · ' + esc(it.job_no) : ''}${it.number ? ' · ' + esc(it.number) : ''}</div>${lines ? `<ul class="wh-lines">${lines}</ul>` : '<p class="muted small">No line descriptions</p>'}${noteHtml}</article>`;
    }).join('') : '<p class="muted">No earlier invoices at this service address.</p>';
    dlgBox(`<h2>Work history</h2><p class="small muted">Last invoices at this service address. Read-only — costs are never shown.</p><div class="wh-list">${html}</div><div class="row" style="margin-top:12px"><button type="button" class="btn ghost" data-dismiss>Close</button></div>`);
  } catch (e) { toast(e.message || 'Could not load work history'); }
}
function phoneStatusBtns(j, extra = '') {
  const cur = j.visit_status || j.status;
  const next = { idle: 'en_route', en_route: 'at_job', at_job: 'complete' }[cur];
  return ['en_route', 'at_job', 'complete'].map(s => {
    const on = cur === s;
    const disabled = on || cur === 'complete' || cur === 'canceled';
    return `<button type="button" class="pact pact-st st-${s}${on ? ' on' : ''}${s === next ? ' next' : ''}" data-job="${j.id}" data-visit="${j.visit_id || ''}" data-st="${s}" ${extra} ${disabled ? 'disabled' : ''} aria-current="${on ? 'true' : 'false'}" aria-label="${ST_PHONE[s]}${on ? ' (current)' : ''}">${ico(s, 28)}<span>${ST_PHONE[s]}</span></button>`;
  }).join('');
}
function phoneActionGrid(j, opts = {}) {
  const tel = opts.schedule ? (scheduleCardPhone(j) || firstJobPhone(j)) : firstJobPhone(j);
  const maps = routeUrl(j);
  const invLabel = (j.documents || []).some(d => d.kind === 'invoice' && d.status === 'draft') ? 'Invoice' : ((j.documents || []).some(d => d.kind === 'invoice') ? 'Invoice' : 'Invoice');
  return `<div class="pacts-st" role="group" aria-label="Job status">${phoneStatusBtns(j, opts.stExtra || '')}</div>
    <div class="pacts">
      <button type="button" class="pact pact-inv" data-inv="${j.id}" data-visit="${j.visit_id || ''}">${ico('invoice', 28)}<span>${invLabel}</span></button>
      ${maps ? `<a class="pact" target="_blank" rel="noopener" href="${esc(maps)}">${ico('navigate')}<span>Navigate</span></a>` : `<button type="button" class="pact" disabled>${ico('navigate')}<span>Navigate</span></button>`}
      <button type="button" class="pact pact-contacts" data-cp-job="${j.id}" aria-haspopup="dialog">${ico('call')}<span>Access / call</span></button>
      <a class="pact" href="#/jobs/${j.id}/notes">${ico('notes')}<span>Notes</span></a>
      <a class="pact" href="#/jobs/${j.id}/equipment">${ico('equipment')}<span>Equipment</span></a>
      <button type="button" class="pact" data-hist="${j.id}">${ico('history')}<span>History</span></button>
    </div>`;
}
function wirePhoneActions(root, jobs, afterStatus) {
  const box = root || document;
  box.querySelectorAll('[data-st]').forEach(b => b.onclick = async ev => {
    ev.preventDefault(); ev.stopPropagation();
    const list = Array.isArray(jobs) ? jobs : [jobs];
    const j = list.find(x => String(x.id) === String(b.dataset.job) && String(x.visit_id || '') === String(b.dataset.visit || '')) || list.find(x => String(x.id) === String(b.dataset.job)) || (list[0] && list[0].id ? list[0] : jobs);
    if (!j) return;
    try {
      const pos = ME.role === 'tech' ? await getPos() : null;
      const r = j.visit_id ? await setVisitStatus(j, { id: j.visit_id, status: j.visit_status || j.status }, b.dataset.st, pos) : await setStatus(j, b.dataset.st, pos);
      if (r) { if (r.effects?.next_job_en_route) toast(`Next job #${r.effects.next_job_en_route.job_no} is now En Route`); (afterStatus || route)(); }
    } catch (e) { toast(e.message); }
  });
  box.querySelectorAll('[data-inv]').forEach(b => b.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); goInvoice(b.dataset.inv, b.dataset.visit); });
  box.querySelectorAll('[data-hist]').forEach(b => b.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); showWorkHistory(b.dataset.hist); });
}

async function boot() {
  const _rt = ROUTE_GEN;
  ME = await api('/me').catch(e => {
    if (e.status === 401 || e.status === 403) return null;
    if (!setApp(`<div class="card"><h2>Sign-in problem</h2><p>${esc(e.message)}</p></div>`, _rt)) return;
    throw e;
  });
  purgeExpiredDrafts(BASE);
  if (!ME) {
    document.body.classList.add('ready', 'signed-out');
    if ($('#nav')) $('#nav').innerHTML = '';
    if ($('#tabbar')) $('#tabbar').innerHTML = '';
    if ($('#who')) $('#who').innerHTML = '';
    return signInPage();
  }
  drafts = recovery(BASE, ME.id ?? ME.email ?? ME.role);
  document.body.classList.toggle('tech', ME.role === 'tech');
  applyLayout();
  applyBusiness();
  applyTypeColors(ME.type_colors);
  buildTabbar();
  document.body.classList.add('ready');   // nav and tab bar stay hidden until we know the role (no flash of admin tabs for a tech)
  syncPhoneClass();
  const phoneMq = window.matchMedia(PHONE_MQ);
  if (!window._phoneMqBound) {
    window._phoneMqBound = true;
    phoneMq.addEventListener('change', () => { syncPhoneClass(); route(); });
  }
  let who = `${esc(ME.name)} · ${ME.role}`;
  who += ' <button type="button" class="btn ghost sm" id="cleardrafts">Clear drafts</button>';
  if (ME.auth === 'session') who += ' <button type="button" class="btn ghost sm" id="signout">Sign out</button>';
  if (ME.dev) {
    const techs = [['office@example.com', 'Demo Office (admin)'], ['alex.tech@example.com', 'Alex (tech)'], ['sam.tech@example.com', 'Sam (tech)'], ['jordan.tech@example.com', 'Jordan (tech)']];
    who += ` <select id="devas" title="Local dev only: switch demo user">${techs.map(([e, n]) => `<option value="${e}" ${e === ME.email ? 'selected' : ''}>${n}</option>`).join('')}</select>`;
  }
  $('#who').innerHTML = who;
  $('#signout')?.addEventListener('click', signOut);
  $('#cleardrafts')?.addEventListener('click', () => { if (!confirm('Clear drafts stored for you on this device?')) return; drafts.clear(); customerDraft = null; toast('Drafts cleared'); });
  if (drafts) drafts.onClear = () => { customerDraft = null; office.clearRecent(); };
  roBanner();
  $('#devas')?.addEventListener('change', e => { localStorage.devUser = e.target.value; location.hash = e.target.value.includes('tech') ? '#/tech' : '#/'; location.reload(); });
  const techOk = h => /#\/(tech|jobs|chat|customers|documents|schedule|queue|signin|inventory)(\/|$|\?)/.test(h) || /^(#\/?(\?.*)?)?$/.test(h || '#/');
  if (ME.role === 'tech' && !techOk(location.hash)) location.hash = '#/tech';
  const menuBtn = $('#menu-btn'), moreBtn = $('#more-btn'), backdrop = $('#nav-backdrop');
  let navDismiss = null;
  const toggleNav = () => {
    const open = document.body.classList.toggle('nav-open');
    menuBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
    menuBtn?.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    moreBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (backdrop) backdrop.hidden = !open;
    if (open && !navDismiss) {
      const drawer = document.getElementById('nav-drawer');
      navDismiss = attachDismiss(drawer, { backdrop, ignore: [menuBtn, moreBtn], onClose: () => { navDismiss = null; closeMenu(); } });
    }
    if (!open) { navDismiss?.close({ fromRoute: true }); navDismiss = null; }
  };
  menuBtn?.addEventListener('click', toggleNav);
  moreBtn?.addEventListener('click', toggleNav);
  backdrop?.addEventListener('click', () => { if (navDismiss) navDismiss.close(); else closeMenu(); });
  window.addEventListener('hashchange', route);
  route();
  flushQueue();
}
const TABS = {
  schedule: ['#/', 'Schedule', '<path d="M7 2v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2V2h-2v2H9V2zm-2 8h14v10H5z" fill="currentColor"/>'],
  jobs: ['#/jobs', 'Jobs', '<path d="M4 6h16v3H4zm0 5h16v3H4zm0 5h16v3H4z" fill="currentColor"/>'],
  customers: ['#/customers', 'Customers', '<path d="M12 12a4 4 0 1 0-4-4 4 4 0 0 0 4 4zm0 2c-4 0-8 2-8 6v1h16v-1c0-4-4-6-8-6z" fill="currentColor"/>'],
};
const TECH_TABS = {
  today: ['#/tech', 'Today', ICO.today],
  schedule: ['#/?mine=1', 'Schedule', ICO.schedule],
  customers: ['#/customers', 'Customers', ICO.customers],
  invoice: ['#/documents', 'Invoice', ICO.invoice],
};
function buildTabbar() {
  const bar = $('#tabbar'); if (!bar) return;
  const tabs = ME.role === 'tech' ? TECH_TABS : TABS;
  bar.innerHTML = Object.entries(tabs).map(([k, [h, t, svg]]) => `<a href="${h}" data-tab="${k}"><svg viewBox="0 0 24 24" aria-hidden="true">${svg}</svg><span>${t}</span></a>`).join('') +
    '<button type="button" id="more-btn" data-tab="more" aria-label="More" aria-controls="nav-drawer" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="18" cy="12" r="2" fill="currentColor"/></svg><span>More</span></button>';
}
/** Wipe the offline copies of API data (sign-out, or a different view) so a shared phone never shows the last person's data. */
async function clearCaches() { try { for (const k of await caches.keys()) await caches.delete(k); } catch {} }
async function signOut() {
  if (!confirm('Sign out and clear your local drafts on this device?')) return;
  drafts?.clear();
  office.clearRecent();
  customerDraft = null;
 sessionStorage.removeItem("showDispatchCodes"); await fetch(BASE + '/api/v1/auth/logout', { method: 'POST' }).catch(() => {}); await clearCaches(); const root = BASE || '/'; location.href = root.endsWith('/') ? root : root + '/'; }
function roBanner() {
  document.getElementById('robanner')?.remove();
  if (!ME || !ME.read_only || ME.dev) return;
  const el = document.createElement('div'); el.id = 'robanner'; el.className = 'robanner'; el.setAttribute('role', 'status');
  el.innerHTML = `<span>This account is read-only.</span>`;
  $('main').before(el);
}
function closeMenu() {
  document.body.classList.remove('nav-open');
  const menuBtn = $('#menu-btn'), moreBtn = $('#more-btn'), backdrop = $('#nav-backdrop');
  if (menuBtn) { menuBtn.setAttribute('aria-expanded', 'false'); menuBtn.setAttribute('aria-label', 'Open menu'); }
  if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
  if (backdrop) backdrop.hidden = true;
}

const OPS_UI = operationsUI({api,post,esc,setApp,toast,qs:()=>qs(),today:()=>today(),me:()=>ME,route:()=>route(),token:()=>ROUTE_GEN,base:BASE,
  invalidate:()=>{SCHED_CACHE.clear();SCHED_EXTRAS=null;},setFlags:flags=>{ME.operations_modules=flags;route();}});
const ROUTES = [
  [/^#\/inventory\/used-list/, OPS_UI.usedListPage],[/^#\/inventory\/receipt-updates/, OPS_UI.receiptUpdatesPage], [/^#\/inventory(?:[/?]|$)/, OPS_UI.inventoryPage], [/^#\/smart-dispatch(?:[/?]|$)/, OPS_UI.dispatchPage], [/^#\/operations-modules(?:[/?]|$)/, OPS_UI.modulesPage],
  [/^#\/overview(?:[/?]|$)/, officeOverview], [/^#\/?(\?.*)?$/, schedule], [/^#\/(schedule|dispatch)/, schedule], [/^#\/queue/, queuePage], [/^#\/jobs\/new/, newJob], [/^#\/jobs\/(\d+)\/([a-z-]+)/, jobDetail], [/^#\/jobs\/(\d+)/, jobDetail], [/^#\/jobs/, jobsPage], [/^#\/flags/, flagsPage], [/^#\/colors/, colorsPage], [/^#\/on-call/, onCallPage], [/^#\/callbacks/, callbacksPage], [/^#\/tech-order/, techOrderPage], [/^#\/email/, emailSettingsPage], [/^#\/settings/, settingsPage],
  [/^#\/customers\/new/, newCustomer], [/^#\/customers\/(\d+)\/all-notes/, customerNotesScreen], [/^#\/customers\/(\d+)/, customerDetail], [/^#\/customers/, customers],
  [/^#\/proposals/, proposals], [/^#\/documents\/(\d+)/, docView], [/^#\/documents/, documents], [/^#\/agreements/, agreements], [/^#\/map/, truckMap],
  [/^#\/automation/, automation], [/^#\/agents/, agents], [/^#\/tech/, techView],
  [/^#\/pricebook/, priceBookPage], [/^#\/checklists/, checklistTemplatesPage], [/^#\/chat/, chat], [/^#\/time/, timePage], [/^#\/webhooks/, webhooks], [/^#\/quickbooks/, quickbooks], [/^#\/payments/, paymentsPage],
  [/^#\/signin/, signInPage], [/^#\/money/, moneyPage], [/^#\/users/, usersPage], [/^#\/trucks/, trucksPage], [/^#\/activity/, activityPage],
];
const navOn = (href, h) => href === '#/' ? /^(#\/?(\?.*)?|#\/(schedule|dispatch).*)$/.test(h) : href === '#/settings' ? SETTINGS_PAGES.some(x => h.startsWith(x)) : h.startsWith(href);
function markTabs(h) {
  let tab;
  if (ME.role === 'tech') {
    tab = h.startsWith('#/tech') || h.startsWith('#/jobs') ? 'today' : /^(#\/?(\?.*)?|#\/(schedule|dispatch).*)$/.test(h) || h.startsWith('#/queue') ? 'schedule' : h.startsWith('#/customers') ? 'customers' : h.startsWith('#/documents') ? 'invoice' : 'more';
  } else {
    tab = /^(#\/?(\?.*)?|#\/(schedule|dispatch).*)$/.test(h) ? 'schedule' : h.startsWith('#/queue') ? 'schedule' : h.startsWith('#/jobs') ? 'jobs' : h.startsWith('#/customers') ? 'customers' : 'more';   // Invoices, Money, Settings... live under More
  }
  document.querySelectorAll('#tabbar [data-tab]').forEach(el => el.classList.toggle('on', el.dataset.tab === tab));
}
async function route() {
  const tok = ++ROUTE_GEN;
  closeOverlays({ fromRoute: true });
  closeMenu();
  const h = location.hash || '#/';
  if (h.startsWith('#/overview') && ME.role !== 'admin') { location.replace('#/tech'); return; }
  // Stay on the board when only the date changes, so the page doesn't blank or look like Jobs while we fetch.
  if (!SCHED_HASH.test(h)) document.body.classList.remove('sched-view', 'sched-mine');
  $('#nav').innerHTML = (ME.role === 'tech' ? TECH_NAV : ADMIN_NAV).filter(([href])=>href==='#/inventory'?ME.operations_modules?.inventory!==false:href==='#/smart-dispatch'?ME.operations_modules?.dispatch!==false:true).map(([href, t]) => `<a href="${href}" class="${navOn(href, h) ? 'on' : ''}">${t}</a>`).join('');
  office.nav($('#nav'),ADMIN_NAV,h,navOn);
  $('#nav')?.querySelectorAll('a').forEach(a => a.addEventListener('click', closeMenu));
  markTabs(h);
  for (const [re, fn] of ROUTES) {
    const m = h.match(re);
    if (m) {
      try { await fn(...m.slice(1)); }
      catch (e) {
        if (stale(tok)) return;
        toast(e.message || 'Something went wrong');
        setApp(`<div class="card">⚠️ ${esc(e.message)}${e.data?.sign_in && ME.can_sign_in && ME.auth !== 'session' ? ' <a class="btn red sm" href="#/signin">Office sign-in</a>' : ''}</div>`, tok);
      }
      if (!stale(tok)) { refreshInvoicePromptBar(); refreshPlanBar(); }
      return;
    }
  }
  if (!setApp('<p>Not found</p>', tok)) return;
  refreshInvoicePromptBar(); refreshPlanBar();
}

/** Slim sticky "fill the invoice" banner. Assigned techs only — never office/admin or other techs. */
async function refreshInvoicePromptBar() {
  let bar = $('#inv-prompt-bar');
  const hide = () => { if (bar) { bar.hidden = true; bar.innerHTML = ''; } document.body.classList.remove('has-inv-prompt'); };
  if (!ME || ME.role !== 'tech') { hide(); return; }
  try {
    const r = await api('/invoice-prompts');
    const items = r.items || [];
    if (!items.length) { hide(); return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'inv-prompt-bar';
      bar.setAttribute('role', 'status');
      document.body.insertBefore(bar, $('#app'));
    }
    const n = items.length;
    const one = items[0];
    bar.hidden = false;
    document.body.classList.add('has-inv-prompt');
    if (n === 1) {
      bar.innerHTML = `<button type="button" class="inv-prompt-btn" data-inv-job="${one.id}">🧾 ${esc(one.job_no)} is complete — fill the invoice</button>`;
    } else {
      bar.innerHTML = `<button type="button" class="inv-prompt-btn" data-inv-menu="1">🧾 ${n} jobs need invoices</button>
        <div class="inv-prompt-menu" hidden>${items.map(p => `<button type="button" class="inv-prompt-item" data-inv-job="${p.id}">${esc(p.job_no)} · ${esc(p.customer)}</button>`).join('')}</div>`;
    }
    bar.querySelectorAll('[data-inv-job]').forEach(b => b.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); goInvoice(b.dataset.invJob); });
    bar.querySelector('[data-inv-menu]')?.addEventListener('click', ev => {
      ev.preventDefault(); ev.stopPropagation();
      const menu = bar.querySelector('.inv-prompt-menu');
      if (menu) menu.hidden = !menu.hidden;
    });
  } catch { hide(); }
}

// ---------------- v40.3 Maintenance plans (PPP) ----------------
const MON = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PPP_SUMMER = ['04', '05', '06', '07', '08', '09'], PPP_WINTER = ['10', '11', '12', '01', '02', '03'];
const monName = m => m ? MON[+m] : '—';
const PPP_ALL = ['01','02','03','04','05','06','07','08','09','10','11','12'];
const pppList = g => {
  if (!g || !g.windows) return [];
  if (Array.isArray(g.windows)) return g.windows;
  try { const w = JSON.parse(g.windows); return Array.isArray(w) ? w : []; } catch { return []; }
};
const pppRange = w => +w.start_month === +w.end_month ? MON[+w.start_month] : MON[+w.start_month] + '–' + MON[+w.end_month];
const pppWindows = g => {
  const ws = pppList(g);
  if (ws.length) return ws.map(pppRange).join(' · ');
  if (!g) return '';
  return [g.summer_window ? 'Summer: ' + monName(g.summer_window) : '', g.winter_window ? 'Winter: ' + monName(g.winter_window) : ''].filter(Boolean).join(' · ');
};
const pppClosed = g => ['expired','cancelled'].includes(planState(g));
const pppBilling = v => ({ annual:'Annual', one_time:'One time', monthly:'Monthly', quarterly:'Quarterly', semiannual:'Twice a year', per_visit:'Per visit' })[v] || v;
const pppDetails = g => {
  const out = [];
  if (g.annual_price != null) out.push('Annual price: ' + money(g.annual_price));
  if (g.contract_total != null) out.push('Contract total: ' + money(g.contract_total));
  if (g.billing_terms) out.push('Billing: ' + pppBilling(g.billing_terms));
  if (planState(g) === 'cancelled' && g.cancelled_at) out.push('Cancelled: ' + g.cancelled_at);
  if (g.visit_count != null) out.push('Visits: ' + g.visit_count);
  if (g.visits_remaining != null) out.push('Visits remaining: ' + g.visits_remaining);
  if (g.payments_applied != null) out.push('Payments applied: ' + money(g.payments_applied));
  if (g.remaining_balance != null) out.push('Balance: ' + money(g.remaining_balance));
  return (out.length ? '<div class="small muted">' + esc(out.join(' · ')) + '</div>' : '') +
    (g.plan_notes ? '<details class="plan-notes"><summary class="small">Plan notes</summary><div class="small" style="white-space:pre-wrap">' + esc(g.plan_notes) + '</div></details>' : '') +
    (g.contract_terms ? '<details class="plan-terms"><summary class="small">Contract terms</summary><div class="small" style="white-space:pre-wrap">' + esc(g.contract_terms) + '</div></details>' : '');
};
const pppWexForm = g => ME?.role !== 'admin' ? '' : `<details class="ppp-wex"><summary class="small">Edit plan details</summary><form class="ppp-wex-form" data-plan="${g.id}">
  <div class="row"><label>Billing terms / frequency<select name="billing_terms"><option value="">—</option>${[['annual','Annual'],['one_time','One time'],['monthly','Monthly'],['quarterly','Quarterly'],['semiannual','Twice a year'],['per_visit','Per visit']].map(([v, l]) => `<option value="${v}" ${g.billing_terms === v ? 'selected' : ''}>${l}</option>`).join('')}${g.billing_terms && !['annual','one_time','monthly','quarterly','semiannual','per_visit'].includes(g.billing_terms) ? `<option selected>${esc(g.billing_terms)}</option>` : ''}</select></label>
  <label>Visits on plan <input name="visit_count" type="number" min="0" step="1" value="${g.visit_count ?? ''}" style="width:70px"></label>
  <label>Visits remaining <input name="visits_remaining" type="number" min="0" step="1" value="${g.visits_remaining ?? ''}" style="width:70px"></label></div>
  <div class="row"><label>Payments applied <input name="payments_applied" type="number" min="0" step="0.01" value="${g.payments_applied ?? ''}" style="width:90px"></label>
  <label>Remaining balance <input name="remaining_balance" type="number" min="0" step="0.01" value="${g.remaining_balance ?? ''}" style="width:90px"></label></div>
  <label>Plan notes<textarea name="plan_notes" rows="3">${esc(g.plan_notes || '')}</textarea></label>
  <label>Contract terms<textarea name="contract_terms" rows="3">${esc(g.contract_terms || '')}</textarea></label>
  <div class="row"><button class="btn sm blue">Save plan details</button></div></form></details>`;
const pppWindowRow = (w = {}) => '<div class="row" data-ppp-window>' +
  '<label>From ' + monSelect('window_start', PPP_ALL, w.start_month ? String(w.start_month).padStart(2,'0') : '') + '</label>' +
  '<label>To ' + monSelect('window_end', PPP_ALL, w.end_month ? String(w.end_month).padStart(2,'0') : '') + '</label>' +
  (w.job_name ? '<input type="hidden" name="window_name" value="' + esc(w.job_name) + '">' : '<input type="hidden" name="window_name" value="">') +
  '<button type="button" class="btn sm ghost" data-ppp-remove>Remove</button></div>';
const pppStar = (title = 'PPP maintenance plan') => `<span class="pppstar" title="${esc(title)}" aria-label="${esc(title)}">★</span>`;
const monSelect = (name, list, cur) => `<select name="${name}" required><option value="">Pick…</option>${list.map(m => `<option value="${m}"${m === cur ? ' selected' : ''}>${MON[+m]}</option>`).join('')}</select>`;
/** Enroll / change-windows form. Delegated submit handler below, so it works on the plan page and the customer profile. */
const pppForm = ({ customerId = '', plan = null, pick = false } = {}) => `<form class="ppp-form" data-cust="${customerId}" data-plan="${plan ? plan.id : ''}">
  ${pick ? `<div class="row"><input type="search" class="ppp-q" placeholder="Find customer (name, phone, address)"><button type="button" class="btn sm" data-ppp-find="1">Find</button></div><select name="customer_id" class="ppp-cust" required><option value="">Search for a customer first</option></select>` : ''}
  <div class="row"><label>Window type <select name="window_mode" data-ppp-mode>
    <option value="custom" ${pppList(plan).length ? 'selected' : ''}>Service windows (1–4)</option>
    <option value="legacy" ${pppList(plan).length ? '' : 'selected'}>Two visits: summer and winter</option>
  </select></label></div>
  <div class="row" data-ppp-section="legacy" ${pppList(plan).length ? 'hidden' : ''}><label>Summer window ${monSelect('summer_window', PPP_SUMMER, plan?.summer_window)}</label><label>Winter window ${monSelect('winter_window', PPP_WINTER, plan?.winter_window)}</label></div>
  <div data-ppp-section="custom" ${pppList(plan).length ? '' : 'hidden'}>
    <div data-ppp-windows>${(pppList(plan).length ? pppList(plan) : [{}]).map(pppWindowRow).join('')}</div>
    <button type="button" class="btn sm" data-ppp-add>+ Add window</button>
  </div>
  ${plan ? '' : '<div class="row"><label>Price/yr <input name="price" type="number" step="0.01" min="0" style="width:90px"></label></div>'}
  <div class="row"><button class="btn sm blue">${plan ? 'Save windows' : '★ Enroll in PPP'}</button>${plan ? ' <button type="button" class="btn sm red outline" data-ppp-end="' + plan.id + '">End plan</button>' : ''}</div></form>`;
function pppSyncForm(form) {
  const mode = form.querySelector('[data-ppp-mode]')?.value || 'legacy';
  form.querySelectorAll('[data-ppp-section]').forEach(section => {
    const off = section.dataset.pppSection !== mode;
    section.hidden = off;
    section.querySelectorAll('select,input,button').forEach(el => { el.disabled = off; });
  });
  const rows = form.querySelectorAll('[data-ppp-window]');
  const add = form.querySelector('[data-ppp-add]');
  if (add && mode === 'custom') add.disabled = rows.length >= 4;
  rows.forEach(r => { const b = r.querySelector('[data-ppp-remove]'); if (b && mode === 'custom') b.disabled = rows.length <= 1; });
}
document.addEventListener('change', ev => {
  if (ev.target.matches('[data-ppp-mode]')) pppSyncForm(ev.target.closest('.ppp-form'));
});
document.addEventListener('click', ev => {
  const add = ev.target.closest('[data-ppp-add]'), remove = ev.target.closest('[data-ppp-remove]');
  if (!add && !remove) return;
  ev.preventDefault();
  const form = ev.target.closest('.ppp-form');
  const box = form.querySelector('[data-ppp-windows]');
  if (add && box.children.length < 4) box.insertAdjacentHTML('beforeend', pppWindowRow());
  if (remove && box.children.length > 1) remove.closest('[data-ppp-window]').remove();
  pppSyncForm(form);
});
// Hidden sections must not block native form validation.
new MutationObserver(records => {
  for (const r of records) for (const n of r.addedNodes) {
    if (n.nodeType !== 1) continue;
    if (n.matches('.ppp-form')) pppSyncForm(n);
    n.querySelectorAll?.('.ppp-form').forEach(pppSyncForm);
  }
}).observe(document.documentElement, { childList: true, subtree: true });
document.addEventListener('click', async ev => {
  const f = ev.target.closest('[data-ppp-find]');
  if (f) { ev.preventDefault(); const form = f.closest('form'); const q = form.querySelector('.ppp-q').value.trim(); if (!q) return;
    const r = await api('/customers?q=' + encodeURIComponent(q)); const list = Array.isArray(r) ? r : (r.items || r.customers || []);
    form.querySelector('.ppp-cust').innerHTML = list.length ? list.slice(0, 25).map(c => `<option value="${c.id}">${esc(c.name)}${c.address ? ' · ' + esc(c.address) : ''}${c.member ? ' (already on a plan)' : ''}</option>`).join('') : '<option value="">No match</option>';
    return; }
  const e = ev.target.closest('[data-ppp-end]');
  if (e) { ev.preventDefault(); if (!confirm('End this maintenance plan? Past visits stay on file.')) return;
    await post(`/plans/${e.dataset.pppEnd}`, { active: false }); toast('Plan ended'); route(); return; }
  const a = ev.target.closest('[data-ppp-ack]');
  if (a) { ev.preventDefault(); ev.stopPropagation(); await post(`/plans/${a.dataset.pppAck}/ack`, {}); toast('Alert acknowledged'); refreshPlanBar(); return; }
});
document.addEventListener('submit', async ev => {
  const wf = ev.target.closest('.ppp-wex-form');
  if (wf) {
    ev.preventDefault();
    const fd = Object.fromEntries(new FormData(wf));
    const wex_details = {};
    for (const k of ['billing_terms', 'visit_count', 'visits_remaining', 'payments_applied', 'remaining_balance', 'plan_notes', 'contract_terms']) wex_details[k] = (fd[k] ?? '').trim();
    try { await post(`/plans/${wf.dataset.plan}`, { wex_details }); toast('Plan details saved'); route(); } catch (e) { toast(e.message || 'Could not save'); }
    return;
  }
  const form = ev.target.closest('.ppp-form'); if (!form) return;
  ev.preventDefault();
  pppSyncForm(form);
  const fd = Object.fromEntries(new FormData(form));
  const windowBody = fd.window_mode === 'custom'
    ? { windows: [...form.querySelectorAll('[data-ppp-window]')].map(r => {
        const name = r.querySelector('[name=window_name]').value;
        return { start_month: +r.querySelector('[name=window_start]').value, end_month: +r.querySelector('[name=window_end]').value, ...(name ? { job_name: name } : {}) };
      }) }
    : { summer_window: fd.summer_window, winter_window: fd.winter_window };
  try {
    if (form.dataset.plan) await post(`/plans/${form.dataset.plan}`, windowBody);
    else await post('/plans/enroll', { customer_id: +(fd.customer_id || form.dataset.cust), ...windowBody, ...(fd.price ? { price: +fd.price } : {}) });
    toast(form.dataset.plan ? 'Windows saved' : 'Enrolled in PPP'); route();
  } catch (e) { toast(e.message || 'Could not save'); }
});
/** Office-only sticky "plan visit coming up" note (modeled on the completed-invoice note). Follows staff page to page. */
async function refreshPlanBar() {
  let bar = $('#ppp-bar');
  const hide = () => { if (bar) { bar.hidden = true; bar.innerHTML = ''; } };
  if (!ME || ME.role !== 'admin') { hide(); return; }
  try {
    const r = await api('/plans/upcoming');
    const items = r.items || [];
    if (!items.length) { hide(); return; }
    if (!bar) { bar = document.createElement('div'); bar.id = 'ppp-bar'; bar.setAttribute('role', 'status'); document.body.insertBefore(bar, $('#app')); }
    const alerts = items.filter(i => i.alert);
    const when = i => i.days_until < 0 ? `overdue ${-i.days_until}d` : i.days_until === 0 ? 'due today' : `due in ${i.days_until}d`;
    bar.hidden = false;
    bar.classList.toggle('alert', alerts.length > 0);
    bar.innerHTML = `<button type="button" class="ppp-btn" data-ppp-menu="1">${alerts.length ? '⚠️' : '★'} ${items.length === 1 ? `Plan visit coming up: ${esc(items[0].customer)} · ${when(items[0])}` : `${items.length} plan visits coming up${alerts.length ? ` · ${alerts.length} need attention` : ''}`}</button>
      <div class="ppp-menu" hidden>${items.map(i => `<div class="ppp-item${i.alert ? ' alert' : ''}"><a href="#/customers/${i.customer_id}">★ ${esc(i.customer)}</a> <span class="small">${esc(i.next_visit_due)}${i.next_service_window ? ' · ' + esc(i.next_service_window.label) : ''} · ${when(i)}</span> ${i.next_visit_job ? `<a class="btn sm blue" href="#/jobs/${i.next_visit_job.id}">Open checkup</a>` : `<button type="button" class="btn sm blue" data-sched="${i.id}">Book visit</button>`}${i.alert ? ` <button type="button" class="btn sm" data-ppp-ack="${i.id}">Got it</button>` : ''}</div>`).join('')}</div>`;
    bar.querySelector('[data-ppp-menu]').onclick = ev => { ev.preventDefault(); const m = bar.querySelector('.ppp-menu'); m.hidden = !m.hidden; };
    bar.querySelectorAll('[data-sched]').forEach(b => b.onclick = async () => { const j = await post(`/agreements/${b.dataset.sched}/schedule`, {}); toast('Visit booked'); location.hash = `#/jobs/${j.id}`; });
  } catch { hide(); }
}
const qs = () => new URLSearchParams(location.hash.split('?')[1] || '');

// ---------------- Shared bits ----------------
const jn = j => j.id ? `<a class="jn" href="#/jobs/${j.id}" title="Open job ${esc(j.job_no || '')}">${esc(j.job_no || '')}</a>` : `<b class="jn">${esc(j.job_no || '')}</b>`;
const jnPlain = j => `<b class="jn">${esc(j.job_no || '')}</b>`;
const ROLE = { customer: 'Customer', spouse: 'Spouse', tenant: 'Tenant', property_manager: 'Property mgr', on_site: 'On-site', billing: 'Billing', other: 'Other' };
const extraPhones = c => { try { return (typeof c.extra_phones === 'string' ? JSON.parse(c.extra_phones || '[]') : (c.extra_phones || [])); } catch { return []; } };
const contactsHtml = j => (j.contacts || []).map(c => `<div class="ct"><span class="role">${ROLE[c.role] || c.role}</span> ${esc(c.name)} ${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : '<span class="nophone">no number on file</span>'}${extraPhones(c).map(p => ` <a class="small" href="tel:${esc(p.number)}">${esc(p.label ? p.label + ' ' : '')}${esc(p.number)}</a>`).join('')}</div>`).join('');
const accessHtml = j => {
  const a = j.access || {}, code = a.code || '', notes = a.notes || j.access_notes || '';
  if (!code && !notes && !a.gate_code && !a.property_type) return '';
  const extra = [a.gate_code && a.gate_code !== code ? `gate <b>${esc(a.gate_code)}</b>` : '', a.location_code && a.location_code !== code ? `location code <b>${esc(a.location_code)}</b>` : ''].filter(Boolean).join(' · ');
  return `<div class="access">🔑 <b>${esc(code)}</b>${extra ? ` <span class="small">${extra}</span>` : ''}${a.property_type ? ` <span class="chip">${esc(a.property_type)}</span>` : ''}${notes ? ` <span class="small">${esc(notes)}</span>` : ''}</div>`;
};

/** Compact lock/key chip for the phone job card (and Today cards). Tap expands if the notes are long. */
function phoneAccessChip(j) {
  return `<button type="button" class="ph-access-chip access-one-tap" data-cp-job="${j.id}" aria-haspopup="dialog">${ico('key', 16)}<span>Access & contacts</span><span class="access-chevron">›</span></button>`;
}
function wireAccessChip(root) {
  (root || document).querySelectorAll('[data-access-expand]').forEach(b => {
    b.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); const on = b.classList.toggle('open'); b.setAttribute('aria-expanded', on ? 'true' : 'false'); };
  });
}

const techNames = j => (j.techs || []).map(t => (t.nickname || t.name) + (t.primary ? '' : ' (helper)')).join(', ');
const techsLine = j => (j.techs || []).length > 1 ? `<div class="small muted">👥 ${esc(techNames(j))}</div>` : '';
const LIFE = { request: 'Service request', scheduled: 'Scheduled', in_progress: 'In progress', complete: 'Complete', canceled: 'Canceled' };
const noteDisplayLabel = t => NOTE_LABEL[t] || ({ proposal: 'Proposal note', appointment: 'Appointment note' })[t] || t || '';
const NOTE_LABEL = { initial_call: 'Initial Call', call: 'Call', job: 'Job note', customer: 'Customer note', invoice: 'Invoice note' };
const mins = m => m == null ? '—' : `${Math.floor(m / 60) ? Math.floor(m / 60) + 'h' : ''}${m % 60 ? (Math.floor(m / 60) ? ' ' : '') + m % 60 + 'm' : ''}`;
const DUR_OPTS = [30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 480];
const durationOptions = selected => {
  const cur = selected == null || selected === '' ? 90 : +selected;
  const opts = DUR_OPTS.includes(cur) ? DUR_OPTS : [...DUR_OPTS, cur].sort((a, b) => a - b);
  return opts.map(m => `<option value="${m}" ${m === cur ? 'selected' : ''}>${mins(m)}</option>`).join('');
};
const jobDuration = j => (j && j.duration_min != null ? +j.duration_min : (j && j.duration != null ? +j.duration : 90));

const FLAG_TYPES = ['Additional Services Needed', 'Awaiting Duct Measurements', 'Awaiting Electrical Upgrade', 'Awaiting Equipment', 'Awaiting for a Response', 'General', 'Part Order', 'Payment Collection', 'Portable Pick Up', 'Proposal', 'Reschedule'];
const sel = (name, opts, cur) => `<select name="${name}">${opts.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
let TECHS = null;
const techs = async () => (TECHS = await api('/techs'));   // always refetch: a user just added or marked on-schedule must show up now

/** Status change. The server answers 409 + a diff when time entries would change; nothing is applied until the person confirms.
 *  Cancel/close of the confirm dialog = no request at all. Offline taps are queued (see queue below). */
async function setStatus(job, to, pos) {
  const path=`/jobs/${job.id}/status`;
  const body={status:to,expect_status:job.status,...(pos||{})};
  try{return await post(path,body);}
  catch(e){
    if(e.offline)return saveOfflineTap(job,to,null,body);
    if(!e.data?.needs_confirmation)throw e;
    const d=e.data.diff,t=x=>x?fmtAt(x):'—';
    const msg=[`Change ${d.job_no}: ${d.from_label} → ${d.to_label}?`,'',`Actual start: ${t(d.actual_start.from)} → ${t(d.actual_start.to)}`,`Actual end: ${t(d.actual_end.from)} → ${t(d.actual_end.to)}`,`Job time: ${mins(d.job_time_min.from)} → ${mins(d.job_time_min.to)}`,'',...d.other,'','OK applies it. Cancel changes nothing.'].join('\n');
    if(!confirm(msg)){toast('No change made');return null;}
    try{return await post(path,{...body,confirm:true});}
    catch(e){if(e.offline)return saveOfflineTap(job,to,null,body);throw e;}
  }
}
const TAPQ='fsmQueue';
const queueOwner=()=>ME?.email||String(ME?.id||'');
const queueRead=()=>{try{const q=JSON.parse(localStorage[TAPQ]||'[]');return Array.isArray(q)?q:[];}catch{return [];}};
const queueWrite=q=>{localStorage[TAPQ]=JSON.stringify(q);};
const queuePath=t=>'/jobs/'+t.id+(t.visit_id?'/visits/'+t.visit_id:'')+'/status';
const queueGroup=t=>t.id+':'+(t.visit_id||'job');
function saveOfflineTap(job,to,visit_id,body){
  if(!ME||!confirm(`Offline. Save "${TECH[to]||to}" for #${job.job_no||job.id} using the time of this tap? It will sync when connected, or ask for review if the status changed.`))return null;
  try{
    const owner=queueOwner(),q=queueRead(),g=queueGroup({id:job.id,visit_id});
    const prior=q.filter(t=>t.owner===owner&&queueGroup(t)===g).at(-1);
    if(prior?.review){toast('Review the earlier saved status first');return null;}
    if(prior?.status===to){toast('This status is already saved');return null;}
    queueWrite([...q,{id:job.id,visit_id,status:to,expect_status:prior?.status||body.expect_status,confirm:true,
      queued_at:Date.now(),owner,key:crypto.randomUUID(),job_no:job.job_no}]);
    toast('Saved offline. It will sync when online.');
    refreshQueueBanner();
  }catch(e){toast('Status was NOT saved: '+e.message);}
  return null;
}
function queueBannerHtml(){
  const q=queueRead().filter(t=>t?.owner===queueOwner());
  return q.length?`<div class="banner"><b>${q.length} saved status tap(s)</b> · ${q.filter(t=>t.review).length} need review <button class="btn ghost sm" id="queue-review">Review / sync</button></div>`:'';
}
function refreshQueueBanner(){const el=$('#offline-status-banner');if(el){el.innerHTML=queueBannerHtml();el.querySelector('#queue-review')?.addEventListener('click',openQueueReview);}}
function openQueueReview(){
  const q=queueRead().filter(t=>t?.owner===queueOwner());
  const d=dlgBox(`<h2>Saved offline status taps</h2><p class="small muted">If a job has changed, check the current status before discarding a saved tap. Retrying never overrides the server's status or time checks.</p>${q.map(t=>`<div class="row" style="flex-wrap:wrap"><a href="#/jobs/${t.id}">Job ${esc(t.job_no||t.id)}${t.visit_id?' · Visit '+esc(t.visit_id):''}</a><b>${esc(TECH[t.status]||t.status)}</b><small>${esc(fmtAt(t.queued_at))}</small><span class="small">${esc(t.review?t.error||'Needs review':'Pending')}</span><button class="btn ghost sm" data-discard-tap="${esc(t.key)}">Discard</button>${t.review?`<button class="btn ghost sm" data-retry-tap="${esc(t.key)}">Retry</button>`:''}</div>`).join('')||'Nothing waiting.'}<div class="row"><button class="btn" id="sync-taps">Sync now</button><button class="btn ghost" data-dismiss>Close</button></div>`);
  d.querySelectorAll('[data-discard-tap]').forEach(b=>b.onclick=()=>{if(confirm('Discard this saved status without changing the job?')){queueWrite(queueRead().filter(t=>!(t.owner===queueOwner()&&t.key===b.dataset.discardTap)));d.close();refreshQueueBanner();openQueueReview();}});
  d.querySelectorAll('[data-retry-tap]').forEach(b=>b.onclick=()=>{queueWrite(queueRead().map(t=>t.owner===queueOwner()&&t.key===b.dataset.retryTap?{...t,review:false,error:null}:t));d.close();flushQueue();});
  d.querySelector('#sync-taps').onclick=()=>{d.close();flushQueue();};
}
let flushingQueue=false;
async function flushQueue(){
  if(flushingQueue||!ME||!navigator.onLine)return;
  flushingQueue=true;const owner=queueOwner();let sent=0;const blocked=new Set();
  try{
    for(const t of queueRead().filter(x=>x?.owner===owner)){
      if(t.review){blocked.add(queueGroup(t));continue;}
      if(blocked.has(queueGroup(t)))continue;
      try{
        await api(queuePath(t),{method:'POST',headers:{'Idempotency-Key':t.key},body:{status:t.status,expect_status:t.expect_status,confirm:t.confirm,queued_at:t.queued_at}});
        queueWrite(queueRead().filter(x=>!(x.owner===owner&&x.key===t.key)));sent++;
      }catch(e){
        if(e.offline||e.status>=500||e.status===429)break;
        blocked.add(queueGroup(t));
        queueWrite(queueRead().map(x=>x.owner===owner&&x.key===t.key?{...x,review:true,error:e.message}:x));
        toast('Saved status needs review: '+e.message);
      }
    }
  }finally{flushingQueue=false;refreshQueueBanner();if(sent){toast('Sent '+sent+' saved status tap(s)');if(location.hash.startsWith('#/tech'))route();}}
}
window.addEventListener('online',flushQueue);
window.addEventListener('focus',flushQueue);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)flushQueue();});
if ('serviceWorker' in navigator) navigator.serviceWorker.register(BASE + '/sw.js?v=41.0.1').catch(() => {});

function progressBar(j) {
  const stages = (j.progress || []).filter(p => !p.hidden);
  return `<div class="stages" role="navigation" aria-label="Job stages">${stages.map(p => {
    const check = p.state === 'done' ? '<span class="st-check" aria-hidden="true">✓</span>' : '';
    return `<button type="button" class="stage ${p.state}" data-stage="${p.key}" data-doc="${p.document_id || ''}" aria-current="${p.state === 'current' ? 'step' : 'false'}"${p.key === 'payment' ? ` style="--fill:${+p.fill_pct || 0}%" data-fill="${+p.fill_pct || 0}"` : ''}>
      <span class="st-name">${check}${esc(p.label)}</span>
      <span class="st-detail">${esc(p.detail || '')}</span>
    </button>`;
  }).join('')}</div>`;
}
async function onStageTab(j, key, docId, admin) {
  if (key === 'appointment') {
    const el = $('#job-schedule');
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const form = $('#sched-form');
    if (form) { form.open = true; form.querySelector('input,select,button')?.focus(); }
    return;
  }
  if (key === 'proposal' || key === 'invoice') {
    if (docId) { location.hash = `#/documents/${docId}`; return; }
    if (!admin) { toast(key === 'proposal' ? 'No proposal on this job yet.' : 'No invoice on this job yet.'); return; }
    try { const d = await post('/documents', { kind: key === 'proposal' ? 'estimate' : 'invoice', job_id: j.id }); location.hash = `#/documents/${d.id}`; }
    catch (er) { toast(er.message); }
    return;
  }
  if (key === 'payment') {
    if (!docId) { toast('Invoice first'); return; }
    location.hash = `#/documents/${docId}?pay=1`;
  }
}
function statusChips(j) {
  return `<span class="chip">Job: <b>${j.job_status_label}</b></span><span class="chip">Appointment: <b>${esc(j.appointment_status)}</b> · ${j.confirmed_label}</span><span class="chip">Tech: ${pill(j.status)}</span>`;
}
// ---- multi-visit helpers ----
const minsOr0 = m => (m ? mins(m) : '') || '0m';
const fmtVisitDay = d => { if (!d) return ''; const t = new Date(d + 'T12:00:00Z'); return t.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); };
const VST = { idle: 'Idle', en_route: 'En Route', at_job: 'At Job', complete: 'Complete', canceled: 'Canceled' };
const visitTag = j => j.visit_count > 1 && j.visit_seq ? `<span class="jvis" title="Visit ${j.visit_seq} of ${j.visit_count}">V${j.visit_seq}</span>` : '';
/** Real per-job totals: non-deleted visits and non-void invoices (not estimates). */
function jobCounts(j) {
  const visits = j.visit_count != null ? +j.visit_count : (j.visits || []).filter(v => !v.deleted_at).length;
  const invoices = j.invoice_count != null ? +j.invoice_count : (j.documents || []).filter(d => d.kind === 'invoice' && d.status !== 'void').length;
  return { visits, invoices };
}
function jobCountsHtml(j) {
  const { visits, invoices } = jobCounts(j);
  return `<span class="jcounts">Visits: ${visits} · Invoices: ${invoices}</span>`;
}
function visitInvoiceChips(j, v) {
  const invs = (j.documents || []).filter(d => d.kind === 'invoice' && d.status !== 'void' && d.visit_id === v.id);
  if (!invs.length) return `<span class="invchip none">No invoice</span>`;
  return invs.map(d => `<a class="invchip" href="#/documents/${d.id}">Invoice ${esc(d.number)}</a>`).join('');
}
const visitRollLine = j => (j.visit_count > 1 || j.total_actual_min || j.in_progress_min)
  ? `<div class="small muted vroll">🗓 ${j.visit_count || 0} visit${j.visit_count === 1 ? '' : 's'} · ${minsOr0(j.total_actual_min)} on job${j.in_progress_min ? ` · +${mins(j.in_progress_min)} running` : ''}</div>` : '';
/** Per-visit tech status: a job with one visit keeps the job-level flow (status + invoice prompt); 2+ visits move only that visit. */
async function setVisitStatus(j, v, to, pos) {
  if ((j.visit_count || 0) <= 1) return setStatus({ ...j, status: j.job_tech_status || j.status }, to, pos);
  const body={status:to,expect_status:v.status||undefined,...(pos||{})};
  try{return await post(`/jobs/${j.id}/visits/${v.id||v}/status`,body);}
  catch(e){if(e.offline)return saveOfflineTap(j,to,v.id||v,body);throw e;}
}
function visitForm(j, tl, v = {}) {
  const on = new Set(v.tech_ids || (v.id ? [] : [j.tech_id].filter(Boolean)));
  const types = (ME && ME.visit_types) || VISIT_TYPES_UI.map(([key, label]) => ({ key, label }));
  // v34: a new visit is preselected Callback only when a real prior visit logged on-site time (At Job / Complete).
  // A visit that was returned to the Service Queue before anyone was on site does not count.
  const priorOnSite = (j.visits || []).some(visitLoggedOnSite) || (j.events || []).some(e => e.status === 'at_job' || e.status === 'complete');
  const defType = v.visit_type || (v.id ? '' : (priorOnSite ? 'callback' : jobTypeKey(j)));
  const typeOpts = (v.visit_type === 'oncall' ? '<option value="oncall" selected>On call (current — not offered for new visits)</option>' : '') + types.map(t => `<option value="${esc(t.key)}" ${t.key === defType ? 'selected' : ''}>${esc(t.label)}</option>`).join('');
  return `<form id="vform" class="f">
    <label>Visit type<select name="visit_type">${typeOpts}</select></label>
    <label>Date<input type="date" name="date" value="${esc(v.date || today())}" required></label>
    <label>Start<input type="time" name="start" value="${esc(v.start || '09:00')}" required></label>
    <label>Duration<select name="duration_min">${durationOptions(v.duration || jobDuration(j))}</select></label>
    <fieldset class="vtechs"><legend>Techs</legend>${tl.map(t => `<label class="row" style="flex-direction:row;font-weight:400;gap:6px"><input type="checkbox" name="tech" value="${t.id}" ${on.has(t.id) ? 'checked' : ''}> ${esc(shortTech(t))}</label>`).join('')}</fieldset>
    <label>Notes<textarea name="notes" rows="2">${esc(v.notes || '')}</textarea></label>
    <div class="row" style="gap:8px"><button class="btn red">${v.id ? 'Save visit' : 'Add visit'}</button>${v.id ? '' : '<button type="button" class="btn ghost" id="vqueue" title="Adds the visit with no time; drag it onto the Schedule from the Service Queue">Add to queue (no time yet)</button>'}<button type="button" class="btn ghost" data-dismiss>Cancel</button></div></form>`;
}
function visitsCard(j, admin, isTech) {
  const vs = (j.visits || []).filter(v => !v.deleted_at), gone = (j.visits || []).filter(v => v.deleted_at);
  const r = j.visit_rollup || {};
  const row = v => {
    return `<div class="visit ${v.status === 'complete' ? 'done' : ''}${v.status === 'canceled' ? ' canceled visit-canceled' : ''}" data-visit="${v.id}">
      <div class="row vhead"><b>#${v.seq}</b> ${visitTypeTag(v)} ${v.date ? `<span>${esc(fmtVisitDay(v.date))} ${hm(v.scheduled_start)}–${hm(v.scheduled_end)}</span>` : '<span>Not scheduled yet <span class="small muted">(in the Service Queue on the Schedule)</span></span>'} <span class="small muted">${mins(v.duration)}</span><span class="sp"></span><span class="pill">${esc(VST[v.status] || v.status)}</span></div>
      <div class="small">${(v.techs || []).map(t => esc(shortTech(t))).join(', ') || '<span class="muted">No tech</span>'}${v.en_route_at ? ` · En Route ${fmtAt(v.en_route_at)}` : ''}</div>
      ${v.actual_start ? `<div class="small muted">Actual ${fmtAt(v.actual_start)}${v.actual_end ? ' → ' + fmtAt(v.actual_end) + ' · ' + minsOr0(v.actual_min) : ` (running ${mins(v.running_min || 0)})`}</div>` : ''}
      ${v.notes ? `<div class="small">${esc(v.notes)}</div>` : ''}
      <div class="v-invs">${visitInvoiceChips(j, v)}</div>
      ${admin ? `<div class="row vbtns"><button class="btn ghost sm" data-vedit="${v.id}">Edit</button>${v.status === 'canceled' ? '' : `<button class="btn ghost sm" data-vdoc="${v.id}">+ Invoice</button>`}<button class="btn ghost sm" data-vcancel="${v.id}">${v.status === 'canceled' ? 'Undo cancel' : 'Cancel visit'}</button><button class="btn ghost sm" data-vdel="${v.id}">Remove</button></div>` : ''}</div>`;
  };
  return `<div class="card" id="job-visits"><h2>Visits</h2>
    <div class="jcounts-line">${jobCountsHtml({ ...j, visit_count: r.visit_count ?? vs.length, invoice_count: j.invoice_count ?? (j.documents || []).filter(d => d.kind === 'invoice' && d.status !== 'void').length })}</div>
    <div class="vroll-box"><span><b>${r.visit_count ?? vs.length}</b> visits</span>${(r.callback_count || j.callback_count) ? `<span><b>${r.callback_count || j.callback_count}</b> callback${(r.callback_count || j.callback_count) === 1 ? "" : "s"}</span>` : ""}<span><b>${r.visits_complete ?? 0}</b> complete</span><span>Time on job <b>${minsOr0(j.total_actual_min)}</b>${j.in_progress_min ? ` <span class="small muted">+${mins(j.in_progress_min)} running</span>` : ''}</span>${r.charges_total != null ? `<span>Charges <b>${money(r.charges_total)}</b></span>` : ''}</div>
    ${vs.map(row).join('') || '<p class="muted">No visits yet. Schedule the job or add a visit.</p>'}
    ${admin && j.status !== 'canceled' ? '<button class="btn ghost sm" id="vadd">+ Add visit</button>' : ''}
    ${gone.length && admin ? `<details class="small muted"><summary>${gone.length} removed visit(s)</summary>${gone.map(v => `#${v.seq} ${esc(v.date || '')} ${esc(v.start || '')}`).join(' · ')}</details>` : ''}
    <p class="small muted">Time on job adds up finished visits (actual end − start); running visits show separately. ${(j.visit_count || 0) > 1 ? 'With several visits, a visit\'s status never completes the job or prompts the invoice.' : 'With one visit, the Tech status buttons on the job page also move this visit.'}</p></div>`;
}
function wireVisits(j, tl, redo) {
  const host = $('#job-visits'); if (!host) return;
  const find = id => j.visits.find(v => v.id === +id);
  const open = v => {
    const d = dlgBox(`<h2>${v ? `Edit visit #${v.seq}` : 'Add a visit'}</h2>${visitForm(j, tl, v || {})}`);
    d.querySelector('#vqueue')?.addEventListener('click', async () => {
      const f = d.querySelector('#vform');
      try { await post(`/jobs/${j.id}/visits`, { unscheduled: true, duration_min: +f.duration_min.value, notes: f.notes.value, visit_type: f.visit_type.value }); d.close(); toast('Visit added to the Service Queue on the Schedule'); redo(); } catch (er) { toast(er.message); }
    });
    d.querySelector('#vform').onsubmit = async e => {
      e.preventDefault(); const f = e.target;
      const body = { date: f.date.value, start: f.start.value, duration_min: +f.duration_min.value, notes: f.notes.value, tech_ids: [...f.querySelectorAll('[name=tech]:checked')].map(x => +x.value), visit_type: f.visit_type.value };
      try { v ? await patch(`/jobs/${j.id}/visits/${v.id}`, body) : await post(`/jobs/${j.id}/visits`, body); d.close(); toast(v ? 'Visit saved' : 'Visit added'); redo(); } catch (er) { toast(er.message); }
    };
  };
  $('#vadd') && ($('#vadd').onclick = () => open(null));
  host.querySelectorAll('[data-vedit]').forEach(b => b.onclick = () => open(find(b.dataset.vedit)));
  host.querySelectorAll('[data-vdoc]').forEach(b => b.onclick = async () => { try { const d = await post('/documents', { kind: 'invoice', job_id: j.id, visit_id: +b.dataset.vdoc }); location.hash = `#/documents/${d.id}`; } catch (e) { toast(e.message); } });
  host.querySelectorAll('[data-vcancel]').forEach(b => b.onclick = async () => {
    const v = find(b.dataset.vcancel), undo = v.status === 'canceled';
    if (!undo && !confirm(`Cancel visit #${v.seq} (${v.date || ''} ${v.start || ''})? It stays on the job's visits, greyed out, and leaves the schedule.`)) return;
    try { await post(`/jobs/${j.id}/visits/${v.id}/status`, { status: undo ? 'uncancel' : 'canceled' }); toast(undo ? 'Cancellation undone' : 'Visit canceled'); redo(); } catch (e) { toast(e.message); }
  });
  host.querySelectorAll('[data-vdel]').forEach(b => b.onclick = () => {
    const v = find(b.dataset.vdel);
    const d = dlgBox(`<h2>Are you sure?</h2><p>This will remove visit #${v.seq} (${esc(v.date)} ${esc(v.start)}–${esc(v.end)}). It leaves the schedule; it is kept on the job history (not deleted).</p><div class="row" style="gap:8px"><button class="btn red" id="vdelok">Remove visit</button><button class="btn ghost" data-dismiss>Cancel</button></div>`);
    d.querySelector('[data-dismiss]').addEventListener('click', () => d.close());
    d.querySelector('#vdelok').onclick = async () => { try { await del(`/jobs/${j.id}/visits/${v.id}`); d.close(); toast('Visit removed'); redo(); } catch (e) { toast(e.message); } };
  });
}
const actualClock = iso => clockText(clockZone(),new Date(iso));

// ---------------- Schedule (dashboard merged in) + always-visible Service Queue ----------------
const contactLine = j => { const c = (j.contacts || []).filter(x => x.phone).slice(0, 2); return `<div class="small muted">${c.map(x => `${ROLE[x.role] || x.role}: <a href="tel:${esc(x.phone)}">${esc(x.phone)}</a>`).join(' · ')}${j.access?.code ? ' · 🔑 ' + esc(j.access.code.slice(0, 28)) : ''}</div>`; };
const PRIO = j => j.priority === 'emergency' ? '<span class="pill p-emergency">EMERGENCY</span>' : j.priority === 'high' ? '<span class="pill p-high">High</span>' : '';
const SCHED_MODE_KEY = 'cp.schedMode';
const MY_TECH_KEY = 'cp.myTechPick';   // only set when someone picks another person; the default is the signed-in user
const SCHED_LIST_KEY = 'cp.schedList';
const PHONE_SCHED_KEY = 'cp.phoneSchedView';   // phone Schedule tab: 'list' | 'board' (default list)
const phoneSchedIsList = () => isPhone() && localStorage[PHONE_SCHED_KEY] !== 'board';
const SCHED_HIDE_DONE = 'cp.schedHideDone';
const GRID_START = 7 * 60, GRID_END = 18 * 60, PX_MIN = 1.1;  // 1 hour = 66px, fits name + gate + phone
const schedMode = () => localStorage[SCHED_MODE_KEY] === 'mine' ? 'mine' : 'full';
const myTechId = () => +localStorage[MY_TECH_KEY] || ME.id || 0;
const jobMin = t => t ? (+t.slice(11, 13) * 60 + +t.slice(14, 16)) : 0;
const fmtHour = m => { const h = Math.floor(m / 60), h12 = h % 12 || 12; return h12 + (h < 12 ? 'am' : 'pm'); };
const fmtLongDate = date => {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const [y, mo, d] = date.split('-').map(Number);
  return `${days[new Date(Date.UTC(y, mo - 1, d, 12)).getUTCDay()]} ${months[mo - 1]} ${d}, ${y}`;
};
const cleanName = n => String(n || '').replace(/\s*\(demo\)\s*/i, '').trim();
const lastInitial = name => {
  const parts = cleanName(name).split(/\s+/).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 1][0].toUpperCase() : '';
};
/** Short schedule label. Prefer a nickname over a truncated full name, e.g. "Sam T.". */
function fullTechName(t) {
  if (t && typeof t === 'object') return cleanName(t.name || '');
  return cleanName(t);
}
function shortTech(t) {
  const full = fullTechName(t);
  const nick = (t && typeof t === 'object' && t.nickname) ? String(t.nickname).trim() : '';
  if (nick) {
    const ini = lastInitial(full);
    return ini ? `${nick} ${ini}.` : nick;
  }
  return full;
}
const initialsOf = n => String(n || '').split(/\s+/).filter(Boolean).map(p => p[0]).slice(0, 2).join('').toUpperCase() || '?';
function initialsOfPerson(t) {
  const full = fullTechName(t);
  const nick = (t && typeof t === 'object' && t.nickname) ? String(t.nickname).trim() : '';
  if (nick) return (nick[0] + (lastInitial(full) || '')).toUpperCase();
  return initialsOf(full);
}
const avatarUrl = (id, at) => BASE + '/api/photos/user/' + id + (at ? '?t=' + encodeURIComponent(at) : '');
function avatar(t, size = 'sm') {
  const full = fullTechName(t) || shortTech(t);
  const id = t.id || t.tech_id;
  if (t.has_photo && id) return `<span class="avatar ${size}" title="${esc(full)}"><img src="${avatarUrl(id, t.photo_at)}" alt=""></span>`;
  return `<span class="avatar ${size} initials" title="${esc(full)}">${esc(initialsOfPerson(t))}</span>`;
}
function fmtChanges(detail) {
  if (detail == null || detail === '') return '';
  const d = typeof detail === 'string' ? (() => { try { return JSON.parse(detail); } catch { return null; } })() : detail;
  if (!d) return String(detail).slice(0, 160);
  if (Array.isArray(d.changes) && d.changes.length) {
    const text = d.changes.map(ch => `${ch.field}: ${ch.from ?? '—'} → ${ch.to ?? '—'}`).join('; ');
    return d.manual_price ? (text ? text + '; Manual price' : 'Manual price') : text;
  }
  const bits = [d.number, d.filename, d.summary, d.job_no, d.manual_price ? 'Manual price' : ''].filter(Boolean);
  return bits.join(' · ');
}
function historyFold(hist) {
  const rows = hist?.rows || (Array.isArray(hist) ? hist : []);
  const n = hist?.count ?? rows.length;
  const last = hist?.last || rows[0];
  if (!n || !last) return `<details class="history-fold"><summary class="muted">No edits yet</summary></details>`;
  const items = rows.map(e => {
    const ch = fmtChanges(e.detail);
    const act = e.action === 'document.email_draft' ? 'Opened email draft' : e.action;
    return `<li><b>${esc(act)}</b> · ${esc(e.actor_name || '')} <span class="small muted">${fmtAt(e.at)}${e.via ? ' · ' + esc(String(e.via).split(':')[0]) : ''}</span>${ch ? `<div class="small muted">${esc(ch)}</div>` : ''}</li>`;
  }).join('');
  return `<details class="history-fold"><summary>Last edited by ${esc(last.actor_name)}, ${fmtAt(last.at)} · ${n} change${n === 1 ? '' : 's'}</summary><ul class="timeline hist">${items}</ul></details>`;
}
async function cropCircle(file) {
  const img = await createImageBitmap(file);
  const size = 256, side = Math.min(img.width, img.height), sx = (img.width - side) / 2, sy = (img.height - side) / 2;
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.beginPath(); ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2); ctx.closePath(); ctx.clip();
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
  return new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.9));
}

const DEFAULT_GEO_R = 75;
function geoPickerHtml({ id, lat = '', lng = '', radius = DEFAULT_GEO_R, showRadius = true, findLabel = 'Find location', compact = false } = {}) {
  const has = lat !== '' && lat != null && lng !== '' && lng != null;
  return `<div class="geo-box${compact ? ' geo-box-sq' : ''}" data-geobox="${id}">
    <div class="row geo-actions"><button type="button" class="btn sm" data-find="${id}">${findLabel}</button><span class="geo-msg small muted" data-geomsg="${id}"></span></div>
    <div class="pinmap" id="${id}" data-lat="${has ? lat : ''}" data-lng="${has ? lng : ''}" data-radius="${radius || DEFAULT_GEO_R}" title="Drag the pin to fine-tune"></div>
    <div class="row small geo-coords">
      <label>Latitude<input name="lat" data-geolat="${id}" value="${esc(has ? lat : '')}" inputmode="decimal" placeholder="—"></label>
      <label>Longitude<input name="lng" data-geolng="${id}" value="${esc(has ? lng : '')}" inputmode="decimal" placeholder="—"></label>
      ${showRadius ? `<label>Geofence <input name="geofence_radius_m" type="number" min="30" max="2000" data-geor="${id}" value="${radius || DEFAULT_GEO_R}"> m</label>` : ''}
    </div>
    <p class="small muted">Find location looks up the address. Drag the pin to fine-tune it. The circle is the geofence (default ${radius || DEFAULT_GEO_R} m).</p>
  </div>`;
}
function mountPinMap(el, { addressOf, onSave, readOnly } = {}) {
  if (!window.L || !el || el._map) return el._api;
  const id = el.id;
  const has = el.dataset.lat !== '' && el.dataset.lng !== '';
  const start = has ? [+el.dataset.lat, +el.dataset.lng] : [32.2226, -110.9747];
  const map = L.map(el, { scrollWheelZoom: false, tap: true }).setView(start, has ? 16 : 12);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin', attribution: '© OpenStreetMap' }).addTo(map);
  el._map = map;
  let mk = null, circle = null;
  const radiusOf = () => Math.max(30, Math.min(2000, +(document.querySelector(`[data-geor="${id}"]`)?.value) || +el.dataset.radius || DEFAULT_GEO_R));
  const setPos = (la, ln, { zoom = 16 } = {}) => {
    if (!Number.isFinite(+la) || !Number.isFinite(+ln)) return;
    el.dataset.lat = la; el.dataset.lng = ln;
    const latInp = document.querySelector(`[data-geolat="${id}"]`);
    const lngInp = document.querySelector(`[data-geolng="${id}"]`);
    if (latInp) latInp.value = (+la).toFixed(6);
    if (lngInp) lngInp.value = (+ln).toFixed(6);
    if (!mk) {
      mk = L.marker([la, ln], { draggable: !readOnly && !ME.read_only }).addTo(map);
      mk.on('drag', () => { const p = mk.getLatLng(); if (circle) circle.setLatLng(p); });
      mk.on('dragend', async () => {
        const p = mk.getLatLng();
        setPos(p.lat, p.lng);
        if (onSave) try { await onSave({ lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6), geofence_radius_m: radiusOf() }); toast('Pin saved'); } catch (er) { toast(er.message); }
      });
    } else mk.setLatLng([la, ln]);
    if (!circle) circle = L.circle([la, ln], { radius: radiusOf(), color: '#1a73e8', weight: 2, fillOpacity: 0.15 }).addTo(map);
    else { circle.setLatLng([la, ln]); circle.setRadius(radiusOf()); }
    map.setView([la, ln], zoom);
    setTimeout(() => map.invalidateSize(), 80);
  };
  if (has) setPos(+el.dataset.lat, +el.dataset.lng);
  setTimeout(() => map.invalidateSize(), 100);
  document.querySelector(`[data-geor="${id}"]`)?.addEventListener('change', async () => {
    const r = radiusOf(); el.dataset.radius = r;
    if (circle) circle.setRadius(r);
    if (onSave && el.dataset.lat) try { await onSave({ geofence_radius_m: r, lat: +el.dataset.lat, lng: +el.dataset.lng }); toast('Radius saved'); } catch (er) { toast(er.message); }
  });
  document.querySelector(`[data-find="${id}"]`)?.addEventListener('click', async () => {
    const msg = document.querySelector(`[data-geomsg="${id}"]`);
    const addr = addressOf ? addressOf() : {};
    if (!String(addr.address || '').trim()) { if (msg) msg.textContent = 'Enter a street address first.'; toast('Enter a street address first.'); return; }
    if (msg) msg.textContent = 'Looking up…';
    try {
      const r = await post('/geocode', addr);
      if (!r.found) { const w = r.warning || 'Nothing was found for that address. Check the street, city, and ZIP, or drop a pin by hand.'; if (msg) msg.textContent = w; toast(w); return; }
      if (msg) msg.textContent = r.display_name || 'Location found.';
      setPos(r.lat, r.lng);
      if (onSave) try { await onSave({ lat: r.lat, lng: r.lng, geofence_radius_m: radiusOf() }); } catch (er) { toast(er.message); }
      toast('Location found. Drag the pin to fine-tune.');
    } catch (er) { if (msg) msg.textContent = er.message; toast(er.message); }
  });
  el._api = { setPos, map };
  return el._api;
}

function addrGridHtml({ names = {}, values = {}, streetRequired = false, ipvPath = null, streetExtra = '' } = {}) {
  const n = { street: 'address', unit: 'unit', city: 'city', state: 'state', zip: 'zip', ...names };
  const v = { street: '', unit: '', city: ME.business.city, state: ME.business.state, zip: '', ...values };
  const inp = (role, extra = '') => {
    const val = v[role] ?? '';
    const req = (role === 'street' && streetRequired) ? ' required' : '';
    const bits = `data-addr-field="${role}" autocomplete="off" ${extra}${req}`;
    if (ipvPath) return ipv(ipvPath, n[role], val, bits);
    return `<input name="${n[role]}" value="${esc(val)}" ${bits}>`;
  };
  return `<div class="addr-grid" data-addr-suggest>
    <label class="addr-street">Street${inp('street', streetExtra)}</label>
    <label class="addr-unit">Unit#${inp('unit', 'placeholder="Apt / Unit / Ste #"')}</label>
    <label>City${inp('city')}</label>
    <label class="addr-st">State${inp('state', 'maxlength="2"')}</label>
    <label>ZIP${inp('zip', 'inputmode="numeric"')}</label>
  </div>`;
}
function bindAddressSuggest(root) {
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll('[data-addr-suggest]').forEach(box => {
    if (box._addrBound) return;
    const street = box.querySelector('[data-addr-field="street"]');
    if (!street) return;
    box._addrBound = true;
    street.setAttribute('autocomplete', 'off');
    street.setAttribute('aria-autocomplete', 'list');
    const wrap = document.createElement('div');
    wrap.className = 'addr-suggest-wrap';
    street.parentNode.insertBefore(wrap, street);
    wrap.appendChild(street);
    const list = document.createElement('div');
    list.className = 'addr-suggest-list';
    list.hidden = true;
    list.setAttribute('role', 'listbox');
    wrap.appendChild(list);
    let timer = 0, ac = null, items = [], sel = -1, seq = 0;
    const hide = () => { list.hidden = true; list.innerHTML = ''; items = []; sel = -1; };
    const paint = () => {
      list.querySelectorAll('.addr-suggest-item').forEach((b, i) => b.setAttribute('aria-selected', i === sel ? 'true' : 'false'));
      list.querySelector('.addr-suggest-item[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    };
    const fill = (sug) => {
      hide();
      const set = (role, val) => {
        const el = box.querySelector(`[data-addr-field="${role}"]`);
        if (!el || val == null || val === '') return el;
        el.value = val;
        return el;
      };
      const fields = [set('street', sug.street), set('city', sug.city), set('state', sug.state), set('zip', sug.zip)];
      const form = box.closest('form') || box;
      if (sug.lat != null && form.querySelector) {
        const lat = form.querySelector('[name=lat]');
        const lng = form.querySelector('[name=lng]');
        if (lat) lat.value = sug.lat;
        if (lng) lng.value = sug.lng;
        form.querySelector('.pinmap')?._api?.setPos(sug.lat, sug.lng);
      }
      const patched = fields.filter(el => el && el.dataset.patch);
      const groups = new Map();
      for (const el of patched) {
        if (!groups.has(el.dataset.patch)) groups.set(el.dataset.patch, {});
        groups.get(el.dataset.patch)[el.dataset.f] = el.value;
      }
      if (groups.size) {
        for (const [path, body] of groups) {
          patch(path, body).then(() => {
            toast('Saved');
            patched.forEach(el => { el.classList.add('saved'); setTimeout(() => el.classList.remove('saved'), 900); });
          }).catch(e => toast(e.message));
        }
      }
    };
    const show = (suggestions) => {
      items = suggestions || [];
      sel = items.length ? 0 : -1;
      if (!items.length) { hide(); return; }
      list.innerHTML = items.map((s, i) => `<button type="button" class="addr-suggest-item" role="option" data-i="${i}" aria-selected="${i === 0 ? 'true' : 'false'}"><span class="as-main">${esc(s.street)}</span><span class="as-sub">${esc([s.city, s.state, s.zip].filter(Boolean).join(', '))}</span></button>`).join('') +
        `<div class="addr-suggest-attr">Suggestions from OpenStreetMap</div>`;
      list.hidden = false;
      list.querySelectorAll('.addr-suggest-item').forEach(btn => {
        btn.onmousedown = ev => ev.preventDefault();
        btn.onclick = () => fill(items[+btn.dataset.i]);
      });
    };
    const lookup = async () => {
      const q = street.value.trim();
      if (q.length < 3) { hide(); return; }
      const n = ++seq;
      if (ac) ac.abort();
      ac = new AbortController();
      try {
        const headers = {};
        if (localStorage.devUser) headers['X-Dev-User'] = localStorage.devUser;
        const r = await fetch(BASE + '/api/geo/suggest?q=' + encodeURIComponent(q), { headers, signal: ac.signal });
        if (n !== seq) return;
        if (!r.ok) { hide(); return; }
        const d = await r.json().catch(() => ({}));
        if (n !== seq) return;
        show(Array.isArray(d.suggestions) ? d.suggestions : []);
      } catch (e) { if (e.name !== 'AbortError') hide(); }
    };
    street.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(lookup, 300); });
    street.addEventListener('keydown', ev => {
      if (list.hidden || !items.length) return;
      if (ev.key === 'ArrowDown') { ev.preventDefault(); sel = Math.min(items.length - 1, sel + 1); paint(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); sel = Math.max(0, sel - 1); paint(); }
      else if (ev.key === 'Enter' && sel >= 0) { ev.preventDefault(); fill(items[sel]); }
      else if (ev.key === 'Escape') hide();
    });
    street.addEventListener('blur', () => setTimeout(hide, 180));
  });
}

async function uploadJobFile(jobId, file, note) {
  const fd = new FormData(); fd.append('photo', file); fd.append('kind', (file.type || '').startsWith('image/') ? 'photo' : 'attachment');
  if (note) fd.append('note', note);
  const headers = {}; if (localStorage.devUser) headers['X-Dev-User'] = localStorage.devUser;
  const r = await fetch(BASE + `/api/photos/${jobId}`, { method: 'POST', body: fd, headers });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error?.message || d.error || r.statusText);
  try { await OPS_UI.scanJobReceipt?.(jobId, file, note); } catch (e) { console.warn('Receipt check skipped', e); }
  return d;
}

const jobSpan = j => {
  const start = jobMin(j.scheduled_start);
  let end;
  if (j.scheduled_end) {
    end = jobMin(j.scheduled_end);
    if (end <= start) end += 12 * 60; // 9:30–1:30 stored as 01:30 still draws as a 4-hour afternoon block
  } else {
    end = start + (j.duration_min || j.duration || 90);
  }
  return { start, end };
};
/** Google-Calendar-style pack: overlap clusters share the column width evenly. */
function layoutDayJobs(jobs) {
  const items = jobs.filter(j => j.scheduled_start).map(j => ({ j, ...jobSpan(j) }))
    .sort((a, b) => a.start - b.start || a.end - b.end || (a.j.id || 0) - (b.j.id || 0));
  const clusters = [];
  let cur = [], curEnd = -Infinity;
  for (const it of items) {
    if (cur.length && it.start >= curEnd) { clusters.push(cur); cur = []; curEnd = -Infinity; }
    cur.push(it);
    curEnd = Math.max(curEnd, it.end);
  }
  if (cur.length) clusters.push(cur);
  for (const cluster of clusters) {
    const colEnd = [];
    for (const it of cluster) {
      let i = colEnd.findIndex(e => e <= it.start);
      if (i < 0) { i = colEnd.length; colEnd.push(it.end); } else colEnd[i] = it.end;
      it.col = i;
    }
    const n = Math.max(1, colEnd.length);
    for (const it of cluster) { it.cols = n; it.leftPct = (it.col / n) * 100; it.widthPct = 100 / n; }
  }
  return items;
}
const telDigits = p => String(p || '').replace(/[^\d+]/g, '');
function isMaintenanceContact(c) {
  if (!c || c.primary) return false;
  if (c.role === 'tenant' || c.role === 'property_manager') return false;
  return /^(maintenance|maintenance contact|maintenance manager|maintenance supervisor|maintenance technician|maintenance tech|maintenance staff|maintenance department)$/i.test(String(c.role_label || '').trim());
}
function contactRoleSuffix(j, c) {
  if (!c) return '';
  if (c.primary) return customerPhoneRole(j);
  if (c.role === 'tenant') return 'tenant';
  if (isMaintenanceContact(c)) return 'maintenance';
  if (c.role === 'property_manager') return 'manager';
  const label = String(c.role_label || '').trim().toLowerCase();
  if (c.role === 'customer' && /^(homeowner|home owner|owner|resident owner)$/.test(label)) return 'homeowner';
  return '';
}
function customerPhoneRole(j) {
  const explicit = j.profile_contacts?.main_contact_role;
  if (explicit === 'none') return '';
  if (['homeowner','tenant','maintenance','manager'].includes(explicit)) return explicit;
  const norm = p => String(p || '').replace(/\D/g, '').replace(/^1(\d{10})$/, '$1');
  const main = norm(j.customer_phone);
  if (main) {
    const matches = (j.contacts || []).filter(c => !c.primary && norm(c.phone) === main);
    const roles = [...new Set(matches.map(c => contactRoleSuffix(j, c)).filter(Boolean))];
    if (roles.length === 1) return roles[0];
  }
  if (j.customer_type === 'property_manager') return 'manager';
  if (j.customer_type === 'residential' && j.customer_type_source !== 'inferred') return 'homeowner';
  return '';
}
function scheduleCardPhoneInfo(j) {
  const t = v => String(v || '').trim();
  const pc = j.profile_contacts || {};
  const main = t(j.customer_phone), mainRole = main ? customerPhoneRole(j) : '';
  const scope = c => c.job_id != null ? 0 : c.location_id != null ? 1 : 2;
  const contacts = (j.contacts || []).filter(c => !c.primary && t(c.phone)).slice().sort((a, b) => scope(a) - scope(b));
  const find = (list, role) => list.find(c => contactRoleSuffix(j, c) === role);
  const result = (phone, role) => ({ phone: t(phone), role });

  if (t(j.tenant_phone)) return result(j.tenant_phone, 'tenant');
  let c = find(contacts.filter(x => scope(x) < 2), 'tenant');
  if (c) return result(c.phone, 'tenant');
  if (t(j.note_tenant_phone)) return result(j.note_tenant_phone, 'tenant');
  c = find(contacts, 'tenant');
  if (c) return result(c.phone, 'tenant');
  if (main && mainRole === 'tenant') return result(main, 'tenant');

  c = find(contacts.filter(x => scope(x) < 2), 'maintenance');
  if (c) return result(c.phone, 'maintenance');
  if (t(pc.maintenance_contact_phone)) return result(pc.maintenance_contact_phone, 'maintenance');
  c = find(contacts, 'maintenance');
  if (c) return result(c.phone, 'maintenance');
  if (main && mainRole === 'maintenance') return result(main, 'maintenance');

  c = find(contacts.filter(x => scope(x) < 2), 'manager');
  if (c) return result(c.phone, 'manager');
  c = find(contacts, 'manager');
  if (c) return result(c.phone, 'manager');
  if (t(pc.manager_phone)) return result(pc.manager_phone, 'manager');
  if (main && mainRole === 'manager') return result(main, 'manager');

  if (main) return result(main, mainRole);
  const fallback = (j.contacts || []).find(x => t(x.phone));
  return fallback ? result(fallback.phone, contactRoleSuffix(j, fallback)) : { phone: '', role: '' };
}
function customerProfileContact(c, role) {
  const list = (c.contacts || []).filter(x => x.role === role && x.location_id == null && x.job_id == null);
  return list.find(x => String(x.phone || '').trim()) || list[0] || null;
}
function profileContactsHtml(c) {
  const ready = Object.prototype.hasOwnProperty.call(c, 'maintenance_contact_phone');
  const tenant = customerProfileContact(c, 'tenant'), manager = customerProfileContact(c, 'property_manager');
  const rows = [
    ['main', 'Main contact / homeowner', { name: c.main_contact_name || '', phone: c.phone || '' }],
    ['tenant', 'Tenant', tenant || {}],
    ['maintenance', 'Maintenance contact', { name: c.maintenance_contact_name || '', phone: c.maintenance_contact_phone || '' }],
    ['manager', 'Property manager', manager || {}]
  ];
  const editable = ME?.role === 'admin' && ready;
  if (!editable) {
    return '<div class="profile-contacts"><h3>Contacts</h3>' + rows.map(([k, label, v]) => {
      const name = v.name || (k === 'main' ? c.name : '');
      return '<div class="profile-contact-read"><b>' + esc(label) + '</b><span>' + esc(name || '') + (v.phone ? ' <a class="cptel" href="tel:' + esc(telDigits(v.phone)) + '">' + esc(v.phone) + '</a>' : '') + (!name && !v.phone ? '<span class="muted">—</span>' : '') + '</span></div>';
    }).join('') + (!ready ? '<div class="small muted">Editing these contacts is available after the database update.</div>' : '') + '</div>';
  }
  const opts = [['','Automatic'],['homeowner','Homeowner'],['tenant','Tenant'],['maintenance','Maintenance'],['manager','Manager'],['none','No label']];
  return '<form class="profile-contacts" id="profile-contacts-form"><h3>Contacts</h3>' +
    '<div class="profile-contact-grid">' + rows.map(([k,label,v]) =>
      '<fieldset data-contact-slot="' + k + '"' + (v.id ? ' data-contact-id="' + esc(v.id) + '"' : '') + '><legend>' + esc(label) + '</legend>' +
      '<label>Name<input name="name" maxlength="200" value="' + esc(v.name || '') + '" placeholder="' + esc(k === 'main' ? c.name : 'Name') + '"></label>' +
      '<label>Phone<input name="phone" type="tel" inputmode="tel" maxlength="200" value="' + esc(v.phone || '') + '" placeholder="Phone"></label>' +
      (k === 'main' ? '<label>Label<select name="role">' + opts.map(([value,text]) => '<option value="' + value + '"' + ((c.main_contact_role || '') === value ? ' selected' : '') + '>' + text + '</option>').join('') + '</select></label>' : '') +
      '</fieldset>').join('') + '</div>' +
    '<p class="small muted">Schedule cards use tenant, then maintenance contact, then property manager, then main contact. Contacts saved for a specific job or location can take priority.</p>' +
    '<button type="submit" class="btn sm">Save contacts</button></form>';
}
function wireProfileContacts(c) {
  const f = document.getElementById('profile-contacts-form');
  if (!f) return;
  const read = set => {
    const out = { name: set.querySelector('[name=name]').value.trim(), phone: set.querySelector('[name=phone]').value.trim() };
    if (set.dataset.contactSlot === 'main') out.role = set.querySelector('[name=role]').value || null;
    if (set.dataset.contactId) out.contact_id = +set.dataset.contactId;
    return out;
  };
  const sets = [...f.querySelectorAll('[data-contact-slot]')];
  const initial = new Map(sets.map(set => [set, JSON.stringify(read(set))]));
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const body = {};
    for (const set of sets) {
      const v = read(set);
      if (JSON.stringify(v) !== initial.get(set)) body[set.dataset.contactSlot] = v;
    }
    if (!Object.keys(body).length) { toast('No changes'); return; }
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    try { await patch('/customers/' + c.id + '/profile-contacts', body); toast('Contacts saved'); await route(); }
    catch (er) { btn.disabled = false; if (!er.handled) toast(er.message); }
  });
}
function scheduleCardPhone(j) { return scheduleCardPhoneInfo(j).phone; }
function schedulePhoneHtml(j) {
  const { phone, role } = scheduleCardPhoneInfo(j);
  const link = scheduleTelLink(phone, j.id);
  if (!link) return '';
  return '<span class="sched-phone">' + link + (role ? ' <small class="phone-role">-' + esc(role) + '</small>' : '') + '</span>';
}
function scheduleTelHref(p) { const raw = String(p || '').trim(); return (raw.startsWith('+') ? '+' : '') + raw.replace(/\D/g, ''); }
function scheduleTelLink(phone, jobId) { const n = scheduleTelHref(phone); return n ? `<a class="jtel" href="tel:${esc(n)}" data-tel="${esc(n)}"${jobId ? ` data-cp-job="${esc(jobId)}" aria-haspopup="dialog"` : ''} title="${jobId ? 'Contacts' : 'Call ' + esc(phone)}" onclick="event.stopPropagation()">${esc(phone)}</a>` : ''; }
function primaryContact(j) {
  const cs = j.contacts || [];
  return cs.find(c => c.role !== 'customer' && c.role !== 'tenant' && (c.name || c.phone))
    || cs.find(c => c.role === 'customer' || c.primary)
    || { name: j.customer, phone: j.customer_phone };
}
function tenantLine(j) {
  if (j.customer_type !== 'commercial' && j.customer_type !== 'property_manager') return '';
  const ten = (j.contacts || []).find(c => c.role === 'tenant') || {};
  const name = j.tenant_name || ten.name || '';
  return name ? `<span class="jtenant">Tenant: ${esc(name)}</span>` : '';
}
/** Real property name, ignoring placeholders like "Main" or a copy of the street.
 *  Pass locations.label (or a job's location_label). Never pass j.label — that is the job type. */
function locationPropertyName(label, address) {
  const n = String(label || '').trim();
  if (!n) return '';
  const low = n.toLowerCase();
  if (low === String(address || '').trim().toLowerCase()) return '';
  if (low === 'main' || low === 'main / billing' || low === 'main/billing' || low === 'service location' || low === 'service' || low === 'home' || low === 'house' || low === 'residence' || low === 'billing') return '';
  return n;
}
/** Schedule card title: service-address property name, else the customer name. */
function scheduleCardName(j) {
  return locationPropertyName(j?.location_label, j?.address) || String(j?.address || '').trim() || (j?.customer || '');
}
// Agenda cards label the customer/property and show the distinct street only once.
function scheduleAgendaName(j) {
  return locationPropertyName(j?.location_label,j?.address) || String(j?.customer||j?.customer_name||'').trim() || compactJobAddress(j);
}
function agendaAddress(j) {
  const address=compactJobAddress(j);
  return address.toLowerCase()===scheduleAgendaName(j).toLowerCase()?'':address;
}
function scheduleGateCode(j) {
  const a = j.access || {};
  return String(a.code || a.gate_code || a.location_code || j.access_code || j.loc_access_code || j.gate_code || '').trim();
}
/** Separate location gate code, only when it differs from the 🔑 access code already shown. */
function scheduleSecondGateCode(j) {
  const primary = scheduleGateCode(j);
  const gate = String((j.access && j.access.gate_code) || j.gate_code || '').trim();
  return gate && gate !== primary ? gate : '';
}
function jobBlock(j, flagged, opt = {}) {
  if (!j.scheduled_start) return '';
  const { start, end } = jobSpan(j);
  const top = Math.max(0, start - GRID_START) * PX_MIN;
  const h = Math.max(62, (Math.min(GRID_END, end) - Math.max(GRID_START, start)) * PX_MIN);
  if (h <= 0) return '';
  const flag = flagged ? '<span class="jflag" title="Flagged">⚑</span>' : '';
  const helper = j.helper_for_tech_id ? '<span class="jhelp" title="This tech is a helper on the job">helper</span>' : '';
  const crew = !j.helper_for_tech_id && (j.techs || []).length > 1 ? `<span class="jcrew" title="${esc(techNames(j))}">👥${j.techs.length}</span>` : '';
  const lay = opt.layout || { leftPct: 0, widthPct: 100, cols: 1 };
  let style = `top:${top}px;height:${h}px;left:calc(${lay.leftPct}% + 2px);width:calc(${lay.widthPct}% - 4px)`;
  if (opt.horizontal) {   // time runs across: overlapping blocks share the row height instead of the column width
    const left = Math.max(0, start - GRID_START) * PXH, w = Math.max(1, (Math.min(GRID_END, end) - Math.max(GRID_START, start)) * PXH);
    const inner = (opt.rowH || 72) - 8, hh = inner / Math.max(1, lay.cols);
    style = `left:${left}px;width:${w - 2}px;top:${4 + (lay.col || 0) * hh}px;height:${Math.max(62, hh - 2)}px`;
  }
  const dragOk = opt.drag && j.status === 'idle' && !j.helper_for_tech_id && j.visit_id;
  const phone = scheduleCardPhone(j);
  const gate = sessionStorage.showDispatchCodes === 'yes' ? scheduleGateCode(j) : '';
  const gate2 = gate ? scheduleSecondGateCode(j) : '';
  const gateShort = g => String(g).replace(/\s*\(demo\)\s*/ig, " ").replace(/^\s*(gate\s*code|gate|access\s*code|code|door\s*code)\s*[:#-]?\s*/i, "").trim() || String(g);
  const gateTitle = gate2 ? `${gate} · gate ${gate2}` : gate;
  const gateHtml = gate ? `<span class="jgate" title="${esc(gateTitle)}">🔑 ${esc(gateShort(gate))}</span>${gate2 ? `<span class="jgate jgate2" title="${esc(gateTitle)}">gate ${esc(gateShort(gate2))}</span>` : ''}` : '';
  const custName = String(j.customer || j.customer_name || '').trim();
  const preview = [custName,scheduleCardName(j),clk(start)+'–'+clk(end),techNames(j),j.visit_type_label,j.summary].filter(Boolean).join(' · ');
  const custTop = custName && custName !== scheduleCardName(j) ? `<b class="jcust" title="${esc(custName)}">${esc(custName)}</b>` : '';
  const body = `<b class="jname">${j.customer_plan ? pppStar() : ''}${esc(scheduleCardName(j))}</b>${gateHtml}${phone ? `${schedulePhoneHtml(j)}` : ''}`;
  return `<div class="jblock ${jobTypeClass(j)}${visitTypeClass(j)}${!j.tech_id ? ' unassigned' : ''}${j.status === 'complete' ? ' done' : ''}${j.helper_for_tech_id ? ' helper' : ''}${lay.cols > 1 ? ' split' : ''}${lay.cols >= 3 ? ' tight' : ''}${opt.horizontal ? ' hz' : ''}${gate2 ? ' has-gate2' : ''}${dragOk ? ' dragok' : ''}" role="link" tabindex="0" data-href="#/jobs/${j.id}" draggable="false" style="${style}" title="${esc(preview)}" aria-label="${esc(preview)}"${dragOk ? ` data-job="${j.id}" data-visit="${j.visit_id}" data-dur="${end - start}" data-start="${start}" data-tech="${opt.laneTech ?? ''}"` : ''}>
    ${flag}${helper}${crew}${visitTag(j)}${custTop}${body}</div>`;
}
function hourLane() {
  const hours = [];
  for (let m = GRID_START; m < GRID_END; m += 60) hours.push(`<div class="day-h" style="height:${60 * PX_MIN}px">${fmtHour(m)}</div>`);
  const lines = [];
  for (let m = GRID_START; m <= GRID_END; m += 30)
    lines.push(`<div class="day-line${m % 60 ? ' half' : ''}" style="top:${(m - GRID_START) * PX_MIN}px"></div>`);
  return { hours: hours.join(''), lines: lines.join(''), height: (GRID_END - GRID_START) * PX_MIN };
}

// ---------------- Schedule: layout toggle, queue panel, drag and drop ----------------
const PXH = 2; // horizontal layout: pixels per minute (an hour is 120px wide)
const clk = m => { m = Math.round(m); const h = Math.floor(m / 60) % 24, mm = m % 60; return `${h % 12 || 12}:${String(mm).padStart(2, '0')}${h < 12 ? 'a' : 'p'}`; };
const canPlace = () => !!ME && ME.role !== 'tech' && !(ME.read_only && !ME.dev);
let SQ_UPCOMING_OPEN = false;
let SQ = { items: [], techs: [], date: '' };      // what the queue panel shows right now (the tap dialog reads it)
let SCHED_KEEP = null;                             // scroll positions kept across a refresh after a drop
function keepSched() {
  const s = document.querySelector('.daygrid-scroll'), q = document.querySelector('.sq-list');
  SCHED_KEEP = { t: s ? s.scrollTop : 0, l: s ? s.scrollLeft : 0, q: q ? q.scrollTop : 0 };
}
async function refreshSched() { if (SCHED_HASH.test(location.hash || '#/')) { bustSchedCache(); keepSched(); await route(); } }

function hourLaneH() {
  const hours = [], lines = [];
  for (let m = GRID_START; m < GRID_END; m += 60) hours.push(`<div class="hday-h" style="left:${(m - GRID_START) * PXH}px;width:${60 * PXH}px">${fmtHour(m)}</div>`);
  for (let m = GRID_START; m <= GRID_END; m += 30) lines.push(`<div class="hday-line${m % 60 ? ' half' : ''}" style="left:${(m - GRID_START) * PXH}px"></div>`);
  return { hours: hours.join(''), lines: lines.join(''), width: (GRID_END - GRID_START) * PXH };
}

function queueCard(j) {
  const sched = j.scheduled_start, dur = jobDuration(j);
  const vis = j.queue_kind === 'unscheduled_visit' ? `<span class="jvis qvis" title="An extra visit with no time yet">Visit ${j.visit_seq || ''}</span>` : '';
  const when = j.queue_kind === 'unscheduled_visit' ? (sched ? `${sched.slice(5, 10).replace('-', '/')} ${hm(sched)} <b>needs a tech</b>` : 'No time yet')
    : sched ? `${sched.slice(5, 10).replace('-', '/')} ${hm(sched)} <b>needs a tech</b>` : esc(j.requested_window || 'Any time');
  return `<div class="qcard sq-card ${jobTypeClass(j)}${visitTypeClass(j)} ${sched ? 'unassigned' : ''} ${j.priority === 'emergency' ? 'emergency' : ''}" data-q="${j.id}" data-visit="${j.visit_id || ''}" data-dur="${dur}" data-kind="${j.queue_kind}" data-vtype="${j.visit_type || ''}">
    <div class="row"><span class="sq-grip" aria-hidden="true" title="Drag me onto the schedule">⠿</span>${typeLbl(j)}${visitTypeTag(j)}${vis}<span class="sp"></span>${jn(j)}</div>
    <div class="qcust">${j.do_not_service ? '<span class="pill dnspill">⛔ Do not service</span> ' : ''}${esc(j.customer)}</div>
    <div class="muted small">${esc(withUnit(j.address, j.unit))}${j.city ? ', ' + esc(j.city) : ''}</div>
    <div class="qmeta"><span>⏰ ${when}</span><span>⏱ ${mins(dur)}</span>${PRIO(j)}</div>
    <div class="small sq-sum">${esc(j.summary || '')}</div>
    ${j.maintenance_plan ? `<div class="small"><b>${esc(j.maintenance_plan.label)}</b>${j.maintenance_plan.date ? ' · ' + esc(j.maintenance_plan.date) : ''}${j.maintenance_plan.completed ? ' · completed' : ' · next visit'}${j.maintenance_plan.plan_status === 'upcoming' ? ' · Upcoming plan' + (j.maintenance_plan.start_date ? ' (starts ' + esc(j.maintenance_plan.start_date) + ')' : '') : j.maintenance_plan.plan_status === 'expired' ? ' · Expired / history' : j.maintenance_plan.plan_status === 'cancelled' ? ' · Cancelled' : ''}</div>` : ''}
    ${j.queue_deferred ? `<div class="small muted"><a href="#/jobs/${j.id}">Open job</a>${j.queue_deferred === 'hold' ? ' · On hold' : ''}</div>` : ''}
    <button type="button" class="btn ghost sm sq-sched">Schedule…</button></div>`;
}
function queueAside(q, open) {
  const items = q.items || [];
  return `<button type="button" class="sq-fab" id="sq-fab" aria-expanded="false" aria-controls="sched-queue">Queue <b>${items.length}</b></button>
    <aside class="sched-queue${open ? ' open' : ''}" id="sched-queue" aria-label="Service queue">
      <div class="sq-head"><h2>Service Queue <span class="sq-count">${items.length}</span></h2><button type="button" class="dlg-x sq-close" data-dismiss aria-label="Close queue">×</button></div>
      <label class="lc-field sq-sort"><span>Sort by</span><select id="sq-sort" aria-label="Sort service queue">${[['work_desc','Work date (newest to oldest)'],['work_asc','Work date (oldest to newest)'],['priority','Emergencies first']].map(([v,l]) => '<option value="' + v + '"' + ((QUEUE_SORTS.includes(jobSortLabel(QUEUE_SORT_KEY)) ? jobSortLabel(QUEUE_SORT_KEY) : 'work_desc') === v ? ' selected' : '') + '>' + l + '</option>').join('')}</select></label>
      <p class="small muted sq-hint">Drag a card onto a tech's time. On a phone, press and hold the card, then drag. Or tap <b>Schedule…</b></p>
      <div class="sq-list">${items.map(queueCard).join('') || '<p class="muted sq-empty">Nothing waiting. 🎉</p>'}
        ${(q.upcoming || []).length ? `<details class="sq-upcoming" ${SQ_UPCOMING_OPEN ? 'open' : ''}><summary>Upcoming maintenance (${q.upcoming.length})</summary>
          <p class="small muted">Plan checkups, upcoming maintenance, and held jobs that are not in the active queue. You can still schedule them here.</p>
          ${q.upcoming.map(queueCard).join('')}</details>` : ''}</div>
    </aside>`;
}

/** Undo bar (confirm toast with an Undo button). Lives on <body>, so it survives the schedule redrawing. */
function undoBar(msg, token) {
  document.getElementById('undo-bar')?.remove();
  const el = document.createElement('div'); el.id = 'undo-bar'; el.className = 'undo-bar'; el.setAttribute('role', 'status');
  el.innerHTML = `<span class="ub-msg">${esc(msg)}</span><button type="button" class="btn sm ub-undo">Undo</button><button type="button" class="icon-btn ub-x" aria-label="Dismiss">×</button>`;
  document.body.appendChild(el);
  const gone = () => { clearTimeout(el._h); el.remove(); };
  el._h = setTimeout(gone, 10000);
  el.querySelector('.ub-x').onclick = gone;
  el.querySelector('.ub-undo').onclick = async () => {
    el.querySelector('.ub-undo').disabled = true;
    try { await post(`/jobs/${token.job_id}/place/undo`, { undo: token }); gone(); toast('Undone'); await refreshSched(); }
    catch (er) { gone(); toast(er.message); }
  };
}
async function schedPlace(item, body) {
  const r = await withDnsGuard(x => post(`/jobs/${item.job}/place`, x), body);
  const when = `${clk(r.start.slice(0, 2) * 60 + +r.start.slice(3, 5))}–${r.end ? clk(r.end.slice(0, 2) * 60 + +r.end.slice(3, 5)) : ''}`;
  undoBar(`${item.moving ? 'Moved' : 'Scheduled'} ${item.no || ''} · ${item.tname || DUE_TODAY} · ${when}`.replace('  ', ' '), r.undo);
  await refreshSched();
  return r;
}

/** Tap-to-schedule (touch fallback, also works with a mouse): choose tech, day and a 15-minute start. */
function openSchedDialog(item) {
  const slots = [];
  for (let m = GRID_START; m < GRID_END; m += 15) slots.push(m);
  const pre = item.scheduled_start ? jobMin(item.scheduled_start) : 9 * 60, preSnap = Math.round(pre / 15) * 15;
  if (!slots.includes(preSnap)) slots.push(preSnap), slots.sort((a, b) => a - b);
  const tl = SQ.techs;
  const d = dlgBox(`<h2>Schedule ${esc(item.no || '')}</h2>
    <p class="muted">${esc(item.customer || '')}${item.summary ? ' · ' + esc(item.summary) : ''}</p>
    <form id="sd-form" class="sd-form">
      <label>Tech<select name="tech_id" required><option value="">Choose…</option>${tl.map(t => `<option value="${t.id}" title="${esc(fullTechName(t))}">${esc(shortTech(t))}</option>`).join('')}<option value="none">Due Today (no tech yet)</option></select></label>
      <div class="row"><label>Date<input type="date" name="date" value="${esc(item.scheduled_start ? item.scheduled_start.slice(0, 10) : SQ.date)}" required></label>
        <label>Start<select name="start">${slots.map(m => `<option value="${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}" ${m === preSnap ? 'selected' : ''}>${clk(m)}</option>`).join('')}</select></label>
        <label>Duration<select name="duration_min">${durationOptions(item.dur)}</select></label></div>
      <div class="nearest"><button type="button" class="btn ghost" data-near="${item.job}">📍 Assign nearest tech</button><div class="small muted ntout"></div></div>
      ${item.dns ? '<div class="banner dnsb">⛔ DO NOT SERVICE customer. Scheduling needs an office override.</div>' : ''}
      <button class="btn red big">Schedule</button><div class="small muted">Saves on this same job (no new record). Customer texts/emails stay off.</div>
    </form>`);
  const f = d.querySelector('#sd-form');
  f.querySelector('[data-near]').onclick = async () => {
    const out = f.querySelector('.ntout'); out.textContent = 'Measuring…';
    try {
      const r = await api(`/jobs/${item.job}/nearest-techs`);
      out.innerHTML = r.items.map(t => `<div>${t.skill_match ? '' : '⚠️ '}<b title="${esc(fullTechName(t))}">${esc(shortTech(t))}</b> ${t.distance_mi == null ? 'no position known' : t.distance_mi + ' mi'} <span class="muted">(${esc(t.from)}${t.skill_match ? '' : ', skills don\'t match'})</span></div>`).join('') + `<div class="muted">${esc(r.note)}</div>`;
      if (r.recommended) { f.querySelector('[name=tech_id]').value = r.recommended.tech_id; toast(`Picked ${r.recommended.name}. Check the time, then press Schedule.`); }
    } catch (er) { out.textContent = er.message; }
  };
  f.onsubmit = async e => {
    e.preventDefault(); const b = formData(f);
    const tid = b.tech_id === 'none' ? null : +b.tech_id;
    const t = tl.find(x => x.id === tid);
    try {
      await schedPlace({ ...item, tname: t ? shortTech(t) : '' }, { date: b.date, start: b.start, tech_id: tid, visit_id: item.visit || undefined, duration_min: +b.duration_min });
      d.close?.();
    } catch (er) { if (!er.handled) toast(er.message); }
  };
}

function wireSchedDnD() {
  const body = document.querySelector('.sched-body'); if (!body) return;
  const place = canPlace();
  const date = SQ.date;
  // phone tray
  const aside = $('#sched-queue'), fab = $('#sq-fab');
  const openTray = () => {
    if (!aside || aside.classList.contains('open')) return;
    aside.classList.add('open'); fab?.setAttribute('aria-expanded', 'true');
    attachDismiss(aside, { ignore: [fab, { contains: n => !!(n.closest && n.closest('.dlg-back, #undo-bar')) }], onClose: () => { aside.classList.remove('open'); fab?.setAttribute('aria-expanded', 'false'); } });
  };
  fab?.addEventListener('click', () => { if (aside.classList.contains('open')) aside.close?.(); else openTray(); });
  if (aside?.classList.contains('open')) { aside.classList.remove('open'); openTray(); }
  if (!place) return;
  // tap-to-schedule
  const itemOf = card => { const id = +card.dataset.q, vid = +card.dataset.visit || null;
    const j = SQ.items.find(x => x.id === id && (x.visit_id || null) === vid) || SQ.items.find(x => x.id === id) || {};
    return { job: id, visit: vid, no: j.job_no, customer: j.customer, summary: j.summary, scheduled_start: j.scheduled_start, dur: +card.dataset.dur || 90, dns: !!j.do_not_service }; };
  body.querySelectorAll('.sq-card').forEach(c => { c.addEventListener('click', e => { if (e.target.closest('a')) return; openSchedDialog(itemOf(c)); }); c.tabIndex = 0;
    c.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === c) openSchedDialog(itemOf(c)); }); });
  body.addEventListener('contextmenu', e => { if (e.target.closest('.sq-card, .jblock.dragok')) e.preventDefault(); });
  body.addEventListener('dragstart', e => { if (e.target.closest('.sq-card, .jblock')) e.preventDefault(); });

  // pointer drag: mouse moves past a few px; touch needs a press-and-hold (or the ⠿ grip) so scrolling still works
  const LONG = 380, SLOP = 7;
  let st = null;
  const stopTouch = ev => { if (ev.cancelable) ev.preventDefault(); };
  const laneAt = (x, y) => { for (const el of document.elementsFromPoint(x, y)) { const l = el.closest?.('[data-lane]') || el.closest?.('.hgrid-row')?.querySelector('[data-lane]'); if (l) return l; } return null; };
  function begin() {
    if (!st || st.on) return;
    st.on = true; clearTimeout(st.timer);
    const src = st.src, r = src.getBoundingClientRect(), isCard = src.classList.contains('sq-card');
    const g = src.cloneNode(true); g.classList.add('dnd-ghost'); g.querySelectorAll('.sq-sched, .sq-grip').forEach(n => n.remove()); g.removeAttribute('href'); g.removeAttribute('id');
    g.style.width = (isCard ? Math.min(240, r.width) : Math.max(110, r.width)) + 'px'; g.style.height = isCard ? 'auto' : r.height + 'px';
    g.insertAdjacentHTML('beforeend', '<div class="dnd-time"></div>');
    document.body.appendChild(g); st.ghost = g;
    st.gx = isCard ? 24 : Math.min(st.x0 - r.left, r.width); st.gy = isCard ? 14 : st.y0 - r.top;
    st.dur = +src.dataset.dur || 90; st.job = +(src.dataset.job || src.dataset.q); st.visit = +src.dataset.visit || null; st.card = isCard; st.fromTech = src.dataset.tech || '';
    if (isCard) { const j = itemOf(src); st.no = j.no; } else st.no = src.querySelector('.jnum')?.textContent || '';
    src.classList.add('dnd-src'); document.body.classList.add('dnd-on');
    try { src.setPointerCapture(st.pid); } catch {}
    window.addEventListener('touchmove', stopTouch, { passive: false });
    try { navigator.vibrate?.(12); } catch {}
    st.bx = st.x; st.by = st.y; st.armed = false;
    st.raf = requestAnimationFrame(auto); update();
  }
  function auto() {
    if (!st || !st.on) return;
    const sc = document.querySelector('.daygrid-scroll');
    if (!st.armed && Math.hypot(st.x - st.bx, st.y - st.by) > 48) st.armed = true;   // edge auto-scroll only after the finger/mouse has really moved
    if (sc && st.armed) {
      const r = sc.getBoundingClientRect(), E = 56, V = 14;
      let dx = 0, dy = 0;
      if (st.x >= r.left && st.x <= r.right && st.y >= r.top - 20 && st.y <= r.bottom + 20) {
        if (st.y < r.top + E + 40) dy = -V; else if (st.y > r.bottom - E) dy = V;
        if (st.x < r.left + E + 56) dx = -V; else if (st.x > r.right - E) dx = V;
      }
      if (dx || dy) { st.zt = st.zt || performance.now(); if (performance.now() - st.zt > 320) { sc.scrollBy(dx, dy); update(); } }   // only after hovering at the edge a moment, so a quick drag in from the sidebar never scrolls the grid
      else st.zt = 0;
    }
    st.raf = requestAnimationFrame(auto);
  }
  function update() {
    if (!st || !st.on) return;
    const g = st.ghost;
    g.style.left = (st.x - st.gx) + 'px'; g.style.top = (st.y - st.gy) + 'px';
    const lane = laneAt(st.x, st.y);
    let prev = st.preview;
    if (!lane) { st.drop = null; prev?.remove(); st.preview = null; g.classList.add('nodrop'); g.querySelector('.dnd-time').textContent = 'Drop on a tech\'s time'; return; }
    g.classList.remove('nodrop');
    const h = lane.dataset.o === 'h', rect = lane.getBoundingClientRect();
    const ref = h ? (st.x - st.gx - rect.left) : (st.y - st.gy - rect.top);
    const raw = GRID_START + ref / (h ? PXH : PX_MIN);
    const start = Math.max(GRID_START, Math.min(GRID_END - 15, Math.round(raw / 15) * 15));
    const len = Math.max(15, Math.min(st.dur, GRID_END - start));
    if (!prev) { prev = st.preview = document.createElement('div'); prev.className = 'dnd-preview'; }
    if (prev.parentNode !== lane) lane.appendChild(prev);
    if (h) prev.style.cssText = `left:${(start - GRID_START) * PXH}px;width:${len * PXH}px;top:3px;bottom:3px`;
    else prev.style.cssText = `top:${(start - GRID_START) * PX_MIN}px;height:${len * PX_MIN}px;left:2px;right:2px`;
    const tn = lane.dataset.tname || DUE_TODAY;
    prev.textContent = `${clk(start)}–${clk(start + st.dur)}`;
    g.querySelector('.dnd-time').textContent = `${tn} · ${clk(start)}–${clk(start + st.dur)}`;
    st.drop = { tech: lane.dataset.tech || '', tname: lane.dataset.tname || '', start };
  }
  const move = e => {
    if (!st || e.pointerId !== st.pid) return;
    st.x = e.clientX; st.y = e.clientY;
    if (!st.on) {
      if (Math.hypot(st.x - st.x0, st.y - st.y0) > SLOP) { if (st.touch) { finish(false); return; } begin(); }
      return;
    }
    if (e.cancelable) e.preventDefault();
    update();
  };
  const up = e => { if (!st || e.pointerId !== st.pid) return; st.x = e.clientX; st.y = e.clientY; if (st.on) update(); finish(e.type === 'pointerup'); };
  const key = e => { if (e.key === 'Escape' && st?.on) { e.stopPropagation(); finish(false); } };
  function finish(commit) {
    const s = st; if (!s) return; st = null;
    clearTimeout(s.timer); cancelAnimationFrame(s.raf);
    window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
    window.removeEventListener('keydown', key, true); window.removeEventListener('touchmove', stopTouch);
    if (!s.on) return;
    s.ghost?.remove(); s.preview?.remove(); s.src.classList.remove('dnd-src'); document.body.classList.remove('dnd-on');
    try { s.src.releasePointerCapture(s.pid); } catch {}
    const stop = ev => { ev.preventDefault(); ev.stopPropagation(); };   // the click that follows a drag must not open the job
    window.addEventListener('click', stop, true); setTimeout(() => window.removeEventListener('click', stop, true), 450);
    if (!commit || !s.drop) return;
    if (!s.card && s.drop.tech === s.fromTech && s.drop.start === s.startMin) return;   // dropped back where it was
    const tid = s.drop.tech ? +s.drop.tech : null;
    schedPlace({ job: s.job, no: s.no, tname: s.drop.tname, moving: !s.card }, { date, start: `${String(Math.floor(s.drop.start / 60)).padStart(2, '0')}:${String(s.drop.start % 60).padStart(2, '0')}`, tech_id: tid,
      visit_id: s.visit || undefined, from_tech_id: !s.card && s.fromTech ? +s.fromTech : undefined })
      .catch(er => { if (!er.handled) toast(er.message); });
  }
  body.addEventListener('pointerdown', e => {
    if (st || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const src = e.target.closest('.sq-card, .jblock.dragok'); if (!src) return;
    if (e.target.closest('.sq-sched, .jtel, a.jn')) return;
    st = { src, pid: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, on: false, touch: e.pointerType !== 'mouse' };
    st.startMin = src.dataset.start ? +src.dataset.start : null;
    window.addEventListener('pointermove', move, { passive: false }); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    window.addEventListener('keydown', key, true);
    if (st.touch) { if (e.target.closest('.sq-grip')) begin(); else st.timer = setTimeout(begin, LONG); }
  });
}


function wireSchedPinch(sc) {
  if (!isPhone() || !sc) return;
  const target = sc.querySelector('.daygrid, .hgrid') || sc.firstElementChild;
  if (!target) return;
  let scale = 1, startScale = 1, startDist = 0;
  const dist = ev => Math.hypot(ev.touches[0].clientX - ev.touches[1].clientX, ev.touches[0].clientY - ev.touches[1].clientY);
  sc.addEventListener('touchstart', ev => { if (ev.touches.length === 2) { startDist = dist(ev); startScale = scale; } }, { passive: true });
  sc.addEventListener('touchmove', ev => {
    if (ev.touches.length !== 2 || !startDist) return;
    ev.preventDefault();
    scale = Math.min(2.5, Math.max(1, startScale * dist(ev) / startDist));
    target.style.zoom = String(scale);
  }, { passive: false });
}

const office = officeTools({api,esc,money,setApp,me:()=>ME,active:tok=>!stale(tok),closeMenu,formatDate:fmtLongDate,clock:hm});
async function officeOverview(){ return office.overview(ROUTE_GEN); }

async function schedule() {
  const _rt = ROUTE_GEN;
  document.body.classList.add('sched-view');
  const date = qs().get('date') || today();
  const mode = schedMode();
  const listOn = isPhone() ? phoneSchedIsList() : localStorage[SCHED_LIST_KEY] === '1';
  const hideDone = localStorage[SCHED_HIDE_DONE] === '1';
  document.body.classList.toggle('sched-mine', mode === 'mine');
  const emptyDash = { pending_jobs: [], suggestions: [], invoice_prompts: [], flags_due: [] };
  const schedP = SCHED_CACHE.has(date)
    ? Promise.resolve(SCHED_CACHE.get(date))
    : api(`/schedule?date=${date}`).then(r => { SCHED_CACHE.set(date, r); return r; });
  let extrasOk = true;
  const extrasP = SCHED_EXTRAS
    ? Promise.resolve(SCHED_EXTRAS)
    : Promise.all([
        api('/dashboard').catch(e => { extrasOk = false; toast(e.message || 'Could not load dashboard'); return emptyDash; }),
        api('/flags?open=1').catch(e => { extrasOk = false; toast(e.message || 'Could not load flags'); return []; }),
        (ME.role !== 'tech' ? api('/work-queue' + (QUEUE_SORTS.includes(jobSortLabel(QUEUE_SORT_KEY)) ? '?sort=' + jobSortLabel(QUEUE_SORT_KEY) : '')).catch(e => { extrasOk = false; toast(e.message || 'Could not load the queue'); return null; }) : null),
      ]).then(([dash, fl, q]) => {
        const extras = { d: dash, flags: fl, queue: q };
        if (extrasOk) SCHED_EXTRAS = extras;
        return extras;
      });
  let s, d, flags, queue;
  try {
    const [sched, extras] = await Promise.all([schedP, extrasP]);
    s = sched; d = extras.d; flags = extras.flags; queue = extras.queue;
  } catch (e) {
    if (stale(_rt)) return;
    toast(e.message || 'Could not load the schedule');
    throw e;
  }
  if (stale(_rt)) return;
  const horiz = false;
  const flagRows = Array.isArray(flags) ? flags : [];
  const flagIds = new Set(flagRows.filter(f => !f.complete).map(f => f.job_id));
  const keep = j => !hideDone || j.status !== 'complete';
  const techs = s.techs || [];
  const picked = myTechId();
  const meTech = techs.find(t => t.id === picked) || null;
  const unassigned = (s.unassigned || []).filter(keep);
  const attn = d.pending_jobs.length + d.suggestions.length + d.invoice_prompts.length;
  const lane = hourLane();
  const dragOn = canPlace() && !listOn;
  const onCall = s.on_call || null, onCallId = onCall ? onCall.tech_id : null;
  const isOnCall = t => !!(t && t.id && t.id === onCallId);
  // Translucent wash behind the jobs from the very start of the day; pointer-events:none so jobs stay clickable/draggable.
  const band = t => isOnCall(t) ? '<div class="oncall-band" aria-hidden="true"><span class="oncall-tag">On call</span></div>' : '';
  const ocChip = t => isOnCall(t) ? '<em class="oncall-chip" title="On call today">On call</em>' : '';
  const laneAttrs = (t, o) => `data-lane data-o="${o}" data-tech="${t && t.id ? t.id : ''}" data-tname="${esc(t && t.id ? shortTech(t) : DUE_TODAY)}"`;
  const overlapN = jobs => Math.max(1, ...layoutDayJobs(jobs.filter(keep)).map(it => it.cols));
  const colW = n => { const w = `max(var(--col-w), ${Math.max(1, n) * 120}px)`; return `width:${w};min-width:${w};flex:0 0 ${w}`; };
  const col = (title, jobs, t, wcss = '') => { const laid = layoutDayJobs(jobs.filter(keep)); return `<div class="daygrid-col" ${laneAttrs(t, 'v')} style="height:${lane.height}px;${wcss}">${band(t)}${lane.lines}${laid.map(it => jobBlock(it.j, flagIds.has(it.j.id), { layout: it, mine: mode === 'mine', drag: dragOn, laneTech: t && t.id ? t.id : '' })).join('')}</div>`; };
  const hl = hourLaneH();
  const hrow = (t, jobs, title, sub = '') => {
    const laid = layoutDayJobs(jobs.filter(keep));
    const n = Math.max(1, ...laid.map(it => it.cols));
    const rowH = Math.max(72, 8 + 64 * n);
    return `<div class="hgrid-row" style="height:${rowH}px"><div class="hgrid-tech">${head(t, title, sub)}</div>
      <div class="hgrid-lane" ${laneAttrs(t, 'h')} style="width:${hl.width}px;height:${rowH}px">${band(t)}${hl.lines}${laid.map(it => jobBlock(it.j, flagIds.has(it.j.id), { layout: it, mine: mode === 'mine', drag: dragOn, laneTech: t && t.id ? t.id : '', horizontal: true, rowH })).join('')}</div></div>`;
  };
  const hgrid = rows => `<div class="daygrid-wrap"><div class="daygrid-scroll"><div class="hgrid${mode === 'mine' ? ' mine' : ''}" style="--hw:${hl.width}px">
    <div class="hgrid-head"><div class="hgrid-corner"></div><div class="hgrid-hours" style="width:${hl.width}px">${hl.hours}</div></div>${rows}</div></div></div>`;
  const head = (t, title, sub = '', wcss = '') => {
    const label = t && t.id ? shortTech(t) : title;
    const work = (t?.jobs || []).filter(j=>j.status !== 'canceled' && keep(j));
    const duration = work.reduce((n,j)=>{const {start,end}=jobSpan(j);return n+Math.max(0,end-start);},0);
    const workload = t?.id ? work.length + (work.length===1?' visit':' visits')+' · '+mins(duration) : '';
    const tip = t && t.id ? (fullTechName(t) || label)+' · '+workload : title;
    return `<div class="daygrid-tech${isOnCall(t) ? ' is-oncall' : ''}" style="${wcss}" title="${esc(tip)}${isOnCall(t) ? ' · On call' : ''}" aria-label="${esc(tip)}${isOnCall(t) ? ', on call' : ''}">${t && t.id ? avatar(t, 'md') : ''}<div><b>${esc(label)}</b>${ocChip(t)}${sub ? `<span>${esc(sub)}</span>` : ''}${workload ? `<span class="workload">${esc(workload)}</span>` : ''}</div></div>`;
  };

  let grid = '';
  if (mode === 'mine' && !meTech) {
    grid = `<div class="card pick-me"><p>You are not on the schedule board, so there is nothing under your name. Choose whose schedule to show (saved on this device).</p>
      <label>Person <select id="my-tech"><option value="">Select…</option>${techs.map(t => `<option value="${t.id}" title="${esc(fullTechName(t))}">${esc(shortTech(t))}</option>`).join('')}</select></label></div>`;
  } else if (listOn) {
    const cols = mode === 'mine' ? [meTech] : techs;
    grid = `<div class="tlist sched-agenda">${cols.map(t => `<div class="card tcard${isOnCall(t) ? ' is-oncall' : ''}"><h2 class="tcard-h" title="${esc(fullTechName(t))}">${avatar(t, 'md')} ${esc(shortTech(t))} ${ocChip(t)}<span class="muted small">${esc(t.truck || '')} · ${t.jobs.filter(keep).length} job${t.jobs.filter(keep).length === 1 ? '' : 's'}</span></h2>
      ${t.jobs.filter(keep).length ? `<table class="sl"><tr><th>Time</th><th>${mode === 'mine' ? 'Contact' : 'Job #'}</th><th>Name</th><th>Status</th></tr>${t.jobs.filter(keep).map(j => { const ct = primaryContact(j), phone = scheduleCardPhone(j), who = ct.name && ct.name !== j.customer ? ct.name : ''; const mid = mode === 'mine' ? `${who ? esc(who)+'<br>' : ''}${phone ? `${schedulePhoneHtml(j)}` : ''}` : `<b class="jn">${j.job_no}</b>`; return `<tr class="st-${j.status}" data-go="${j.id}"><td class="nw"><b>${hm(j.scheduled_start)}–${hm(j.scheduled_end)}</b></td><td>${mid}</td>
        <td>${(() => { const cust = String(j.customer || j.customer_name || '').trim(); const prop = locationPropertyName(j.location_label, j.address); const addr = String(withUnit(j.address || '', j.unit || '')).trim(); const nav = routeUrl(j); const title = cust || prop || j.job_no || ('Job #' + j.id); const sub = (cust && prop && prop.toLowerCase() !== cust.toLowerCase()) ? `<div class="muted small">${esc(prop)}</div>` : ''; const addrHtml = addr ? (nav ? `<div class="addr-row"><a class="addr-nav" target="_blank" rel="noopener" href="${esc(nav)}">🧭 ${esc(addr)}</a></div>` : `<div class="muted small">${esc(addr)}</div>`) : ''; return `<a class="jcust-link" href="#/jobs/${j.id}">${esc(title)}</a>${PRIO(j)} ${pend(j)}${sub}${addrHtml}${mode === 'mine' ? tenantLine(j).replace('jtenant','small muted') : ''}`; })()}${mode !== 'mine' && phone ? `<div class="jtel-row">${schedulePhoneHtml(j)}</div>` : ''}${isPhone()? `<button class="sched-access-btn" data-cp-job="${j.id}" aria-haspopup="dialog">Access & contacts</button>`:''}</td><td>${pill(j.status)}</td></tr>`; }).join('')}</table>` : '<p class="muted">Open all day</p>'}</div>`).join('')}
      ${mode === 'full' && unassigned.length ? `<div class="card tcard"><h2>Due Today</h2><table class="sl"><tr><th>Time</th><th>Job #</th><th>Customer</th></tr>${unassigned.map(j => `<tr data-go="${j.id}"><td class="nw"><b>${hm(j.scheduled_start)}–${hm(j.scheduled_end)}</b></td><td><b class="jn">${j.job_no}</b></td><td>${(() => { const cust = String(j.customer || j.customer_name || '').trim(); const prop = locationPropertyName(j.location_label, j.address); const addr = String(withUnit(j.address || '', j.unit || '')).trim(); const nav = routeUrl(j); const title = cust || prop || j.job_no || ('Job #' + j.id); const sub = (cust && prop && prop.toLowerCase() !== cust.toLowerCase()) ? `<div class="muted small">${esc(prop)}</div>` : ''; const addrHtml = addr ? (nav ? `<div class="addr-row"><a class="addr-nav" target="_blank" rel="noopener" href="${esc(nav)}">🧭 ${esc(addr)}</a></div>` : `<div class="muted small">${esc(addr)}</div>`) : ''; return `<a class="jcust-link" href="#/jobs/${j.id}">${esc(title)}</a>${sub}${addrHtml}`; })()}${scheduleCardPhone(j) ? `<div class="jtel-row">${schedulePhoneHtml(j)}</div>` : ''}</td></tr>`).join('')}</table></div>` : ''}</div>`;
  } else if (mode === 'mine' && horiz) {
    grid = hgrid(hrow(meTech, meTech.jobs, shortTech(meTech), meTech.truck || ''));
  } else if (mode === 'mine') {
    grid = `<div class="daygrid-wrap"><div class="daygrid-scroll"><div class="daygrid mine">
      <div class="daygrid-head"><div class="daygrid-corner"></div>${head(meTech, shortTech(meTech), meTech.truck || '')}</div>
      <div class="daygrid-body"><div class="daygrid-hours" style="height:${lane.height}px">${lane.hours}</div>
      <div class="daygrid-cols">${col(shortTech(meTech), meTech.jobs, meTech)}</div></div>
    </div></div></div>`;
  } else if (horiz) {
    grid = hgrid(techs.map(t => hrow(t, t.jobs, shortTech(t), t.truck || '')).join('') + hrow(null, unassigned, DUE_TODAY));
  } else {
    const colCss = jobs => colW(overlapN(jobs));
    const colCount = Math.max(1, techs.length + 1);
    const customW = savedColWidth();
    const dgStyle = `--col-count:${colCount}${customW ? `;--col-w:${customW}px` : ''}`;
    const heads = ['<div class="daygrid-corner"></div>', ...techs.map(t => head(t, shortTech(t), t.truck || '', colCss(t.jobs))), head(null, DUE_TODAY, '', colCss(unassigned))];
    const cols = [...techs.map(t => col(t.name, t.jobs, t, colCss(t.jobs))), col(DUE_TODAY, unassigned, null, colCss(unassigned))];
    grid = `<div class="daygrid-wrap"><div class="daygrid-scroll"><div class="daygrid" style="${dgStyle}">
      <div class="daygrid-head">${heads.join('')}</div>
      <div class="daygrid-body"><div class="daygrid-hours" style="height:${lane.height}px">${lane.hours}</div>
      <div class="daygrid-cols">${cols.join('')}</div></div>
    </div></div></div>`;
  }

  const techOpts = techs.map(t => `<option value="${t.id}" ${t.id === picked ? 'selected' : ''} title="${esc(fullTechName(t))}">${esc(shortTech(t))}</option>`).join('');
  if (!setApp(`<div class="sched-chrome">
    <div class="sched-top">
      <button type="button" class="icon-btn" id="sched-back" aria-label="Back">←</button>
      <h1>Schedule <span class="sched-tz" title="Appointments use Arizona time">AZ</span></h1>${canPlace()&&ME.operations_modules?.dispatch!==false?'<a class="btn ghost sm smart-dispatch-link" href="#/smart-dispatch?date='+date+'">Smart dispatch</a>':''}
      <button type="button" class="icon-btn ${listOn ? 'on' : ''}" id="sched-list" aria-label="${listOn ? 'Show day grid' : 'Show list'}" aria-pressed="${listOn ? 'true' : 'false'}">${listOn ? 'Grid' : 'List'}</button>
      <button type="button" class="icon-btn ${hideDone ? 'on' : ''}" id="sched-filter" aria-label="Filter" aria-expanded="false">Filters</button>
    </div>
    <div class="sched-daybar" data-compact-schedule>
      ${isPhone() ? `<div class="seg ph-sched-toggle" role="tablist" aria-label="List or schedule">
        <button type="button" class="seg-btn ${listOn ? 'on' : ''}" data-phsched="list" role="tab" aria-selected="${listOn}">${ico('list', 18)} List</button>
        <button type="button" class="seg-btn ${listOn ? '' : 'on'}" data-phsched="board" role="tab" aria-selected="${!listOn}">${ico('schedule', 18)} Schedule</button>
      </div>` : ''}
      <div class="sched-date-line">
        <a class="icon-btn" href="#/schedule?date=${shift(date, -1)}" aria-label="Previous day">‹</a>
        <label class="sched-date-btn">${fmtLongDate(date)} <span aria-hidden="true">▾</span><input type="date" id="dd" value="${date}" aria-label="Choose date"></label>
        <a class="icon-btn" href="#/schedule?date=${shift(date, 1)}" aria-label="Next day">›</a>
        ${date!==today()?'<a class="btn ghost sm jump-today" href="#/schedule">Today</a>':''}
        <a class="btn red sm sched-new"  href="#/jobs/new?date=${date}">+ New</a>
      </div>
      ${onCall ? `<a class="oncall-badge" href="#/on-call?date=${date}" title="On-call schedule">On call: <b>${esc(shortTech(techs.find(t => t.id === onCallId) || { name: onCall.tech, nickname: onCall.nickname }))}</b></a>` : ''}
      ${isPhone() && isNewLayout() ? '<details class="sched-options"><summary>View options</summary>' : ''}<div class="sched-segs">
        <div class="seg" role="tablist" aria-label="Schedule view">
          <button type="button" class="seg-btn ${mode === 'full' ? 'on' : ''}" data-mode="full" role="tab" aria-selected="${mode === 'full'}">Full day</button>
          <button type="button" class="seg-btn ${mode === 'mine' ? 'on' : ''}" data-mode="mine" role="tab" aria-selected="${mode === 'mine'}">My schedule</button>
        </div>
      </div>
      ${mode === 'mine' ? `<label class="me-pick">${picked === ME.id ? 'Me' : 'Showing'} <select id="my-tech">${techOpts}</select></label>` : ''}
      ${isPhone() && isNewLayout() ? '</details>' : ''}
    </div>
    <div class="filter-pop" id="filter-pop" hidden>
      <p class="small muted">Office hours ${esc(ME.business.start)}–${esc(ME.business.end)} Arizona · ${esc(ME.business.area || ME.business.city)}</p>
      <label class="inl"><input type="checkbox" id="hide-done" ${hideDone ? 'checked' : ''}> Hide completed jobs</label>
      <label class="inl"><input type="checkbox" id="compact-day" ${localStorage.fsmCompactDay==='1'?'checked':''}> Compact board</label>
      <div class="legend-h">Job type colors</div>
      ${typeLegend()}
    </div>
    ${attn || d.flags_due.length ? `<div class="alerts">${d.pending_jobs.map(j => `<div class="alert">🕐 Agent booking ${jn(j)} ${esc(j.summary)} <button class="btn ok sm" data-apj="${j.id}">Approve</button></div>`).join('')}
      ${d.suggestions.map(x => `<div class="alert">📍 GPS says ${x.job_id ? jn({ id: x.job_id, job_no: x.job_no }) : `<b>${x.job_no || ''}</b>`} ${esc(x.customer)} looks done <button class="btn ok sm" data-sg="${x.id}" data-acc="1">Mark Done…</button> <button class="btn ghost sm" data-sg="${x.id}" data-acc="0">Dismiss</button></div>`).join('')}
      ${d.invoice_prompts.map(p => `<div class="alert">🧾 ${jn({ id: p.id, job_no: p.job_no })} ${esc(p.customer)} is complete: <a href="#/jobs/${p.id}">dictate the invoice</a></div>`).join('')}
      ${d.flags_due.length ? `<div class="alert">🚩 <a href="#/flags">${d.flags_due.length} follow-up${d.flags_due.length === 1 ? '' : 's'} due</a></div>` : ''}</div>` : ''}
    <div class="sched-body${queue ? ' has-queue' : ''}"><div class="sched-main">${grid}</div>${queue && canPlace() ? queueAside(queue, qs().get('queue') === '1' && matchMedia('(max-width:1500px)').matches) : ''}</div>
  </div>`, _rt)) return;
  SQ = { items: queue ? [...(queue.items || []), ...(queue.upcoming || [])] : [], techs, date };
  document.querySelector('.sq-upcoming')?.addEventListener('toggle', e => { if (e.target.isConnected) SQ_UPCOMING_OPEN = e.target.open; });
  if ($('#sq-sort')) $('#sq-sort').onchange = async e => {
    const sort = e.target.value;
    try {
      const q = await api('/work-queue?sort=' + encodeURIComponent(sort));
      saveJobSort(QUEUE_SORT_KEY, sort);
      const list = document.querySelector('.sq-list'); if (!list) return;
      const key = (id, visit, kind) => String(id) + ':' + String(visit || '') + ':' + String(kind || '');
      const reorder = (container, items) => {
        const cards = [...container.children].filter(n => n.matches('.sq-card'));
        const anchor = container.querySelector(':scope > .sq-upcoming');
        for (const j of items) {
          const i = cards.findIndex(n => key(n.dataset.q, n.dataset.visit, n.dataset.kind) === key(j.id, j.visit_id, j.queue_kind));
          if (i >= 0) { const [card] = cards.splice(i, 1); container.insertBefore(card, anchor); }
        }
      };
      reorder(list, q.items || []);
      const up = list.querySelector('.sq-upcoming'); if (up) reorder(up, q.upcoming || []);
    } catch (er) { toast(er.message || 'Could not sort the queue'); }
  };
  const density=()=>document.body.classList.toggle('compact-day',localStorage.fsmCompactDay==='1');
  density();
  $('#compact-day').onchange=e=>{localStorage.fsmCompactDay=e.target.checked?'1':'0';density();};
  if ($('#sq-fab')) $('.sched-top').append($('#sq-fab'));
  $('#dd').onchange = e => location.hash = `#/schedule?date=${e.target.value}`;
  document.querySelectorAll('tr[data-go]').forEach(r => r.onclick = e => { if (!e.target.closest('a,button')) location.hash = `#/jobs/${r.dataset.go}`; });
  document.querySelectorAll('.jblock .jtel, .tlist .jtel').forEach(el => el.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); const n = el.dataset.tel || el.getAttribute('href')?.replace(/^tel:/,''); if (n) location.href = 'tel:' + n; }));
  document.querySelectorAll('.jblock[data-href]').forEach(el => { el.onclick = e => { if (e.target.closest('a')) return; location.hash = el.dataset.href; }; el.onkeydown = e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); location.hash = el.dataset.href; } }; });
  $('#sched-back').onclick = () => { if (history.length > 1) history.back(); };
  $('#sched-list').onclick = () => { localStorage[SCHED_LIST_KEY] = listOn ? '' : '1'; schedule(); };
  document.querySelectorAll('[data-phsched]').forEach(b => b.onclick = () => { localStorage[PHONE_SCHED_KEY] = b.dataset.phsched; schedule(); });
  wireSchedPinch(document.querySelector('.daygrid-scroll'));
  $('#sched-filter').onclick = e => {
    const pop = $('#filter-pop');
    const open = pop.hidden;
    pop.hidden = !open;
    e.currentTarget.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) attachDismiss(pop, { ignore: [e.currentTarget], onClose: () => { pop.hidden = true; $('#sched-filter')?.setAttribute('aria-expanded', 'false'); } });
  };
  $('#hide-done')?.addEventListener('change', e => { localStorage[SCHED_HIDE_DONE] = e.target.checked ? '1' : ''; schedule(); });
  document.querySelectorAll('.seg-btn[data-mode]').forEach(b => b.onclick = () => { localStorage[SCHED_MODE_KEY] = b.dataset.mode; schedule(); });
  $('#my-tech')?.addEventListener('change', e => { localStorage[MY_TECH_KEY] = e.target.value; schedule(); });
  document.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { localStorage[MY_TECH_KEY] = b.dataset.pick; schedule(); });
  bindApprovals();
  wireSchedDnD();
  if (SCHED_KEEP) {
    const k = SCHED_KEEP; SCHED_KEEP = null;
    const sc = document.querySelector('.daygrid-scroll'); if (sc) { sc.scrollTop = k.t; sc.scrollLeft = k.l; }
    const ql = document.querySelector('.sq-list'); if (ql) ql.scrollTop = k.q;
  }
  prefetchSched(shift(date, -1));
  prefetchSched(shift(date, 1));
}

/** The Service Queue now lives on the Schedule page (a sidebar; a pull-up tray on phones). Old #/queue links still work. */
async function queuePage() { location.replace('#/schedule?queue=1'); }
function bindApprovals() {
  document.querySelectorAll('[data-apj]').forEach(b => b.onclick = async () => { await post(`/jobs/${b.dataset.apj}/approve`); route(); });
  document.querySelectorAll('[data-sg]').forEach(b => b.onclick = async () => {
    if (b.dataset.acc === '1' && !confirm('Mark this job Done? It sets Actual end now and moves the tech\'s next job to En Route.')) return;
    await post(`/suggestions/${b.dataset.sg}`, { accept: b.dataset.acc === '1', confirm: true }); route(); });
  document.querySelectorAll('[data-sched]').forEach(b => b.onclick = async () => { const j = await post(`/agreements/${b.dataset.sched}/schedule`, {}); toast('Visit booked'); location.hash = `#/jobs/${j.id}`; });
}
const planState = g => { if (+g.cancelled === 1) return 'cancelled';
  if (g.plan_status) return g.plan_status;
  if (!g.active) return 'expired';
  const today = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
  if (g.end_date && String(g.end_date).slice(0, 10) < today) return 'expired';
  if (g.start_date && String(g.start_date).slice(0, 10) > today) return 'upcoming';
  return 'active';
};
const planStatusLabel = g => ({ active: 'Active', upcoming: 'Upcoming plan', expired: 'Expired / history', cancelled: 'Cancelled' })[planState(g)];
const planTerm = g => `Start: ${esc(g.start_date || 'Not set')} · End: ${esc(g.end_date || 'Not set')}`;
const customerPlanCard = g => {
  const state = planState(g);
  return `<div class="oreq"><b>${esc(g.plan_name)}</b> <span class="chip">${planStatusLabel(g)}</span> · ${esc(g.visits_per_year)} visits/yr${g.price ? ' · ' + money(g.price) : ''}
    <div class="small muted">${planTerm(g)}</div>${pppDetails(g)}
    <div class="small muted">${esc(g.address || '')}${g.address ? ' · ' : ''}${pppClosed(g) ? '' : `next visit due <b>${esc(g.next_visit_due || '—')}</b>${g.next_visit_job ? ` · <a href="#/jobs/${g.next_visit_job.id}">${esc(g.next_visit_job.summary || g.next_visit_job.job_number || 'Checkup')}</a>` : ''}`}${pppWindows(g) ? (pppClosed(g) ? '' : ' · ') + esc(pppWindows(g)) : ''}</div>
    ${!pppClosed(g) && ME?.role === 'admin' ? `<details><summary class="small">Change windows</summary>${pppForm({ customerId: g.customer_id, plan: g })}</details>` : ''}${pppWexForm(g)}</div>`;
};
const customerPlanCards = (list = []) => {
  const current = list.filter(g => !pppClosed(g)).sort((a, b) => (planState(a) === 'active' ? 0 : 1) - (planState(b) === 'active' ? 0 : 1));
  const history = list.filter(g => pppClosed(g)).sort((a, b) => String(b.end_date || b.start_date || '').localeCompare(String(a.end_date || a.start_date || '')));
  return (current.map(customerPlanCard).join('') || '<p class="muted">No active plan. A maintenance plan gets the lower price tier.</p>') +
    (history.length ? `<details class="plan-history"><summary>Expired / history (${history.length})</summary>${history.map(customerPlanCard).join('')}</details>` : '');
};
const agreementTable = rows => `<table class="sl"><tr><th>Customer</th><th>Plan</th><th>Next due</th><th></th></tr>${rows.map(g => `<tr><td>${planState(g) === 'active' ? pppStar() : ''} <a href="#/customers/${g.customer_id}">${esc(g.customer)}</a><div class="small muted">${esc(g.address || '')}</div></td><td>${esc(g.plan_name)}${pppWindows(g) ? `<div class="small muted">${esc(pppWindows(g))}</div>` : ''}${pppDetails(g)}${pppWexForm(g)}<div style="margin-top:3px"><span class="chip">${planStatusLabel(g)}</span></div><div class="small muted">${planTerm(g)}</div></td><td>${esc(g.next_visit_due || '—')}${g.next_service_window && !g.next_visit_job ? `<div class="small muted">${esc(g.next_service_window.label)}</div>` : ''}${g.next_visit_job ? `<div class="small muted"><a href="#/jobs/${g.next_visit_job.id}">${esc(g.next_visit_job.summary || g.next_visit_job.job_number || 'Checkup')}</a> · ${esc(g.next_visit_job.window || '')}</div>` : ''}</td><td class="right">${g.next_visit_job ? `<a href="#/jobs/${g.open_job_id}">${g.next_visit_job.scheduled_start ? 'Visit booked' : 'Open checkup'}</a>` : g.open_job_id ? `<a href="#/jobs/${g.open_job_id}">Open job</a>` : (pppClosed(g) ? '' : `<button class="btn sm blue" data-sched="${g.id}">Create visit</button>`)}</td></tr>`).join('')}</table>`;
const shift = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// ---------------- Jobs list ----------------
async function jobsPage() {
  const _rt = ROUTE_GEN;
  const p = qs(), f = p.get('f') || 'open', q = p.get('q') || '';
  const jobLabelFilter = p.get('label') || '';
  const lc = listControl({ key: 'jobs', route, paged: true, defaultSort: 'work_desc', sortStorage: 'fsm-sort-jobs-work-new', urlSort: true, options: [
    ['work_desc', 'Work date (newest to oldest)'], ['work_asc', 'Work date (oldest to newest)'],
    ['newest', 'Newest (created date)'], ['oldest', 'Oldest (created date)'], ['scheduled_asc', 'Scheduled date (soonest)'], ['scheduled_desc', 'Scheduled date (latest)'],
    ['customer', 'Customer A–Z'], ['customer_desc', 'Customer Z–A'], ['status', 'Status (open first)'], ['type', 'Job type'],
    ['tech', 'Assigned tech'], ['priority', 'Priority (highest first)'], ['number', 'Job #']
  ], date: { fields: [['scheduled', 'Scheduled date'], ['work', 'First work date'], ['created', 'Created date']] } });
  const lp = lc.params({ q });
  if (jobLabelFilter) lp.set('label', jobLabelFilter);
  if (f === 'open') lp.set('open', '1'); else if (f === 'closed') lp.set('closed', '1'); else if (f === 'unbilled') lp.set('uninvoiced', '1');
  lp.set('compact', '1');
  const filterKeys=['tech_id','priority','permit_status','city'];
  const selected=filterKeys.filter(k=>p.get(k));
  for (const k of selected) lp.set(k,p.get(k));
  const [data,team]=await Promise.all([api('/jobs?' + lp.toString()),techs().catch(()=>[])]);
  const choices=(key,list)=>list.map(([v,label])=>`<option value="${esc(v)}" ${p.get(key)===String(v)?'selected':''}>${esc(label)}</option>`).join('');
  const permits=[['needed','Needed'],['applied','Applied'],['issued','Issued'],['inspection_scheduled','Inspection scheduled'],['passed','Passed'],['failed','Failed'],['closed','Closed']];
  const clearFilters=changeHash(Object.fromEntries([...filterKeys,'page'].map(k=>[k,''])));
  const rows = data.items || [];
  const pager = lc.pager(data, 'jobs');
  if (!setApp(`<div class="row"><h1>Jobs</h1><span class="sp"></span><a class="btn red big" href="#/jobs/new">+ New request</a></div>
    <div class="row" style="margin-bottom:12px">${[['open', 'Open'], ['closed', 'Closed/Complete'], ...(ME.role === 'admin' ? [['unbilled', 'Completed, not invoiced']] : []), ['all', 'All']].map(([k, t]) => `<a data-jobs-tab="${k}" data-jobs-label="${esc(t)}" class="qchip ${f === k ? 'on' : ''}" href="${esc(changeHash({f:k,page:''}))}">${t}</a>`).join('')}<span class="sp"></span>
      <label class="lc-field"><select id="jobs-label-filter" aria-label="Filter by job type"><option value="">All job types</option>${TYPE_CATALOG_UI.filter(([k]) => k !== 'oncall').map(([, , lab]) => '<option value="' + esc(lab) + '"' + (lab === jobLabelFilter ? ' selected' : '') + '>' + esc(lab) + '</option>').join('')}</select></label>
      <form id="jq" class="row cust-search"><input name="q" value="${esc(q)}" placeholder="Customer, address or job #"><button class="btn">Search</button></form></div>
    <details class="job-filters" ${selected.length?'open':''}><summary>More filters${selected.length?' ('+selected.length+')':''}</summary>
    <form id="extra-jobs" class="row">
      <label>Technician<select name="tech_id"><option value="">Anyone</option>${choices('tech_id',team.map(t=>[t.id,fullTechName(t)]))}</select></label>
      <label>Priority<select name="priority"><option value="">Any priority</option>${choices('priority',[['emergency','Emergency'],['high','High'],['normal','Normal'],['low','Low']])}</select></label>
      <label>Permit or inspection<select name="permit_status"><option value="">Any status</option>${choices('permit_status',permits)}</select></label>
      <label>Service city<input name="city" value="${esc(p.get('city')||'')}" maxlength="80"></label>
      <button class="btn">Apply</button><a href="${esc(clearFilters)}">Clear filters</a>
    </form></details>
    ${lc.html(data.date_range)}${pager}
    <div class="card"><table class="sl"><tr><th>Job #</th><th>Type</th><th>Customer / job</th><th>Appointment</th><th>Tech</th><th>Status</th></tr>${rows.map(j => `<tr data-go="${j.id}" class="${jobTypeClass(j)}${!j.tech_id && j.scheduled_start ? ' unassigned' : ''}"><td data-label="Job #"><a class="jn" href="#/jobs/${j.id}">${j.job_no}</a></td><td data-label="Type">${typeLbl(j)}</td>
      <td data-label="Customer"><a href="#/jobs/${j.id}">${esc(j.customer)}</a><div class="small muted">${esc(j.summary)}</div>${j.unbilled_reason ? `<div class="small unbilled-tag">${j.unbilled_reason === 'zero_invoice' ? 'Only a $0 invoice' : 'No invoice'}</div>` : ''}</td><td data-label="Appointment">${j.scheduled_start ? j.scheduled_start.replace('T', ' ') : '<span class="muted">In queue</span>'}${j.work_date && ['work_asc', 'work_desc'].includes(lc.sort) ? '<div class="small muted">Work date: ' + esc(j.work_date) + '</div>' : ''}</td><td data-label="Tech" title="${esc(j.tech || '')}">${esc(j.tech ? shortTech({ name: j.tech, nickname: j.tech_nickname }) : '—')}</td><td data-label="Status">${pill(j.status)}</td></tr>`).join('') || '<tr><td colspan=6 class="muted">No jobs</td></tr>'}</table>
    ${f === 'unbilled' ? '<p class="small muted unbilled-help">Completed jobs with no invoice, or only $0 invoices (void invoices are ignored). Open one and add the invoice.</p>' : ''}
    </div>${data.pages > 1 ? pager : ''}`, _rt)) return;
  $('#jq').onsubmit = e => { e.preventDefault(); location.hash = changeHash({q:e.target.q.value.trim(),page:''}); };
  $('#extra-jobs').onsubmit=e=>{e.preventDefault();location.hash=changeHash({...Object.fromEntries(new FormData(e.target)),page:''});};
  $('#jobs-label-filter').onchange = e => { location.hash = changeHash({ label: e.target.value, page: '' }); };
  lc.bind();
  document.querySelectorAll('tr[data-go]').forEach(r => r.onclick = e => { if (!e.target.closest('a,button')) location.hash = `#/jobs/${r.dataset.go}`; });
}

// ---------------- Flags ----------------
async function flagsPage() {
  const _rt = ROUTE_GEN;
  const all = qs().get('all') === '1';
  const lc = listControl({ key: 'flags', route, paged: true, options: [
    ['default', 'Open first, then due date'], ['newest', 'Newest'], ['oldest', 'Oldest'], ['due_asc', 'Due date (soonest)'],
    ['due_desc', 'Due date (latest)'], ['customer', 'Customer A–Z'], ['assignee', 'Assigned to A–Z'], ['type', 'Flag type']
  ], date: { label: 'Due date' } });
  const data = await api('/flags?' + lc.params(all ? {} : { open: '1' }).toString());
  const rows = data.items || [], pager = lc.pager(data, 'flags');
  if (!setApp(`<div class="row"><h1>Flags <span class="muted">(follow-ups)</span></h1><span class="sp"></span><a class="qchip ${all ? '' : 'on'}" href="#/flags">Open</a><a class="qchip ${all ? 'on' : ''}" href="#/flags?all=1">All</a></div>
    ${lc.html(data.date_range)}${pager}
    <div class="card"><table class="sl"><tr><th></th><th>Type</th><th>Job #</th><th>Customer</th><th>Assigned to</th><th>Due</th><th>Note</th></tr>${rows.map(f => `<tr><td><input type="checkbox" data-fl="${f.id}" ${f.complete ? 'checked' : ''} title="Mark complete"></td><td><span class="pill pend">${esc(f.type)}</span></td><td><a class="jn" href="#/jobs/${f.job_id}">${f.job_no}</a></td><td>${esc(f.customer)}</td><td>${esc(f.assignee)}</td><td>${f.due_date}</td><td class="small">${esc(f.note || '')}</td></tr>`).join('') || '<tr><td colspan=7 class="muted">No open flags</td></tr>'}</table></div>${data.pages > 1 ? pager : ''}`, _rt)) return;
  document.querySelectorAll('[data-fl]').forEach(c => c.onchange = async () => { await patch(`/flags/${c.dataset.fl}`, { complete: c.checked }); toast('Saved'); route(); });
  lc.bind();
}

// ---------------- Settings hub ----------------


async function techOrderPage() {
  const _rt = ROUTE_GEN;
  if (ME.role !== 'admin') { if (!setApp('<div class="card">Only an office admin can change the schedule tech order.</div>', _rt)) return; return; }
  const load = () => api('/schedule/tech-order');
  let data = await load();
  const dirty = { on: false };
  const idsOf = () => [...document.querySelectorAll('.tech-order-row')].map(r => +r.dataset.id);
  const mark = on => { dirty.on = on; const b = $('#to-save'); if (b) b.disabled = !on; };
  const paint = () => {
    const rows = data.techs || [];
    if (!setApp(`<div class="tech-order-page"><div class="row"><h1>Schedule tech order</h1><span class="sp"></span><a class="btn ghost" href="#/settings">← Settings</a></div>
      <p class="muted">This order is shared for everyone. It is used on both schedule layouts, in My schedule, and in the Schedule… tech picker. <b>${DUE_TODAY}</b> (jobs with a date and time but no tech) always stays last and is not in this list. Drag the handle to reorder (on a phone, press and hold), or use the arrows, then Save. Reset to A-Z clears the custom order.</p>
      ${rows.length ? `<div class="tech-order-list" id="to-list">${rows.map((t, i) => `<div class="tech-order-row" data-id="${t.id}" draggable="false">
        <button type="button" class="to-grip" title="Drag to reorder" aria-label="Drag ${esc(shortTech(t))}">⠿</button>
        ${avatar(t, 'md')}
        <div class="to-meta"><b>${esc(shortTech(t))}</b><div class="small muted">${esc(fullTechName(t) || '')}${t.truck ? ' · ' + esc(t.truck) : ''}</div></div>
        <span class="sp"></span>
        <button type="button" class="btn ghost sm" data-up ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
        <button type="button" class="btn ghost sm" data-down ${i === rows.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
      </div>`).join('')}</div>
      <div class="row to-actions" style="gap:8px;margin-top:14px;flex-wrap:wrap">
        <button type="button" class="btn red" id="to-save" disabled>Save</button>
        <button type="button" class="btn ghost" id="to-reset">Reset to A-Z</button>
      </div>` : '<p class="muted">No one is on the schedule yet. Mark techs (or field staff) as on the schedule under Users &amp; techs.</p>'}</div>`, _rt)) return;
    wire();
  };
  const applyDom = () => {
    const by = Object.fromEntries((data.techs || []).map(t => [t.id, t]));
    data = { ...data, techs: idsOf().map(id => by[id]).filter(Boolean) };
    paint();
    mark(true);
  };
  function wire() {
    const list = $('#to-list'); if (!list) return;
    list.querySelectorAll('[data-up]').forEach(b => b.onclick = ev => {
      const row = ev.currentTarget.closest('.tech-order-row'), prev = row.previousElementSibling;
      if (prev) { list.insertBefore(row, prev); applyDom(); }
    });
    list.querySelectorAll('[data-down]').forEach(b => b.onclick = ev => {
      const row = ev.currentTarget.closest('.tech-order-row'), next = row.nextElementSibling;
      if (next) { list.insertBefore(next, row); applyDom(); }
    });
    $('#to-save').onclick = async () => {
      try { data = await api('/schedule/tech-order', { method: 'PUT', body: { tech_ids: idsOf() } }); paint(); mark(false); toast('Tech order saved'); }
      catch (e) { toast(e.message); }
    };
    $('#to-reset').onclick = async () => {
      if (!confirm('Reset the schedule tech order to A-Z for everyone?')) return;
      try { data = await post('/schedule/tech-order/reset', {}); paint(); mark(false); toast('Reset to A-Z'); }
      catch (e) { toast(e.message); }
    };
    // Drag: mouse after a short move; touch after a ~0.4s press-and-hold on the handle (or the row).
    const SLOP = 6, HOLD = 400;
    let st = null;
    const rowAt = (x, y) => {
      const el = document.elementFromPoint(x, y);
      return el && list.contains(el) ? el.closest('.tech-order-row') : null;
    };
    const finish = ok => {
      if (!st) return;
      clearTimeout(st.timer);
      if (st.on) {
        st.row.classList.remove('dragging');
        if (st.placeholder && st.placeholder.parentNode) st.placeholder.replaceWith(st.row);
        if (ok) applyDom(); else paint();
      }
      st = null;
    };
    const begin = () => {
      if (!st || st.on) return;
      st.on = true;
      const r = st.row.getBoundingClientRect();
      st.placeholder = document.createElement('div');
      st.placeholder.className = 'tech-order-row to-ph';
      st.placeholder.style.height = r.height + 'px';
      st.row.after(st.placeholder);
      st.row.classList.add('dragging');
      st.row.style.width = r.width + 'px';
    };
    const update = () => {
      if (!st || !st.on) return;
      const over = rowAt(st.x, st.y);
      if (over && over !== st.row && over !== st.placeholder) {
        const mid = over.getBoundingClientRect().top + over.offsetHeight / 2;
        if (st.y < mid) list.insertBefore(st.placeholder, over);
        else list.insertBefore(st.placeholder, over.nextSibling);
      }
    };
    list.addEventListener('pointerdown', e => {
      if (st || !e.isPrimary) return;
      if (e.target.closest('button') && !e.target.closest('.to-grip')) return;
      const row = e.target.closest('.tech-order-row'); if (!row) return;
      const touch = e.pointerType === 'touch' || e.pointerType === 'pen';
      if (touch && !e.target.closest('.to-grip') && !e.target.closest('.tech-order-row')) return;
      st = { row, pid: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, on: false, touch, timer: null, placeholder: null };
      try { row.setPointerCapture(e.pointerId); } catch {}
      if (touch) st.timer = setTimeout(begin, HOLD);
    });
    list.addEventListener('pointermove', e => {
      if (!st || e.pointerId !== st.pid) return;
      st.x = e.clientX; st.y = e.clientY;
      if (!st.on) {
        if (Math.hypot(st.x - st.x0, st.y - st.y0) > SLOP) {
          if (st.touch && !st.on) { /* wait for hold */ return; }
          begin();
        }
        return;
      }
      if (e.cancelable) e.preventDefault();
      st.row.style.position = 'fixed';
      st.row.style.left = (st.x - 24) + 'px';
      st.row.style.top = (st.y - 20) + 'px';
      st.row.style.zIndex = 40;
      st.row.style.pointerEvents = 'none';
      update();
    });
    list.addEventListener('pointerup', e => { if (st && e.pointerId === st.pid) finish(true); });
    list.addEventListener('pointercancel', e => { if (st && e.pointerId === st.pid) finish(false); });
  }
  paint();
}

/** Settings → On-call schedule (#/on-call). On call is a schedule indicator, never a job. Office admins edit; everyone signed in can read. */
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
async function onCallPage() {
  const _rt = ROUTE_GEN;
  const admin = ME.role === 'admin';
  const start = qs().get('date') || today();
  const [r, techs] = await Promise.all([api(`/on-call?from=${start}&to=${shift(start, 120)}`), api('/techs').catch(() => [])]);
  const techById = Object.fromEntries((techs || []).map(t => [t.id, t]));
  const nm = (id, fb) => { const t = techById[id]; return t ? shortTech(t) : (fb || '—'); };
  const kindName = { range: 'Date range', swap: 'Swap', rotation: 'Weekly rotation' };
  const dayLabel = d => { const x = new Date(d + 'T12:00:00Z'); return `${DOW[x.getUTCDay()]} ${x.getUTCMonth() + 1}/${x.getUTCDate()}`; };
  const week = r.days.slice(0, 7);
  const span = a => a.kind === 'rotation' ? `from ${dayLabel(a.start_date)}${a.open_ended ? ', ongoing' : ' to ' + dayLabel(a.end_date)}` : a.start_date === a.end_date ? dayLabel(a.start_date) : `${dayLabel(a.start_date)} – ${dayLabel(a.end_date)}`;
  const who = a => a.kind === 'rotation' ? (a.rotation?.roster || []).map(id => nm(id)).join(' → ') : nm(a.tech_id, a.short || a.tech);
  const rotMeta = a => a.kind === 'rotation' ? `${(a.rotation?.weeks_per_tech || 1) === 1 ? 'Each tech 1 week' : `Each tech ${a.rotation.weeks_per_tech} weeks`} · ${(a.rotation?.days || []).length === 7 ? 'every day' : (a.rotation?.days || []).map(n => DOW[n]).join(', ')}` : '';
  const techOpts = sel => (techs || []).map(t => `<option value="${t.id}" ${+sel === t.id ? 'selected' : ''}>${esc(shortTech(t))}</option>`).join('');
  const order = { swap: 0, range: 1, rotation: 2 };
  const list = [...r.assignments].sort((a, b) => order[a.kind] - order[b.kind] || a.start_date.localeCompare(b.start_date));
  if (!setApp(`<div class="oncall-page"><div class="row"><h1>On-call schedule</h1><span class="sp"></span><a class="btn ghost" href="#/settings">← Settings</a></div>
    <p class="muted oc-intro">On call is a band on the schedule, not a job. The on-call tech's row or column gets a tinted band from the start of the day, and their jobs still sit on top and can be moved as usual. If two entries cover the same day, a <b>swap</b> wins, then a <b>date range</b>, then the <b>weekly rotation</b>.${admin ? '' : ' Only an office admin can change it.'}</p>
    <section class="card oc-week"><div class="row oc-week-h"><h2>Who's on call</h2><span class="sp"></span>
      <label class="oc-pick">Week of <input type="date" id="oc-date" value="${esc(start)}"></label></div>
      <div class="oc-days">${week.map(d => `<div class="oc-day${d.tech_id ? ' has' : ''}${d.date === today() ? ' today' : ''}"><span class="oc-dl">${d.date === today() ? 'Today' : dayLabel(d.date)}</span><b>${d.tech_id ? esc(nm(d.tech_id, d.short)) : '—'}</b>${d.tech_id ? `<span class="oc-k k-${d.kind}">${kindName[d.kind]}</span>` : '<span class="oc-k">Nobody</span>'}</div>`).join('')}</div>
    </section>
    ${admin ? `<section class="card oc-edit"><h2 id="oc-form-h">Add on-call</h2>
      <form id="oc-form" class="oc-form">
        <input type="hidden" name="id">
        <div class="oc-kinds" role="radiogroup" aria-label="What to add">
          ${[['day', 'One day'], ['range', 'Date range'], ['swap', 'Swap'], ['rotation', 'Weekly rotation']].map(([k, l], i) => `<label class="oc-kind"><input type="radio" name="mode" value="${k}" ${i === 0 ? 'checked' : ''}><span>${l}</span></label>`).join('')}
        </div>
        <p class="small muted oc-help" id="oc-help"></p>
        <div class="oc-fields">
          <label class="oc-f-tech">Tech<select name="tech_id"><option value="">Select…</option>${techOpts()}</select></label>
          <label class="oc-f-start"><span id="oc-start-l">Date</span><input type="date" name="start_date" value="${esc(start)}" required></label>
          <label class="oc-f-end">To (inclusive)<input type="date" name="end_date"></label>
          <div class="oc-f-rot">
            <div class="oc-roster-h">Rotation order <span class="small muted">(each takes a turn, then it repeats)</span></div>
            <ol class="oc-roster" id="oc-roster"></ol>
            <div class="row oc-roster-add"><select id="oc-add-tech"><option value="">Add a tech…</option>${techOpts()}</select></div>
            <div class="oc-dow">${[1, 2, 3, 4, 5, 6, 0].map(n => `<label class="oc-dowb"><input type="checkbox" name="dow" value="${n}" checked><span>${DOW[n]}</span></label>`).join('')}</div>
            <label class="oc-weeks">Weeks per tech<input type="number" name="weeks_per_tech" min="1" max="8" value="1"></label>
          </div>
          <label class="oc-f-note">Note<input name="note" maxlength="500" placeholder="Optional, e.g. covering for Sam"></label>
        </div>
        <div class="row oc-actions"><button class="btn red" id="oc-save">Save</button><button type="button" class="btn ghost" id="oc-cancel" hidden>Cancel edit</button></div>
      </form></section>` : ''}
    <section class="card oc-list-card"><h2>Upcoming</h2>
      ${list.length ? `<div class="oc-list">${list.map(a => `<div class="oc-item k-${a.kind}" data-id="${a.id}">
        <span class="oc-k k-${a.kind}">${kindName[a.kind]}</span>
        <div class="oc-main"><b>${esc(who(a))}</b><span class="oc-when">${esc(span(a))}</span>${rotMeta(a) ? `<span class="small muted">${esc(rotMeta(a))}</span>` : ''}${a.note ? `<span class="small muted oc-note">${esc(a.note)}</span>` : ''}</div>
        ${admin ? `<div class="oc-btns"><button type="button" class="btn ghost sm" data-oc-edit="${a.id}">Edit</button><button type="button" class="btn ghost sm danger" data-oc-del="${a.id}">Delete</button></div>` : ''}
      </div>`).join('')}</div>` : '<p class="muted">Nothing scheduled. Add a day, a date range or a weekly rotation above.</p>'}
    </section></div>`, _rt)) return;
  $('#oc-date').onchange = e => { location.hash = `#/on-call?date=${e.target.value || today()}`; };
  if (!admin) return;
  const f = $('#oc-form');
  let roster = [];
  const paintRoster = () => {
    $('#oc-roster').innerHTML = roster.map((id, i) => `<li data-i="${i}"><span class="oc-rn">${i + 1}</span><span class="oc-rname">${esc(nm(id))}</span><button type="button" class="icon-btn sm" data-up="${i}" aria-label="Move up" ${i === 0 ? 'disabled' : ''}>↑</button><button type="button" class="icon-btn sm" data-dn="${i}" aria-label="Move down" ${i === roster.length - 1 ? 'disabled' : ''}>↓</button><button type="button" class="icon-btn sm" data-rm="${i}" aria-label="Remove">✕</button></li>`).join('') || '<li class="muted small">No techs yet</li>';
    $('#oc-roster').querySelectorAll('[data-up]').forEach(b => b.onclick = () => { const i = +b.dataset.up; [roster[i - 1], roster[i]] = [roster[i], roster[i - 1]]; paintRoster(); });
    $('#oc-roster').querySelectorAll('[data-dn]').forEach(b => b.onclick = () => { const i = +b.dataset.dn; [roster[i + 1], roster[i]] = [roster[i], roster[i + 1]]; paintRoster(); });
    $('#oc-roster').querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => { const name = roster[+b.dataset.rm] != null ? nm(roster[+b.dataset.rm]) : 'this tech'; if (!await sureDialog({ message: `This will remove ${name} from this list.`, ok: 'Remove' })) return; roster.splice(+b.dataset.rm, 1); paintRoster(); });
  };
  $('#oc-add-tech').onchange = e => { const v = +e.target.value; if (v && !roster.includes(v)) roster.push(v); e.target.value = ''; paintRoster(); };
  const help = { day: 'One tech on call for one day.', range: 'One tech on call every day in a date range (both dates included).', swap: 'Replace whoever is on call for a day or a few days (vacation, sick day). Delete the swap later and the normal schedule comes back.', rotation: 'Techs take turns week by week (weeks start Monday). Leave the end date empty to keep it going.' };
  const setMode = m => {
    f.dataset.mode = m;
    f.querySelector(`input[name=mode][value=${m}]`).checked = true;
    $('#oc-help').textContent = help[m];
    $('#oc-start-l').textContent = m === 'day' ? 'Date' : m === 'rotation' ? 'Starts' : 'From';
    f.end_date.required = m === 'range';
    f.tech_id.required = m !== 'rotation';
  };
  f.querySelectorAll('input[name=mode]').forEach(x => x.onchange = () => setMode(x.value));
  setMode('day'); paintRoster();
  const reset = () => { f.reset(); f.id.value = ''; roster = []; paintRoster(); setMode('day'); f.start_date.value = start; $('#oc-form-h').textContent = 'Add on-call'; $('#oc-cancel').hidden = true; };
  $('#oc-cancel').onclick = reset;
  f.onsubmit = async e => {
    e.preventDefault();
    const m = f.dataset.mode, body = { kind: m === 'day' ? 'range' : m, start_date: f.start_date.value, note: f.note.value || null };
    if (f.id.value) body.id = +f.id.value;
    if (m === 'day') body.end_date = f.start_date.value; else body.end_date = f.end_date.value || (m === 'rotation' ? null : f.start_date.value);
    if (m === 'rotation') {
      if (!roster.length) return toast('Add at least one tech to the rotation');
      body.rotation = { roster, days: [...f.querySelectorAll('input[name=dow]:checked')].map(x => +x.value), weeks_per_tech: +f.weeks_per_tech.value || 1, anchor: f.start_date.value };
    } else body.tech_id = +f.tech_id.value;
    try { await api('/on-call', { method: 'PUT', body }); toast(body.id ? 'On-call updated' : 'On-call saved'); onCallPage(); } catch (er) { toast(er.message); }
  };
  document.querySelectorAll('[data-oc-edit]').forEach(b => b.onclick = () => {
    const a = r.assignments.find(x => x.id === +b.dataset.ocEdit); if (!a) return;
    const m = a.kind === 'range' && a.start_date === a.end_date ? 'day' : a.kind;
    setMode(m); f.id.value = a.id; f.start_date.value = a.start_date; f.end_date.value = a.open_ended ? '' : a.end_date; f.note.value = a.note || '';
    if (a.kind === 'rotation') { roster = [...(a.rotation?.roster || [])]; paintRoster(); f.weeks_per_tech.value = a.rotation?.weeks_per_tech || 1; f.querySelectorAll('input[name=dow]').forEach(x => x.checked = (a.rotation?.days || []).includes(+x.value)); }
    else f.tech_id.value = a.tech_id;
    $('#oc-form-h').textContent = `Edit ${kindName[a.kind].toLowerCase()}`; $('#oc-cancel').hidden = false;
    f.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.querySelectorAll('[data-oc-del]').forEach(b => b.onclick = async () => {
    const a = r.assignments.find(x => x.id === +b.dataset.ocDel);
    if (!await sureDialog({ message: `This will remove this ${kindName[a.kind].toLowerCase()} (${who(a)}, ${span(a)}).`, ok: 'Delete' })) return;
    try { await api(`/on-call/${a.id}`, { method: 'DELETE' }); toast('Deleted'); onCallPage(); } catch (er) { toast(er.message); }
  });
}

async function colorsPage() {
  const _rt = ROUTE_GEN;
  if (ME.role !== 'admin') { if (!setApp('<div class="card">Only an office admin can change type colors.</div>', _rt)) return; return; }
  const tc = await api('/type-colors');
  applyTypeColors(tc);
  const list = tc.types || [];
  const row = (t) => `<div class="color-row${t.kind === 'indicator' ? ' is-indicator' : ''}" data-key="${t.key}">
    <div class="color-copy"><b>${esc(t.kind === 'indicator' ? 'On call (indicator)' : t.label)}</b>${t.kind === 'indicator' ? `<div class="small muted color-kind">${esc(t.description || 'Schedule indicator · not a job or visit type')}</div>` : ''}<div class="small muted color-desc">${t.is_default ? 'Default' : 'Customized'}</div></div>
    <div class="color-controls">
      <div class="color-swatch jt-${t.key} vt-${t.key}" style="background:${esc(t.color)};color:${esc(t.fg)}">Aa</div>
      <input type="color" value="${esc(t.color)}" aria-label="Color for ${esc(t.label)}">
      <input type="text" value="${esc(t.color)}" maxlength="7" aria-label="Hex color for ${esc(t.label)}" spellcheck="false">
      <button type="button" class="btn ghost sm" data-reset ${t.is_default ? 'disabled' : ''}>Reset</button>
    </div>
  </div>`;
  if (!setApp(`<div class="color-page"><div class="row"><h1>Type colors</h1><span class="sp"></span><a class="btn ghost" href="#/settings">← Settings</a></div>
    <p class="muted color-hint">One list, one color per type, used for both jobs and visits. These colors apply for every user. A visit's type color is what you see on the schedule and in the queue. Text color is picked automatically for contrast. Callback defaults to black; Service call to bright green; Emergency call to red; Overtime call to orange. Callback is a visit type (not a new job type). On call is the schedule band color (set who is on call on <a href="#/on-call">On-call schedule</a>). On call stays in this list for now.</p>
    <div class="row" style="margin-bottom:10px"><button type="button" class="btn ghost sm" id="reset-all">Reset all to defaults</button></div>
    <div class="color-grid" id="type-colors">${list.map(row).join('')}</div>
  </div>`, _rt)) return;
  const hexOk = v => /^#([0-9a-fA-F]{6})$/.test(v);
  const paintRow = (el, color, fg, isDefault) => {
    const sw = el.querySelector('.color-swatch'); sw.style.background = color; sw.style.color = fg;
    el.querySelector('input[type=color]').value = color; el.querySelector('input[type=text]').value = color;
    const desc = el.querySelector('.color-desc'); if (desc) desc.textContent = isDefault ? 'Default' : 'Customized';
    const rst = el.querySelector('[data-reset]'); if (rst && isDefault != null) rst.disabled = !!isDefault;
  };
  const findType = (r, key) => (r.types || r.visit || r.job || []).find(t => t.key === key) || (r.updated || []).find(t => t.key === key);
  const save = async (el, color) => {
    try {
      const r = await api('/type-colors', { method: 'PUT', body: { key: el.dataset.key, color } });
      applyTypeColors(r);
      const t = findType(r, el.dataset.key);
      if (t) paintRow(el, t.color, t.fg, t.is_default);
      el.querySelector('[data-reset]').disabled = false;
      const d = el.querySelector('.color-desc'); if (d) d.textContent = 'Customized';
      toast('Color saved');
    } catch (e) { toast(e.message); }
  };
  document.querySelectorAll('.color-row').forEach(el => {
    const colorInp = el.querySelector('input[type=color]'), hexInp = el.querySelector('input[type=text]');
    colorInp.addEventListener('change', () => save(el, colorInp.value));
    hexInp.addEventListener('change', () => { let v = hexInp.value.trim(); if (v && v[0] !== '#') v = '#' + v; if (!hexOk(v)) { toast('Use a hex color like #22C55E'); return; } save(el, v); });
    el.querySelector('[data-reset]').onclick = async () => {
      try { const r = await post('/type-colors/reset', { key: el.dataset.key }); applyTypeColors(r); await colorsPage(); toast('Reset to default'); }
      catch (e) { toast(e.message); }
    };
  });
  $('#reset-all').onclick = async () => { if (!confirm('Reset every type color to the built-in defaults?')) return; try { await post('/type-colors/reset', {}); await colorsPage(); toast('Type colors reset'); } catch (e) { toast(e.message); } };
}

async function callbacksPage() {
  const _rt = ROUTE_GEN;
  const today = azNow().slice(0, 10);
  const from = qs().get('from') || today.slice(0, 8) + '01';
  const to = qs().get('to') || today;
  const r = await api(`/reports/callbacks?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  const rows = [...(r.by_tech || [])].sort((a, b) => (+b.count || 0) - (+a.count || 0) || String(a.name || '').localeCompare(String(b.name || '')));
  if (!setApp(`<div class="row"><h1>Callback report</h1><span class="sp"></span><a class="btn ghost" href="#/settings">← Settings</a></div>
    <form id="cbr" class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:12px">
      <label>From <input type="date" name="from" value="${esc(r.from)}"></label>
      <label>To <input type="date" name="to" value="${esc(r.to)}"></label>
      <button class="btn">Update</button>
    </form>
    <div class="card cb-report">
      <p><b>${r.total}</b> callback visit${r.total === 1 ? '' : 's'} · <b>${r.unassigned}</b> with no tech</p>
      ${rows.length ? `<table class="sl"><tr><th>Tech</th><th>Callbacks</th><th>Jobs</th></tr>${rows.map(t => `<tr><td data-label="Tech">${esc(t.name)}</td><td data-label="Callbacks">${t.count}</td><td data-label="Jobs">${t.jobs}</td></tr>`).join('')}</table>` : '<p class="muted">No callback visits in this range.</p>'}
    </div>`, _rt)) return;
  $('#cbr').onsubmit = e => { e.preventDefault(); const f = formData(e.target); location.hash = `#/callbacks?from=${f.from}&to=${f.to}`; };
}


async function emailSettingsPage() {
  const _rt = ROUTE_GEN;
  if (ME.role !== 'admin') { if (!setApp('<div class="card"><p>Office admins only.</p></div>', _rt)) return; return; }
  const s = await api('/settings/invoice-email');
  if (!setApp(`<div class="email-settings"><div class="row"><h1>Invoice email</h1><span class="sp"></span><a class="btn ghost" href="#/settings">← Settings</a></div>
    <div class="card">
      <p><b>Sending inbox:</b> <code>${esc(s.email_status?.from || 'not set')}</code> — ${s.email_status?.configured ? '<span style="color:#16A34A;font-weight:700">Connected (direct send active)</span>' : '<span style="color:#B45309;font-weight:700">Direct Gmail send not connected yet (using email app fallback)</span>'}</p>
      <p class="small muted">Outgoing invoices &amp; proposals carry your company branding from brand.js (HTML email + cost-free PDF attachment + online view link).</p>
      <form id="emf" class="f email-form" style="margin-top:12px">
        <label>From / sender name<input name="from_name" value="${esc(s.from_name)}" maxlength="80"></label>
        <label>Reply-To email<input name="reply_to" type="email" value="${esc(s.reply_to)}" placeholder="Optional — a reminder on the confirm sheet"></label>
        <label>Default subject<input name="subject" value="${esc(s.subject)}" required></label>
        <label>Message template<textarea name="body" rows="12" required>${esc(s.body)}</textarea></label>
        <p class="small muted">Placeholders you can use: <code>{customer_name}</code> <code>{invoice_number}</code> <code>{job}</code> <code>{total}</code> <code>{link}</code>. The template must include <code>{link}</code> so the customer gets their view/pay page (Print / Save as PDF). A cost-free invoice PDF is also attached (or downloaded for you to attach). The From name is a label only — the message comes from whatever inbox you send it with.</p>
        <div class="row"><button class="btn red">Save template</button></div>
      </form>
    </div></div>`, _rt)) return;
  $('#emf').onsubmit = async e => {
    e.preventDefault();
    const b = formData(e.target);
    try { await api('/settings/invoice-email', { method: 'PUT', body: b }); toast('Email template saved'); route(); }
    catch (er) { toast(er.message); }
  };
}


function invoicePdfFilename(number, kind) {
  const safe = String(number || 'invoice').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'invoice';
  return `${kind === 'estimate' ? 'Proposal' : 'Invoice'}-${safe}.pdf`;
}
function canSharePdfFile(file) {
  if (!navigator.share || typeof navigator.canShare !== 'function') return false;
  try { return !!navigator.canShare({ files: [file] }); } catch { return false; }
}
function downloadBlob(file, filename) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
function openMailto(mailto) {
  const a = document.createElement('a');
  a.href = mailto; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
}
async function fetchInvoicePdfFile(id, number) {
  const filename = invoicePdfFilename(number);
  const res = await fetch(BASE + `/api/v1/documents/${id}/invoice-pdf`, { headers: devHdr() });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.error?.message || 'Could not build the invoice PDF');
  }
  const blob = await res.blob();
  return new File([blob], filename, { type: 'application/pdf' });
}
function showAttachPdfPrompt({ file, filename, mailto, presented, onDone, noun = 'invoice' }) {
  const box = document.createElement('div');
  box.className = 'dlg-back email-overlay';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', 'pdf-att-title');
  box.innerHTML = `<div class="dlg card email-sheet pdf-attach-prompt"><button type="button" class="dlg-x" data-dismiss aria-label="Close">×</button>
    <h2 id="pdf-att-title">Download PDF, then attach it to the email</h2>
    <p>Your email app on this device can't take the file automatically. Download <b>${esc(filename)}</b>, then attach that file to the message that opens.</p>
    <p class="small muted">The message is already filled in and includes the ${noun === 'proposal' ? 'view and sign' : 'view/pay'} link. Don't forget to attach the PDF before you send.</p>
    <div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap">
      <button type="button" class="btn red big" id="pdf-dl-open">Download PDF and open email</button>
      <button type="button" class="btn ghost" id="pdf-dl-only">Just download PDF</button>
      <button type="button" class="btn ghost" id="pdf-open-only">Open email without the file</button>
      <button type="button" class="btn ghost" data-dismiss>Cancel</button>
    </div>
  </div>`;
  document.body.appendChild(box);
  const finish = () => { box.close(); onDone?.(); };
  attachDismiss(box, { backdrop: box, onClose: () => box.remove() });
  const goMailto = () => { if (mailto) openMailto(mailto); };
  box.querySelector('#pdf-dl-open').onclick = () => {
    if (file) downloadBlob(file, filename);
    goMailto();
    toast('PDF downloaded. Attach ' + filename + ' to the email before you send.' + (presented ? ' ' + noun[0].toUpperCase() + noun.slice(1) + ' marked presented.' : ''));
    finish();
  };
  box.querySelector('#pdf-dl-only').onclick = () => {
    if (file) downloadBlob(file, filename);
    toast('Saved ' + filename + '. Attach it to the email before you send.');
  };
  box.querySelector('#pdf-open-only').onclick = () => {
    goMailto();
    toast('Opened your email app. Attach ' + filename + ' if you downloaded it.' + (presented ? ' Invoice marked presented.' : ''));
    finish();
  };
}

async function presentEmailSheet(d) {
  const origin = appOrigin();
  let pre;
  try { pre = await api(`/documents/${d.id}/email-preview?origin=${encodeURIComponent(origin)}`); }
  catch (e) { toast(e.message); return; }
  const box = document.createElement('div');
  box.className = 'dlg-back email-overlay';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', 'em-title');
  const reply = pre.reply_to
    ? `<p class="small muted">This opens your email app. You send it yourself. If your app lets you set a Reply-To, use ${esc(pre.reply_to)}.</p>`
    : `<p class="small muted">On a phone this can attach the ${d.kind === 'estimate' ? 'proposal' : 'invoice'} PDF and open your mail app. On a computer you will download the PDF and attach it to the email yourself. The app does not email the customer.</p>`;
  const canMark = d.status === 'final';
  const nn = d.kind === 'estimate' ? 'proposal' : 'invoice';
  box.innerHTML = `<div class="dlg card email-sheet"><button type="button" class="dlg-x" data-dismiss aria-label="Close">×</button>
    <h2 id="em-title">Present / send ${nn} ${esc(pre.number || '')}</h2>
    ${reply}
    <div class="f" style="margin-top:8px">
      <label>To<input id="em-to" type="email" value="${esc(pre.to)}" required placeholder="Customer email" autocomplete="email"></label>
      <label>Subject<input id="em-subj" value="${esc(pre.subject)}" required></label>
      <label>Message<textarea id="em-body" rows="10">${esc(pre.body)}</textarea></label>
    </div>
    <p class="small muted">Sender: <b>${esc(pre.from_name || BRAND.companyName)}</b> &lt;${esc(pre.email_status?.from || 'not set')}&gt; ${pre.email_status?.configured ? '· Sends branded HTML email + PDF directly.' : '· Direct Gmail send awaiting connection; opens your email app as fallback.'}</p>
    <div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap">
      ${pre.email_status?.configured ? '<button type="button" class="btn blue big" id="em-send-direct">Send from ' + esc(pre.email_status.from) + '</button>' : ''}
      <button type="button" class="btn ${pre.email_status?.configured ? 'ghost' : 'red big'}" id="em-open">Open email app</button>
      ${canMark ? '<button type="button" class="btn ghost" id="em-mark">Mark presented (no email)</button>' : ''}
      <button type="button" class="btn ghost" data-dismiss>Cancel</button>
    </div>
  </div>`;
  document.body.appendChild(box);
  attachDismiss(box, { backdrop: box, onClose: () => box.remove() });
  const directBtn = box.querySelector('#em-send-direct');
  if (directBtn) directBtn.onclick = async () => {
    const to = box.querySelector('#em-to').value.trim();
    const subject = box.querySelector('#em-subj').value;
    const body = box.querySelector('#em-body').value;
    directBtn.disabled = true;
    directBtn.textContent = 'Sending…';
    try {
      const r = await post(`/documents/${d.id}/email-send`, { to, subject, body, origin });
      box.close();
      toast(`Sent ${nn} from ${r.from} to ${r.to}`);
      route();
    } catch (er) {
      toast(er.message || 'Send failed');
      directBtn.disabled = false;
      directBtn.textContent = 'Send from ' + (pre.email_status?.from || 'not set');
    }
  };
  box.querySelector('#em-open').onclick = async () => {
    const to = box.querySelector('#em-to').value.trim();
    const subject = box.querySelector('#em-subj').value;
    const body = box.querySelector('#em-body').value;
    const btn = box.querySelector('#em-open');
    btn.disabled = true;
    try {
      const r = await post(`/documents/${d.id}/email-draft`, { to, subject, body, origin });
      const presented = r.document && r.document.status === 'sent';
      const number = (r.document && r.document.number) || pre.number;
      let file = null;
      try { file = await fetchInvoicePdfFile(d.id, number); }
      catch (pe) { toast(pe.message || 'Could not build the PDF'); }
      if (file && canSharePdfFile(file)) {
        try {
          await navigator.share({ files: [file], title: r.subject || subject, text: r.body || body });
          box.close();
          toast(`Opened your share sheet with the ${nn} PDF attached` + (presented ? `. ${nn[0].toUpperCase() + nn.slice(1)} marked presented.` : '.'));
          route();
          return;
        } catch (se) {
          if (se && se.name === 'AbortError') { btn.disabled = false; return; }
        }
      }
      box.close();
      showAttachPdfPrompt({
        file, filename: invoicePdfFilename(number, d.kind), mailto: r.mailto, presented, noun: nn,
        onDone: () => route()
      });
    } catch (er) { toast(er.message); btn.disabled = false; }
  };
  box.querySelector('#em-mark')?.addEventListener('click', async () => {
    try { await post(`/documents/${d.id}/mark`, { status: 'sent' }); box.close(); route(); }
    catch (er) { toast(er.message); }
  });
}

function settingsPage() {
  const _rt = ROUTE_GEN;
  const items = [['#/operations-modules', '⚙', 'Operations modules', 'Turn inventory tracking and smart dispatch on or off'], ['#/time', '⏱', 'Time clock', 'Hours, punches, shop geofence'], ['#/pricebook', '💲', 'Price book', 'Prices, SKUs, aliases, rules'], ['#/checklists', '✅', 'Checklists', 'Templates and when to suggest them'], ['#/automation', '📍', 'GPS tracking', 'Update job status when a truck arrives or leaves'], ['#/agents', '🤖', 'AI agents', 'Keys, scopes, signatures, audit log'],
    ['#/webhooks', '🔔', 'Webhooks', 'Tell other systems when things change'], ['#/quickbooks', '📒', 'Accounting', 'QuickBooks and other accounting file downloads'], ['#/payments', '💳', 'Payments', 'Send customers a card or wallet payment link'], ['#/email', '✉️', 'Email', 'Invoice email template for Present / send (opens your email app)'], ['#/chat', '💬', 'Chat', 'Office and tech messages'], ['#/agreements', '🔁', 'Maintenance agreements', 'Visits coming due'],
    ['#/colors', '🎨', 'Type colors', 'One color per type, used for jobs and visits (applies for everyone)'], ['#/tech-order', '⇅', 'Schedule tech order', 'The order of techs on the schedule (applies for everyone)'], ['#/on-call', '📟', 'On-call schedule', 'Who is on call each day: days, ranges, weekly rotation, swaps'], ['#/callbacks', '↩️', 'Callback report', 'Callback visits per tech over a date range'], ['#/activity', '📜', 'Activity log', 'Who changed what, across the shop'], ['#/users', '👥', 'Users & techs', 'Usernames, passwords, roles, skills, photos, who is on the schedule'], ['#/trucks', '🚚', 'Trucks', 'Names, Reveal vehicle numbers, who drives which'], ['#/money', '📊', 'Money', 'Invoiced, collected, who owes, sales tax, and spreadsheet downloads']];
  if (!setApp(`<h1>Settings</h1>
  <label>Find a setting <input type="search" id="find-setting" placeholder="Search settings"></label>
  <p id="no-settings" role="status" hidden>No matching settings</p>
  <div class="card"><h2>Draft recovery</h2>
  <label><input type="checkbox" id="trust-drafts" ${drafts.trusted() ? 'checked' : ''}> Keep new drafts when this browser closes</label>
  <p>Use only on a private device. Drafts may contain customer information. Reopen the same form within 24 hours. Signing out or Clear drafts removes them in every open tab.</p>
  <button type="button" class="btn ghost sm" id="clear-drafts-settings">Clear drafts on this device</button></div>
  <div class="card"><h2>Schedule privacy</h2>
  <label><input type="checkbox" id="show-codes" ${sessionStorage.showDispatchCodes === 'yes' ? 'checked' : ''}> Show access codes on schedule cards in this tab</label></div>${ME?.role === 'admin' ? `<div class="card backup-card"><h2>Sanitized data export</h2><p class="small muted">CSV and JSON records for review. Credentials and some linked records are omitted; this is not a complete recovery backup. Protect customer information.</p><button class="btn blue" id="dl-backup">Download export</button></div>` : ''}${ME?.role==='admin'?'<div class="card"><h2>Job access & permissions</h2><p class="small muted">Configure fields, note labels and team-wide job visibility.</p><button class="btn" id="access-settings">Customize access</button></div>':''}<div class="card layout-card"><h2>Display layout <span class="layout-pill">${activeLayout() === 'new' ? 'New' : 'Classic'}</span></h2><p class="small muted">Switch between the redesigned layout (New) and the classic v40.31.0 layout (Classic). All fixes and Access &amp; contacts work in both.</p>${ME?.role === 'admin' ? `<div class="row" style="margin-bottom:8px"><label>Company default <select id="ui-layout-company"><option value="new" ${companyLayout() === 'new' ? 'selected' : ''}>New</option><option value="classic" ${companyLayout() === 'classic' ? 'selected' : ''}>Classic</option></select></label><button class="btn sm" id="ui-layout-save">Save default</button></div>` : ''}<div class="row"><label>This device <select id="ui-layout-device"><option value="" ${!userLayoutPref() ? 'selected' : ''}>Company default (${companyLayout() === 'new' ? 'New' : 'Classic'})</option><option value="new" ${userLayoutPref() === 'new' ? 'selected' : ''}>New</option><option value="classic" ${userLayoutPref() === 'classic' ? 'selected' : ''}>Classic</option></select></label></div></div><div class="grid g2">${items.map(([h, i, t, d]) => `<a class="card setcard" href="${h}"><span class="ico">${i}</span><div><b>${t}</b><div class="muted">${d}</div></div></a>`).join('')}</div>`, _rt)) return;
  $('#trust-drafts').onchange = e => {
    const el = e.target;
    if (!confirm('Changing this setting clears existing drafts. Continue?')) { el.checked = !el.checked; return; }
    try { drafts.clear(); customerDraft = null; drafts.trust(el.checked); }
    catch { el.checked = false; toast('Storage unavailable'); }
  };
  $('#clear-drafts-settings')?.addEventListener('click', () => {
    if (!confirm('Clear drafts stored for you on this device?')) return;
    drafts.clear(); customerDraft = null; toast('Drafts cleared');
  });
  $('#show-codes').onchange = e => sessionStorage.showDispatchCodes = e.target.checked ? 'yes' : 'no';
  officeSettings({el:$('#app'),company:ME.business,esc,api,admin:ME.role==='admin',
    update:config=>{ME.business=config;applyBusiness();}});
  $('#access-settings')?.addEventListener('click',openAccessConfig);
  $('#ui-layout-save')?.addEventListener('click', async () => {
    const layout = $('#ui-layout-company').value;
    try { await api('/settings/ui-layout', { method: 'PUT', body: { layout } }); ME.ui_layout = layout; applyLayout(); toast('Company layout set to ' + (layout === 'new' ? 'New' : 'Classic')); settingsPage(); } catch (e) { toast(e.message || 'Could not save layout'); }
  });
  $('#ui-layout-device')?.addEventListener('change', e => {
    const v = e.target.value;
    if (v) localStorage[UI_LAYOUT_KEY] = v; else localStorage.removeItem(UI_LAYOUT_KEY);
    applyLayout(); toast('Device layout: ' + (v ? (v === 'new' ? 'New' : 'Classic') : 'Company default')); settingsPage();
  });
  $('#dl-backup')?.addEventListener('click', async ev => { const b = ev.currentTarget; b.disabled = true; b.textContent = 'Building backup…';
    try { const res = await fetch(BASE + '/api/v1/admin/backup', { headers: devHdr() }); if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error?.message || 'Backup failed'); }
      const name = (res.headers.get('content-disposition') || '').match(/filename="?([^";]+)/)?.[1] || 'fsm-backup.zip'; const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000); toast('Backup downloaded');
    } catch (e) { toast(e.message); } finally { b.disabled = false; b.textContent = 'Download export'; } });
}

// ---------------- New request (soft duplicate warning) ----------------
const locLine = (l, c) => {
  const street = withUnit(l.address, l.unit) || withUnit(c && c.billing_address, c && c.billing_unit) || 'No street on file';
  const city = l.city || (c && c.billing_city) || '';
  const zip = l.zip || (c && c.billing_zip) || '';
  return [street, city, zip].filter(Boolean).join(', ');
};
const mainLine = c => {
  const main = (c.locations || []).find(l => l.role === 'main' || Number(l.is_main) === 1) || ((c.locations || []).length === 1 ? c.locations[0] : null);
  if (c.billing_address) return locLine({ address: c.billing_address, unit: c.billing_unit, city: c.billing_city, zip: c.billing_zip }, c);
  return main ? locLine(main, c) : '';
};
function serviceAddressPickerHtml(c, preselect) {
  if (!c) return `<p class="small muted">Pick a customer to choose the service address.</p>`;
  const locs = c.locations || [];
  const main = locs.find(l => l.role === 'main' || Number(l.is_main) === 1) || (locs.length === 1 ? locs[0] : (c.billing_address ? null : locs[0]));
  const subs = locs.filter(l => main ? l.id !== main.id : (l.role !== 'main' && Number(l.is_main) !== 1));
  const mainTxt = mainLine(c) || (main ? locLine(main, c) : '');
  const sel = String(preselect || '');
  const pickMain = !sel || sel === 'main' || (main && sel === String(main.id));
  const opts = [];
  if (mainTxt) opts.push(`<option value="main" ${pickMain && sel !== 'new' ? 'selected' : ''}>Main address (same as billing) — ${esc(mainTxt)}</option>`);
  for (const l of subs) {
    const name = locationPropertyName(l.label, l.address);
    const line = locLine(l, c);
    opts.push(`<option value="${l.id}" ${sel === String(l.id) ? 'selected' : ''}>${esc(name ? name + ' — ' + line : 'Service location — ' + line)}</option>`);
  }
  opts.push(`<option value="new" ${sel === 'new' ? 'selected' : ''}>+ Add a service location</option>`);
  const noMain = mainTxt ? '' : `<p class="small muted">No main / billing address on file yet. Add a service location below, or set the main address on the customer profile.</p>`;
  return `<div class="svc-picker" id="svc-picker">
    <label>Service address — the property we are going to
      <select name="locpick" id="jf-locpick">${opts.join('')}</select>
    </label>
    ${noMain}
    <div id="jf-newloc" class="f" style="margin-top:8px;${sel === 'new' ? '' : 'display:none'}">
      ${addrGridHtml({ names: { street: 'new_address', unit: 'new_unit', city: 'new_city', state: 'new_state', zip: 'new_zip' }, values: { city: c.billing_city || (main && main.city) || ME.business.city, state: c.billing_state || (main && main.state) || ME.business.state, zip: c.billing_zip || (main && main.zip) || '' }, streetExtra: 'placeholder="e.g. 1234 E Main St"' })}
      <label>Property name (optional)<input name="new_label" placeholder="e.g. Sunset Villas"></label>
    </div>
  </div>`;
}
function wireServiceAddressPicker(root) {
  const box = (root || document).querySelector('#jf-newloc');
  const sel = (root || document).querySelector('#jf-locpick');
  const sync = () => { if (box) box.style.display = sel && sel.value === 'new' ? '' : 'none'; };
  if (sel) sel.addEventListener('change', sync);
  sync();
  bindAddressSuggest(root || document);
}
async function fillServiceAddressPicker(customerId, preselect) {
  const host = $('#jf-loc');
  if (!host) return;
  const ticket = host.ticket = {};
  host.innerHTML = '<p>Loading addresses…</p>';
  if (!customerId) { host.innerHTML = serviceAddressPickerHtml(null); return; }
  try {
    const c = await api(`/customers/${customerId}`);
    if (ticket !== host.ticket) return;
    host.innerHTML = serviceAddressPickerHtml(c, preselect);
    wireServiceAddressPicker(host);
  } catch (e) {
    if (ticket !== host.ticket) return;
    host.innerHTML = '<p role="alert">Could not load addresses. <button class="btn" type="button">Retry</button></p>';
    host.querySelector('button').onclick = () => fillServiceAddressPicker(customerId, preselect);
  }
}
function jobLocationFields(b) {
  const pick = b.locpick || 'main';
  if (pick === 'new') {
    if (!String(b.new_address || '').trim()) { toast('Enter the street for the new service location.'); return null; }
    return { new_location: { address: b.new_address, unit: b.new_unit, city: b.new_city, state: b.new_state || ME.business.state, zip: b.new_zip, label: b.new_label } };
  }
  if (pick === 'main' || pick === '') return { use_main: true };
  return { location_id: +pick };
}

async function newJob() {
  const _rt = ROUTE_GEN;
  const p = qs(), [custsRaw, tl] = await Promise.all([api('/customers?limit=all'), techs()]);
  const custs = Array.isArray(custsRaw) ? custsRaw : (custsRaw.items || custsRaw.customers || []);   // every customer, not just the first 100
  const preCust = p.get('customer_id') || (custs[0] && custs[0].id) || '';
  const preLoc = p.get('location_id') || '';
  if (!setApp(`<h1>New service request</h1><div id="dup"></div><div class="card"><form id="jf" class="f">
    <label>Customer<select name="customer_id" id="jf-cust" required>${custs.map(c => `<option value="${c.id}" ${preCust == c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select><a href="#/customers/new?return=request&amp;quick=1">+ New customer (not in the list)</a></label>
    <div id="jf-loc" class="svc-host" style="grid-column:1/-1"></div>
    <label>Type<select name="label">${jobTypeOptions()}</select></label>
    <label style="grid-column:1/-1">Initial call notes (what the customer needs)<textarea name="summary" required placeholder="What they need, and anything they said on the call"></textarea></label>
    <label>Duration<select name="duration_min">${durationOptions(90)}</select></label>
    <label>Priority<select name="priority"><option>normal</option><option>high</option><option>emergency</option><option>low</option></select></label>
    <label>Access code (gate / lockbox)<input name="access_code"></label>
    <details style="grid-column:1/-1"><summary>Contacts, schedule now, more options</summary><div class="f" style="margin-top:8px">
    <label>Access notes<input name="access_notes"></label>
    <label>Contact 1 role<select name="r1">${Object.entries(ROLE).map(([v, t]) => `<option value="${v}" ${v === 'tenant' ? 'selected' : ''}>${t}</option>`).join('')}</select></label><label>Name<input name="n1"></label><label>Phone<input name="p1"></label>
    <label>Contact 2 role<select name="r2">${Object.entries(ROLE).map(([v, t]) => `<option value="${v}" ${v === 'property_manager' ? 'selected' : ''}>${t}</option>`).join('')}</select></label><label>Name<input name="n2"></label><label>Phone<input name="p2"></label>
    <label>Schedule now? Date<input type="date" name="date" value="${p.get('date') || ''}"></label><label>Start<input type="time" name="start"></label>
    <label>Tech<select name="tech_id"><option value="">Leave in Service Queue</option>${tl.map(t => `<option value="${t.id}" title="${esc(fullTechName(t))}">${esc(shortTech(t))}</option>`).join('')}</select></label></div></details>
    <div class="row" style="grid-column:1/-1"><button class="btn red big">Create request</button></div></form></div>`, _rt)) return;
  const form = $('#jf'), cust = $('#jf-cust');
  const record = drafts.draft('request:' + p.toString());
  const saved = record.read();
  if (saved && [...cust.options].some(o => o.value === saved.customer_id)) cust.value = saved.customer_id;
  const remember = () => {
    const data = formData(form);
    delete data.access_code;
    delete data.access_notes;
    record.write(data);
    $('#dup').replaceChildren();
  };
  form.addEventListener('input', remember);
  form.addEventListener('change', remember);
  let lastBody = null;
  const send = async body => {
    if (form.inert) return;
    form.inert = true;
    try { const j = await withDnsGuard(x => post('/jobs', x), body); record.remove(); if (form.isConnected) location.hash = `#/jobs/${j.id}`; }
    catch (er) {
      if (!form.isConnected) return;
      if (er.data?.duplicate_warning) {
        const o = er.data.open_jobs;
        $('#dup').innerHTML = `<div class="dupwarn"><h2>⚠️ ${esc(er.message.split('. Open one')[0])}</h2>
          ${o.map(x => `<div class="dupjob"><b class="jn">#${x.job_no}</b> ${typeLbl(x)} ${esc(x.summary)} ${pill(x.status)} <a href="#/jobs/${x.id}">Open</a></div>`).join('')}
          <p class="muted">A customer can have several open requests. Is this a different one?</p>
          <div class="row"><button class="btn red big" id="dup-new">Create new request anyway</button><a class="btn ghost big" href="#/jobs/${o[0].id}" id="dup-open">Open existing job</a></div></div>`;
        $('#dup-new').onclick = () => send({ ...lastBody, create_anyway: true });
        $('#dup').scrollIntoView({ behavior: 'smooth' });
      } else if (er.data?.exact_repeat) { $('#dup').innerHTML = `<div class="dupwarn"><h2>Already created</h2><p>${esc(er.message)}</p><a class="btn big" href="#/jobs/${er.data.job_id}">Open #${er.data.job_no}</a></div>`; }
      else if (!er.handled) {
        $('#dup').innerHTML = `<p role="alert">${esc(er.message)}. Check Jobs before retrying.</p>`;
        $('#dup').scrollIntoView();
      }
    } finally { form.inert = false; }
  };
  cust.onchange = () => { fillServiceAddressPicker(cust.value); remember(); };
  form.onsubmit = e => e.preventDefault();
  await fillServiceAddressPicker(cust.value, preLoc);
  if (!form.isConnected) return;
  if (saved && cust.value === saved.customer_id) {
    for (const field of form.elements) if (field.name && Object.hasOwn(saved,field.name)) field.value = saved[field.name];
    const box = form.querySelector('#jf-newloc');
    if (box) box.style.display = form.elements.locpick?.value === 'new' ? '' : 'none';
    $('#dup').innerHTML = '<p>Request draft restored. Check the address and re-enter access details. <button class="btn ghost" type="button">Discard</button></p>';
    $('#dup button').onclick = () => { if (confirm('Discard this request draft?')) { record.remove(); route(); } };
  }
  form.onsubmit = e => {
    e.preventDefault(); const b = formData(e.target);
    if (!b.locpick) { toast('Load and select a service address first.'); return; }
    if (form.inert) return;
    const loc = jobLocationFields(b);
    if (!loc) return;
    const need = String(b.summary || '').trim();
    if (!need) { toast('Enter the initial call notes (what the customer needs).'); return; }
    lastBody = { customer_id: +b.customer_id, label: b.label, type: typeFromJobLabel(b.label), priority: b.priority, summary: need, initial_call: need, access_code: b.access_code, access_notes: b.access_notes, duration_min: +b.duration_min,
      contacts: [1, 2].filter(i => b['n' + i]).map(i => ({ role: b['r' + i], name: b['n' + i], phone: b['p' + i] })), ...loc };
    if (b.date && b.start && b.tech_id) { lastBody.scheduled_start = `${b.date}T${b.start}`; lastBody.tech_id = +b.tech_id; }
    send(lastBody);
  };
}



// ---- v34: change the job type (and visit types) on the full job page. Office only; techs see the type but cannot change it. ----
function jobTypeChoices(currentLabel) {
  const types = (ME && ME.job_types && ME.job_types.length) ? ME.job_types : JOB_CREATE_UI.map(([key, label, jobLabel]) => ({ key, label, jobLabel }));
  const cur = String(currentLabel || '').toUpperCase();
  const opts = types.map(t => { const val = t.jobLabel || t.label; return `<option value="${esc(val)}" ${cur === String(val).toUpperCase() ? 'selected' : ''}>${esc(t.label)}</option>`; });
  // An existing Callback / On call job label is shown as the current value so it can be switched back to a normal type.
  for (const [lab, name] of [['ON CALL', 'On call']]) if (cur === lab && !types.some(t => String(t.jobLabel || '').toUpperCase() === lab)) opts.unshift(`<option value="${lab}" selected>${name} (current)</option>`);
  return opts.join('');
}
function visitTypeChoices(cur) {
  const types = (ME && ME.visit_types) || VISIT_TYPES_UI.map(([key, label]) => ({ key, label }));
  return (cur === 'oncall' ? '<option value="oncall" selected>On call (current)</option>' : '') + types.map(t => `<option value="${esc(t.key)}" ${t.key === cur ? 'selected' : ''}>${esc(t.label)}</option>`).join('');
}
function jobTypeSwitchHtml(j, admin) {
  const active = (j.visits || []).filter(v => !v.deleted_at);
  const jobLab = String(j.label || '').toUpperCase();
  const mism = active.filter(v => v.visit_type && VISIT_TYPE_LABEL_UI(v.visit_type) !== jobLab);
  if (!admin) return '';
  const visitRows = active.map(v => `<label class="jts-visit"><span>Visit #${v.seq} type</span><select data-vtype-sel="${v.id}">${visitTypeChoices(v.visit_type)}</select></label>`).join('');
  return `<details class="jts" id="jts"><summary class="small">Change job type${mism.length ? ` <span class="pill pend">visit type differs</span>` : ''}</summary>
    <div class="f" style="margin-top:6px">
      <label>Job type<select id="jts-job">${jobTypeChoices(j.label)}</select></label>
      ${visitRows}
      <div class="row" style="gap:8px"><button type="button" class="btn sm" id="jts-save">Save type</button></div>
      <p class="small muted">Office only. Every change is recorded in the job's History. A job's own type can be changed here, including to Callback.</p>
    </div></details>`;
}
const VISIT_TYPE_LABEL_UI = k => String(((TYPE_CATALOG_UI.find(t => t[0] === k) || [])[2]) || '').toUpperCase();
function wireJobTypeSwitch(j, redo) {
  const btn = $('#jts-save'); if (!btn) return;
  btn.onclick = async () => {
    try {
      const lab = $('#jts-job').value;
      if (String(lab).toUpperCase() !== String(j.label || '').toUpperCase()) await patch(`/jobs/${j.id}`, { label: lab, type: typeFromJobLabel(lab) });
      for (const sel of document.querySelectorAll('[data-vtype-sel]')) {
        const v = (j.visits || []).find(x => x.id === +sel.dataset.vtypeSel);
        if (v && sel.value && sel.value !== v.visit_type) await patch(`/jobs/${j.id}/visits/${v.id}`, { visit_type: sel.value });
      }
      toast('Type saved'); redo();
    } catch (e) { toast(e.message); }
  };
}

// ---------------- Job detail ----------------
/** v31: "Start route" opens Google Maps directions to the job address. */
function routeUrl(j) {
  const dest = [j.address, j.city].filter(Boolean).join(', ') || (j.lat != null ? `${j.lat},${j.lng}` : '');
  return dest ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}` : '';
}
const routeBtn = j => { const u = routeUrl(j); return u ? `<a class="btn sm route-btn" target="_blank" rel="noopener" href="${esc(u)}">🧭 Start route</a>` : ''; };
/** v31: tenant contact on the job at a glance (role 'tenant' from the job's contacts; falls back to the job's tenant fields). */
function tenantRow(j) {
  const ts = (j.contacts || []).filter(x => x.role === 'tenant');
  const pick = k => (ts.find(x => x[k]) || {})[k] || '';
  const name = pick('name') || j.tenant_name || '', phone = pick('phone') || j.tenant_phone || '', email = pick('email');
  if (!name && !phone && !email) return '';
  return `<tr class="tenant-row"><th>Tenant</th><td>${name ? `<b>${esc(name)}</b>` : ''}${phone ? ` <a class="jtel tenant-tel" href="tel:${esc(telDigits(phone))}">${esc(phone)}</a>` : ''}${email ? ` <a class="tenant-mail" href="mailto:${esc(email)}">${esc(email)}</a>` : ''}</td></tr>`;
}
/** v31: the newest job note (not customer / invoice notes), with who wrote it and when. */
function lastNoteRow(j) {
  const ns = (j.notes_list || []).filter(n => n.type !== 'invoice' && n.type !== 'customer');
  const n = ns[ns.length - 1];
  if (!n) return `<tr class="lastnote-row"><th>Last note</th><td class="muted">No job notes yet</td></tr>`;
  return `<tr class="lastnote-row"><th>Last note</th><td><div class="lastnote-body">${esc(n.body)}</div><div class="small muted">${esc(whoIs(n.created_by))} · ${fmtAt(n.created_at)}</div></td></tr>`;
}
async function jobDetail(id, screen) {
  const _rt = ROUTE_GEN;
  screen = screen || 'home';
  const [j, tl] = await Promise.all([api(`/jobs/${id}`), ME.role === 'admin' ? techs() : []]);
  const admin = ME.role === 'admin', isTech = ME.role === 'tech';
  const flagBox = j.open_flags?.length ? `<div class="banner">🚩 ${j.open_flags.map(f => `<b>${esc(f.type)}</b> (${esc(f.assignee)}, due ${f.due_date}) ${esc(f.note || '')}`).join(' · ')}</div>` : '';
  const cust = j.customer_notes?.length ? `<div class="banner">📌 ${j.customer_notes.map(n => esc(n.body)).join(' · ')}</div>` : '';
  const nextSt = { idle: 'en_route', en_route: 'at_job', at_job: 'complete' }[j.status];
  const stBtns = ['en_route', 'at_job', 'complete'].map(s => `<button class="btn ${s === nextSt ? 'big ' + (s === 'complete' ? 'ok' : s === 'at_job' ? 'amber' : 'blue') : 'ghost sm'}" data-st="${s}" ${j.status === s || j.status === 'canceled' ? 'disabled' : ''}>${s === nextSt ? 'Next: ' : ''}${TECH[s]}</button>`).join('') + (admin && j.status !== 'idle' ? ' <button class="btn ghost sm" data-st="idle">Back to Idle</button>' : '');
  if (!setApp(`${j.do_not_service ? `<div class="banner dnsb">⛔ DO NOT SERVICE — ${esc(j.customer_alert || 'Check with the office before going.')}</div>` : j.customer_alert ? `<div class="banner warnb">⚠️ ${esc(j.customer_alert)}</div>` : ''}<div class="row jhead"><a href="#/${isTech ? 'tech' : ''}" class="btn ghost sm">← ${isTech ? 'My day' : 'Schedule'}</a><h1>${jnPlain(j)} ${esc(j.summary)}</h1>${typeLbl(j)} ${prio(j.priority)} ${pend(j)} ${pill(j.status)}<span class="sp"></span>${admin && j.approval === 'pending' ? `<button class="btn ok" id="apj">Approve booking</button>` : ''}<button type="button" class="btn ghost sm noprint cp-desk-btn" data-cp-job="${j.id}" aria-haspopup="dialog">📞 Contacts</button><button type="button" class="btn ghost sm noprint" id="workhist">Work history</button></div>
  <div class="row small" style="margin-bottom:8px">${statusChips(j)}</div>
  <div class="jcounts-line">${jobCountsHtml(j)}</div>${progressBar(j)}${cust}${flagBox}${accessHtml(j) ? `<div class="banner blue">${accessHtml(j)}</div>` : ''}
  <div class="grid g2">
  <div class="card" id="job-schedule"><div class="ops-section-title"><h2>Job at a glance</h2>${ME.operations_modules?.inventory!==false?`<a class="btn ghost sm" href="#/inventory?job=${j.id}">Parts &amp; stock</a>`:''}</div><table class="kvt">
    <tr><th>Customer</th><td><a href="#/customers/${j.customer_id}">${esc(j.customer)}</a></td></tr>
    ${j.maintenance_plan ? '<tr><th>Maintenance plan</th><td>' + esc(j.maintenance_plan.label) + (j.maintenance_plan.date ? ' · ' + esc(j.maintenance_plan.date) : '') + (j.maintenance_plan.plan_status === 'cancelled' ? ' · Cancelled' : j.maintenance_plan.plan_status === 'expired' ? ' · Expired / history' : '') + '</td></tr>' : ''}
    <tr><th>Address</th><td>${esc(withUnit(j.address, j.unit))}${j.city ? ', ' + esc(j.city) : ''} ${routeBtn(j)}</td></tr>
    <tr><th>Customer PO</th><td>${admin ? `<input id="job-po" value="${esc(j.customer_po || '')}" maxlength="80" placeholder="Customer PO #"> <button type="button" class="btn sm" id="job-po-save">Save PO</button>` : esc(j.customer_po || '—')}</td></tr>
    ${(j.type === 'install' || String(j.label || '').toUpperCase() === 'INSTALL' || j.permit_number || j.permit_status) ? `<tr><th>Permit</th><td>${esc(j.permit_number || '—')}${j.permit_jurisdiction ? ' · ' + esc(j.permit_jurisdiction) : ''}${j.permit_status ? ' · ' + esc(j.permit_status.replace(/_/g, ' ')) : ''}${j.inspection_date ? ' · inspection ' + esc(j.inspection_date) : ''}</td></tr>` : ''}
    ${tenantRow(j)}
    <tr><th>Appointment</th><td>${j.scheduled_start ? `${j.scheduled_start.replace('T', ' ')}–${hm(j.scheduled_end)} (Arizona)` : '<i>Service request, not scheduled</i>'} · ${j.tech_id ? avatar({ id: j.tech_id, name: j.tech, nickname: j.tech_nickname, has_photo: j.tech_has_photo, photo_at: j.tech_photo_at }, 'sm') : ''}<span title="${esc(j.tech || '')}">${esc(j.tech ? shortTech({ name: j.tech, nickname: j.tech_nickname }) : 'unassigned')}</span></td></tr>
    <tr><th>Activity</th><td>${jobCountsHtml(j)}</td></tr>
    ${(j.techs || []).length > 1 ? `<tr><th>Techs</th><td>${j.techs.map(t => `<span class="crew">${avatar({ id: t.id, name: t.name, nickname: t.nickname, has_photo: t.has_photo, photo_at: t.photo_at }, 'sm')} ${esc(t.name)}${t.primary ? ' <span class="small muted">(primary)</span>' : ' <span class="small muted">(helper)</span>'}${t.actual_start ? ` <span class="small muted">${fmtAt(t.actual_start)} → ${t.actual_end ? fmtAt(t.actual_end) : '…'}</span>` : ''}</span>`).join(' · ')}</td></tr>` : ''}
    ${lastNoteRow(j)}</table>

    <h3>Tech status</h3><div class="row prim">${stBtns}</div><p class="small muted">One job per tech can be En Route / At Job at a time.</p>
    ${admin ? `<div class="row small"><select id="jst"><option value="opened" ${j.job_status === 'opened' ? 'selected' : ''}>Job: Opened</option><option value="closed" ${j.job_status === 'closed' ? 'selected' : ''}>Job: Closed</option></select><label class="row" style="flex-direction:row;font-weight:400"><input type="checkbox" id="cf" ${j.confirmed ? 'checked' : ''}> Appointment confirmed</label></div>` : ''}
    ${j.can_return_to_queue ? '<div class="row small"><button class="btn ghost sm" id="unsch">Return to Service Queue…</button></div>' : ''}
    ${jobTypeSwitchHtml(j, admin)}
    ${admin && !j.scheduled_start && j.status !== 'canceled' && j.status !== 'complete' ? `<details id="sched-form" ${qs().get('stage') === 'appointment' ? 'open' : ''}><summary>Schedule this request</summary>
      <form id="jsched" class="f" style="margin-top:8px">
        <label>Tech<select name="tech_id" required><option value="">Choose…</option>${tl.map(t => `<option value="${t.id}" title="${esc(fullTechName(t))}">${esc(shortTech(t))}</option>`).join('')}</select></label>
        <label>Date<input type="date" name="date" value="${today()}" required></label>
        <label>Start<input type="time" name="start" value="09:00" required></label>
        <label>Duration<select name="duration_min">${durationOptions(jobDuration(j))}</select></label>
        <div><button class="btn red">Schedule</button></div>
        <p class="small muted">Saves on this same job (no new record). Customer texts/emails stay off.</p>
      </form></details>` : ''}</div>
  ${visitsCard(j, admin, isTech)}
  ${(admin && (j.type === 'install' || String(j.label || '').toUpperCase() === 'INSTALL' || j.permit_number || j.permit_status)) ? `<div class="card" id="job-permit-card"><h2>Installation permit</h2>
    <form id="job-permit" class="f">
      <label>Permit number<input name="permit_number" value="${esc(j.permit_number || '')}" maxlength="80"></label>
      <label>Jurisdiction<input name="permit_jurisdiction" value="${esc(j.permit_jurisdiction || '')}" maxlength="80" placeholder="City or county"></label>
      <label>Status<select name="permit_status"><option value="">—</option>${[['needed','Needed'],['applied','Applied'],['issued','Issued'],['inspection_scheduled','Inspection scheduled'],['passed','Passed'],['failed','Failed'],['closed','Closed']].map(([v,t]) => `<option value="${v}" ${j.permit_status === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Inspection date<input type="date" name="inspection_date" value="${esc(j.inspection_date || '')}"></label>
      <div><button class="btn sm">Save permit</button></div>
    </form></div>` : ''}
  <div class="card" id="job-address"><h2>Service address &amp; geofence</h2>
    <p>${esc(withUnit(j.address, j.unit) || 'No address on this job.')}${j.city ? ', ' + esc(j.city) : ''}</p>
    ${j.location_id ? geoPickerHtml({ id: 'job-pin', lat: j.lat, lng: j.lng, radius: (j.geofence && j.geofence.radius_m) || DEFAULT_GEO_R }) : '<p class="small muted">Add a service location on the customer record to drop a pin and set a geofence.</p>'}
  </div>
  <div class="card" id="job-contacts"><h2>Contacts <span class="small muted">(role + phone, also on schedule cards & mobile)</span> <button type="button" class="btn ghost sm noprint cp-desk-btn" data-cp-job="${j.id}" aria-haspopup="dialog">📞 All contacts</button></h2>${contactsHtml(j)}
    ${!isTech ? `<form class="row" id="cform" style="margin-top:8px"><select name="role">${Object.entries(ROLE).map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select><input name="name" placeholder="Name" required size="12"><input name="phone" placeholder="Phone" size="11"><button class="btn sm">+ Contact</button></form>` : ''}
    <h3>Access</h3>${accessHtml(j) || '<p class="muted small">No access code on file</p>'}</div>
  <div class="card" id="r3-checklists" style="grid-column:1/-1"><p class="muted">Loading checklists…</p></div>
  <div class="card" id="r3-equipment"></div>
  <div class="card" id="job-notes-old"><h2>Notes</h2>${j.notes_list.map(n => `<div class="note"><span class="pill ${n.type === 'customer' ? 'pend' : ''}">${esc(noteDisplayLabel(n.type))}</span> ${n.flagged ? '🚩' : ''} ${esc(n.body)}<div class="small muted">${esc(n.created_by || '')} · ${fmtAt(n.created_at)}</div></div>`).join('') || '<p class="muted">No notes</p>'}
    ${j.prior_notes?.length ? `<h3>Earlier jobs at this address</h3>${j.prior_notes.map(n => `<div class="note small"><span class="pill">${esc(noteDisplayLabel(n.type))}</span> ${n.job_no || ''} ${esc(n.body)}</div>`).join('')}` : ''}
    <form id="nform" class="row" style="margin-top:8px"><select name="type">${Object.entries(NOTE_LABEL).map(([v, t]) => `<option value="${v}" ${v === 'job' ? 'selected' : ''}>${t}</option>`).join('')}</select><input name="body" placeholder="Add a note" required style="flex:1"><button class="btn sm">Add</button></form></div>
  <div class="card" id="job-flags"><h2>Follow-up flags & parts</h2>${j.flags.map(f => `<div><label class="row" style="flex-direction:row;font-weight:400"><input type="checkbox" data-fl="${f.id}" ${f.complete ? 'checked' : ''}> <span class="pill pend">${esc(f.type)}</span> ${esc(f.assignee)} · due ${f.due_date}</label><div class="small">${esc(f.note || '')}</div></div>`).join('') || '<p class="muted">None</p>'}
    <form id="fform" class="row" style="margin-top:8px"><select name="type" required><option value="">Type…</option>${FLAG_TYPES.map(t => `<option>${t}</option>`).join('')}</select><input type="date" name="due_date" value="${today()}"><input name="note" placeholder="Note" style="flex:1"><button class="btn sm">+ Flag</button></form>
    <h3>Part / nameplate</h3><form id="pform" class="row"><input name="model" placeholder="Model" size="10"><input name="serial" placeholder="Serial" size="10"><input name="part_number" placeholder="Part #" size="9"><input type="file" name="photo" accept="image/*" capture="environment"><button class="btn sm" name="type" value="Part Order">Part Order</button><button class="btn sm ghost" name="type" value="Awaiting Equipment">Awaiting Equipment</button></form>
    <div class="small muted">Photos on this job: ${j.photos.map(p => `${p.kind}`).join(', ') || 'none'}</div></div>
  <div class="card" id="job-invoice" style="grid-column:1/-1"><h2>Invoices &amp; proposals</h2>
    ${j.money_summary && (j.documents || []).length ? `<div class="vroll-box money-sum"><span>Proposed <b>${money(j.money_summary.proposed)}</b></span><span>Invoiced <b>${money(j.money_summary.invoiced)}</b></span><span>Paid <b>${money(j.money_summary.paid)}</b></span><span class="${j.money_summary.balance > 0 ? 'owed' : ''}">Balance owed <b>${money(j.money_summary.balance)}</b></span>${(j.documents || []).some(d => d.overdue) ? `<span class="owed">Overdue <b>${money((j.documents || []).filter(d => d.overdue).reduce((s, d) => s + (d.totals?.balance || 0), 0))}</b></span>` : ''}${j.money_summary.draft_invoices ? `<span class="muted">Draft <b>${money(j.money_summary.draft_invoices)}</b></span>` : ''}</div>` : ''}
    ${(j.visits || []).some(v => !v.deleted_at) ? `<div class="vroll-box small"><span>Job-level <b>${money(j.visit_rollup?.job_level_charges || 0)}</b></span><span>Visits <b>${money(j.visit_rollup?.visit_charges || 0)}</b></span><span>Total <b>${money(j.visit_rollup?.charges_total || 0)}</b></span><span>${j.visit_count} visit(s) · ${minsOr0(j.total_actual_min)} on job</span></div>` : ''}
    ${j.documents.some(x => x.visit_id) ? `<div class="small muted">Per-visit invoices are listed under each visit; job-level ones below.</div>` : ''}
    <div>${j.documents.filter(x => !x.visit_id).map(x => `<a href="#/documents/${x.id}">${x.number}</a>${x.wex_number ? ` <span class="small muted">(WEX ${esc(x.wex_number)})</span>` : ''} <span class="pill">${esc(x.display_status || x.status)}</span>${x.kind === 'invoice' && x.totals ? ` <span class="small">${x.totals.balance > 0 ? 'balance ' + money(x.totals.balance) : money(x.totals.total)}</span>` : ''} &nbsp;`).join('') || '<span class="muted">No documents yet</span>'}
    ${admin ? ' <button class="btn ghost sm" data-newdoc="invoice">+ Invoice draft</button> <button class="btn ghost sm" data-newdoc="estimate">+ Proposal</button>' : ''}</div>
    <h3>Dictate → draft → approve ${j.invoice_prompt ? '<span class="pill pend">Tech should dictate now</span>' : ''}</h3>
    <div class="row"><textarea id="dict" placeholder="Say or type what you did, parts with receipt amounts (e.g. 'replaced capacitor, receipt $38')" style="flex:1"></textarea><div><button class="btn" id="mic" type="button">🎤 Dictate</button><br><button class="btn blue" id="dgo" style="margin-top:6px">Draft invoice</button></div></div><div id="draft"></div></div>
  <div class="card" id="r3-files" style="grid-column:1/-1"><p class="muted">Loading files…</p></div>
  ${admin ? '<div class="card noprint" id="r3-jobcost" style="grid-column:1/-1"></div>' : ''}
  <div class="card history-card" id="job-history" style="grid-column:1/-1">${historyFold(j.history)}
    ${j.events?.length ? `<details class="history-fold"><summary>Status log · ${j.events.length}</summary><ul class="timeline">${j.events.map(e => `<li><span class="src src-${e.source}">${esc(e.source)}</span> <b>${e.status ? TECH[e.status] || e.status : ''}</b> ${esc(e.note || '')} <span class="small muted">${fmtAt(e.at)}${e.lat ? ` · ${(+e.lat).toFixed(4)}, ${(+e.lng).toFixed(4)}` : ''}</span></li>`).reverse().join('')}</ul></details>` : ''}</div></div>`, _rt)) return;
  jobArrange(j, screen, id, admin, isTech);
  if (isPhone() && screen === 'home') enhancePhoneJob(j, id);
  bindApprovals();
  $('#workhist')?.addEventListener('click', () => showWorkHistory(id));
  if (j.location_id && screen === 'details') mountPinMap($('#job-pin'), {
    addressOf: () => ({ address: j.address, city: j.city }),
    onSave: async body => {
      await patch(`/locations/${j.location_id}`, { lat: body.lat, lng: body.lng, geofence_radius_m: body.geofence_radius_m });
      if (body.geofence_radius_m != null) await patch(`/jobs/${id}`, { geofence_radius_m: body.geofence_radius_m });
    },
  });
  const redo = () => route();
  wireVisits(j, tl.length ? tl : (j.visits || []).flatMap(v => v.techs || []).filter((t, i, a) => a.findIndex(x => x.id === t.id) === i), redo);
  document.querySelectorAll('[data-st]').forEach(b => b.onclick = async () => { try { if (await setStatus(j, b.dataset.st)) redo(); } catch (e) { toast(e.message); } });
  $('#apj')?.addEventListener('click', async () => { await post(`/jobs/${id}/approve`); redo(); });
  $('#jst')?.addEventListener('change', async e => { await post(`/jobs/${id}/job-status`, { job_status: e.target.value }); toast('Saved'); });
  $('#cf')?.addEventListener('change', async e => { await patch(`/jobs/${id}`, { confirmed: e.target.checked ? 1 : 0 }); toast('Saved'); });
  $('#job-po-save')?.addEventListener('click', async () => { try { await patch(`/jobs/${id}`, { customer_po: $('#job-po').value }); toast('PO saved'); redo(); } catch (er) { toast(er.message); } });
  $('#job-permit')?.addEventListener('submit', async e => { e.preventDefault(); const f = e.target; try { await patch(`/jobs/${id}`, { permit_number: f.permit_number.value, permit_jurisdiction: f.permit_jurisdiction.value, permit_status: f.permit_status.value, inspection_date: f.inspection_date.value || null }); toast('Permit saved'); redo(); } catch (er) { toast(er.message); } });
  wireJobTypeSwitch(j, redo);
  $('#unsch')?.addEventListener('click', async () => { if (confirm('Put this job back in the Service Queue (unscheduled)?')) { try { await patch(`/jobs/${id}`, { scheduled_start: null, confirm_unschedule: true }); redo(); } catch (er) { toast(er.message); } } });
  $('#cform')?.addEventListener('submit', async e => { e.preventDefault(); await post(`/jobs/${id}/contacts`, formData(e.target)); redo(); });
  
  bindDraftNote($('#nform'), `/jobs/${id}/notes`);
  $('#fform').onsubmit = async e => { e.preventDefault(); try { await post(`/jobs/${id}/flags`, formData(e.target)); redo(); } catch (er) { toast(er.message); } };
  document.querySelectorAll('[data-fl]').forEach(c => c.onchange = async () => { await patch(`/flags/${c.dataset.fl}`, { complete: c.checked }); toast('Saved'); });
  jobExtras(id).catch(e => console.error(e));
  document.querySelectorAll('[data-newdoc]').forEach(b => b.onclick = async () => { const d = await post('/documents', { kind: b.dataset.newdoc, job_id: id }); location.hash = `#/documents/${d.id}`; });
  document.querySelectorAll('[data-stage]').forEach(b => b.onclick = () => onStageTab(j, b.dataset.stage, b.dataset.doc, admin));
  $('#jsched')?.addEventListener('submit', async e => {
    e.preventDefault(); const b = formData(e.target);
    try { await withDnsGuard(x => post(`/jobs/${id}/schedule`, x), { tech_id: +b.tech_id, date: b.date, start: b.start, duration_min: +b.duration_min }); toast('Scheduled'); redo(); }
    catch (er) { if (!er.handled) toast(er.message); }
  });
  if (qs().get('stage') === 'appointment') $('#job-schedule')?.scrollIntoView({ block: 'start' });

  $('#attcam-btn')?.addEventListener('click', () => $('#attcam')?.click());
  $('#attcam')?.addEventListener('change', async ev => { const f = ev.target.files[0]; if (!f) return; try { await uploadJobFile(id, f, $('#attform [name=note]')?.value); toast('Photo added'); redo(); } catch (er) { toast(er.message); } });
  $('#attform')?.addEventListener('submit', async e => { e.preventDefault(); const file = e.target.file.files[0]; if (!file) { toast('Choose a file'); return; } try { await uploadJobFile(id, file, e.target.note.value); toast('Attachment added'); redo(); } catch (er) { toast(er.message); } });
  $('#pform').onsubmit = async e => {
    e.preventDefault(); const f = e.target, type = e.submitter.value, b = formData(f); delete b.photo; let photo_id;
    const file = f.photo.files[0];
    if (file) { const fd = new FormData(); fd.append('photo', file); fd.append('kind', 'nameplate'); const r = await fetch(BASE + `/api/photos/${id}`, { method: 'POST', body: fd, headers: localStorage.devUser ? { 'X-Dev-User': localStorage.devUser } : {} }); photo_id = (await r.json()).id; }
    try { await post(`/jobs/${id}/part-request`, { ...b, type, photo_id }); toast(`${type} flag created`); redo(); } catch (er) { toast(er.message); } };
  const mic = $('#mic'), SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { if (mic) mic.style.display = 'none'; } else if (mic) mic.onclick = () => { const r = new SR(); r.lang = 'en-US'; r.onresult = ev => { $('#dict').value += ' ' + ev.results[0][0].transcript; }; r.start(); };
  $('#dgo').onclick = async () => { const t = $('#dict').value.trim(); if (!t) return toast('Dictate or type first'); try { showDraft(await post(`/jobs/${id}/dictation`, { transcript: t }), id); } catch (e) { toast(e.message); } };
  // A tech on one visit may read the job but not its billing drafts; that 403 must not replace the whole job page.
  const drafts0 = await api('/dictation-drafts?job_id=' + id).catch(e => { if (ME.role === 'tech' && e.status === 403) return []; throw e; });
  const pend0 = drafts0.find(d => d.status === 'proposed'); if (pend0) showDraft(pend0, id);
}
function showDraft(d, jobId) {
  $('#draft').innerHTML = `<div class="draft"><h3>Draft for ${d.job_no} — nothing is saved until you approve</h3>
    <table><tr><th>Line</th><th class="right">Qty</th><th class="right">Price</th></tr>${d.lines.map(l => `<tr><td>${esc(l.description)}${l.receipt_cost ? ` <span class="small muted">(part cost ${money(l.receipt_cost)})</span>` : ''}</td><td class="right">${l.qty}</td><td class="right">${l.unit_price == null ? '<span class="nophone">price?</span>' : money(l.unit_price)}</td></tr>`).join('')}
    <tr><td colspan="2" class="right"><b>Total (before tax)</b></td><td class="right"><b>${money(d.total)}</b></td></tr></table>
    <label>Invoice note (verbatim, ends with the signature)<textarea id="dnote">${esc(d.note)}</textarea></label>
    ${d.questions.length ? `<div class="banner">${d.questions.map(q => `❓ ${esc(q)}`).join('<br>')}</div>` : ''}
    <div class="row"><button class="btn ok" id="dok">Approve &amp; Save Progress (stays a draft)</button><button class="btn ghost" id="dno">Discard</button></div></div>`;
  $('#dok').onclick = async () => { try { const doc = await post(`/dictation-drafts/${d.id}/approve`, { note: $('#dnote').value }); toast(`Saved ${doc.number} as ${doc.display_status}`); route(); } catch (e) { toast(e.message); } };
  $('#dno').onclick = async () => { await post(`/dictation-drafts/${d.id}/reject`); route(); };
}

// ---------------- Tech mobile ----------------
async function techView() {
  const _rt = ROUTE_GEN;
  const [sch, clock] = await Promise.all([
    api(`/schedule?date=${today()}`).catch(() => null),
    api('/time/status').catch(e => ({ unavailable: true, error: e.message || 'unavailable', clocked_in: false, today_minutes: 0 })),
  ]);
  if (stale(_rt)) return;
  const seen = new Set();   // one card per visit today (a multi-visit job shows only today's visit)
  const jobs = (Array.isArray(sch?.techs) ? sch.techs : [])
    .filter(t => t && t.id === ME?.id)
    .flatMap(t => Array.isArray(t.jobs) ? t.jobs : [])
    .filter(j => { if (!j || j.id == null) return false; const k = j.id + ':' + (j.visit_id || ''); if (seen.has(k)) return false; seen.add(k); return true; });
  jobs.sort((a, b) => String(a.scheduled_start || '').localeCompare(String(b.scheduled_start || '')));
  const mine = jobs.filter(j => j.status !== 'canceled');
  const prompts = mine.filter(j => j.invoice_prompt);

  const clk = clock || { clocked_in: false, today_minutes: 0 };
  const clockCard = clk.unavailable ? '<div class="card tclock">Time clock unavailable: ' + esc(clk.error || '') + '</div>' : `<div class="card tclock"><div class="row"><div><b>${clk.clocked_in ? '🟢 Clocked in' : '⚪ Clocked out'}</b><div class="small muted">${clk.clocked_in && clk.since ? 'since ' + fmtAt(clk.since) + ' · ' : ''}${mins(clk.today_minutes || 0)} today</div></div><span class="sp"></span>
    <button class="btn ${clk.clocked_in ? '' : 'ok'}" id="clk">${clk.clocked_in ? 'Clock out' : 'Clock in'}</button></div>${clk.require_shop_geofence ? '<div class="small muted">Shop geofence is on: clock in/out at the shop.</div>' : ''}</div>`;
  const banners = `<div id="offline-status-banner">${queueBannerHtml()}</div>
  ${prompts.map(j => `<div class="banner">🧾 <b>${esc(j.job_no || ('Job #' + j.id))}</b> is complete. <a href="#/jobs/${j.id}">Dictate the invoice →</a></div>`).join('')}`;
  const fullAddr = j => { const a = String(withUnit(j.address || '', j.unit || '')).trim(); return a ? (j.city ? `${a}, ${j.city}` : a) : ''; };
  const unfinished = mine.filter(j=>(j.visit_status || j.status)!=='complete');
  const next = unfinished.find(j=>['at_job','en_route'].includes(j.visit_status || j.status)) || unfinished[0];
  const progress = sch ? `<section class="day-progress"><div class="row"><strong>${mine.length-unfinished.length} of ${mine.length} visits complete</strong>${next?`<a href="#/jobs/${next.id}">Open next visit →</a>`:''}</div><progress aria-label="Completed visits" max="${mine.length||1}" value="${mine.length-unfinished.length}"></progress></section>` : '<p class="banner" role="alert">Schedule unavailable. <button class="btn ghost sm" id="retry-day">Retry</button></p>';
  const phoneCards = mine.map(j => {
    const addr = fullAddr(j), nav = routeUrl(j);
    const cust = String(j.customer || j.customer_name || '').trim() || j.job_no || ('Job #' + j.id);
    return `<article class="tj tj-phone${j===next?' my-next':''}">
    <a class="tj-head" href="#/jobs/${j.id}">
      <div class="tj-time">${hm(j.scheduled_start) || '—'}${j.scheduled_end ? '–' + hm(j.scheduled_end) : ''}</div>
      <div class="tj-meta"><b class="jn">${esc(j.job_no)}</b> ${visitTag(j)}${visitTypeTag(j)} ${j.visit_type && j.visit_type===jobTypeKey(j)?'':typeLbl(j)} ${pill(j.status || 'idle')} ${j.confirmed ? '' : '<span class="pill pend">Not confirmed</span>'}</div>
      <h2>${esc(cust)}</h2>
      ${j.summary ? `<div class="tj-sum">${esc(j.summary)}</div>` : ''}
    </a>
    ${addr ? `<div class="addr-row">${nav ? `<a class="addr-nav" target="_blank" rel="noopener" href="${esc(nav)}">🧭 ${esc(addr)}</a>` : `<span class="muted small">${esc(addr)}</span>`}</div>` : ''}
    ${phoneAccessChip(j)}
    ${schedulePhoneHtml(j) ? '<div class="small">' + schedulePhoneHtml(j) + '</div>' : ''}
    ${j.actual_start ? `<div class="small muted">Actual ${actualClock(j.actual_start)}${j.actual_end ? '–' + actualClock(j.actual_end) + ' · ' + mins(j.job_time_min || 0) : ' (running)'}</div>` : ''}
    ${phoneActionGrid(j, { schedule: true })}
    ${ME.operations_modules?.inventory !== false ? `<a class="btn ghost stock-job-link" href="#/inventory?job=${j.id}">Record parts used</a>` : ''}
  </article>`;
  }).join('') || (sch ? '<p class="muted">No jobs today.</p>' : '');
  const deskCards = mine.map(j => {
    const addr = fullAddr(j), nav = routeUrl(j);
    return `<div class="tj"><div class="row">${jn(j)} ${visitTag(j)}${visitTypeTag(j)} <b>${hm(j.scheduled_start) || '—'}${j.scheduled_end ? '–' + hm(j.scheduled_end) : ''}</b><span class="sp"></span>${pill(j.status || 'idle')}</div>
    <div class="small">${typeLbl(j)} ${j.confirmed ? '' : '<span class="pill pend">Not confirmed</span>'}</div>
    <h2>${esc(j.summary || j.job_no || ('Job #' + j.id))}</h2><div>${esc(j.customer || j.customer_name || '')}</div>${addr ? `<div class="small">${nav ? `<a class="addr-nav" target="_blank" rel="noopener" href="${esc(nav)}">🧭 ${esc(addr)}</a>` : esc(addr)}</div>` : ''}${schedulePhoneHtml(j) ? '<div class="small">' + schedulePhoneHtml(j) + '</div>' : ''}${accessHtml(j)}
    ${j.actual_start ? `<div class="small muted">Actual ${actualClock(j.actual_start)}${j.actual_end ? '–' + actualClock(j.actual_end) + ' · ' + mins(j.job_time_min || 0) : ' (running)'}</div>` : ''}
    <div class="tbtns">${['en_route', 'at_job', 'complete'].map(st => `<button class="btn ${st === 'complete' ? 'ok' : st === 'at_job' ? 'amber' : 'blue'}" data-job="${j.id}" data-visit="${j.visit_id || ''}" data-st="${st}" ${j.status === st || j.status === 'complete' ? 'disabled' : ''}>${TECH[st]}</button>`).join('')}</div>
    <div class="row" style="margin-top:10px"><a href="#/jobs/${j.id}">Notes, parts, photos, invoice →</a></div></div>`;
  }).join('') || (sch ? '<p>No jobs today.</p>' : '');
  if (!setApp(isPhone()
    ? `<h1 class="ph-day">${fmtLongDate(today())}</h1>${clockCard}${progress}${banners}${phoneCards}`
    : `<h1>My day · ${today()}</h1>${clockCard}${progress}${banners}${deskCards}`, _rt)) return;
  refreshQueueBanner();
  $('#retry-day')?.addEventListener('click',route);
  if($('#clk'))$('#clk').onclick = async () => {
    const pos = await getPos();
    try { await post('/time/clock', { action: clock.clocked_in ? 'out' : 'in', ...(pos || {}) }); toast(clock.clocked_in ? 'Clocked out' : 'Clocked in'); route(); } catch (e) { toast(e.message); } };
  if (isPhone()) { wirePhoneActions(document, mine); wireAccessChip(document); }
  else document.querySelectorAll('[data-st]').forEach(b => b.onclick = async () => {
    const j = mine.find(x => x.id == b.dataset.job && String(x.visit_id || '') === b.dataset.visit);
    try { const pos = await getPos(); const r = j.visit_id ? await setVisitStatus(j, { id: j.visit_id, status: j.visit_status }, b.dataset.st, pos) : await setStatus(j, b.dataset.st, pos); if (r) { if (r.effects?.next_job_en_route) toast(`Next job #${r.effects.next_job_en_route.job_no} is now En Route`); route(); } } catch (e) { toast(e.message); } });
}
function getPos() {
  return new Promise(res => navigator.geolocation ? navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }), () => res(null), { timeout: 4000, maximumAge: 60000 }) : res(null));
}


// ---------------- Proposals: list, signature block, full-screen signature pad ----------------
const PROP_CHIPS = [['all', 'All'], ['draft', 'Draft'], ['presented', 'Presented'], ['signed', 'Signed'], ['finished', 'Finished']];
function proposalChip(d) { const k = d.proposal_status || 'draft'; return `<span class="pc pc-${k}">${esc(d.proposal_status_label || k)}</span>`; }
async function proposals() {
  const _rt = ROUTE_GEN;
  const f = qs().get('f') || 'all', q = (qs().get('q') || '').trim();
  const lc = listControl({ key: 'proposals', route, paged: true, options: [
    ['newest', 'Newest'], ['oldest', 'Oldest'], ['total_desc', 'Amount high→low'], ['total_asc', 'Amount low→high'],
    ['customer', 'Customer A–Z'], ['customer_desc', 'Customer Z–A'], ['status', 'Status'], ['number', 'Proposal #'], ['tech', 'Assigned tech']
  ], date: { label: 'Proposal date' } });
  const lp = lc.params({ kind: 'estimate', list_view: 'proposals', list_filter: f });
  if (q) lp.set('q', q);
  const data = await api('/documents?' + lp.toString());
  const cnt = k => data.counts?.[k] || 0;
  const rows = data.items || [];
  const pager = lc.pager(data, 'proposals');
  if (!setApp(`<div class="row"><h1>Proposals</h1><span class="sp"></span>${ME.role === 'admin' ? '<a class="btn red big" href="#/jobs">Open a job to draft a proposal</a>' : ''}</div>
  <form class="row" id="pq-form" style="margin-bottom:8px"><input id="pq" type="search" placeholder="Search customer, proposal # or job #" value="${esc(q)}" style="flex:1"></form>
  <div class="row chips-wrap" style="margin-bottom:12px">${PROP_CHIPS.map(([k, t]) => `<a class="qchip ${f === k ? 'on' : ''}" href="#/proposals?f=${k}${q ? '&q=' + encodeURIComponent(q) : ''}">${t} (${cnt(k)})</a>`).join('')}</div>
  ${lc.html(data.date_range)}<p class="small muted lc-summary">Filtered total: <b>${money(data.totals?.total)}</b></p>${pager}
  <div class="card"><table class="sl"><tr><th>Proposal</th><th>Customer</th><th>Job</th><th>Status</th><th class="right">Total</th></tr>
  ${rows.map(d => `<tr data-go="${d.id}"><td><a href="#/documents/${d.id}"><b>${esc(d.number)}</b></a>${d.wex_number ? `<div class="small muted">WEX ${esc(d.wex_number)}</div>` : ''}</td><td data-label="Customer">${esc(d.customer)}</td><td data-label="Job">${d.job_id ? jn({ id: d.job_id, job_no: d.job_no }) : '<span class="muted">—</span>'}</td><td data-label="Status">${proposalChip(d)}${(d.converted_to || []).length ? `<div class="small muted">→ ${(d.converted_to || []).map(x => esc(x.number)).join(', ')}</div>` : ''}</td><td class="right" data-label="Total"><b>${money(d.total ?? d.subtotal)}</b></td></tr>`).join('') || '<tr><td colspan=5 class="muted">No proposals here</td></tr>'}</table>
  <p class="small muted">Draft → Presented (sent to the customer) → Signed (customer signed) → Finished (converted to an invoice, or the invoice is paid).</p></div>${data.pages > 1 ? pager : ''}`, _rt)) return;
  lc.bind();
  document.querySelectorAll('tr[data-go]').forEach(r => r.onclick = e => { if (!e.target.closest('a')) location.hash = `#/documents/${r.dataset.go}`; });
  $('#pq-form').onsubmit = e => { e.preventDefault(); location.hash = `#/proposals?f=${f}${$('#pq').value.trim() ? '&q=' + encodeURIComponent($('#pq').value.trim()) : ''}`; };
}
function proposalSigHtml(d) {
  const s = d.signature;
  if (!s) return ['final', 'sent'].includes(d.status) ? '<div class="sigbox noprint"><b>Customer signature</b><p class="small muted">Not signed yet. Tap “Sign now” to have the customer sign on this phone, or send the proposal so they can sign from the link.</p></div>' : '';
  const when = new Date(s.signed_at).toLocaleString('en-US', { timeZone: clockZone(), month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `<div class="sigbox"><b>Signed by customer</b>${s.png ? `<div><img class="sigimg" alt="Customer signature" src="${esc(s.png)}"></div>` : ''}<div><b>${esc(s.name)}</b></div><div class="small muted">${esc(when)} (${esc(clockZone())}) · ${s.method === 'tech_phone' ? 'signed on ' + esc((s.captured_by || 'staff').split('@')[0]) + '’s device' : 'signed from the customer link'}</div></div>`;
}
/** Full-screen signature pad. Posts the drawn PNG, vector strokes, typed name and agreement. */
function openSignaturePad(d, onDone) {
  const box = document.createElement('div');
  box.className = 'sigpad-full'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Customer signature');
  box.innerHTML = `<div class="sp-head"><b>Sign proposal ${esc(d.number)}</b><button type="button" class="btn ghost sm" id="sp-cancel">Cancel</button></div>
    <p class="small">${esc(d.customer || '')} · Total <b>${money(d.totals?.total)}</b></p>
    <p class="small muted">Hand the phone to the customer. Sign in the box, type your name, and agree.</p>
    <canvas id="sp-pad" aria-label="Signature box"></canvas>
    <div class="row" style="gap:8px"><button type="button" class="btn ghost" id="sp-clear">Clear</button><span class="sp"></span><span class="small muted" id="sp-msg"></span></div>
    <label class="sp-name">Full name<input id="sp-name" autocomplete="off" maxlength="80" placeholder="Type your full name"></label>
    <label class="inl"><input type="checkbox" id="sp-agree"> I agree to accept this proposal.</label>
    <button type="button" class="btn red big" id="sp-go">Sign proposal</button>`;
  document.body.appendChild(box);
  document.body.classList.add('noscroll');
  const c = box.querySelector('#sp-pad'), x = c.getContext('2d'), msg = box.querySelector('#sp-msg');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const size = () => { const r = c.getBoundingClientRect(); c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.lineWidth = 3 * dpr; x.lineCap = 'round'; x.lineJoin = 'round'; x.strokeStyle = '#111'; };
  size();
  let strokes = [], cur = null;
  const pt = e => { const r = c.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]; };
  c.addEventListener('pointerdown', e => { e.preventDefault(); c.setPointerCapture(e.pointerId); cur = [pt(e)]; strokes.push(cur); const p = cur[0]; x.beginPath(); x.moveTo(p[0] * c.width, p[1] * c.height); x.lineTo(p[0] * c.width + 0.1, p[1] * c.height); x.stroke(); });
  c.addEventListener('pointermove', e => { if (!cur) return; e.preventDefault(); const p = pt(e), q = cur[cur.length - 1]; if (Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) < 0.002) return; cur.push(p); x.beginPath(); x.moveTo(q[0] * c.width, q[1] * c.height); x.lineTo(p[0] * c.width, p[1] * c.height); x.stroke(); });
  const up = () => { cur = null; };
  c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
  const close = () => { box.remove(); document.body.classList.remove('noscroll'); };
  box.querySelector('#sp-cancel').onclick = close;
  box.querySelector('#sp-clear').onclick = () => { strokes = []; size(); msg.textContent = ''; };
  box.querySelector('#sp-go').onclick = async () => {
    const name = box.querySelector('#sp-name').value.trim();
    if (!strokes.length) { msg.textContent = 'Draw the signature first.'; return; }
    if (name.length < 2) { msg.textContent = 'Type the full name.'; return; }
    if (!box.querySelector('#sp-agree').checked) { msg.textContent = 'Check the box to agree.'; return; }
    const btn = box.querySelector('#sp-go'); btn.disabled = true; msg.textContent = 'Saving…';
    try {
      await post(`/documents/${d.id}/sign`, { name, agree: true, signature_png: c.toDataURL('image/png'), strokes });
      close(); toast('Proposal signed'); onDone?.();
    } catch (er) { btn.disabled = false; msg.textContent = er.message || 'Could not save the signature'; }
  };
}

// ---------------- Documents (office owns present / collect; assistants only draft + Save Progress) ----------------
async function documents() {
  const _rt = ROUTE_GEN;
  const f = qs().get('f') || 'all', q = (qs().get('q') || '').trim();
  const groups = { all: ['All'], draft: ['Drafts'], open: ['Owed'], overdue: ['Overdue'], paid: ['Paid'], proposals: ['Proposals'] };
  const aging = { overdue_1_30: '1–30 days', overdue_31_60: '31–60 days', overdue_61_90: '61–90 days', overdue_90_plus: '90+ days' };
  const lc = listControl({ key: 'invoices', route, paged: true, options: [
    ['newest', 'Newest'], ['oldest', 'Oldest'], ['overdue_desc', 'Most overdue first'], ['balance_desc', 'Balance high→low'], ['balance_asc', 'Balance low→high'],
    ['total_desc', 'Total high→low'], ['total_asc', 'Total low→high'], ['due_asc', 'Due date (soonest)'], ['due_desc', 'Due date (latest)'],
    ['customer', 'Customer A–Z'], ['customer_desc', 'Customer Z–A'], ['status', 'Status'], ['number', 'Invoice #'], ['number_desc', 'Invoice # (descending)'], ['tech', 'Assigned tech']
  ], date: { label: 'Invoice date' } });
  const lp = lc.params({ list_view: 'invoices', list_filter: Object.prototype.hasOwnProperty.call(groups, f) || Object.prototype.hasOwnProperty.call(aging, f) ? f : 'all' });
  if (q) lp.set('q', q);
  const data = await api('/documents?' + lp.toString());
  const rows = data.items || [];
  const pager = lc.pager(data, 'documents');
  if (!setApp(`<div class="row"><h1>Invoices</h1><span class="sp"></span>${ME.role === 'admin' ? '<button class="btn red big" id="start-invoice">+ New invoice</button>' : ''}</div>
  <form class="row cust-search" id="dq-form" style="margin-bottom:8px"><input id="dq" type="search" placeholder="Search customer, invoice # or job #" value="${esc(q)}" style="flex:1"><button class="btn">Search</button>${q ? `<a class="btn ghost" href="${esc(changeHash({q:'',page:''}))}">Clear</a>` : ''}</form>
  <div class="row chips-wrap" style="margin-bottom:8px">${Object.entries(groups).map(([k, [t]]) => `<a class="qchip ${f === k ? 'on' : ''}" href="${esc(changeHash({f:k,page:''}))}">${t} (${data.counts?.[k] || 0})</a>`).join('')}</div>
  <details class="aging-filters" ${!isPhone()||f.startsWith('overdue')?'open':''}><summary>Days past due</summary><div class="row chips-wrap">${Object.entries(aging).map(([k, t]) => `<a class="qchip ${f === k ? 'on' : ''}" href="${esc(changeHash({f:k,page:''}))}">${t} (${data.counts?.[k] || 0})</a>`).join('')}</div></details>
  ${lc.html(data.date_range)}<p class="small muted lc-summary">Filtered total: <b>${money(data.totals?.total)}</b> · Balance owed: <b>${money(data.totals?.balance)}</b></p>${pager}
  <div class="card"><table class="sl"><tr><th>Number</th><th>Customer</th><th>Job</th><th>Status</th><th>QuickBooks</th><th class="right">Total</th><th class="right">Balance</th></tr>
  ${rows.map(d => `<tr data-go="${d.id}"><td><a href="#/documents/${d.id}"><b>${d.number}</b></a> <span class="small muted">${d.kind === 'estimate' ? 'proposal' : 'invoice'}</span>${d.invoice_name ? `<div class="small"><b>${esc(d.invoice_name)}</b></div>` : ''}${d.wex_number ? `<div class="small muted">WEX ${esc(d.wex_number)}</div>` : ''}</td><td>${esc(d.customer)}${d.tech ? `<div class="small muted">Tech: ${esc(d.tech)}</div>` : ''}</td><td data-label="Job">${d.job_id ? jn({ id: d.job_id, job_no: d.job_no }) : '<span class="muted">—</span>'}</td><td><span class="pill d-${d.status}">${esc(d.display_status || d.status)}</span>${d.overdue ? ` <span class="pill d-overdue" title="Due ${esc(d.due_date)}">Overdue ${d.days_overdue}d</span>` : d.due_date && d.kind === 'invoice' && ['final', 'sent', 'partial'].includes(d.status) ? `<div class="small muted">Due ${esc(d.due_date)}</div>` : ''}</td><td class="small">${d.qb_id ? 'synced' : d.qb_exported_at ? 'exported' : ''}</td><td class="right"><b>${money(d.total ?? d.subtotal)}</b></td><td class="right">${d.kind === 'invoice' && !['draft', 'void'].includes(d.status) ? (d.balance > 0 ? `<b>${money(d.balance)}</b>` : '<span class="muted">—</span>') : ''}</td></tr>`).join('') || '<tr><td colspan=6 class="muted">Nothing here</td></tr>'}</table>
  <p class="small muted">Drafts are never exported to QuickBooks. No card processing here.</p></div>${data.pages > 1 ? pager : ''}`, _rt)) return;
  lc.bind();
  $('#start-invoice')?.addEventListener('click', () => {
    const dialog = dlgBox(`<h2>New invoice</h2><p>Choose a job, then select Invoice on the job page.</p>
      <div class="row"><a class="btn" href="#/jobs?f=unbilled">Completed, not invoiced</a>
      <a class="btn ghost" href="#/jobs?f=all">Find any job</a>
      <a class="btn ghost" href="#/jobs/new">Create a job</a></div>`);
    dialog.querySelectorAll('a').forEach(a => a.onclick = e => {
      e.preventDefault();
      dialog.close({ fromRoute: true });
      location.replace(a.href);
    });
    dialog.querySelector('a').focus();
  });
  $('#dq-form').onsubmit = e => { e.preventDefault(); location.hash = changeHash({ f, q: $('#dq').value.trim(), page: '' }); };
  document.querySelectorAll('tr[data-go]').forEach(r => r.onclick = e => { if (!e.target.closest('a')) location.hash = `#/documents/${r.dataset.go}`; });
}
async function docView(id) {
  const _rt = ROUTE_GEN;
  const d = await api(`/documents/${id}`);
  const draft = d.status === 'draft', admin = ME.role === 'admin', inv = d.kind === 'invoice', t = d.totals;
  const MARK_FROM = { invoice: { sent: ['final'], paid: ['final', 'sent', 'partial'], void: ['draft', 'final', 'sent'] }, estimate: { sent: ['final'], accepted: ['final', 'sent'], declined: ['final', 'sent'], void: ['draft', 'final', 'sent'] } }[d.kind];
  const hasPay = (d.payments || []).length > 0;
  const marks = Object.keys(MARK_FROM).filter(s => MARK_FROM[s].includes(d.status) && !(s === 'void' && hasPay) && !(s === 'void' && draft) && !(s === 'paid' && t.balance <= 0 && t.total > 0));
  const canConvert = d.kind === 'estimate' && ME.type !== 'agent' && (admin ? ['final', 'sent', 'accepted'].includes(d.status) : (ME.role === 'tech' && d.status === 'accepted' && !!d.signature && !!d.job_id)) && !(d.converted_to || []).some(x => x.status !== 'void');
  const canPay = admin && inv && ['final', 'sent', 'partial'].includes(d.status) && t.balance > 0;
  const lbl = s => s === 'sent' ? 'Present / send' : s === 'paid' ? 'Pay balance in full' : s === 'accepted' ? 'Mark accepted' : 'Mark ' + s;
  const cardPct = d.card_rate ?? t.card_surcharge_pct ?? 5;
  const isTech = ME.role === 'tech';
  const lineMeta = l => { const bits = [l.price_book_id ? `Price book${l.book_item && l.book_item !== l.name ? ': ' + esc(l.book_item) : ''}` : '', l.price_tier === 'lower' ? 'Plan/cash price' : '', l.manual_price && !l.price_book_id ? '<span class="chip noprint">Manual price</span>' : ''].filter(Boolean); return bits.length ? `<div class="small muted lc-meta">${bits.join(' · ')}</div>` : ''; };
  const lineCard = l => {
    const custom = !l.price_book_id;
    const markupOn = custom && !!+l.use_markup;
    const lockPrice = draft && ((isTech && !custom) || markupOn);
    const lockWhy = !draft ? '' : (isTech && !custom) ? 'Price book items keep their set price. The office can change it.' : markupOn ? 'Priced from what you paid.' : '';
    const paidNeed = draft && custom && isTech;
    const priceBox = !draft ? `<span class="lc-val">${money(l.unit_price)}</span>`
      : lockPrice ? `<button type="button" class="lc-locked" data-lockwhy="${esc(lockWhy)}" title="${esc(lockWhy)}" aria-label="${esc(lockWhy || 'Price locked')}">${money(l.unit_price)}${ico('lock', 12)}</button>`
      : `<span class="lc-price-wrap"><span class="lc-dollar" aria-hidden="true">$</span><input class="ln" type="number" step="0.01" min="0" data-lp="${l.id}" value="${l.unit_price}" inputmode="decimal" aria-label="Unit price"></span>`;
    const extra = [l.name && l.description && l.description !== l.name ? `<div class="small lc-sub">${esc(l.description)}</div>` : '', lineMeta(l)].filter(Boolean).join('');
    return `<div class="linecard" data-line="${l.id}" data-taxable="${l.taxable ? 1 : 0}" data-custom="${custom ? 1 : 0}" data-price="${l.unit_price}">
    <div class="lc-main">
    <div class="lc-desc"><b class="lc-name">${esc(l.name || l.description)}</b>${extra ? `<div class="lc-extra">${extra}</div>` : ''}</div>
    <div class="lc-nums">
      <div class="lc-field lc-qty"><span class="lc-lab">Qty</span>${draft ? `<div class="qty-step"><button type="button" class="qty-btn" data-qty="-1" data-qid="${l.id}" aria-label="Decrease quantity">${ico('minus', 20)}</button><input class="ln" type="number" step="any" min="0" data-lq="${l.id}" value="${l.qty}" inputmode="decimal" aria-label="Quantity"><button type="button" class="qty-btn" data-qty="1" data-qid="${l.id}" aria-label="Increase quantity">${ico('plus', 20)}</button></div>` : `<span class="lc-val">${l.qty}</span>`}</div>
      <div class="lc-field lc-price"><span class="lc-lab">Unit price</span>${priceBox}</div>
      <div class="lc-field lc-amt-wrap"><span class="lc-lab">Amount</span><span class="lc-amt">${money(l.line_total)}</span></div>
    </div>
    </div>
    ${draft ? `<div class="lc-actions noprint"><button class="btn ghost sm" data-del="${l.id}" title="Delete this line">Delete</button></div>` : ''}
    ${draft && custom ? `<label class="inl lc-markup noprint"><input type="checkbox" data-um="${l.id}" ${markupOn ? 'checked' : ''}> Use markup</label>
        <div class="lc-paid noprint" data-paid-wrap="${l.id}" hidden><span class="lc-lab">What you paid</span><input type="number" step="0.01" min="0.01" inputmode="decimal" data-paid="${l.id}" placeholder="Required to turn markup on"><p class="small muted">We'll set the customer price from this. What you paid stays internal and is never printed on the invoice.</p></div>` : ''}</div>`;
  };
  const addForm = draft ? `<div class="pbm-add noprint"><button type="button" class="btn red big pbm-open" data-addopen>${ico('plus', 22)} Add items</button><p class="small muted">Search the price book, tick everything you did, then add it all at once.</p></div>
      <div class="taxrow noprint">
        <label class="inl">${admin ? `<input type="checkbox" id="taxex" ${d.tax_exempt ? 'checked' : ''}>` : `<input type="checkbox" id="taxex" ${d.tax_exempt ? 'checked' : ''} disabled>`} Tax exempt</label>
        <label>Tax %<input id="tax" type="number" step="0.001" value="${d.tax_rate}" inputmode="decimal" ${d.tax_exempt ? 'disabled' : ''}></label>
        <label>Discount type<select id="dt"><option value="none">none</option><option value="percent" ${d.discount_type === 'percent' ? 'selected' : ''}>percent</option><option value="amount" ${d.discount_type === 'amount' ? 'selected' : ''}>$ amount</option></select></label>
        <label>Discount<input id="dv" type="number" step="0.01" min="0" value="${d.discount_value || ''}" inputmode="decimal"></label>
        <label>Pay method<select id="pm"><option value="">—</option>${['check', 'cash', 'card', 'plan'].map(m => `<option ${d.pay_method === m ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
        <button class="btn ghost sm" id="taxs" type="button">Save Progress</button></div>
      <p class="small muted noprint">Checks pay regular price. Cards add ${esc(cardPct)}%. Cash and plan customers get the lower price. Tax applies to taxable lines after the discount.</p>` : '';
    const noun = inv ? 'invoice' : 'proposal';
    const canDeleteDraft = ME.type !== 'agent' && !hasPay && ['draft', 'pending_approval'].includes(d.status) && (admin || (isTech && d.status === 'draft' && !!d.job_id && d.created_by === 'user:' + ME.email));
    const canPresent = admin && (inv ? ['final', 'sent', 'partial', 'paid'].includes(d.status) : ['final', 'sent', 'accepted'].includes(d.status));
    const canSign = !inv && ME.type !== 'agent' && !d.signature && ['final', 'sent'].includes(d.status);
    const invBack = (d.job_id && isPhone()) ? `<a href="#/jobs/${d.job_id}" class="btn ghost sm">← Job</a>` : `<a href="#/documents" class="btn ghost sm">← Invoices</a>`;
  if (!setApp(`<div class="row noprint" style="max-width:820px;margin:0 auto 10px">${invBack}<span class="pill d-${d.status}">${esc(d.display_status)}</span><span class="sp"></span>
    ${draft && admin ? '<button class="btn red big" id="fin">Finalize (office)</button>' : draft && d.kind === 'estimate' && ME.role === 'tech' ? '<button class="btn red big" id="fin">Finalize proposal</button>' : ''}${admin ? marks.map((s, i) => `<button class="btn ${i === 0 && !draft ? 'red big' : 'ghost sm'}" data-mark="${s}">${lbl(s)}</button>`).join('') : ''}${admin && d.pay?.can_link ? '<button class="btn sm" id="pay-top" type="button">💳 Pay by card</button>' : ''}${canSign ? '<button class="btn red big" id="sign-now" type="button">✍ Sign now</button>' : ''}${canConvert ? '<button class="btn red" id="conv">Convert to invoice</button>' : ''}<button class="btn red" onclick="print()">Print / PDF</button>${canDeleteDraft ? `<button class="btn ghost sm danger" id="del-doc" type="button">Delete draft</button>` : ''}</div>
  ${draft ? `<div class="draft-strip noprint"><div><b>Draft ${noun}</b><span id="draft-state" role="status">Customer notifications are off.</span></div>
    <div><span>Current total</span><b id="draft-total">${money(t.total)}</b></div></div>` : ''}
  <div class="doc"><div class="hd"><div><img src="${BASE}/${BRAND.logo}" alt="${esc(BRAND.companyName)}"><div class="small">${esc(BRAND.companyName)}${BRAND.contactLine ? " · " + esc(BRAND.contactLine) : ""}</div></div>
    <div class="right"><div style="font-size:24px;font-weight:800;text-transform:uppercase">${d.kind === 'estimate' ? 'Proposal' : 'Invoice'}</div><div><b>${esc(d.number)}</b></div>${d.wex_number ? `<div class="small muted">WEX ${esc(d.wex_number)}</div>` : ''}<div class="small muted">${fmtAt(d.created_at)}</div><div class="small"><b>${esc(d.display_status)}</b></div>
      ${d.source_document ? `<div class="small muted noprint">From <a href="#/documents/${d.source_document.id}">${esc(d.source_document.number)}</a></div>` : ''}${(d.converted_to || []).map(x => `<div class="small muted noprint">Converted to <a href="#/documents/${x.id}">${esc(x.number)}</a></div>`).join('')}</div></div>
    <div class="row billrow" style="align-items:flex-start;margin-bottom:16px"><div><div class="small muted">Bill to</div><b>${esc(d.customer)}</b><div>${esc(withUnit(d.address, d.unit))}${d.city ? ', ' + esc(d.city) : ''} ${esc(d.state || '')} ${esc(d.zip || '')}</div><div>${esc(d.customer_phone || '')}</div>${d.invoice_name ? `<div><b>${esc(d.invoice_name)}</b></div>` : ''}${d.customer_po ? `<div class="small">PO ${esc(d.customer_po)}</div>` : ''}</div><span class="sp"></span>
      ${d.job_id ? `<div class="jobref"><div class="small muted">Job</div>${jn({ id: d.job_id, job_no: d.job_no })} <span>${esc(d.job_summary || '')}</span></div>` : ''}</div>
    <div class="lines">
      ${draft ? `<div class="lines-bar noprint"><b>Line items</b><span class="sp"></span><button type="button" class="pbm-plus" data-addopen aria-label="Add items" title="Add items">${ico('plus', 26)}</button></div>` : ''}
      <div class="linehead"><span>Item</span><span class="right">Qty</span><span class="right"><span class="lh-full">Unit price</span><span class="lh-short">Price</span></span><span class="right">Amount</span>${draft ? '<span class="noprint"></span>' : ''}</div>
      ${d.lines.map(lineCard).join('') || '<p class="muted">No line items yet</p>'}
    </div>
    ${addForm}
    ${invoiceTotalsHtml(t, d, inv)}
    ${!inv ? proposalSigHtml(d) : ''}
    <div class="inv-stick noprint" id="inv-stick">${invStickHtml(t, inv, draft, admin, canPresent)}</div>
    ${d.wex_total != null || d.wex_balance != null ? `<p class="small muted noprint">WEX shows: subtotal ${d.wex_subtotal != null ? money(d.wex_subtotal) : '—'} · tax ${d.wex_tax != null ? money(d.wex_tax) : '—'} · total ${d.wex_total != null ? money(d.wex_total) : '—'} · balance ${d.wex_balance != null ? money(d.wex_balance) : '—'}${d.wex_total != null && Math.abs(d.wex_total - t.total) > 0.011 ? ' <b>(differs from this invoice)</b>' : ''}</p>` : ''}
    ${d.notes ? `<p class="small muted" style="white-space:pre-wrap">${esc(d.notes)}</p>` : ''}<p class="small muted" style="margin-top:30px">${esc(BRAND.invoiceFooter || ('Thank you for choosing ' + BRAND.companyName + '.'))}</p>
    ${inv ? `<div id="job-pay" class="pay-sec noprint"><h3>Payments</h3>
      ${hasPay ? `<table class="sl"><tr><th>Date</th><th>Method</th><th>Reference</th><th>Recorded by</th><th class="right">Amount</th>${admin ? '<th></th>' : ''}</tr>${d.payments.map(p => `<tr><td data-label="Date">${esc(p.paid_at)}</td><td data-label="Method">${esc(p.method || '—')}${p.wallet && p.wallet !== 'card' ? ` <span class="chip">${esc(WALLET_NAME[p.wallet] || p.wallet)}</span>` : ''}${p.provider && p.provider !== 'manual' ? ` <span class="small muted">${esc(p.provider)}</span>` : ''}</td><td data-label="Reference">${esc(p.reference || '')}</td><td data-label="Recorded by" class="small">${esc(p.recorded_by || '')}</td><td data-label="Amount" class="right">${money(p.amount)}${p.refunded_amount > 0 ? `<div class="small" style="color:#b42318">−${money(p.refunded_amount)} refunded</div>` : ''}</td>${admin ? `<td>${p.amount - (p.refunded_amount || 0) > 0.004 ? `<button class="btn ghost sm" data-refund="${p.id}" data-left="${(p.amount - (p.refunded_amount || 0)).toFixed(2)}" data-prov="${esc(p.provider || 'manual')}">Refund</button>` : ''}</td>` : ''}</tr>`).join('')}</table>` : '<p class="muted">No payments recorded yet.</p>'}
      ${(d.pay?.sessions || []).filter(x => x.mode === 'test' && ['succeeded', 'partial'].includes(x.status)).map(x => `<p class="small"><span class="chip test-chip">Test</span> Test payment of ${money(x.amount)} through ${esc(x.provider)} (${esc(WALLET_NAME[x.wallet] || x.wallet || 'card')}) reached the app. Test payments are not counted in totals, Money or QuickBooks.</p>`).join('')}
      ${payLinkBox(d)}
      <p id="inv-pay-sum">Total ${money(t.total)} · Amount paid ${money(t.paid)} · <b>Balance due ${money(t.balance)}</b></p>
      <p class="small muted">Amount paid is money already collected (cash, check, or card). Balance due is what's left.</p>
      ${canPay ? `<form id="payf" class="row"><input name="amount" type="number" step="0.01" min="0.01" max="${t.balance}" value="${t.balance}" style="width:110px" title="Amount"><select name="method">${['check', 'cash', 'card', 'plan', 'other'].map(m => `<option ${d.pay_method === m ? 'selected' : ''}>${m}</option>`).join('')}</select><input name="reference" placeholder="Check # / reference" size="14"><input name="paid_at" type="date" value="${today()}"><button class="btn red">Record payment</button></form><p class="small muted"><b>Record a payment already collected (cash, check, or card on your terminal).</b> Part payments are fine: the invoice becomes Partially Paid, then Paid when the balance reaches $0.00. Nothing is processed; this only records what you collected.</p>` : ''}
      ${draft ? '<p class="small muted">Finalize the invoice before recording a payment.</p>' : ''}</div>` : ''}
    <div class="noprint history-card">${historyFold(d.history)}</div></div>`, _rt)) return;

  const liveDoc = () => ({ tax_rate: +($('#tax')?.value ?? d.tax_rate), tax_exempt: $('#taxex')?.checked ? 1 : 0, discount_type: $('#dt')?.value || d.discount_type, discount_value: +($('#dv')?.value ?? d.discount_value ?? 0), pay_method: $('#pm')?.value || d.pay_method });
  const refreshLive = () => {
    document.querySelectorAll('.linecard[data-line]').forEach(card => {
      const qty = +card.querySelector('[data-lq]')?.value || 0, price = Number(card.querySelector('[data-lp]')?.value ?? card.dataset.price ?? 0);
      const el = card.querySelector('.lc-amt');
      if (el) el.textContent = money(Math.round(qty * price * 100 + 1e-7) / 100);
    });
    const tot = computeClientTotals([...document.querySelectorAll('.linecard[data-line]')].map(card => ({
      qty: +card.querySelector('[data-lq]')?.value || 0,
      unit_price: Number(card.querySelector('[data-lp]')?.value ?? card.dataset.price ?? 0),
      taxable: card.dataset.taxable === undefined ? 1 : +card.dataset.taxable
    })), liveDoc(), cardPct, t.paid || 0);
    if ($('#draft-total')) $('#draft-total').textContent=money(tot.total);
    const wrap = $('#inv-tot');
    if (wrap) wrap.outerHTML = invoiceTotalsHtml(tot, liveDoc(), inv);
    const stick = $('#inv-stick');
    if (stick) { stick.innerHTML = invStickHtml(tot, inv, draft, admin, canPresent); bindStick(); }
    const sum = $('#inv-pay-sum');
    if (sum) sum.innerHTML = `Total ${money(tot.total)} · Amount paid ${money(tot.paid)} · <b>Balance due ${money(tot.balance)}</b>`;
  };

  // v40.8.1: red + opens a multi-select sheet over the price book; "Add N items" posts each pick through the same /documents/:id/lines path as before
  const openAddSheet = () => {
    if (document.querySelector('.pbm-back')) return;
    const picks = drafts.draft('items:' + id);
    const prior = picks.read();
    const sel = new Map(prior || []);      // key -> { key, qty, pb?:item, custom?:{description,unit_price,receipt_cost} }
    let seq = 0, hits = [], busy = false, added = 0, trayOpen = false;
    const back = document.createElement('div');
    back.className = 'dlg-back pbm-back'; back.setAttribute('role', 'dialog'); back.setAttribute('aria-modal', 'true'); back.setAttribute('aria-label', 'Add items');
    back.innerHTML = `<div class="pbm card">
      <div class="pbm-head"><b>Add items to this ${noun}</b><button type="button" class="dlg-x pbm-x" id="pbm-x" aria-label="Close">×</button></div>
      <div class="pbm-search"><input id="pbm-q" type="search" placeholder="Search by name or SKU" autocomplete="off" inputmode="search" aria-label="Search the price book"><button type="button" class="btn ghost" id="pbm-cust">Custom item</button></div>
      <div class="pbm-body">
        <form class="pbm-custom" id="pbm-cf" hidden>
          <label>Description<input name="description" placeholder="What to show on the ${noun}" maxlength="300"></label>
          <div class="pbm-cnums">
            <label>Qty<input name="qty" type="number" step="any" min="0" value="1" inputmode="decimal"></label>
            ${isTech ? '<label>What you paid<input name="receipt_cost" type="number" step="0.01" min="0.01" placeholder="0.00" inputmode="decimal"></label>' : '<label>Unit price<input name="unit_price" type="number" step="0.01" min="0" placeholder="0.00" inputmode="decimal"></label>'}
          </div>
          ${isTech ? '<p class="small muted">We set the customer price from what you paid. What you paid stays internal and is never printed.</p>' : '<p class="small muted">Leave the price blank to fill it in after adding.</p>'}
          <p class="pbm-err small" id="pbm-cerr" role="alert"></p>
          <div class="row" style="gap:8px"><button type="submit" class="btn red">Add to selection</button><button type="button" class="btn ghost" id="pbm-cc">Cancel</button></div>
        </form>
        <div class="pbm-res" id="pbm-res" aria-live="polite"></div>
      </div>
      <div class="pbm-tray" id="pbm-tray"></div>
      <div class="pbm-foot"><button type="button" class="btn ghost" id="pbm-cancel">Cancel</button><button type="button" class="btn red big" id="pbm-add" disabled>Add items</button></div>
    </div>`;
    document.body.appendChild(back);
    const $b = s => back.querySelector(s);
    const qIn = $b('#pbm-q'), resEl = $b('#pbm-res'), tray = $b('#pbm-tray');
    const pbKey = p => 'pb:' + p.id;
    const unitLbl = p => p.kind === 'part' && !(+p.regular_price) ? 'Set price after adding' : (p.regular_price != null ? money(p.regular_price) : 'No price set');
    const stepper = (key, qty) => `<span class="pbm-step" data-key="${esc(key)}"><button type="button" class="qty-btn" data-dq="-1" aria-label="Decrease quantity">${ico('minus', 18)}</button><input type="number" step="any" min="0" value="${qty}" inputmode="decimal" aria-label="Quantity" data-qin><button type="button" class="qty-btn" data-dq="1" aria-label="Increase quantity">${ico('plus', 18)}</button></span>`;
    const CHECK = '<svg class="ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M9.2 16.6 4.9 12.3l1.4-1.4 2.9 2.9 8.5-8.5 1.4 1.4z"/></svg>';
    const paintRes = () => {
      if (!hits.length) { resEl.innerHTML = `<div class="pb-empty">${qIn.value.trim() ? 'No matching price book items.' : 'Start typing to search the price book.'} <button type="button" class="linkbtn" data-opencust>Add a custom item</button></div>`; return; }
      resEl.innerHTML = hits.map(p => {
        const k = pbKey(p), on = sel.get(k);
        const meta = [p.sku, p.kind === 'part' ? 'part' : p.kind, p.unit ? 'per ' + p.unit : '', p.taxable === 0 ? 'non-taxable' : ''].filter(Boolean).join(' · ');
        return `<div class="pbm-row ${on ? 'on' : ''}" data-hit="${p.id}" role="checkbox" aria-checked="${on ? 'true' : 'false'}" tabindex="0">
          <span class="pbm-chk">${on ? CHECK : ''}</span>
          <span class="pb-hit-text"><b>${esc(p.name)}</b>${meta ? `<span class="small muted">${esc(meta)}</span>` : ''}${p.description && p.description !== p.name ? `<span class="small muted pb-hit-desc">${esc(p.description)}</span>` : ''}</span>
          <span class="pbm-rt"><span class="pb-hit-price">${unitLbl(p)}</span>${on ? stepper(k, on.qty) : ''}</span></div>`;
      }).join('');
    };
    const storePicks = () => picks.write(sel.size ? [...sel].map(([k, it]) => [k, { key: it.key, qty: it.qty, pb: it.pb ? { id: it.pb.id, name: it.pb.name, sku: it.pb.sku, kind: it.pb.kind, unit: it.pb.unit, taxable: it.pb.taxable, regular_price: it.pb.regular_price } : undefined, custom: it.custom ? { description: it.custom.description, unit_price: it.custom.unit_price } : undefined }]) : null);
    const paintTray = () => {
      storePicks();
      const n = sel.size;
      const addBtn = $b('#pbm-add');
      if (addBtn) { addBtn.disabled = !n || busy; addBtn.textContent = busy ? 'Adding…' : n ? `Add ${n} item${n === 1 ? '' : 's'}` : 'Add items'; }
      if (!n) { tray.innerHTML = '<div class="pbm-tray-h"><b>Selected (0)</b><span class="small muted">Tap items above to select them</span></div>'; return; }
      tray.innerHTML = `<button type="button" class="pbm-tray-h pbm-tray-t" data-toggle aria-expanded="${trayOpen}"><b>Selected (${n})</b><span class="small muted">${trayOpen ? 'Hide' : 'Review / remove'}</span><span class="pbm-caret">${trayOpen ? '▾' : '▴'}</span></button>${trayOpen ? `<div class="pbm-tray-l">${[...sel.values()].map(it => {
        const name = it.pb ? it.pb.name : it.custom.description;
        const price = it.pb ? unitLbl(it.pb) : (isTech ? 'Custom · priced from your cost' : (it.custom.unit_price != null ? money(it.custom.unit_price) : 'Custom · set price after'));
        return `<div class="pbm-trow" data-trow="${esc(it.key)}"><span class="pbm-tn"><b>${esc(name)}</b><span class="small muted">${esc(price)}</span></span>${stepper(it.key, it.qty)}<button type="button" class="pbm-rm" data-rm aria-label="Remove ${esc(name)}">×</button></div>`;
      }).join('')}</div>` : ''}`;
    };
    const paintAll = () => { paintRes(); paintTray(); };
    const setQty = (key, v) => { const it = sel.get(key); if (!it) return; const n = Math.max(0, Math.round((+v || 0) * 1000) / 1000); it.qty = n; };
    const fill = async () => {
      const n = ++seq, term = qIn.value.trim();
      try {
        const data = await api(`/price-book?paged=1&limit=30${term ? '&q=' + encodeURIComponent(term) : ''}`);
        if (n !== seq) return;
        hits = Array.isArray(data) ? data : (data.items || []);
        paintRes();
      } catch (er) { if (n === seq) toast(er.message); }
    };
    const toggleHit = id => {
      const p = hits.find(x => +x.id === +id); if (!p) return;
      const k = pbKey(p);
      if (sel.has(k)) sel.delete(k); else sel.set(k, { key: k, qty: 1, pb: { id: p.id, name: p.name, sku: p.sku, kind: p.kind, unit: p.unit, taxable: p.taxable, regular_price: p.regular_price } });
      paintAll();
    };
    // taps on results (toggle) and steppers
    const onStep = ev => {
      const bt = ev.target.closest('[data-dq]'); if (!bt) return false;
      ev.preventDefault(); ev.stopPropagation();
      const key = bt.closest('[data-key]').dataset.key, it = sel.get(key);
      if (it) { setQty(key, it.qty + (+bt.dataset.dq)); paintAll(); }
      return true;
    };
    resEl.addEventListener('click', ev => {
      if (ev.target.closest('[data-opencust]')) { openCustom(true); return; }
      if (onStep(ev)) return;
      if (ev.target.closest('[data-qin]')) return;
      const row = ev.target.closest('[data-hit]'); if (row) toggleHit(row.dataset.hit);
    });
    resEl.addEventListener('keydown', ev => { if ((ev.key === ' ' || ev.key === 'Enter') && ev.target.matches('[data-hit]')) { ev.preventDefault(); toggleHit(ev.target.dataset.hit); } });
    tray.addEventListener('click', ev => {
      if (onStep(ev)) return;
      if (ev.target.closest('[data-toggle]')) { trayOpen = !trayOpen; paintTray(); return; }
      const rm = ev.target.closest('[data-rm]'); if (rm) { sel.delete(rm.closest('[data-trow]').dataset.trow); if (!sel.size) trayOpen = false; paintAll(); }
    });
    back.addEventListener('change', ev => { const i = ev.target.closest?.('[data-qin]'); if (!i) return; setQty(i.closest('[data-key]').dataset.key, i.value); paintAll(); });
    qIn.addEventListener('input', debounce(fill, 200));
    qIn.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); const first = hits[0]; if (first && qIn.value.trim()) toggleHit(first.id); } });
    // custom item
    const cf = $b('#pbm-cf');
    const openCustom = on => { cf.hidden = !on; if (on) { cf.querySelector('[name=description]').value = qIn.value.trim(); cf.querySelector('[name=description]').focus(); } else qIn.focus(); };
    $b('#pbm-cust').onclick = () => openCustom(cf.hidden);
    $b('#pbm-cc').onclick = () => { cf.reset(); $b('#pbm-cerr').textContent = ''; openCustom(false); };
    cf.addEventListener('submit', ev => {
      ev.preventDefault();
      const f = cf.elements, err = m => { $b('#pbm-cerr').textContent = m; };
      const description = f.description.value.trim(), qty = +f.qty.value;
      if (!description) return err('Enter a description.');
      if (!(qty > 0)) return err('Quantity must be more than 0.');
      const custom = { description };
      if (isTech) { const paid = +f.receipt_cost.value; if (!(paid > 0)) return err('Enter what you paid.'); custom.receipt_cost = paid; }
      else if (f.unit_price.value !== '') { const pr = +f.unit_price.value; if (!(pr >= 0)) return err('Price must be a number.'); custom.unit_price = pr; }
      const key = 'c:' + (++seq) + ':' + Date.now();
      sel.set(key, { key, qty, custom });
      cf.reset(); err(''); openCustom(false); paintAll();
    });
    // closing
    let routed = false;
    const finish = () => { picks.remove(); back.close(); };
    const foot = $b('.pbm-foot'), footHtml = foot.innerHTML;
    const askClose = () => {
      if (busy) return;
      if (!sel.size) return finish();
      // inline confirm (a nested dialog would also trip this sheet's back-button handler)
      foot.innerHTML = `<span class="pbm-disc"><b>Discard ${sel.size} selected item${sel.size === 1 ? '' : 's'}?</b></span><button type="button" class="btn ghost" id="pbm-keep">Keep editing</button><button type="button" class="btn red" id="pbm-discard">Discard</button>`;
      $b('#pbm-keep').onclick = () => { foot.innerHTML = footHtml; bindFoot(); paintTray(); };
      $b('#pbm-discard').onclick = finish;
    };
    attachDismiss(back, { backdrop: back, ignore: [back], onClose: () => { back.remove(); vv?.removeEventListener('resize', fit); if (added && !routed) { routed = true; route(); } } });   // backdrop taps never discard a selection
    $b('#pbm-x').onclick = askClose;
    const bindFoot = () => { $b('#pbm-cancel').onclick = askClose; $b('#pbm-add').onclick = addAll; };
    // keep the sheet inside the visible area when the phone keyboard is up
    const vv = window.visualViewport, box = $b('.pbm');
    const fit = () => { if (vv && isPhone()) back.style.setProperty('--vvh', Math.round(vv.height) + 'px'); };
    vv?.addEventListener('resize', fit); fit();
    // add all: same endpoint as the old single add-line, one line at a time in the order picked
    const addAll = async () => {
      if (!sel.size || busy) return;
      busy = true; paintTray();
      let firstZero = null, lastId = null, fail = '';
      for (const it of [...sel.values()]) {
        const body = it.pb ? { price_book_id: +it.pb.id, qty: it.qty }
          : isTech ? { description: it.custom.description, qty: it.qty, use_markup: 1, receipt_cost: it.custom.receipt_cost }
          : { description: it.custom.description, qty: it.qty, ...(it.custom.unit_price != null ? { unit_price: it.custom.unit_price } : {}) };
        if (!(it.qty > 0)) { fail = `Set a quantity for “${it.pb ? it.pb.name : it.custom.description}”.`; break; }
        try {
          const doc = await post(`/documents/${id}/lines`, body);
          const line = (doc.lines || []).slice(-1)[0];
          if (line) { lastId = line.id; if (!(+line.unit_price) && !firstZero) firstZero = line.id; }
          sel.delete(it.key); storePicks(); added++;
        } catch (er) { fail = `Couldn’t add “${it.pb ? it.pb.name : it.custom.description}”: ${er.message}`; break; }
      }
      busy = false;
      if (fail) {
        paintAll();
        const error = document.createElement('p');
        error.role = 'alert';
        error.textContent = fail + ' Check saved lines before retrying.';
        tray.prepend(error);
        return;
      }
      if (firstZero) sessionStorage.fsmFocusPrice = firstZero; else if (lastId) sessionStorage.fsmFocusLine = lastId;
      toast(`Added ${added} item${added === 1 ? '' : 's'}${firstZero ? ' — enter the price on the new $0 line' : ''}`);
      back.close();
    };
    bindFoot(); paintAll(); fill(); qIn.focus();
    if (prior?.length) {
      const restored=document.createElement('p');
      restored.className='small';
      restored.setAttribute('role','status');
      restored.textContent='Selection restored. Check saved lines before adding items.';
      $b('.pbm-search').after(restored);
    }
  };
  document.querySelectorAll('[data-addopen]').forEach(b => b.addEventListener('click', openAddSheet));

  const pendingLines = new Set();
  const lineEdits = drafts.draft('line-edits:' + id);
  const edited = lineEdits.read() || {};
  function persistLines() {
    lineEdits.write(Object.keys(edited).length ? edited : null);
  }
  const progress = drafts.draft('terms:' + id);
  const progressButton = $('#taxs');
  const terms = ['tax','taxex','dt','dv','pm'].map(k => $('#' + k)).filter(Boolean);
  const notice = document.createElement('p');
  notice.role = 'status';
  notice.hidden = true;
  progressButton?.after(notice);
  const report = message => {
    notice.hidden = false;
    notice.textContent = message;
    if ($('#draft-state')) $('#draft-state').textContent=message;
  };
  if (progressButton) {
    const restored = progress.read();
    if (restored) {
      for (const el of terms) if (Object.hasOwn(restored,el.id)) {
        if (el.type === 'checkbox') el.checked = restored[el.id];
        else el.value = restored[el.id];
      }
      if ($('#taxex')) $('#tax').disabled = $('#taxex').checked;
      report('Unsaved settings restored. Review and save progress before finalizing.');
    }
    for (const field of terms) field.addEventListener('input', () => {
      progress.write(Object.fromEntries(terms.map(el => [el.id,el.type === 'checkbox' ? el.checked : el.value])));
      report('Unsaved changes');
    });
  }
  let finalizing = false;
  const finalizeInv = async () => {
    if (finalizing) return;
    if (drafts.draft('items:' + id).read()?.length) {
      openAddSheet();
      return;
    }
    if (pendingLines.size || (progressButton && progress.read())) {
      toast('Save outstanding edits before finalizing.');
      return;
    }
    if (!confirm(inv ? 'Finalize this invoice? It becomes exportable to QuickBooks.' : 'Finalize this proposal?')) return;
    finalizing=true;
    try { await post(`/documents/${id}/finalize`); route(); }
    catch(err){toast(err.message);}
    finally {finalizing=false;}
  };
  $('#fin')?.addEventListener('click', finalizeInv);
  const bindStick = () => {
    $('#fin-phone')?.addEventListener('click', async () => {
      if (draft && admin) return finalizeInv();
      if (draft) { $('#taxs')?.click(); return; }
      if (canSign && !canPresent) return openSignaturePad(d, () => { bustSchedCache(); route(); });
      if (canPresent) return presentEmailSheet(d);
    });
  };
  bindStick();
  if (progressButton && progress.read()) refreshLive();
  $('#del-doc')?.addEventListener('click', async () => {
    if (!await sureDialog({ title: `Delete this ${noun} draft?`, message: `${d.number} will be permanently removed with its lines. This cannot be undone. Finalized, presented or paid ${noun}s can only be voided.`, ok: 'Delete draft' })) return;
    try { await del(`/documents/${id}`); progress.remove(); lineEdits.remove(); drafts.draft('items:' + id).remove(); toast(`Draft ${noun} deleted`); bustSchedCache(); location.hash = d.job_id ? `#/jobs/${d.job_id}` : '#/documents'; }
    catch (er) { toast(er.message); }
  });
  // steppers: change qty then fire the same input/change path as typing
  document.querySelectorAll('[data-qty]').forEach(b => b.onclick = ev => {
    ev.preventDefault();
    const inp = document.querySelector(`[data-lq="${b.dataset.qid}"]`);
    if (!inp) return;
    const step = +b.dataset.qty || 1;
    const next = Math.max(0, Math.round(((+inp.value || 0) + step) * 1000) / 1000);
    inp.value = String(next);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  });
  document.querySelectorAll('[data-mark]').forEach(b => b.onclick = async () => { if (b.dataset.mark === 'sent') return presentEmailSheet(d); if (!confirm(`${b.textContent}? (No payment is processed here.)`)) return; try { await post(`/documents/${id}/mark`, { status: b.dataset.mark }); route(); } catch (er) { toast(er.message); } });
  $('#sign-now')?.addEventListener('click', () => openSignaturePad(d, () => { bustSchedCache(); route(); }));
  $('#conv')?.addEventListener('click', async () => { if (!confirm('Create a new draft invoice from this estimate and mark the estimate accepted?')) return; try { const n = await post(`/documents/${id}/convert`); location.hash = `#/documents/${n.id}`; } catch (er) { toast(er.message); } });
  wirePayLink(d);
  document.querySelectorAll('[data-refund]').forEach(b => b.onclick = async () => {
    const prov = b.dataset.prov, viaApi = d.pay && d.pay.provider === prov && d.pay.refunds === 'api';
    if (prov !== 'manual' && d.pay?.refunds === 'dashboard-webhook' && d.pay.provider === prov) { toast(`Refund this payment in your ${d.pay.label} dashboard; it will show here once the webhook arrives.`); return; }
    const amt = prompt(viaApi ? `Refund how much through ${d.pay.label}? (up to ${b.dataset.left})` : `Record a refund already made (cash back, or in the processor's dashboard). Amount, up to ${b.dataset.left}:`, b.dataset.left);
    if (!amt) return;
    try { const r = await post(`/payments/${b.dataset.refund}/refund`, { amount: +amt, record_only: !viaApi }); toast(r.result === 'pending' ? r.detail : 'Refund recorded'); route(); } catch (er) { toast(er.message); }
  });
  $('#payf')?.addEventListener('submit', async e => {
    e.preventDefault();
    const form = e.target;
    if (form.inert) return;
    const b = formData(form);
    form.inert = true;
    try {
      const payKeyName = 'fsm-paykey:' + id;
      let payKey = '';
      try { payKey = localStorage.getItem(payKeyName) || sessionStorage.getItem(payKeyName) || ''; } catch {}
      if (!payKey) { payKey = crypto.randomUUID(); try { localStorage.setItem(payKeyName, payKey); sessionStorage.setItem(payKeyName, payKey); } catch {} }
      await api(`/documents/${id}/payments`, { method: 'POST', headers: { 'Idempotency-Key': payKey }, body: { ...b, amount: +b.amount, idempotency_key: payKey } });
      try { localStorage.removeItem(payKeyName); sessionStorage.removeItem(payKeyName); } catch {}
      toast('Payment recorded');
      if (form.isConnected) route();
    } catch (error) {
      const warning = document.createElement('p');
      warning.role = 'alert';
      warning.textContent = error.message + '. Reload and check payment history before trying again.';
      form.after(warning);
    }
  });
  document.querySelectorAll('[data-lockwhy]').forEach(b => b.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); if (b.dataset.lockwhy) toast(b.dataset.lockwhy); });
  document.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { if (!await sureDialog({ message: 'This will remove this line item.', ok: 'Delete line' })) return; try { await api(`/documents/${id}/lines/${b.dataset.del}`, { method: 'DELETE' }); route(); } catch (er) { toast(er.message); } });
  $('#taxex')?.addEventListener('change', () => { const on = $('#taxex').checked; if ($('#tax')) $('#tax').disabled = on; refreshLive(); });
  const saveLineVal = async inp => {
    const lid = inp.dataset.lq || inp.dataset.lp;
    if (!lid) return;
    const key = inp.dataset.lq ? 'qty' : 'unit_price';
    const val = +inp.value;
    if (inp._saved === val && !pendingLines.has(inp)) return;
    if (inp._saving) return;
    inp._saving = true;
    pendingLines.add(inp);
    const retry = inp._retry ||= document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn ghost';
    retry.onclick = () => saveLineVal(inp);
    try {
      await patch(`/documents/${id}/lines/${lid}`, { [key]: val });
      inp._saved = val;
      if (+inp.value === val) {
        delete edited[lid + ':' + key];
        persistLines();
      }
      retry.remove();
      pendingLines.delete(inp);
      if (inp.isConnected) refreshLive();
    } catch (er) {
      retry.textContent = er.message + ' · Retry';
      inp.after(retry);
      return;
    } finally { inp._saving = false; }
    if (+inp.value !== val && inp.isConnected) return saveLineVal(inp);
  };
  document.querySelectorAll('[data-lq],[data-lp]').forEach(inp => {
    inp._saved = +inp.value;
    const lineKey = inp.dataset.lq ? inp.dataset.lq + ':qty' : inp.dataset.lp + ':unit_price';
    if (Object.hasOwn(edited,lineKey)) {
      if (+edited[lineKey] !== inp._saved) {
        inp.value = edited[lineKey];
        pendingLines.add(inp);
        const restore = document.createElement('button');
        restore.className = 'btn ghost';
        restore.type = 'button';
        restore.textContent = 'Save recovered edit';
        restore.onclick = () => saveLineVal(inp);
        inp._retry = restore;
        inp.after(restore);
      } else { delete edited[lineKey]; persistLines(); }
    }
    inp.addEventListener('input', () => {
      edited[lineKey] = inp.value;
      persistLines();
      refreshLive();
    });
    inp.addEventListener('change', () => saveLineVal(inp));
    inp.addEventListener('blur', () => saveLineVal(inp));
    inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); inp.blur(); } });
  });
  if (pendingLines.size) refreshLive();
  $('#tax,#dt,#dv,#pm') && ['tax', 'dt', 'dv', 'pm'].forEach(k => $('#' + k)?.addEventListener('input', refreshLive));
  $('#pm')?.addEventListener('change', refreshLive);
  const syncLfMarkup = () => {
    const on = $('#use-markup')?.checked;
    if ($('#lf-price-wrap')) $('#lf-price-wrap').hidden = !!on;
    if ($('#lf-paid-wrap')) $('#lf-paid-wrap').hidden = !on;
    const price = $('#lf')?.querySelector('[name=unit_price]');
    const paid = $('#lf')?.querySelector('[name=receipt_cost]');
    if (price) { price.disabled = !!on; if (on) price.value = ''; }
    if (paid && !on) paid.value = '';
  };
  $('#use-markup')?.addEventListener('change', syncLfMarkup);
  syncLfMarkup();
  document.querySelectorAll('[data-um]').forEach(cb => {
    const lid = cb.dataset.um;
    const showPaid = () => { const w = document.querySelector(`[data-paid-wrap="${lid}"]`); if (w) w.hidden = !cb.checked || !cb._needPaid; };
    cb.addEventListener('change', async () => {
      const priceInp = document.querySelector(`[data-lp="${lid}"]`);
      if (cb.checked) {
        cb._needPaid = true; showPaid();
        if (priceInp) priceInp.disabled = true;
        const paid = +(document.querySelector(`[data-paid="${lid}"]`)?.value || 0);
        if (!(paid > 0)) { toast('Enter what you paid'); return; }
        try { await patch(`/documents/${id}/lines/${lid}`, { use_markup: 1, receipt_cost: paid }); route(); } catch (er) { toast(er.message); }
      } else {
        cb._needPaid = false; showPaid();
        if (priceInp) priceInp.disabled = false;
        try { await patch(`/documents/${id}/lines/${lid}`, { use_markup: 0, unit_price: +(priceInp?.value || 0) }); route(); } catch (er) { toast(er.message); route(); }
      }
    });
    document.querySelector(`[data-paid="${lid}"]`)?.addEventListener('change', async ev => {
      if (!cb.checked) return;
      const paid = +ev.target.value;
      if (!(paid > 0)) return;
      try { await patch(`/documents/${id}/lines/${lid}`, { use_markup: 1, receipt_cost: paid }); route(); } catch (er) { toast(er.message); }
    });
  });
  progressButton?.addEventListener('click', async () => {
    if (pendingLines.size) return report('Finish saving line edits first.');
    progressButton.disabled = true;
    const state = progress.read();
    try {
      await patch(`/documents/${id}`, { tax_rate: +$('#tax').value, tax_exempt: $('#taxex')?.checked ? 1 : 0,
        discount_type: $('#dt').value, discount_value: +($('#dv').value || 0), ...($('#pm').value ? { pay_method: $('#pm').value } : {}) });
      if (progress.read() === state) {
        progress.remove();
        toast('Progress saved');
        if (progressButton.isConnected) route();
      }
    } catch (er) { report(er.message + '. Retry with Save Progress.'); }
    finally { progressButton.disabled = false; }
  });
  if (qs().get('pay')) requestAnimationFrame(() => $('#job-pay')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  const focusId = sessionStorage.fsmFocusPrice || sessionStorage.fsmFocusLine;
  const focusPrice = !!sessionStorage.fsmFocusPrice;
  delete sessionStorage.fsmFocusPrice; delete sessionStorage.fsmFocusLine;
  if (focusId) {
    const inp = document.querySelector(focusPrice ? `[data-lp="${focusId}"]` : `[data-lq="${focusId}"]`);
    if (inp) { inp.focus(); inp.select(); }
  }
  await docExtras(id);
  if (ME.role !== 'tech') {
    const anchor = $('#doc-issued');
    // CB-122: the separate internal "Invoice notes" panel is removed (customer notes cover internal notes). Service notes on the invoice stay.
    $('#ninv')?.addEventListener('submit', async e => { e.preventDefault(); try { await post(`/documents/${id}/notes`, { body: e.target.body.value }); route(); } catch (er) { toast(er.message); } });
    bindNoteActions($('#inv-notes'), route);
  }
}


// ---------------- Chat (bot-safe compose) ----------------
async function chat() {
  const _rt = ROUTE_GEN;
  const threads = await api('/chat/threads'), tid = +(qs().get('t') || threads[0]?.id);
  const t = tid ? await api(`/chat/threads/${tid}`) : null;
  if (!setApp(`<h1>Internal chat</h1><div class="banner blue small">Messages are drafts until someone presses <b>Send</b>. The assistant bot posts as itself (🤖), never as a tech, and can only send wording a person approved. Sent messages are permanent.</div>
  <div class="grid" style="grid-template-columns:minmax(200px,260px) 1fr;align-items:start"><div class="card">${threads.map(x => `<div style="padding:6px 0"><a href="#/chat?t=${x.id}" style="${x.id === tid ? 'font-weight:800' : ''}">${esc(x.title)}</a>${x.drafts ? ` <span class="pill pend">${x.drafts} draft</span>` : ''}<div class="small muted">${esc(x.last?.body?.slice(0, 40) || '')}</div></div>`).join('')}</div>
  <div class="card">${t ? `<h2>${esc(t.title)} <span class="small muted">${t.members.map(m => esc(m.name)).join(', ')}</span></h2>
    ${t.messages.map(m => `<div class="msg ${m.sender_type} ${m.status}"><b>${m.sender_type === 'integration' ? '🤖 ' : ''}${esc(m.sender_name)}</b> <span class="small muted">${m.status === 'draft' ? 'DRAFT — not sent' + (m.approved_by ? ' · approved by ' + esc(m.approved_by) : '') : fmtAt(m.sent_at)}</span><div>${esc(m.body)}</div>
      ${m.status === 'draft' ? `<div class="row"><button class="btn ok sm" data-send="${m.id}">Send${m.sender_type === 'integration' ? ' as ' + esc(m.sender_name) : ''}</button>${m.sender_type === 'integration' && !m.approved_by ? `<button class="btn blue sm" data-approve="${m.id}">Approve wording</button>` : ''}<button class="btn ghost sm" data-retract="${m.id}">Retract draft</button></div>` : ''}</div>`).join('') || '<p class="muted">No messages</p>'}
    <form id="cm" style="margin-top:10px"><textarea name="body" placeholder="Write a message (Enter does NOT send)" required></textarea><div class="row"><button class="btn ghost" name="mode" value="draft">Save draft</button><button class="btn red" name="mode" value="send">Send</button></div></form>` : '<p>No threads</p>'}</div></div>`, _rt)) return;
  $('#cm')?.addEventListener('submit', async e => { e.preventDefault(); const mode = e.submitter.value; await post(`/chat/threads/${tid}/messages`, { body: e.target.body.value, send: mode === 'send' }); route(); });
  document.querySelectorAll('[data-send]').forEach(b => b.onclick = async () => { try { await post(`/chat/messages/${b.dataset.send}/send`); route(); } catch (er) { toast(er.message); } });
  document.querySelectorAll('[data-approve]').forEach(b => b.onclick = async () => { await post(`/chat/messages/${b.dataset.approve}/approve`); route(); });
  document.querySelectorAll('[data-retract]').forEach(b => b.onclick = async () => { await post(`/chat/messages/${b.dataset.retract}/retract`); route(); });
}

// ---------------- Time clock (office view) ----------------
async function timePage() {
  const _rt = ROUTE_GEN;
  const date = qs().get('date') || today();
  const lc = listControl({ key: 'time', route, options: [
    ['default', 'Tech A–Z'], ['name_desc', 'Tech Z–A', t => t.name, 'desc'],
    ['hours_desc', 'Hours high→low', t => +t.worked_min, 'desc'], ['hours_asc', 'Hours low→high', t => +t.worked_min],
    ['job_desc', 'Job time high→low', t => +t.job_min, 'desc'], ['other_desc', 'Other time high→low', t => +t.other_min, 'desc'],
    ['jobs_desc', 'Jobs (most first)', t => +t.jobs, 'desc'], ['status', 'Clocked in first', t => t.clocked_in ? 0 : 1]
  ], date: { label: 'Work date range' } });
  const tp = lc.params({ date });
  const s = await api('/time/summary?' + tp.toString()), me = await api('/time/status');
  s.techs = lc.apply(s.techs);
  const timeTotals = s.techs.reduce((o, t) => ({ worked: o.worked + (+t.worked_min || 0), job: o.job + (+t.job_min || 0), other: o.other + (+t.other_min || 0), jobs: o.jobs + (+t.jobs || 0) }), { worked: 0, job: 0, other: 0, jobs: 0 });
  if (!setApp(`<div class="row"><h1>Time clock</h1><span class="sp"></span><label class="inl">Single day <input type="date" id="td" value="${esc(date)}"></label></div>
    ${lc.html(s.date_range)}
    <div class="card"><table><tr><th>Tech</th><th>Clocked</th><th>Hours</th><th>Job time</th><th>Other (drive/shop)</th><th>Jobs</th><th>Punches</th></tr>${s.techs.map(t => `<tr><td>${esc(t.name)}</td><td>${t.clocked_in ? '🟢 in' : '⚪ out'}</td><td>${mins(t.worked_min)}</td><td>${mins(t.job_min)}</td><td>${mins(t.other_min)}</td><td>${t.jobs}</td><td class="small">${t.punches.map(p => `${p.type} ${actualClock(p.at)}${p.source === 'office' ? '*' : ''}`).join(' · ')}</td></tr>`).join('')}</table>
  <p class="small lc-summary">${s.date_range?.active ? 'Selected date range' : esc(s.date)}: <b>${mins(timeTotals.worked) || '0m'}</b> total hours · ${mins(timeTotals.job) || '0m'} job time · ${mins(timeTotals.other) || '0m'} other · ${timeTotals.jobs} jobs</p>
    <p class="small muted">Hours come from punches; job time from Actual start/end. Status changes never edit punches. * = entered by the office with a reason.</p></div>
  <div class="card" style="margin-top:14px"><h2>Settings</h2><label class="row" style="flex-direction:row;font-weight:400"><input type="checkbox" id="gf" ${me.require_shop_geofence ? 'checked' : ''}> Require the shop geofence to clock in/out (radius is set on the GPS automation page)</label></div>`, _rt)) return;
  $('#td').onchange = e => {
    try { sessionStorage.removeItem('fsm-date-time'); } catch {}
    const clear = document.querySelector('[data-lc="time"] [data-lc-clear]');
    const next = `#/time?date=${e.target.value}`;
    if (location.hash !== next) location.hash = next; else if (clear) clear.click(); else route();
  };
  $('#gf').onchange = async e => { await api('/time/settings', { method: 'PUT', body: { require_shop_geofence: e.target.checked } }); toast('Saved'); };
  lc.bind();
}

// ---------------- Webhooks ----------------
async function webhooks() {
  const _rt = ROUTE_GEN;
  const w = await api('/webhooks');
  if (!setApp(`<h1>Outbound webhooks</h1><div class="banner blue small">Every delivery is signed: <span class="mono">X-FSM-Signature: sha256=HMAC(secret, timestamp + "." + body)</span>. Failed deliveries are retried by the cron Worker.</div>
  <div class="grid g2"><div class="card"><h2>New subscription</h2><form id="wf" class="grid"><input name="name" placeholder="Name (e.g. Work Flow bot)" required><input name="url" placeholder="https://…" required>
    <div class="small">${w.events.map(e => `<label class="row" style="flex-direction:row;font-weight:400"><input type="checkbox" name="ev" value="${e}" checked> ${e}</label>`).join('')}</div><button class="btn red">Create</button></form><div id="wk"></div></div>
  <div class="card"><h2>Subscriptions</h2>${w.subscriptions.map(s => `<div style="margin-bottom:10px"><b>${esc(s.name)}</b> ${s.active ? '' : '<span class="pill s-canceled">revoked</span>'}<div class="mono small">${esc(s.url)}</div><div class="small muted">${esc(s.events)}</div>
    ${s.recent.map(r => `<div class="small"><span class="pill ${r.status === 'delivered' ? 's-complete' : 'pend'}">${r.status}</span> ${esc(r.event)} ${r.response_code || ''} ${esc(r.error || '')}</div>`).join('')}
    ${s.active ? `<button class="btn ghost sm" data-test="${s.id}">Send test</button> <button class="btn ghost sm" data-rev="${s.id}">Revoke</button>` : ''}</div>`).join('') || '<p class="muted">None</p>'}</div></div>`, _rt)) return;
  $('#wf').onsubmit = async e => { e.preventDefault(); const f = e.target; try { const r = await post('/webhooks', { name: f.name.value, url: f.url.value, events: [...f.querySelectorAll('[name=ev]:checked')].map(x => x.value) }); $('#wk').innerHTML = `<p><b>Signing secret (shown once):</b></p><div class="key">${esc(r.secret)}</div>`; } catch (er) { toast(er.message); } };
  document.querySelectorAll('[data-test]').forEach(b => b.onclick = async () => { const r = await post(`/webhooks/${b.dataset.test}/test`); toast(r.delivered ? 'Delivered' : 'Failed: ' + (r.delivery?.error || '')); route(); });
  document.querySelectorAll('[data-rev]').forEach(b => b.onclick = async () => { if (!await sureDialog({ message: 'This will revoke this webhook.', ok: 'Revoke' })) return; try { await post(`/webhooks/${b.dataset.rev}/revoke`); route(); } catch (er) { toast(er.message); } });
}

// ---------------- QuickBooks ----------------
const WALLET_NAME = { card: 'Card', apple_pay: 'Apple Pay', google_pay: 'Google Pay', paypal: 'PayPal', venmo: 'Venmo', cash_app_pay: 'Cash App Pay', square_pay: 'Square Pay', other: 'Other' };
function payLinkBox(d) {
  const p = d.pay;
  if (!p || ME.role !== 'admin') return '';
  if (!p.can_link) return p.provider !== 'off' && !p.configured ? `<p class="small muted">Card payments: ${esc(p.label)} is selected but not configured yet (<a href="#/payments">Settings → Payments</a>).</p>` : p.provider === 'off' ? `<p class="small muted">Card payments: off. Record payments by hand (turn on in <a href="#/payments">Settings → Payments</a>).</p>` : '';
  return `<div class="card paylink" id="paylink"><h3 style="margin-top:0">Pay by card or wallet ${p.mode === 'test' ? '<span class="chip test-chip">Test mode</span>' : ''}</h3>
    <div class="row"><label>Amount<input id="pl-amt" type="number" step="0.01" min="0.01" max="${d.totals.balance}" value="${d.totals.balance}" style="width:120px"></label>
      <button class="btn red" id="pl-make" type="button">Pay</button></div>
    <div class="row" id="pl-row" style="display:none"><input id="pl-url" readonly style="flex:1;min-width:0"><button class="btn" id="pl-copy" type="button">Copy payment link</button><a class="btn ghost" id="pl-open" target="_blank" rel="noopener">Open</a></div>
    <p class="small muted">Customers pay on ${esc(p.label)}'s secure page; this app never sees the card number. Copy the link and paste it into a text or email — the app will not send it. The invoice updates by itself when ${esc(p.label)} confirms the payment.</p></div>`;
}
function wirePayLink(d) {
  const mk = $('#pl-make'); if (!mk) return;
  const show = r => { $('#pl-row').style.display = ''; $('#pl-url').value = r.url; $('#pl-open').href = r.url; };
  api(`/documents/${d.id}/pay-link?origin=${encodeURIComponent(appOrigin())}`).then(show).catch(() => {});
  mk.onclick = async () => { try { const r = await post(`/documents/${d.id}/pay-link`, { amount: +$('#pl-amt').value, origin: appOrigin() }); show(r); toast(r.reused ? 'Open link reused' : 'Payment link ready'); } catch (er) { toast(er.message); } };
  $('#pl-copy').onclick = async () => { const v = $('#pl-url').value; try { await navigator.clipboard.writeText(v); toast('Payment link copied'); } catch { $('#pl-url').select(); document.execCommand('copy'); toast('Payment link copied'); } };
  $('#pay-top')?.addEventListener('click', () => $('#paylink')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
}
async function paymentsPage() {
  const _rt = ROUTE_GEN;
  const st = await api('/payments/status');
  const p = st.providers.find(x => x.id === st.provider) || st.providers[0];
  const on = st.provider !== 'off';
  const hook = st.webhook_path ? appOrigin() + st.webhook_path : '';
  const missing = st.secrets.filter(x => !x.set);
  const badge = !on ? ['Off', 'is-off'] : !st.configured ? ['Not set up', 'is-warn'] : st.mode === 'live' ? ['Live', 'is-ok'] : ['Test mode', 'is-test'];
  const next = on ? '' : `<li class="card integ-step dim">
    <div class="integ-step-h"><span class="integ-n">2</span><div class="integ-step-t"><h2>Then add your account and wallets</h2>
      <p class="muted">After you pick a processor, you will: add the account IDs, test the connection, choose Test or Live, and pick which wallets to offer (Apple Pay, Google Pay, and so on).</p></div></div></li>`;
  const setup = !on ? '' : `
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">2</span><div class="integ-step-t">
        <div class="row"><h2>Add your ${esc(p.label)} account</h2><span class="chip ${st.configured ? 'ok' : ''}">${st.configured ? 'Ready' : 'Needs setup'}</span></div>
        <p class="muted">This app never sees a card number. Money goes to your own ${esc(p.label)} account.</p>
      </div></div>
      <div class="integ-body">
        <div>
          <div class="row" style="margin-bottom:8px"><span style="font-weight:700">Mode</span>
            <label class="inl"><input type="radio" name="pmode" value="test" ${st.mode === 'test' ? 'checked' : ''}> Test</label>
            <label class="inl"><input type="radio" name="pmode" value="live" ${st.mode === 'live' ? 'checked' : ''}> Live</label>
          </div>
          <p class="small muted">Test uses fake cards and never counts in totals, Money, or QuickBooks. Live charges real cards.</p>
        </div>
        <div>
          <h3 style="margin-top:0">Account keys</h3>
          <p class="small muted">These are stored on the server, not typed here. This page only shows whether each one is in place — never the secret itself.</p>
          <table class="sl integ-kv">${st.secrets.map(x => `<tr><td data-label="Key">${esc(x.name)}</td><td data-label="Status">${x.set ? '<span class="chip ok">Set</span>' : '<span class="chip">Not set</span>'}</td></tr>`).join('')}</table>
        </div>
        ${st.public_settings.length ? `<form id="pubf" class="grid">${st.public_settings.map(x => `<label>${esc(x.label)}${x.required ? ' *' : ''}<input name="${x.key}" value="${esc(x.value)}" autocomplete="off"></label>`).join('')}<div><button class="btn">Save account IDs</button></div></form>` : '<div id="pubf" hidden></div>'}
        <div class="row">${st.oauth ? '<button class="btn" id="pconn" type="button">Connect</button>' : ''}<button class="btn" id="ptest" type="button">Test connection</button><button class="btn ghost" id="pdisc" type="button">Disconnect</button></div>
        ${st.last_test ? `<p class="small muted">Last test ${esc(st.last_test.at)}: ${st.last_test.ok ? 'OK' : 'failed'} — ${esc(st.last_test.detail || '')}</p>` : ''}
        <details class="integ-adv"><summary>Advanced setup</summary>
          <div class="integ-adv-body">
            ${st.env_override ? '<p class="small muted">The processor is locked by the PAYMENTS_PROVIDER variable in wrangler.toml.</p>' : ''}
            ${missing.length ? `<p class="small">A technician can add the missing keys from the project folder:</p><pre class="small codebox">${missing.map(x => `npx wrangler pages secret put ${x.name}`).join('\\n')}</pre>` : '<p class="small muted">All required server keys are in place.</p>'}
            <h3>Webhook</h3>
            <p class="small">Paste this address in your ${esc(p.label)} dashboard so paid invoices update by themselves. Events are listed in docs/payments/${esc(st.provider)}.md.</p>
            <div class="row"><input readonly value="${esc(hook)}" style="flex:1;min-width:0" id="hookurl"><button class="btn ghost sm" type="button" id="hookcopy">Copy</button></div>
          </div>
        </details>
      </div>
    </li>
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">3</span><div class="integ-step-t">
        <h2>Choose wallets</h2>
        <p class="muted">Cards are always accepted. Wallets appear on ${esc(p.label)}'s payment page. Greyed-out options are not offered by this processor.</p>
      </div></div>
      <div class="integ-body">
        <form id="walf">${st.wallets.map(w => `<label class="inl wal ${w.support === 'yes' ? '' : 'muted'}" style="display:flex;gap:8px;align-items:flex-start;margin:6px 0"><input type="checkbox" name="${w.id}" ${w.enabled ? 'checked' : ''} ${w.support === 'yes' ? '' : 'disabled'}><span><b>${esc(w.label)}</b>${w.support === 'yes' ? '' : w.support === 'confirm' ? ' <span class="chip">not confirmed</span>' : ' <span class="chip">not offered</span>'}<br><span class="small muted">${esc(w.note)}</span></span></label>`).join('')}<button class="btn sm">Save wallets</button></form>
        <p class="small muted">No extra fee is added at the processor. The amount sent is always the invoice amount, which already includes the invoice's own card price (Settings → workflow).</p>
      </div>
    </li>`;
  const payLc = listControl({ key: 'payments', route, paged: true, options: [
    ['newest', 'Newest'], ['oldest', 'Oldest'], ['amount_desc', 'Amount high→low'], ['amount_asc', 'Amount low→high'],
    ['customer', 'Customer A–Z'], ['method', 'Payment method'], ['invoice', 'Invoice #'], ['status', 'Status']
  ], date: { label: 'Payment date' } });
  const actLc = listControl({ key: 'payment-activity', route, paged: true, pageParam: 'apage', limitParam: 'alimit', options: [
    ['newest', 'Newest']
  ], hideSort: true, date: { label: 'Activity date' } });
  const payQ = (qs().get('pq') || '').trim();
  const payParams = payLc.params();
  if (payQ) payParams.set('q', payQ);
  const [recorded, payActivity] = await Promise.all([
    api('/payments/recorded?' + payParams.toString()),
    api('/payments/activity?' + actLc.params().toString())
  ]);
  const payPager = payLc.pager(recorded, 'payments');
  const actPager = actLc.pager(payActivity, 'activity entries');
  const recordedHtml = `<div class="card" id="recorded-payments" style="margin-bottom:14px">
    <h2>Recorded payments</h2>
    <form id="pay-search" class="row" style="margin-bottom:8px"><input name="q" type="search" value="${esc(payQ)}" placeholder="Search customer, invoice #, method or reference" style="flex:1"><button class="btn">Search</button></form>
    ${payLc.html(recorded.date_range)}
    <p class="small lc-summary">${fmtN(recorded.total)} payment${recorded.total === 1 ? '' : 's'} · Collected: <b>${money(recorded.totals.collected)}</b> · Refunded: ${money(recorded.totals.refunded)}${recorded.totals.test_count ? ' · ' + fmtN(recorded.totals.test_count) + ' test payment(s) excluded from totals' : ''}</p>
    ${payPager}
    <table class="sl"><tr><th>Date</th><th>Customer</th><th>Invoice</th><th>Method</th><th class="right">Amount</th></tr>
    ${recorded.items.map(x => `<tr><td data-label="Date">${esc(phoenixDay(x.paid_at))}</td><td data-label="Customer">${esc(x.customer || '')}</td><td data-label="Invoice">${x.document_id ? `<a href="#/documents/${x.document_id}">${esc(x.number || '')}</a>` : ''}</td><td data-label="Method">${esc(x.method || '')}${x.mode === 'test' ? ' <span class="chip">Test</span>' : ''}${x.reference ? `<div class="small muted">${esc(x.reference)}</div>` : ''}</td><td data-label="Amount" class="right"><b>${money(x.net_amount)}</b>${x.refunded_amount ? `<div class="small muted">Refunded ${money(x.refunded_amount)}</div>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No payments match</td></tr>'}</table>
    ${recorded.pages > 1 ? payPager : ''}
  </div>`;
  if (!setApp(`<div class="integ">
  <div class="integ-head">
    <div><h1>Payments</h1><p class="integ-lead">Send a customer a link to pay by card or wallet. Money goes to your processor. This app never sees a card number, and it never texts or emails the link for you — the office copies it.</p></div>
    <span class="integ-status ${badge[1]}">${badge[0]}</span>
  </div>
  ${on && st.mode === 'test' ? '<div class="banner small" style="background:#fff3cd">Test mode is on: links use the processor test (sandbox) environment. Test payments show on the invoice with a Test chip and are never counted in totals, Money or QuickBooks.</div>' : ''}
  ${recordedHtml}
  <ol class="integ-steps">
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">1</span><div class="integ-step-t">
        <h2>Choose a processor</h2>
        <p class="muted">Pick the company that already runs your card payments, or leave this Off and record cash, checks, and cards by hand on each invoice.</p>
      </div></div>
      <div class="integ-body">
        <form id="pp" class="row"><label>Processor<select name="provider" ${st.env_override ? 'disabled' : ''}>${st.providers.map(x => `<option value="${x.id}" ${x.id === st.provider ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
          ${st.env_override ? '' : '<button class="btn">Use this processor</button>'}</form>
        ${st.env_override ? '<p class="small muted">This processor is locked by a server setting. See Advanced on this page, or ask a technician.</p>' : ''}
        ${on ? '' : '<p class="small muted">Off: record payments by hand on each invoice. Pick a processor when you want to send customers a pay-by-card link.</p>'}
      </div>
    </li>
    ${setup || next}
    <li class="card integ-step integ-log">
      <div class="integ-step-h"><span class="integ-n">${on ? '4' : '3'}</span><div class="integ-step-t">
        <h2>Payment activity</h2>
        <p class="muted">Payment links and updates from your processor.</p>
      </div></div>
      <div class="integ-body">
        ${actLc.html(payActivity.date_range)}${actPager}
        <table class="sl"><tr><th>When</th><th>Invoice</th><th>Provider</th><th>What</th><th class="right">Amount</th></tr>
        ${payActivity.items.map(r => `<tr><td data-label="When" class="small">${esc(fmtAt(r.at))}</td><td data-label="Invoice">${esc(r.inv || '')}</td><td data-label="Provider">${esc(r.provider || '')}</td><td data-label="What" class="small">${esc(r.kind + (r.mode === 'test' ? ' (Test)' : '') + (r.wallet ? ' · ' + (WALLET_NAME[r.wallet] || r.wallet) : '') + (r.detail ? ': ' + r.detail : ''))}</td><td data-label="Amount" class="right">${r.amount != null ? money(r.amount) : ''}</td></tr>`).join('') || '<tr><td colspan=5 class="muted">Nothing yet.</td></tr>'}</table>
        ${payActivity.pages > 1 ? actPager : ''}
      </div>
    </li>
  </ol>
  </div>`, _rt)) return;
  const put = b => api('/payments/settings', { method: 'PUT', body: b });
  $('#pp').onsubmit = async e => { e.preventDefault(); try { await put({ provider: e.target.provider.value }); toast('Saved'); route(); } catch (er) { toast(er.message); } };
  document.querySelectorAll('[name=pmode]').forEach(r => r.onchange = async () => {
    if (r.value === 'live' && !confirm('Switch to Live? Real cards will be charged. Make sure the Live secrets are set.')) { route(); return; }
    try { await put({ mode: r.value, confirm_live: r.value === 'live' }); toast('Mode saved'); route(); } catch (er) { toast(er.message); route(); } });
  $('#pubf') && ($('#pubf').onsubmit = async e => { e.preventDefault(); try { await put({ public: Object.fromEntries(new FormData(e.target)) }); toast('Saved'); route(); } catch (er) { toast(er.message); } });
  $('#walf') && ($('#walf').onsubmit = async e => { e.preventDefault(); const w = {}; st.wallets.filter(x => x.support === 'yes').forEach(x => { w[x.id] = e.target[x.id].checked; }); try { await put({ wallets: w }); toast('Wallets saved'); route(); } catch (er) { toast(er.message); } });
  $('#ptest') && ($('#ptest').onclick = async () => { try { const r = await post('/payments/test'); toast(r.ok ? 'Connection OK' : 'Test failed: ' + r.detail); route(); } catch (er) { toast(er.message); } });
  $('#pdisc') && ($('#pdisc').onclick = async () => { if (!await sureDialog({ message: 'This will forget the saved account ids for this processor. Secrets stay in Cloudflare.', ok: 'Disconnect' })) return; try { await post('/payments/disconnect'); route(); } catch (er) { toast(er.message); } });
  $('#hookcopy') && ($('#hookcopy').onclick = () => { navigator.clipboard?.writeText($('#hookurl').value).then(() => toast('Copied')).catch(() => {}); });
  payLc.bind(); actLc.bind();
  $('#pay-search').onsubmit = e => { e.preventDefault(); location.hash = changeHash({ pq: e.target.q.value.trim(), page: '' }); };
}
async function quickbooks() {
  const _rt = ROUTE_GEN;
  const [st, pv] = await Promise.all([api('/qb/status'), api('/qb/export-preview')]);
  const r = pv.ready_to_export;
  const badge = st.connected ? ['Connected', 'is-ok'] : st.configured ? ['Not connected', 'is-warn'] : ['Not set up', 'is-warn'];
  const syncChip = st.connected ? '<span class="chip ok">Connected</span>' : st.configured ? '<span class="chip">Not connected</span>' : '<span class="chip">Not set up</span>';
  const syncCopy = st.connected
    ? 'QuickBooks Online is connected. Finalized invoices and payments can sync automatically.'
    : st.configured
      ? 'Your QuickBooks app is set up, but this shop is not connected yet. Click Connect to finish.'
      : 'You can download a file anytime. Connect QuickBooks Online only if you want invoices to sync by themselves.';
  if (!setApp(`<div class="integ">
  <div class="integ-head">
    <div><h1>Accounting</h1><p class="integ-lead">Download finalized invoices for QuickBooks or another accounting program, or connect QuickBooks Online to sync them. Drafts stay in the app, and AI agents cannot export or sync.</p></div>
    <span class="integ-status ${badge[1]}">${badge[0]}</span>
  </div>
  <p class="small muted" style="margin:-8px 0 14px">${pv.drafts_never_exported} draft invoice${pv.drafts_never_exported === 1 ? ' is' : 's are'} being held back until the office finalizes ${pv.drafts_never_exported === 1 ? 'it' : 'them'}.</p>
  <ol class="integ-steps">
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">1</span><div class="integ-step-t">
        <h2>Download a file</h2>
        <p class="muted">This works without connecting an account. Only finalized invoices, customers, and payments are included.</p>
      </div></div>
      <div class="integ-body">
        <p>Ready to export: <b>${r.invoices}</b> invoices · <b>${r.customers}</b> customers · <b>${r.payments}</b> payments <span class="small muted">(already exported rows are skipped)</span></p>
        <form id="ex" class="grid">
          <div class="row"><label id="ex-type">Type<select name="type"><option>invoices</option><option>payments</option><option>customers</option></select></label>
          <label>Format<select name="format" id="ex-format">
            <option value="qbo_csv">QuickBooks Online (CSV)</option>
            <option value="iif">QuickBooks Desktop (IIF)</option>
            <option value="xero">Xero (sales invoices)</option>
            <option value="wave">Wave (invoices)</option>
            <option value="freshbooks">FreshBooks (invoices)</option>
            <option value="sage">Sage Business Cloud (invoices)</option>
            <option value="generic">Generic CSV (all fields)</option>
          </select></label></div>
          <div class="row"><label>From<input type="date" name="from"></label><label>To<input type="date" name="to"></label></div>
          <label class="row" style="flex-direction:row;font-weight:400"><input type="checkbox" name="mark" checked> Mark as exported (skip next time)</label>
          <p class="small muted" id="ex-other-note" style="display:none">For other accounting software, you can adjust the column headers after you download if your import template is a little different. Marking as exported also skips these invoices on a later QuickBooks download.</p>
          <div><button class="btn red">Download</button></div>
        </form>
        <h3>Recent downloads</h3>
        ${pv.history.map(h => `<div class="small">${fmtAt(h.at)} · ${h.kind} ${h.format} · ${h.rows} rows · <span class="mono muted">${h.id}</span> <button class="btn ghost sm" data-un="${h.id}">Undo marker</button></div>`).join('') || '<p class="muted small">None yet</p>'}
        <details class="integ-adv"><summary>Advanced import notes</summary>
          <div class="integ-adv-body">
            <p class="small muted">QuickBooks Desktop: File → Utilities → Import → IIF Files.</p>
            <p class="small muted">Xero: Sales → Invoices → Import. Account code defaults to 200 (Sales) and tax names to “Tax on Sales” / “Tax Exempt” — change them to match your Xero settings. Dates are MM/DD/YYYY (US).</p>
            <p class="small muted">Wave: paste this file into a Wave Connect invoice sheet in Google Sheets. Keep rows for the same invoice together.</p>
            <p class="small muted">FreshBooks: use this as an invoice/client spreadsheet; FreshBooks may need their import or migration tools. Adjust headers if asked.</p>
            <p class="small muted">Sage Business Cloud: Sales → Quick Entries → Import. Type is Bill. Customer Reference must match the customer in Sage. Dates are MM-DD-YYYY. Details are limited to 25 characters. Ledger account defaults to 4000.</p>
            <p class="small muted">Generic CSV: one row per line item, with invoice totals repeated on each row.</p>
          </div>
        </details>
      </div>
    </li>
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">2</span><div class="integ-step-t">
        <div class="row"><h2>Connect QuickBooks Online</h2>${syncChip}</div>
        <p class="muted">${syncCopy}</p>
      </div></div>
      <div class="integ-body">
        <p class="small">Waiting to sync: ${st.pending.invoices} finalized invoices, ${st.pending.payments} payments · already synced: ${st.synced.invoices} invoices / ${st.synced.payments} payments</p>
        <div class="row"><button class="btn" id="qc" type="button">Connect to QuickBooks Online</button><button class="btn blue" id="qs" type="button" ${st.connected ? '' : 'disabled'}>Sync now / retry</button>${st.connected ? '<button class="btn ghost sm" id="qd" type="button">Disconnect</button>' : ''}</div>
        <details class="integ-adv"><summary>Advanced connection details</summary>
          <div class="integ-adv-body">
            ${st.message ? `<p class="small muted">${esc(st.message)}</p>` : ''}
            <table class="sl integ-kv">
              ${st.realm_id ? `<tr><td data-label="Company">QuickBooks company</td><td>${esc(st.realm_id)}${st.environment ? ` · ${esc(st.environment)}` : ''}</td></tr>` : ''}
              <tr><td data-label="Redirect">Redirect address to register at Intuit</td><td class="mono small" style="overflow-wrap:anywhere">${esc(st.redirect_uri_to_register)}</td></tr>
            </table>
            <p class="small muted">Web Connector sync for QuickBooks Desktop is a future option. Until then, use the file download in step 1.</p>
          </div>
        </details>
      </div>
    </li>
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">3</span><div class="integ-step-t">
        <h2>Sync activity</h2>
        <p class="muted">A log of what was sent to QuickBooks Online, and any errors.</p>
      </div></div>
      <div class="integ-body">
        <table class="sl"><tr><th>When</th><th>What</th><th>Result</th><th>QBO id</th><th>Error</th></tr>${st.log.map(l => `<tr><td data-label="When" class="small">${fmtAt(l.at)}</td><td data-label="What">${esc(l.entity)} #${l.entity_id ?? ''} ${esc(l.action)}</td><td data-label="Result">${esc(l.status)}</td><td data-label="QBO id" class="mono">${esc(l.qb_id || '')}</td><td data-label="Error" class="small">${esc(l.error || '')}</td></tr>`).join('') || '<tr><td colspan=5 class="muted">Nothing yet</td></tr>'}</table>
      </div>
    </li>
  </ol>
  </div>`, _rt)) return;
  const otherFmt = new Set(['xero', 'wave', 'freshbooks', 'sage', 'generic']);
  const syncEx = () => {
    const other = otherFmt.has($('#ex-format').value);
    const typeLab = $('#ex-type');
    if (typeLab) typeLab.style.display = other ? 'none' : '';
    if (other) $('#ex [name=type]').value = 'invoices';
    const note = $('#ex-other-note');
    if (note) note.style.display = other ? '' : 'none';
  };
  $('#ex-format').onchange = syncEx;
  syncEx();
  $('#ex').onsubmit = async e => { e.preventDefault(); const f = formData(e.target); const body = { ...f, mark: !!f.mark };
    const r = await fetch(BASE + '/api/v1/qb/export', { method: 'POST', headers: { 'content-type': 'application/json', ...(localStorage.devUser ? { 'X-Dev-User': localStorage.devUser } : {}) }, body: JSON.stringify(body) });
    if (!r.ok) return toast((await r.json()).error?.message || 'Export failed');
    const name = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '')?.[1] || 'export.csv', blob = await r.blob(), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.click(); toast(`${r.headers.get('x-export-rows')} rows exported`); setTimeout(route, 400); };
  document.querySelectorAll('[data-un]').forEach(b => b.onclick = async () => { await post('/qb/unmark', { batch: b.dataset.un }); route(); });
  $('#qc').onclick = async () => { try { const r = await post('/qb/connect', { origin: location.origin }); location.href = r.url; } catch (er) { toast(er.message); } };
  $('#qs').onclick = async () => { const r = await post('/qb/sync'); toast(`Pushed ${r.invoices.length} invoice(s), ${r.payments.length} payment(s)${r.errors.length ? ', ' + r.errors.length + ' error(s)' : ''}`); route(); };
  $('#qd')?.addEventListener('click', async () => { await post('/qb/disconnect'); route(); });
}

// ---------------- Customers: search list + full profile ----------------
const CTYPE = { residential: 'Residential', commercial: 'Commercial', property_manager: 'Property manager' };
const PAYL = { cash: 'Cash', check: 'Check', card: 'Card', ach: 'ACH', invoice: 'Invoice / net terms' }, PCL = { call: 'Call', text: 'Text', email: 'Email' };
const optList = (o, cur, blank) => `${blank ? `<option value="">${blank}</option>` : ''}${Object.entries(o).map(([v, t]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${t}</option>`).join('')}`;
const ipv = (path, f, v, extra = '') => { const cls = (extra.match(/class="([^"]*)"/) || [])[1] || ''; return `<input class="ip ${cls}" data-patch="${path}" data-f="${f}" value="${esc(v ?? '')}" ${extra.replace(/class="[^"]*"/, '')}>`; };
const ips = (path, f, v, opts, blank) => `<select class="ip" data-patch="${path}" data-f="${f}">${optList(opts, v, blank)}</select>`;
function bindInline(root, after) {
  bindAddressSuggest(root);
  root.querySelectorAll('[data-patch]').forEach(el => el.onchange = async () => {
    const v = el.type === 'checkbox' ? el.checked : el.value;
    const body = el.dataset.cf ? { custom_fields: { [el.dataset.cf]: v === '' ? null : v } } : { [el.dataset.f]: v };
    try { await patch(el.dataset.patch, body); el.classList.add('saved'); setTimeout(() => el.classList.remove('saved'), 900); toast('Saved'); if (el.dataset.reload) after(); } catch (e) { toast(e.message); }
  });
}
const CUST_PAGE_SIZES = [50, 100, 200];
const CUST_LETTERS = ['A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','V','W','X','Y','Z','#'];
const custHash = ({ q = '', letter = '', page = 1, limit = 50 } = {}) => {
  const s = new URLSearchParams();
  if (q) s.set('q', q);
  if (letter) s.set('letter', letter);
  if (page > 1) s.set('page', String(page));
  if (limit !== 50) s.set('limit', String(limit));
  const t = s.toString();
  return '#/customers' + (t ? '?' + t : '');
};
const fmtN = n => Number(n || 0).toLocaleString('en-US');
async function customers() {
  const _rt = ROUTE_GEN;
  const p = qs();
  const q = (p.get('q') || '').trim();
  let letter = (p.get('letter') || '').trim().toUpperCase();
  if (!CUST_LETTERS.includes(letter)) letter = '';
  let limit = parseInt(p.get('limit') || '50', 10);
  if (!CUST_PAGE_SIZES.includes(limit)) limit = 50;
  let page = parseInt(p.get('page') || '1', 10);
  if (!Number.isFinite(page) || page < 1) page = 1;
  const params = new URLSearchParams({ paged: '1', limit: String(limit), page: String(page) });
  if (q) params.set('q', q);
  if (letter) params.set('letter', letter);
  const lc = listControl({ key: 'customers', route, options: [
    ['name', 'Name A–Z'], ['name_desc', 'Name Z–A'], ['newest', 'Newest'], ['oldest', 'Oldest'],
    ['balance_desc', 'Balance high→low'], ['balance_asc', 'Balance low→high'], ['billed_desc', 'Total billed high→low'],
    ['billed_asc', 'Total billed low→high'], ['jobs_desc', 'Open jobs (most first)'], ['city', 'City A–Z'], ['type', 'Customer type']
  ] });
  for (const [k, v] of lc.params()) params.set(k, v);
  const data = await api('/customers?' + params.toString());
  const rows = Array.isArray(data) ? data : (data.items || []);
  const total = Array.isArray(data) ? rows.length : (+data.total || 0);
  const pages = Math.max(1, Array.isArray(data) ? 1 : (+data.pages || 1));
  if (!Array.isArray(data) && data.page) page = +data.page;
  // Page past the end (e.g. after a search narrowed the list): jump back to the last page.
  if (page > pages && total > 0) { location.replace(location.pathname + location.search + custHash({ q, letter, page: pages, limit })); return; }
  const offset = (page - 1) * limit;
  const from = rows.length ? offset + 1 : 0, to = offset + rows.length;
  const scope = [q ? `matching “${esc(q)}”` : '', letter ? `starting with ${letter === '#' ? 'a number or symbol' : letter}` : ''].filter(Boolean).join(', ');
  const rangeText = total ? `Showing ${fmtN(from)}–${fmtN(to)} of ${fmtN(total)} customer${total === 1 ? '' : 's'}${scope ? ' ' + scope : ''}` : `No customers${scope ? ' ' + scope : ' found'}`;
  const prevOff = page <= 1, nextOff = page >= pages;
  const pager = `<div class="cust-pager" role="navigation" aria-label="Customer pages">
    <span class="cust-range">${rangeText}</span><span class="sp"></span>
    ${prevOff ? '<button type="button" class="btn ghost sm" disabled>‹ Previous</button>' : `<a class="btn ghost sm" href="${custHash({ q, letter, page: page - 1, limit })}">‹ Previous</a>`}
    <label class="inl cust-pagejump">Page <select id="cust-page" aria-label="Jump to page">${Array.from({ length: pages }, (_, i) => `<option value="${i + 1}"${i + 1 === page ? ' selected' : ''}>${i + 1}</option>`).join('')}</select> of ${fmtN(pages)}</label>
    ${nextOff ? '<button type="button" class="btn ghost sm" disabled>Next ›</button>' : `<a class="btn ghost sm" href="${custHash({ q, letter, page: page + 1, limit })}">Next ›</a>`}
    <label class="inl cust-pagesize">Per page <select id="cust-size" aria-label="Customers per page">${CUST_PAGE_SIZES.map(n => `<option value="${n}"${n === limit ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
  </div>`;
  const nCell = n => n ? `<b>${n}</b>` : '<span class="muted">0</span>';
  const moneyCell = n => (+n || 0) > 0.004 ? money(n) : '<span class="muted">—</span>';
  const openLine = c => `Open: ${c.open_jobs || 0} jobs · ${c.open_proposals || 0} proposals · ${c.unpaid_invoices || 0} invoices · ${(+c.unpaid_balance || 0) > 0.004 ? money(c.unpaid_balance) : '$0'} balance`;
  const lifeLine = c => `Lifetime: ${c.total_jobs || 0} jobs · ${c.total_invoices || 0} invoices · ${money(c.total_billed || 0)} billed`;
  if (!setApp(`<div class="row"><h1>Customers</h1><span class="sp"></span><a class="btn ghost" href="#/customers/new?quick=1">Quick add</a><a class="btn red big" href="#/customers/new">+ New customer</a></div>
  <form id="cs" class="row cust-search" style="margin-bottom:12px"><input name="q" type="search" value="${esc(q)}" placeholder="Search name, phone, address, equipment serial, tag…" autocomplete="off" autofocus><button class="btn">Search</button>${q || letter ? `<a class="btn ghost cust-clear" href="#/customers${limit !== 50 ? '?limit=' + limit : ''}">Clear</a>` : ''}</form>
  ${lc.html()}
  ${pager}
  <div class="card"><table class="sl cust-list"><tr><th>Customer</th><th>Phone</th><th>Address</th>
    <th class="cust-m right">Jobs</th><th class="cust-m right">Proposals</th><th class="cust-m right">Invoices</th><th class="cust-m right">Balance</th>
    <th class="cust-m right">Total jobs</th><th class="cust-m right">Total invoices</th><th class="cust-m right">Total billed</th>
    <th class="cust-phone">Activity</th></tr>${rows.map(c => `<tr data-go="${c.id}"><td data-label="Customer"><a href="#/customers/${c.id}"><b>${esc(c.name)}</b></a>${c.do_not_service ? ' <span class="pill dns">DO NOT SERVICE</span>' : ''}
    <div class="small"><span class="tbadge t-${c.customer_type}">${CTYPE[c.customer_type] || ''}</span>${c.member ? ' <span class="tbadge member">★ Plan member</span>' : ''} ${(c.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div></td>
    <td data-label="Phone">${esc(c.phone || '')}</td><td data-label="Address">${esc(withUnit(c.address, c.unit))}${c.city ? ', ' + esc(c.city) : ''}${c.locations > 1 ? ` <span class="muted small">+${c.locations - 1} more</span>` : ''}</td>
    <td class="cust-m right" data-label="Jobs">${nCell(c.open_jobs)}</td><td class="cust-m right" data-label="Proposals">${nCell(c.open_proposals)}</td><td class="cust-m right" data-label="Invoices">${nCell(c.unpaid_invoices)}</td><td class="cust-m right" data-label="Balance">${moneyCell(c.unpaid_balance)}</td>
    <td class="cust-m right" data-label="Total jobs">${nCell(c.total_jobs)}</td><td class="cust-m right" data-label="Total invoices">${nCell(c.total_invoices)}</td><td class="cust-m right" data-label="Total billed">${moneyCell(c.total_billed)}</td>
    <td class="cust-phone"><div class="cust-open">${openLine(c)}</div><div class="cust-life">${lifeLine(c)}</div></td></tr>`).join('') || `<tr><td colspan=10 class="muted">No customers found${scope ? ' ' + scope : ''}</td></tr>`}</table></div>
  ${pages > 1 ? pager : ''}`, _rt)) return;
  const goSearch = v => { const next = custHash({ q: String(v || '').trim(), letter, page: 1, limit }); if (location.hash !== next) location.hash = next; };
  $('#cs').onsubmit = e => { e.preventDefault(); clearTimeout(customers._t); goSearch(e.target.q.value); };
  // Live search across ALL customers (server-side), debounced so it doesn't fire on every keystroke.
  const qi = $('#cs input[name=q]');
  qi.oninput = () => { clearTimeout(customers._t); customers._t = setTimeout(() => { customers._refocus = true; goSearch(qi.value); }, 350); };
  if (customers._refocus) { customers._refocus = false; qi.focus(); const n = qi.value.length; try { qi.setSelectionRange(n, n); } catch {} }
  $('#cust-page')?.addEventListener('change', e => { location.hash = custHash({ q, letter, page: +e.target.value || 1, limit }); });
  $('#cust-size')?.addEventListener('change', e => { location.hash = custHash({ q, letter, page: 1, limit: +e.target.value || 50 }); });
  lc.bind();
  // Bottom pager mirrors the top one.
  const pagers = document.querySelectorAll('#app .cust-pager');
  if (pagers[1]) {
    pagers[1].querySelector('#cust-page')?.setAttribute('id', 'cust-page-b');
    pagers[1].querySelector('#cust-size')?.setAttribute('id', 'cust-size-b');
    pagers[1].querySelector('#cust-page-b')?.addEventListener('change', e => { location.hash = custHash({ q, letter, page: +e.target.value || 1, limit }); });
    pagers[1].querySelector('#cust-size-b')?.addEventListener('change', e => { location.hash = custHash({ q, letter, page: 1, limit: +e.target.value || 50 }); });
  }
  document.querySelectorAll('tr[data-go]').forEach(r => r.onclick = e => { if (!e.target.closest('a')) location.hash = `#/customers/${r.dataset.go}`; });
  // On phones the A-Z bar scrolls sideways; keep the chosen letter in view.
  const azOn = document.querySelector('.cust-az a.on'); if (azOn && letter) azOn.scrollIntoView({ inline: 'center', block: 'nearest' });
}
// Customer drafts are stored by the recovery helper and restored on return.
let customerDraft;
window.addEventListener('beforeunload', e => {
  if (customerDraft) { e.preventDefault(); e.returnValue = true; }
});
async function newCustomer() {
  const _rt = ROUTE_GEN;
  const quick = qs().get('quick')==='1';
  if (!setApp(`<div class="row"><h1>New customer</h1><span class="sp"></span>
  ${quick?'<button type="button" id="more-customer" aria-expanded="false" class="btn ghost">More details</button>':''}</div>
  <div id="draft-info" class="row" hidden><span>Draft in progress</span>
  <button type="button" class="btn ghost" id="discard-customer">Discard draft</button></div>
  <p role="alert" tabindex="-1" id="customer-error" hidden></p><div class="card"><form class="f" id="cf">
    <label>Name<input name="name" required autocomplete="name"></label><label>Type<select name="customer_type">${optList(CTYPE, 'residential')}</select></label>
    <label>Phone<input name="phone" type="tel" autocomplete="tel" inputmode="tel"></label><label>Email<input name="email" type="email" autocomplete="email"></label>
    <label>Payment method<select name="preferred_payment">${optList(PAYL, '', 'Not sure')}</select></label>
    <div class="addr-block" style="grid-column:1/-1">
      <h2 class="addr-h">Billing address</h2>
      <div class="addr-grid" data-addr-suggest>
        <label class="addr-street">Street<input name="address" data-addr-field="street" autocomplete="off" placeholder="e.g. 1234 E Main St"></label>
        <label class="addr-unit">Unit / Ste #<input name="unit" data-addr-field="unit" autocomplete="off" placeholder="Apt / Unit / Ste #"></label>
        <label>City<input name="city" data-addr-field="city" value="${esc(ME.business.city)}" autocomplete="off"></label>
        <label class="addr-st">State<input name="state" data-addr-field="state" value="${esc(ME.business.state)}" autocomplete="off" maxlength="2"></label>
        <label>ZIP<input name="zip" data-addr-field="zip" autocomplete="off" inputmode="numeric"></label>
      </div>
      <details id="pin-options"><summary>Billing map and geofence</summary>
      ${geoPickerHtml({ id: 'new-cust-map', compact: true, radius: ME.business.radius })}</details>
      <label class="addr-same"><input type="checkbox" name="same_as_billing" id="cf-same" checked> Service address is the same as billing</label>
      <div id="cf-svc" class="addr-grid" data-addr-suggest hidden>
        <p class="small muted" style="grid-column:1/-1">The property we go to, if it's different from the billing address.</p>
        <label class="addr-street">Street<input name="svc_address" data-addr-field="street" autocomplete="off" placeholder="e.g. 1234 E Main St"></label>
        <label class="addr-unit">Unit#<input name="svc_unit" data-addr-field="unit" autocomplete="off" placeholder="Apt / Unit / Ste #"></label>
        <label>City<input name="svc_city" data-addr-field="city" value="${esc(ME.business.city)}" autocomplete="off"></label>
        <label class="addr-st">State<input name="svc_state" data-addr-field="state" value="${esc(ME.business.state)}" autocomplete="off" maxlength="2"></label>
        <label>ZIP<input name="svc_zip" data-addr-field="zip" autocomplete="off" inputmode="numeric"></label>
        <label class="addr-street">Property name (optional)<input name="svc_label" placeholder="e.g. Sunset Villas"></label>
      </div>
    </div>
    <label style="grid-column:1/-1">Notes<textarea name="notes"></textarea></label><div><button class="btn red big">Save customer</button></div></form></div>`, _rt)) return;
  const form = $('#cf'), save = form.querySelector('button.btn.big');
  const error = $('#customer-error'), info = $('#draft-info');
  const record = drafts.draft('customer');
  customerDraft ||= record.read();
  const draft = customerDraft || {};
  for (const field of form.elements) {
    if (field.name && Object.hasOwn(draft.values || {}, field.name)) field.value = draft.values[field.name];
  }
  $('#cf-same').checked = draft.same ?? true;
  info.hidden = !customerDraft;
  if (quick) {
    const toggle=$('#more-customer');
    const extras=['customer_type','email','preferred_payment','notes'].map(k=>form.elements[k]);
    const expand=on=>{
      toggle.setAttribute('aria-expanded',String(on));
      toggle.textContent=on?'Fewer fields':'More details';
      for(const item of extras) item.closest('label').hidden=!on;
    };
    expand(!!customerDraft);
    toggle.onclick=()=>expand(toggle.getAttribute('aria-expanded')!=='true');
    form.addEventListener('invalid',e=>{if(extras.includes(e.target)) expand(true);},true);
  }
  function remember() {
    draft.values = { ...draft.values, ...Object.fromEntries(new FormData(form)) };
    draft.same = $('#cf-same').checked;
    customerDraft = draft;
    record.write({values:draft.values,same:draft.same,createKey:draft.createKey});
    info.hidden = false;
  }
  function updateState() {
    save.disabled = !!draft.busy;
    save.textContent = draft.busy ? 'Saving…' : 'Save customer';
    $('#discard-customer').disabled = !!draft.busy;
    error.hidden = !draft.error;
    error.textContent = draft.error || '';

  }
  form.inert = !!draft.busy;
  updateState();
  form.addEventListener('input', remember);
  form.addEventListener('change', remember);
  $('#discard-customer').onclick = () => {
    if (!confirm('Discard this customer draft?')) return;
    record.remove();
    customerDraft = null;
    newCustomer();
  };
  const fold=$('#pin-options');
  fold.ontoggle=()=>{
    if(!fold.open) return;
    const map=$('#new-cust-map'), fields=form.elements;
    Object.assign(map.dataset,{lat:fields.lat.value,lng:fields.lng.value,radius:fields.geofence_radius_m.value});
    mountPinMap(map, { addressOf: () => ({address:fields.address.value, city:fields.city.value,state:fields.state.value,zip:fields.zip.value}) });
    map._map?.invalidateSize();
  };
  if(form.elements.lat.value || form.elements.lng.value) fold.open=true;
  fold.addEventListener('invalid',()=>{fold.open=true;},true);
  bindAddressSuggest($('#cf'));
  const same = $('#cf-same'), svc = $('#cf-svc');
  const syncSame = () => { if (svc) svc.hidden = !(same && !same.checked); };
  same?.addEventListener('change', syncSame);
  syncSame();
  $('#cf').onsubmit = async e => {
    e.preventDefault();
    const f = e.target, b = formData(f), useSame = !same || same.checked;
    if (draft.busy) return;
    remember();
    if (!useSame && !String(b.svc_address || '').trim()) {
      draft.error = 'Enter the service street address.';
      updateState();
      form.elements.svc_address.focus();
      return;
    }
    draft.busy = true;
    draft.error = '';
    updateState();
    form.inert = true;
    const fromRequest = qs().get('return') === 'request';
    if (!draft.createKey) { draft.createKey = crypto.randomUUID(); record.write({values:draft.values,same:draft.same,createKey:draft.createKey}); }
    const body = { name: b.name, customer_type: b.customer_type, phone: b.phone, email: b.email, preferred_payment: b.preferred_payment, address: b.address, unit: b.unit, city: b.city, state: b.state || ME.business.state, zip: b.zip, notes: b.notes, lat: b.lat, lng: b.lng, geofence_radius_m: b.geofence_radius_m, idempotency_key: draft.createKey };
    try {
      if (!useSame) body.service_location = { address: b.svc_address, unit: b.svc_unit, city: b.svc_city, state: b.svc_state || ME.business.state, zip: b.svc_zip, label: b.svc_label };
      const c = await createCustomerGuarded(body, draft.createKey);
      record.remove();
      customerDraft = null;
      if (c.geocode_warning) toast(c.geocode_warning);
      const serviceId=!useSame && c.locations?.find(l=>Number(l.is_main)!==1)?.id;
      if (form.isConnected) location.hash = fromRequest ? `#/jobs/new?customer_id=${c.id}${serviceId?'&location_id='+serviceId:''}` : `#/customers/${c.id}${c.geocode_warning ? '?tab=places' : ''}`;
      else toast('Customer saved');
    } catch (er) {
      if (!er.handled) draft.error = 'Save unconfirmed. Check Customers before retrying. ' + er.message;
    } finally {
      draft.busy = false;
      form.inert = false;
      if (form.isConnected) {
        updateState();
        if (draft.error) error.focus();
      } else if ($('#cf')) newCustomer();
    }
  };
}
const TL_ICON = { job: '🔧', call: '📞', note: '📝', invoice: '🧾', payment: '💵', flag: '🚩', message: '💬', photo: '📷' };
async function customerDetail(id) {
  const _rt = ROUTE_GEN;
  const tab = qs().get('tab') || 'overview';
  const c = await api(`/customers/${id}/profile`);
  const fin = c.balance_owed !== undefined, P = `/customers/${id}`;
  const warr = e => e.warranty_end ? (e.warranty_active ? `<span class="chip ok">In warranty to ${e.warranty_end}</span>` : `<span class="chip">Warranty ended ${e.warranty_end}</span>`) : '';
  const hchip = e => `<span class="chip h-${e.health.hint}">${esc(e.health.text)}</span>`;
  const tabs = [['overview', 'Overview'], ['places', `Locations & equipment (${c.locations.length})`], ['people', `People (${c.contacts.length})`], ['attachments', `Attachments (${(c.attachments || []).length})`], ['timeline', 'Timeline']];
  const loc = (c.locations || [])[0] || {};
  const cTel = c.phone || c.billing_phone || '';
  const nav = customerNavigateChoice(c);
  const cMapsUrl = nav.maps;
  const mainAddress=c.locations?.find(l=>l.role==='main'||Number(l.is_main)===1);
  const billingLine=c.billing_address
    ? [withUnit(c.billing_address,c.billing_unit),c.billing_city,c.billing_state,c.billing_zip].filter(Boolean).join(', ')
    : mainAddress && [withUnit(mainAddress.address,mainAddress.unit),mainAddress.city,mainAddress.state,mainAddress.zip].filter(Boolean).join(', ');
  const header = `${c.do_not_service ? `<div class="banner dnsb">⛔ DO NOT SERVICE — ${esc(c.alert_note || 'Check with the office before scheduling.')}</div>` : c.alert_note ? `<div class="banner warnb">⚠️ ${esc(c.alert_note)}</div>` : ''}
    <div class="ph-cust-actions noprint">
      <button type="button" class="pact pact-call pact-contacts" data-cp-customer="${id}" aria-haspopup="dialog">${ico('call', 26)}<span>Contacts</span></button>
      ${cMapsUrl ? `<a class="pact" target="_blank" rel="noopener" href="${esc(cMapsUrl)}">${ico('navigate', 26)}<span>Navigate</span></a>` : `<button type="button" class="pact" disabled>${ico('navigate', 26)}<span>Navigate</span></button>`}
      <a class="pact" href="#/customers/${id}/all-notes">${ico('notes', 26)}<span>Notes</span></a>
      <a class="pact" href="#/customers/${id}?tab=places">${ico('equipment', 26)}<span>Equipment</span></a>
    </div>
    <div class="card prof"><div class="row"><div style="flex:1;min-width:0">${ipv(P, 'name', c.name, 'class="h1ip"')}
      <div class="row small" style="margin-top:6px">${ips(P, 'customer_type', c.customer_type, CTYPE)}${c.customer_type_source === 'inferred' ? ' <span class="chip" title="WEX did not send a type, so it was guessed from the name. Pick the right one here or in the next WEX import.">guessed</span>' : ''} ${c.member ? `<span class="tbadge member ppp" title="${esc(pppWindows(c.member))}">★ PPP · ${esc(c.member.plan_name)} · next visit ${esc(c.member.next_visit_due || 'n/a')}</span>` : '<span class="tbadge">No maintenance plan</span>'}
      <label class="inl">Payment method ${ips(P, 'preferred_payment', c.preferred_payment, PAYL, '—')}</label><label class="inl">Contact by ${ips(P, 'preferred_contact', c.preferred_contact, PCL, '—')}</label></div>
      <div class="small muted" style="margin-top:4px">💲 ${esc(c.pricing_hint)}</div>
      ${(cTel || c.email || (c.tags || []).length) ? `<div class="cp-contact">${cTel ? `<a class="cptel" href="tel:${esc(telDigits(cTel))}">📞 ${esc(cTel)}</a>` : ''}${c.email ? `<a class="cpmail" href="mailto:${esc(c.email)}">✉️ ${esc(c.email)}</a>` : ''}${(c.tags || []).map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div>` : ''}</div>
      <div class="cp-hactions"><a class="btn red big" href="#/jobs/new?customer_id=${id}">+ New Job</a>${cMapsUrl ? `<a class="btn ghost" target="_blank" rel="noopener" href="${esc(cMapsUrl)}">Navigate</a>` : ''}<button type="button" class="btn ghost cp-desk-btn" data-cp-customer="${id}" aria-haspopup="dialog">📞 Contacts</button><button type="button" class="btn ghost" id="cp-edit">Edit</button></div></div>
    <div class="cp-locations">
      <div><span>Billing address</span>${esc(billingLine || 'No billing address')}</div>
      <div><span>${nav.source==='job'?'Open job destination':'Navigation destination'}</span>${esc(nav.maps ? new URL(nav.maps).searchParams.get('destination') : 'No destination')}</div>
      <a href="#/customers/${id}?tab=places">Locations (${c.locations?.length || 0})</a>
    </div>
    <div class="kpis">${fin ? `<div class="kpi ${c.balance_owed > 0 ? 'bad' : ''}"><span>Balance owed</span><b>${money(c.balance_owed)}</b>${c.billed_through_pm_balance ? `<small>+ ${money(c.billed_through_pm_balance)} billed through them</small>` : ''}${c.overdue_invoices ? `<small class="od-note">Overdue ${money(c.overdue_balance)} · ${c.overdue_invoices} invoice${c.overdue_invoices === 1 ? '' : 's'}</small>` : ''}</div><div class="kpi"><span>Lifetime value</span><b>${money(c.lifetime_value)}</b><small>${c.payments_count} payments</small></div>` : ''}
      <div class="kpi"><span>Open requests</span><b>${c.open_requests.length}</b></div></div>
    <details class="editfold" id="cust-info-fold"><summary>Customer info, address, tags &amp; alert (edit)</summary>
    <div class="cust-info-edit">
    ${profileContactsHtml(c)}
    <div class="cif-row"><label class="cif"><span class="cif-l">Name</span>${ipv(P, 'name', c.name, 'data-reload="1"')}</label><label class="cif cif-type"><span class="cif-l">Type</span>${ips(P, 'customer_type', c.customer_type, CTYPE)}</label></div>
    <div class="cif-row"><label class="cif"><span class="cif-l">Phone</span>${ipv(P, 'phone', c.phone, 'type="tel" inputmode="tel" placeholder="Phone"')}</label><label class="cif"><span class="cif-l">Email</span>${ipv(P, 'email', c.email, 'type="email" placeholder="Email"')}</label></div>
    <div class="cif-row"><label class="cif"><span class="cif-l">Payment method</span>${ips(P, 'preferred_payment', c.preferred_payment, PAYL, 'Not sure')}</label></div>
    <div class="cif-row"><label class="cif cif-grow"><span class="cif-l">Tags</span>${ipv(P, 'tags', c.tags.join(', '), 'placeholder="comma, separated"')}</label><label class="cif-check"><input type="checkbox" class="ip" data-patch="${P}" data-f="do_not_service" data-reload="1" ${c.do_not_service ? 'checked' : ''}> Do not service</label></div>
    <div class="cif-addr-block" data-addr-suggest>
      <div class="cif-addr"><label class="cif cif-grow"><span class="cif-l">Main / billing address</span>${ipv(P, 'billing_address', c.billing_address, 'placeholder="Street" data-addr-field="street" autocomplete="off"')}</label><label class="cif cif-unit"><span class="cif-l">Unit</span>${ipv(P, 'billing_unit', c.billing_unit, 'placeholder="Apt / Unit / Ste #" size="8" data-addr-field="unit"')}</label></div>
      <div class="cif-csz"><label class="cif"><span class="cif-l cif-l-ph">City</span>${ipv(P, 'billing_city', c.billing_city, 'placeholder="City" size="10" data-addr-field="city" autocomplete="off"')}</label><label class="cif cif-st"><span class="cif-l cif-l-ph">State</span>${ipv(P, 'billing_state', c.billing_state, 'placeholder="ST" size="3" data-addr-field="state" autocomplete="off"')}</label><label class="cif cif-zip"><span class="cif-l cif-l-ph">ZIP</span>${ipv(P, 'billing_zip', c.billing_zip, 'placeholder="ZIP" size="6" data-addr-field="zip" autocomplete="off"')}</label></div>
    </div>
    ${(() => { const ph = extraPhones(c); return ph.length ? `<div class="cif-row"><span class="cif-l">Other phones</span><span class="cif-phones">${ph.map(p => `<a href="tel:${esc(p.number)}">${esc(p.label ? p.label + ' ' : '')}${esc(p.number)}</a>`).join(' · ')}</span></div>` : ''; })()}
    <div class="cif-row"><label class="cif cif-grow"><span class="cif-l">Notes</span><textarea class="ip" data-patch="${P}" data-f="notes" rows="3" placeholder="Add a customer note (saved to the customer record)">${esc(c.notes || '')}</textarea></label></div>
    <div class="cif-row cif-tax">${ME.role === 'admin' ? `<label class="cif-check"><input type="checkbox" class="ip" data-patch="${P}" data-f="tax_exempt" data-reload="1" ${c.tax_exempt ? 'checked' : ''}> Tax exempt</label>` : `<span class="cif-check"><span class="cif-l">Tax exempt</span> <span>${c.tax_exempt ? 'Yes' : 'No'}</span></span>`}
      <label class="cif cif-managed"><span class="cif-l">Managed by (customer #)</span><input class="ip" data-patch="${P}" data-f="managed_by" data-reload="1" value="${c.managed_by || ''}" size="4" placeholder="id"></label>
      <label class="cif-check"><input type="checkbox" class="ip" data-patch="${P}" data-f="bill_to_managed" data-reload="1" ${c.bill_to_managed ? 'checked' : ''}> Bill the property manager</label></div>
    <div class="cif-row"><label class="cif cif-grow"><span class="cif-l">Alert</span>${ipv(P, 'alert_note', c.alert_note, 'placeholder="Shows as a banner (gate rules, call-ahead, past due…)" data-reload="1"')}</label></div>
    </div></details></div>
    <div class="history-card">${historyFold(c.history)}</div>
`;
  if (!setApp(header + '<div id="profbody"></div>', _rt)) return;
  wireProfileContacts(c);
  $('#cp-edit')?.addEventListener('click', () => { const f = $('#cust-info-fold'); if (f) { f.open = true; f.scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
  const jobRow = j => `<div class="oreq">${jn(j)} ${typeLbl(j)} <a href="#/jobs/${j.id}">${esc(j.summary)}</a> ${pill(j.status)} ${jobCountsHtml(j)} <span class="small muted">${j.scheduled_start ? j.scheduled_start.replace('T', ' ') : 'In the Service Queue'}</span></div>`;
  const fill = {};
  fill.overview = async body => {
    const pm = c.manager, props = c.managed_customers;
    const requests = [...c.open_requests].sort((a, b) => compareJobs(a, b, 'desc'));
    body.innerHTML = `<div class="grid g2"><div>
      <div class="card"><h2>Open requests (${requests.length})</h2>${requests.map(jobRow).join('') || '<p class="muted">No open requests</p>'}<p class="small muted">Several open requests are fine. Scheduling one converts that same request.</p></div>
      <div class="card"><h2>Maintenance plan &amp; next visit</h2>${customerPlanCards(c.agreements)}${!c.agreements.some(g => planState(g) === 'active') && ME?.role === 'admin' ? pppForm({ customerId: c.id }) : ''}</div>
      </div>
      <div>${pm || props.length || c.customer_type === 'property_manager' ? `<div class="card"><h2>Property management</h2>
        ${pm ? `<p>Managed by <a href="#/customers/${pm.id}"><b>${esc(pm.name)}</b></a> · ${esc(pm.phone || '')}</p>` : ''}
        <label class="inl">Managed by (customer #) <input class="ip" data-patch="${P}" data-f="managed_by" data-reload="1" value="${c.managed_by || ''}" size="4" placeholder="id"></label>
        <label class="inl"><input type="checkbox" class="ip" data-patch="${P}" data-f="bill_to_managed" data-reload="1" ${c.bill_to_managed ? 'checked' : ''}> Bill the property manager</label>
        ${props.length ? `<h3 style="margin-top:12px">Managed properties &amp; tenants</h3>
          <table class="sl"><tr><th>Property / owner</th><th>Tenants & on-site</th><th>Open</th><th>Bill to</th></tr>
          ${props.map(m => { const sub = m.locations.map(l => locationPropertyName(l.label, l.address) || l.address || '').filter(Boolean).join(', '); const nm = m.name.replace('Demo – ', ''); return `<tr><td data-label="Property / owner"><a href="#/customers/${m.id}"><b>${esc(nm)}</b></a>${sub && sub.trim().toLowerCase() !== nm.trim().toLowerCase() ? `<div class="small muted">${esc(sub)}</div>` : ''}</td><td data-label="Tenants & on-site" class="small">${m.tenants.map(x => `${esc(x.name)} ${x.phone ? `<a href="tel:${esc(x.phone)}">${esc(x.phone)}</a>` : ''}`).join('<br>') || '<span class="muted">—</span>'}</td><td data-label="Open">${m.open_jobs}</td><td data-label="Bill to">${m.bill_to_managed ? 'Property manager' : 'Owner'}</td></tr>`; }).join('')}</table>` : ''}</div>` : ''}
      <div class="card"><h2>Custom fields</h2>${Object.entries(c.custom_fields).map(([k, v]) => `<div class="cfr"><span class="muted">${esc(k)}</span> <input class="ip" data-patch="${P}" data-cf="${esc(k)}" data-reload="1" value="${esc(v)}"></div>`).join('') || '<p class="muted">None yet</p>'}
        <form id="cfa" class="row"><input name="k" placeholder="Field name (e.g. PO number)" required><input name="v" placeholder="Value"><button class="btn sm">Add field</button></form></div></div></div>`;
    $('#cfa').onsubmit = async e => { e.preventDefault(); await patch(P, { custom_fields: { [e.target.k.value.trim()]: e.target.v.value } }); route(); };
  };
  fill.cnotes = async body => {
    const r = await api(`${P}/all-notes?kind=customer`);
    const items = r.items || [];
    body.innerHTML = `<div class="card notecard"><div class="nc-head">${tag('custnote')}<h2>Customer notes</h2></div>
      <p class="small muted">These stay with this customer and show on every job. Gate and lockbox codes live on each location.</p>
      <form id="cnote" class="notef"><input name="body" placeholder="Add a customer note…" required><button class="btn red">Add note</button></form>
      <div class="nlist">${items.map(n => `<div class="nitem k-customer"><div class="ni-top">${noteTag(n)}${noteActions(n)}</div>${xp(n.body)}<div class="small muted">${fmtAt(n.at)} · ${esc(whoIs(n.author))}${noteEdited(n)}</div></div>`).join('') || '<p class="muted">No customer notes yet.</p>'}</div></div>`;
    bindDraftNote($('#cnote'), `${P}/notes`);
    bindNoteActions(body, route);
  };
  fill.places = async body => {
    // CB-122: each location is a compact card; its equipment is nested directly under it.
    const isMain = l => l.role === 'main' || Number(l.is_main) === 1;
    const tel = p => esc(telDigits(p));
    const eqFields = e => `<div class="f2">${[['brand', 'Brand'], ['model', 'Model'], ['serial', 'Serial'], ['install_date', 'Installed'], ['warranty_end', 'Warranty ends'], ['filter_size', 'Filter size'], ['refrigerant', 'Refrigerant'], ['tonnage', 'Tons']].map(([f, t]) => `<label>${t}${ipv(`/equipment/${e.id}`, f, e[f], f.endsWith('date') || f === 'warranty_end' ? 'type="date"' : '')}</label>`).join('')}</div>`;
    const eqCard = e => `<div class="eq cpe ${e.health.hint}" data-eq="${e.id}">
        <div class="cpe-top"><b class="cpe-type">${esc(e.label || e.unit_type)}</b>${e.label && e.unit_type ? `<span class="muted small">${esc(e.unit_type)}</span>` : ''}<span class="muted cpe-bm">${esc([e.brand, e.model].filter(Boolean).join(' '))}</span></div>
        <div class="cpe-meta small">${e.serial ? `<span>S/N ${esc(e.serial)}</span>` : ''}${e.install_date ? `<span>Installed ${esc(e.install_date)}</span>` : ''}${e.location_in_building ? `<span>📍 ${esc(e.location_in_building)}</span>` : ''}</div>
        <div class="cpe-chips">${hchip(e)}${warr(e)}${e.confined_space ? '<span class="chip">Confined space</span>' : ''}${e.status_label ? `<span class="chip">${esc(e.status_label)}</span>` : ''}</div>
        <details class="cpe-edit"><summary class="btn ghost sm">Details &amp; edit</summary>
        <div class="row small cpe-bm2"><b>${esc(e.unit_type)}</b> <span class="muted">${esc(e.brand || '')} ${esc(e.model || '')}</span></div>
        ${eqFields(e)}
        <div class="photos">${e.photos.map(p => `<span class="ph" title="${esc(p.note || '')}">📷 ${esc(p.kind)}<small>${esc(p.filename || '')}</small></span>`).join('') || '<span class="small muted">No nameplate photo yet (tech adds one from the job)</span>'}</div>
        <details><summary class="small">Service history (${e.history.length})</summary>${e.history.map(h => `<div class="small"><a href="#/jobs/${h.id}">#${h.job_no}</a> ${esc(h.date)} · ${esc(h.summary)}</div>`).join('') || '<div class="small muted">Nothing recorded</div>'}</details>
        ${e.warranty_text ? `<div class="small muted">Warranty: ${esc(e.warranty_text)}</div>` : ''}
        ${e.data_tag_notes ? `<div class="small muted">Data tag: ${esc(e.data_tag_notes)}</div>` : ''}
        ${e.notes ? `<div class="small muted">${esc(e.notes)}</div>` : ''}<details data-eqfiles="${e.id}"><summary class="small">Files &amp; attachments</summary><div class="eqf-host"></div></details></details></div>`;
    const addEq = l => `<details class="cpe-add"><summary class="btn ghost sm">+ Add equipment</summary><form class="f eqf" data-loc="${l.id}" style="margin-top:8px"><label>Type<input name="unit_type" required placeholder="Heat pump"></label><label>Brand<input name="brand"></label><label>Model<input name="model"></label><label>Serial<input name="serial"></label><label>Installed<input name="install_date" type="date"></label><label>Warranty ends<input name="warranty_end" type="date"></label><label>Filter size<input name="filter_size"></label><label>Refrigerant<input name="refrigerant"></label><div><button class="btn red">Add unit</button></div></form></details>`;
    const locIds = new Set(c.locations.map(l => l.id));
    const locCard = l => {
      const eqs = l.equipment || [];
      const addr = [withUnit(l.address, l.unit), l.city, [l.state, l.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      const meta = [];
      if (l.access_code) meta.push(`<span class="cpl-m">🔑 ${esc(l.access_code)}</span>`);
      if (l.gate_code) meta.push(`<span class="cpl-m">Gate ${esc(l.gate_code)}</span>`);
      if (l.access_notes) meta.push(`<span class="cpl-m">📝 ${esc(l.access_notes)}</span>`);
      const ppl = (l.contacts || []).map(x => `<span class="cpl-p">${esc(x.name)} <span class="muted">(${esc(ROLE[x.role] || x.role)})</span>${x.phone ? ` <a class="cptel" href="tel:${tel(x.phone)}">${esc(x.phone)}</a>` : ''}</span>`).join('');
      return `<div class="card loc cpl" data-loc="${l.id}">
      <div class="cpl-head"><div class="cpl-title"><div class="cpl-name">${esc(locationPropertyName(l.label, l.address) || l.address || 'Location')}</div><div class="small muted cpl-addr">${esc(addr)}</div></div>
        <div class="cpl-badges">${isMain(l) ? '<span class="chip cpl-mainchip">★ Main / Primary</span>' : '<span class="chip">Service location</span>'}${l.property_type ? `<span class="chip">${esc(l.property_type)}</span>` : ''}${l.open_jobs.length ? `<span class="chip warn">${l.open_jobs.length} open job(s)</span>` : ''}</div></div>
      ${meta.length || ppl ? `<div class="cpl-info">${meta.join('')}${ppl ? `<span class="cpl-m cpl-people"><b>On site:</b> ${ppl}</span>` : ''}</div>` : ''}
      <div class="cpl-actions"><a class="btn ghost sm" href="#/jobs/new?customer_id=${c.id}&amp;location_id=${isMain(l) ? 'main' : l.id}">+ New Job here</a>${addr ? `<a class="btn ghost sm" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&amp;destination=${encodeURIComponent(addr)}">Navigate</a>` : ''}
        <details class="cpl-edit"><summary class="btn ghost sm">Edit location</summary><div class="cpl-editbody">
          <label class="cpl-lab">Property name${ipv(`/locations/${l.id}`, 'label', locationPropertyName(l.label, l.address), 'class="ip" placeholder="e.g. Sunset Villas"')}</label>
          ${isMain(l) ? `<div class="cpl-ro-addr"><span class="cpl-lab-t">Main / billing address</span><div class="cpl-ro-val">${esc(addr || 'No address on file')}</div><button type="button" class="btn ghost sm cpl-editcust">Edit in Customer info</button><div class="small muted">The main address is the billing address, edited once in Customer info.</div></div>` : ''}
          <div class="f">${isMain(l) ? '' : addrGridHtml({ ipvPath: `/locations/${l.id}`, values: { street: l.address, unit: l.unit, city: l.city || ME.business.city, state: l.state || ME.business.state, zip: l.zip } })}${[['access_code', '🔑 Access code (gate / lockbox)'], ['gate_code', 'Gate code'], ['access_notes', 'Access notes'], ['property_type', 'Property type']].map(([f, t]) => `<label>${t}${ipv(`/locations/${l.id}`, f, l[f])}</label>`).join('')}</div>
        </div></details></div>
      <div class="cpl-eq"><div class="cpl-eq-h"><b>Equipment (${eqs.length})</b>${addEq(l)}</div>
        ${eqs.length ? `<div class="eqgrid cpe-grid">${eqs.map(eqCard).join('')}</div>` : '<p class="muted small cpl-none">No equipment recorded at this location</p>'}</div>
    </div>`;
    };
    const unassigned = (c.equipment || []).filter(e => !e.location_id || !locIds.has(e.location_id));
    body.innerHTML = `<p class="small muted">The main address is the billing address at the top of this profile. Service locations are extra properties we go to. Scheduling a job at one does not change the main address.</p>` + (() => { const mains = c.locations.filter(isMain), rest = c.locations.filter(l => !isMain(l));
      return (mains.length ? `<div class="cpl-subh cpl-subh-main">Main location</div><div class="cpl-list cpl-main-list">${mains.map(locCard).join('')}</div>` : '') +
        (rest.length ? `${mains.length ? `<div class="cpl-subh">Service locations (${rest.length})</div>` : ''}` + `<div class="cpl-list">${rest.map(locCard).join('')}</div>` : ''); })() + +
      (unassigned.length ? `<div class="card loc cpl cpl-unassigned"><div class="cpl-head"><div class="cpl-title"><div class="cpl-name">Unassigned equipment</div><div class="small muted">Not linked to a location yet</div></div></div><div class="cpl-eq"><div class="eqgrid cpe-grid">${unassigned.map(eqCard).join('')}</div></div></div>` : '') +
      `<details class="card cpl-newloc"><summary><b>+ Add service location</b></summary><form class="f" id="lf" style="margin-top:8px"><label>Property name<input name="label" placeholder="e.g. Sunset Villas"></label>${addrGridHtml({ streetRequired: true, values: { city: ME.business.city, state: ME.business.state } })}<label>Access code<input name="access_code"></label>
      <div><button class="btn red">Add location</button></div></form></details>`;
    body.querySelectorAll('.cpl-editcust').forEach(b => b.onclick = () => { const f = $('#cust-info-fold'); if (!f) return; f.open = true; f.scrollIntoView({ behavior: 'smooth', block: 'start' }); const inp = f.querySelector('[data-f="billing_address"]'); if (inp) setTimeout(() => { try { inp.focus({ preventScroll: true }); } catch (e) {} }, 350); });
    const lf = $('#lf');
    if (lf) {
      lf.onsubmit = async e => { e.preventDefault(); try { const r = await post(`${P}/locations`, formData(e.target)); if (r.geocode_warning) toast(r.geocode_warning); route(); } catch (er) { toast(er.message); } };
    }
    document.querySelectorAll('[data-eqfiles]').forEach(d => d.addEventListener('toggle', () => { if (d.open && !d.dataset.loaded) { d.dataset.loaded = 1; filesPanel(d.querySelector('.eqf-host'), { equipment_id: d.dataset.eqfiles }, { title: 'Files' }); } }));
    document.querySelectorAll('form.eqf').forEach(f => f.onsubmit = async e => { e.preventDefault(); await post(`/locations/${f.dataset.loc}/equipment`, formData(f)); route(); });
  };
  fill.people = async body => {
    body.innerHTML = `<div class="card"><h2>People</h2><table class="sl"><tr><th>Name</th><th>Role</th><th>Phone</th><th>Email</th><th>Prefers</th><th>Location</th></tr>${c.contacts.map(x => `<tr><td data-label="Name">${ipv(`/contacts/${x.id}`, 'name', x.name)}</td><td data-label="Role">${ips(`/contacts/${x.id}`, 'role', x.role, ROLE)}${x.role_label && x.role_label.toLowerCase() !== (ROLE[x.role] || '').toLowerCase() ? `<div class="small muted">WEX: ${esc(x.role_label)}</div>` : ''}</td><td data-label="Phone">${ipv(`/contacts/${x.id}`, 'phone', x.phone)}${extraPhones(x).map(p => `<div class="small"><a href="tel:${esc(p.number)}">${esc(p.label ? p.label + ' ' : '')}${esc(p.number)}</a></div>`).join('')}</td><td data-label="Email">${ipv(`/contacts/${x.id}`, 'email', x.email)}</td><td data-label="Prefers">${ips(`/contacts/${x.id}`, 'preferred_contact', x.preferred_contact, PCL, '—')}</td><td data-label="Location" class="small">${esc((lf => lf ? (locationPropertyName(lf.label, lf.address) || withUnit(lf.address, lf.unit) || 'Location') : 'Whole account')(c.locations.find(l => l.id === x.location_id)))}</td></tr>`).join('') || '<tr><td colspan=6 class="muted">No standing contacts</td></tr>'}</table></div>
      <div class="card"><h3>Add a person</h3><form class="f" id="pf"><label>Name<input name="name" required></label><label>Role<select name="role">${optList(ROLE, 'tenant')}</select></label><label>Phone<input name="phone"></label><label>Email<input name="email"></label>
        <label>Prefers<select name="preferred_contact">${optList(PCL, '', '—')}</select></label><label>Location<select name="location_id"><option value="">Whole account</option>${c.locations.map(l => `<option value="${l.id}">${esc(locationPropertyName(l.label, l.address) || withUnit(l.address, l.unit) || 'Location')}</option>`).join('')}</select></label><div><button class="btn red">Add person</button></div></form></div>`;
    $('#pf').onsubmit = async e => { e.preventDefault(); const b = formData(e.target); if (b.location_id) b.location_id = +b.location_id; await post(`${P}/contacts`, b); route(); };
  };
  fill.attachments = async body => {
    body.innerHTML = `<div class="card" id="r3-cfiles"></div>`; await customerFiles($('#r3-cfiles'), id);
  };
  fill.timeline = async body => {
    const types = (qs().get('types') || '').split(',').filter(Boolean), tq = qs().get('q') || '';
    const all = ['job', 'call', 'note', 'invoice', 'payment', 'flag', 'message', 'photo'];
    const ev = await api(`${P}/timeline?${types.length ? 'types=' + types.join(',') + '&' : ''}q=${encodeURIComponent(tq)}`);
    const link = k => { const on = types.includes(k) ? types.filter(x => x !== k) : [...types, k]; return `#/customers/${id}?open=timeline&types=${on.join(',')}&q=${encodeURIComponent(tq)}`; };
    body.innerHTML = `<div class="card"><details><summary class="btn ghost sm">📞 Log a call or text</summary><form id="clog" class="f" style="margin-top:8px">
      <label>What<select name="channel"><option value="call">Phone call</option><option value="text">Text message</option></select></label>
      <label>Direction<select name="direction"><option value="in">Customer contacted us</option><option value="out">We contacted them</option></select></label>
      <label style="grid-column:1/-1">What was said or decided<textarea name="body" required></textarea></label>
      <label>Job (optional)<select name="job_id"><option value="">Not about one job</option>${c.open_requests.map(j => `<option value="${j.id}">${j.job_no || ''} ${esc(j.summary)}</option>`).join('')}</select></label>
      <div><button class="btn red">Save to timeline</button></div></form></details></div>
    <div class="card"><div class="row" style="margin-bottom:10px">${all.map(k => `<a class="qchip ${types.includes(k) ? 'on' : ''}" href="${link(k)}">${TL_ICON[k]} ${k}</a>`).join('')}<span class="sp"></span><form id="tq" class="row"><input name="q" value="${esc(tq)}" placeholder="Search timeline"><button class="btn sm">Go</button></form></div>
      ${ev.map(e => `<div class="tl t-${e.type}"><span class="ti">${TL_ICON[e.type]}</span><div><div><b>${esc(e.title)}</b> ${e.job_no ? `<a class="jn" href="#/jobs/${e.job_id}">#${e.job_no}</a>` : ''}${e.flagged ? ' 🚩' : ''}</div>${e.body ? `<div class="small">${esc(e.body)}</div>` : ''}<div class="small muted">${esc(String(e.at).replace('T', ' ').slice(0, 16))}${e.by ? ' · ' + esc(e.by) : ''}</div></div></div>`).join('') || '<p class="muted">Nothing matches</p>'}</div>`;
    $('#clog').onsubmit = async e => { e.preventDefault(); const b = formData(e.target); if (b.job_id) b.job_id = +b.job_id; try { await post(`${P}/messages`, b); toast('Logged'); route(); } catch (er) { toast(er.message); } };
    $('#tq').onsubmit = e => { e.preventDefault(); location.hash = `#/customers/${id}?open=timeline&types=${types.join(',')}&q=${encodeURIComponent(e.target.q.value)}`; };
  };
  await profileSections(c, id, P, fill, fin);
  bindInline(document, route);
}


// ---------------- Sign in (office password) ----------------
async function signInPage() {
  const _rt = ROUTE_GEN;
  if (ME && (ME.auth === 'session' || ME.auth === 'access' || ME.auth === 'dev')) { location.hash = '#/'; return; }
  if (!setApp(`<div class="card signin">
    <div class="signin-brand"><img src="${BASE}/${BRAND.logo}" alt="${esc(BRAND.companyName)}"></div>
    <h1>Employee access only</h1>
    <p class="signin-lede">This sign-in is for ${esc(BRAND.companyName)} staff.</p>
    <form id="si" class="f1">
      <label>Username<input name="username" autocomplete="username" autofocus></label>
      <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
      <button class="btn red big">Sign in</button>
      <div id="sierr" class="small" role="alert"></div>
    </form>
    <p class="muted small">Use the username and password your office admin set.</p>
  </div>`, _rt)) return;
  $('#si')?.addEventListener('submit', async e => {
    e.preventDefault(); const err = $('#sierr'); err.textContent = '';
    try {
      const body = { username: e.target.username.value.trim(), password: e.target.password.value };
      if (!body.username) delete body.username;
      const r = await fetch(BASE + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error?.message || r.statusText);
      await clearCaches();
      location.href = (BASE || '') + '/#/';
      location.reload();
    } catch (er) { err.textContent = er.message; err.style.color = '#c0392b'; }
  });
}

// ---------------- Users & techs (admin) ----------------
const SKILL_LIST = ['repair', 'maintenance', 'install', 'swamp_cooler', 'water_heater', 'emergency', 'commercial'];
async function usersPage() {
  const _rt = ROUTE_GEN;
  const users = [...await api('/users')].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const SK = ['repair', 'maintenance', 'install', 'swamp_cooler', 'water_heater', 'emergency', 'commercial'];
  const row = u => `<tr data-u="${u.id}" class="${u.active ? '' : 'inactive'}"><td data-label="Photo" class="photo-cell">${avatar(u, 'lg')}<label class="btn ghost sm">${u.has_photo ? 'Change' : 'Add photo'}<input type="file" accept="image/*" data-photo="${u.id}" hidden></label>${u.has_photo ? `<button type="button" class="btn ghost sm" data-delphoto="${u.id}">Remove</button>` : ''}</td>
    <td data-label="Name"><input name="name" value="${esc(u.name)}"></td><td data-label="WEX id"><input name="wex_id" value="${esc(u.wex_id || '')}" placeholder="WEX id" size="8" title="Matches this person to WEX techs on import. Leave blank to match by name or nickname."></td><td data-label="Nickname"><input name="nickname" value="${esc(u.nickname || '')}" placeholder="e.g. Sam" maxlength="40" title="Shown on the schedule, with the last initial, instead of a truncated full name"></td><td data-label="Email"><input name="email" type="email" value="${esc(u.email)}"></td>
    <td data-label="Username"><input name="username" value="${esc(u.username || '')}" autocomplete="off" placeholder="username"></td>
    <td data-label="Password"><input name="password" type="password" autocomplete="new-password" placeholder="${u.has_password ? 'Leave blank to keep' : 'Set a password'}"></td>
    <td data-label="Role"><select name="role"><option ${u.role === 'admin' ? 'selected' : ''}>admin</option><option ${u.role === 'tech' ? 'selected' : ''}>tech</option></select></td>
    <td data-label="Phone"><input name="phone" value="${esc(u.phone || '')}"></td>
    <td data-label="Skills">${SK.map(s => `<label class="inl"><input type="checkbox" name="skill" value="${s}" ${(u.skills || '').split(',').includes(s) ? 'checked' : ''}> ${s.replace(/_/g, ' ')}</label>`).join(' ')}</td>
    <td data-label="On schedule" class="center"><input type="checkbox" name="on_schedule" ${u.on_schedule ? 'checked' : ''} title="Works in the field / show on the schedule"></td>
    <td data-label="Active"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}></td>
    <td><button class="btn sm" data-save="${u.id}">Save</button></td></tr>`;
  if (!setApp(`<div class="row"><h1>Users &amp; techs</h1></div>
    <p class="muted small">Each employee needs a <b>username</b> and a <b>password</b> (set or reset here; the password is never shown again). An optional <b>nickname</b> is what the schedule shows (for example Sam T.), with the full name on hover or tap. Tick <b>Works in the field / show on the schedule</b> for anyone who should get a column on the Schedule (techs are on by default; an office admin can be turned on too). Each person can have a profile photo, cropped to a circle. The photo (or initials if there isn’t one) shows on the schedule, job cards, and the My schedule picker.</p>
    <div class="card"><table class="sl users-tbl"><tr><th>Photo</th><th>Name</th><th>WEX id</th><th>Nickname</th><th>Email</th><th>Username</th><th>Password</th><th>Role</th><th>Phone</th><th>Skills</th><th>On schedule</th><th>Active</th><th></th></tr>${users.map(row).join('')}</table></div>
    <details class="card"><summary>Add a user</summary><form id="nu" class="f">
      <label>Name<input name="name" required></label><label>WEX id<input name="wex_id" placeholder="optional"></label><label>Nickname<input name="nickname" placeholder="e.g. Sam" maxlength="40"></label><label>Email<input name="email" type="email" required></label>
      <label>Username<input name="username" required autocomplete="off" placeholder="e.g. jsmith"></label>
      <label>Password<input name="password" type="password" required autocomplete="new-password" minlength="8"></label>
      <label>Role<select name="role"><option value="tech">tech</option><option value="admin">admin</option></select></label>
      <label>Phone<input name="phone"></label>
      <div>Skills ${SK.map(s => `<label class="inl"><input type="checkbox" name="skill" value="${s}"> ${s.replace(/_/g, ' ')}</label>`).join(' ')}</div>
      <label class="inl"><input type="checkbox" name="on_schedule" id="nu-sched" checked> Works in the field / show on the schedule</label>
      <div><button class="btn red">Add</button></div></form></details>`, _rt)) return;
  document.querySelectorAll('[data-save]').forEach(b => b.onclick = async () => {
    const tr = b.closest('tr'); const g = n => tr.querySelector(`[name=${n}]`);
    try { const body = { name: g('name').value, wex_id: g('wex_id').value.trim(), nickname: g('nickname').value.trim(), email: g('email').value, username: g('username').value.trim(), role: g('role').value, phone: g('phone').value, on_schedule: g('on_schedule').checked, truck_id: 0, active: g('active').checked,
      skills: [...tr.querySelectorAll('[name=skill]:checked')].map(x => x.value).join(',') };
      if (g('password').value) body.password = g('password').value;
      await patch(`/users/${b.dataset.save}`, body); TECHS = null; toast('Saved'); usersPage(); } catch (er) { toast(er.message); }
  });
    $('#nu [name=role]')?.addEventListener('change', e => { const box = $('#nu-sched'); if (box && !box.dataset.touched) box.checked = e.target.value === 'tech'; });
  $('#nu-sched')?.addEventListener('change', () => { if ($('#nu-sched')) $('#nu-sched').dataset.touched = '1'; });
  $('#nu').onsubmit = async e => { e.preventDefault(); const b = formData(e.target); b.skills = [...e.target.querySelectorAll('[name=skill]:checked')].map(x => x.value).join(','); b.on_schedule = !!e.target.on_schedule?.checked; try { await post('/users', b); TECHS = null; toast('Added'); usersPage(); } catch (er) { toast(er.message); } };
  document.querySelectorAll('[data-photo]').forEach(inp => inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const blob = await cropCircle(f);
      const fd = new FormData(); fd.append('photo', blob, 'photo.jpg');
      const headers = {}; if (localStorage.devUser) headers['X-Dev-User'] = localStorage.devUser;
      const r = await fetch(BASE + `/api/photos/user/${inp.dataset.photo}`, { method: 'POST', body: fd, headers });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error?.message || d.error || r.statusText);
      TECHS = null; toast('Photo saved'); usersPage();
    } catch (er) { toast(er.message); }
  });
  document.querySelectorAll('[data-delphoto]').forEach(b => b.onclick = async () => {
    if (!await sureDialog({ message: 'This will remove this photo. Initials will show instead.', ok: 'Remove photo' })) return;
    const headers = {}; if (localStorage.devUser) headers['X-Dev-User'] = localStorage.devUser;
    const r = await fetch(BASE + `/api/photos/user/${b.dataset.delphoto}`, { method: 'DELETE', headers });
    if (!r.ok) { toast('Could not remove photo'); return; }
    TECHS = null; toast('Photo removed'); usersPage();
  });
}

async function trucksPage() {
  const _rt = ROUTE_GEN;
  if (ME.role !== 'admin') { if (!setApp('<div class="card">Office only.</div>', _rt)) return; return; }
  const [trucks, users] = await Promise.all([api('/trucks'), api('/users')]);
  const techsOnly = users.filter(u => u.active && (u.role === 'tech' || u.on_schedule));
  trucks.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  if (!setApp(`<div class="row"><h1>Trucks</h1><span class="sp"></span>${ME.operations_modules?.inventory!==false?'<a class="btn blue" href="#/inventory">Fleet inventory</a>':''}<a class="btn ghost" href="#/users">Users &amp; techs</a></div>
    <div class="card ut-wrap"><table class="sl tt"><tr><th>Name</th><th>Reveal vehicle number</th><th>Plate</th><th>Assigned tech</th><th>Active</th><th></th></tr>${trucks.map(t => `<tr data-t="${t.id}">
      <td data-label="Name"><input name="name" value="${esc(t.name)}"></td><td data-label="Reveal vehicle #"><input name="vehicle_no" value="${esc(t.vehicle_no || '')}" placeholder="as shown in Verizon Reveal"></td>
      <td data-label="Plate"><input name="plate" value="${esc(t.plate || '')}"></td>
      <td data-label="Tech"><select name="tech_id"><option value="">Nobody</option>${techsOnly.map(u => `<option value="${u.id}" ${u.id === t.tech_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></td>
      <td data-label="Active"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}></td><td><button class="btn sm" data-save="${t.id}">Save</button>${ME.operations_modules?.inventory!==false?` <a class="btn ghost sm" href="#/inventory?truck=${t.id}">Stock</a>`:String()}</td></tr>`).join('')}</table>
    <p class="small muted">The Reveal vehicle number must match the vehicle name in Verizon Reveal so positions land on the right truck.</p></div>
    <details class="card"><summary><b>+ Add a truck</b></summary><form id="nt" class="f" style="margin-top:8px"><label>Name<input name="name" required></label><label>Reveal vehicle number<input name="vehicle_no"></label><label>Plate<input name="plate"></label>
      <label>Tech<select name="tech_id"><option value="">Nobody</option>${techsOnly.map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></label><div><button class="btn red">Add truck</button></div></form></details>`, _rt)) return;
  document.querySelectorAll('[data-save]').forEach(b => b.onclick = async () => {
    const tr = b.closest('tr'), g = n => tr.querySelector(`[name=${n}]`);
    try { await patch(`/trucks/${b.dataset.save}`, { name: g('name').value, vehicle_no: g('vehicle_no').value, plate: g('plate').value, tech_id: g('tech_id').value ? +g('tech_id').value : 0, active: g('active').checked }); TECHS = null; toast('Saved'); trucksPage(); } catch (er) { toast(er.message); }
  });
  $('#nt').onsubmit = async e => { e.preventDefault(); const b = formData(e.target); if (b.tech_id) b.tech_id = +b.tech_id; try { await post('/trucks', b); toast('Added'); trucksPage(); } catch (er) { toast(er.message); } };
}

// ---------------- Money (admin, read-only reporting; QuickBooks is the official books) ----------------
const monthLabel = m => { const [y, mo] = m.split('-'); return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+mo - 1] + ' ' + y; };
async function moneyPage() {
  const _rt = ROUTE_GEN;
  if (ME.role !== 'admin') { if (!setApp('<div class="card">The Money view is for the office.</div>', _rt)) return; return; }
  const p = qs(), range = p.get('range') || (p.get('from') ? 'custom' : 'this_month');
  const qsr = range === 'custom' ? `from=${p.get('from') || ''}&to=${p.get('to') || ''}` : `range=${range}`;
  const r = await api(`/money/summary?${qsr}&terms_days=${+p.get('terms') || 0}`).catch(e => {
    if (e.message === 'from must be on or before to') e.message = 'The start date must be on or before the end date.';
    else if (e.message === 'from and to must be YYYY-MM-DD') e.message = 'Please choose a valid start date and end date.';
    throw e;
  });
  const bucket = p.get('bucket') || '';
  const agingLc = listControl({ key: 'money-aging', route, options: [
    ['default', 'Default order'], ['total_desc', 'Balance high→low', c => +c.total, 'desc'], ['total_asc', 'Balance low→high', c => +c.total],
    ['customer', 'Customer A–Z', c => c.customer], ['invoices', 'Most invoices', c => c.invoices.length, 'desc']
  ] });
  const salesLc = listControl({ key: 'money-sales', route, options: [
    ['default', 'Default order'], ['name', 'Name A–Z', o => o.key], ['total_desc', 'Total high→low', o => +o.total, 'desc'],
    ['total_asc', 'Total low→high', o => +o.total], ['invoices', 'Most invoices', o => +o.invoices, 'desc']
  ] });
  r.aging.customers = agingLc.apply(r.aging.customers);
  const t = r.totals, a = r.aging, B = [['current', 'Current'], ['d1_30', '1-30'], ['d31_60', '31-60'], ['d61_90', '61-90'], ['d90_plus', '90+']];
  const csvLink = (tbl, n = 'CSV') => `<a class="btn ghost sm" href="${BASE}/api/v1/money/csv?table=${tbl}&${qsr}" download>⬇ ${n}</a>`;
  const salesTbl = (k, title, tbl) => `<div class="card"><div class="row"><h2>${title}</h2><span class="sp"></span>${csvLink(tbl)}</div>${k === 'by_month' ? '' : salesLc.html()}<table class="sl"><tr><th>${k === 'by_month' ? 'Month' : k === 'by_tech' ? 'Tech' : 'Job type'}</th><th class="right">Invoices</th><th class="right">Sales (before tax)</th><th class="right">Tax</th><th class="right">Total</th></tr>
    ${(k === 'by_month' ? r.sales[k] : salesLc.apply(r.sales[k])).map(o => `<tr><td data-label="${title}">${esc(k === 'by_month' ? monthLabel(o.key) : o.key)}</td><td class="right" data-label="Invoices">${o.invoices}</td><td class="right" data-label="Sales">${money(o.sales)}</td><td class="right" data-label="Tax">${money(o.tax)}</td><td class="right" data-label="Total">${money(o.total)}</td></tr>`).join('') || '<tr><td colspan=5 class="muted">No invoices for the selected dates.</td></tr>'}</table></div>`;
  if (!setApp(`<div class="integ integ-wide money-page">
  <div class="integ-head">
    <div><h1>Money</h1><p class="integ-lead">See what was invoiced and collected in this app, who still owes, and sales tax. Download a spreadsheet of any table. <a href="#/quickbooks">QuickBooks</a> stays the official books.</p></div>
    <span class="integ-status is-off">Reporting only</span>
  </div>
  <ol class="integ-steps">
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">1</span><div class="integ-step-t">
        <h2>Choose the dates</h2>
        <p class="muted">Totals, sales, and payments are for the dates you select. Unpaid balances show what customers owed at the end of this period, or today if the period has not ended.</p>
      </div></div>
      <div class="integ-body">
        <div class="row"><label class="lc-field"><span>Date range</span><select id="money-preset"><option value="">Choose a range…</option>${DATE_OPTIONS.filter(([k]) => k !== 'custom').map(([k, n]) => `<option value="${k}" ${p.get('preset') === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
        <div class="row">${[['this_month', 'This month'], ['last_month', 'Last month'], ['ytd', 'Year to date']].map(([k, n]) => `<a class="qchip ${range === k ? 'on' : ''}" href="#/money?range=${k}">${n}</a>`).join('')}</div>
        <form id="mr" class="row small"><span class="muted">Custom</span><input type="date" name="from" value="${esc(r.range.from)}"><span>to</span><input type="date" name="to" value="${esc(r.range.to)}"><button class="btn sm">Show</button>
          <span class="sp"></span><span class="muted">${esc(r.range.from)} to ${esc(r.range.to)} · Arizona time</span><a class="btn ghost sm" href="#/money">Reset to this month</a></form>
      </div>
    </li>
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">2</span><div class="integ-step-t">
        <h2>At a glance</h2>
        <p class="muted">Drafts and voided invoices are left out. These numbers come from this app, not from QuickBooks.</p>
      </div></div>
      <div class="integ-body">
        <div class="kpis"><div class="kpi"><span>Invoiced</span><b>${money(t.invoiced)}</b><small>${t.invoices} invoice${t.invoices === 1 ? '' : 's'}</small></div><div class="kpi"><span>Collected</span><b>${money(t.collected)}</b><small>${t.payments} payment${t.payments === 1 ? '' : 's'}</small></div>
          <div class="kpi ${t.outstanding > 0 ? 'bad' : ''}"><span>Outstanding (as of ${esc(a.as_of)})</span><b>${money(t.outstanding)}</b></div><div class="kpi ${(a.overdue?.count || 0) > 0 ? 'bad' : ''}" id="money-overdue"><span>Overdue (as of ${esc(a.as_of)})</span><b>${money(a.overdue?.total || 0)}</b><small>${a.overdue?.count || 0} invoice${(a.overdue?.count || 0) === 1 ? '' : 's'} past due</small></div><div class="kpi"><span>Card fees collected</span><b>${money(t.card_fees_collected)}</b><small>${r.payments.card_fee_pct}% card surcharge</small></div>
          <div class="kpi"><span>Sales tax billed</span><b>${money(t.tax_billed)}</b></div></div>
      </div>
    </li>
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">3</span><div class="integ-step-t">
        <div class="row"><h2>Who still owes</h2><span>${csvLink('aging', 'Customers CSV')}${csvLink('aging_invoices', 'Invoices CSV')}</span></div>
        <p class="muted">Unpaid invoice balances, grouped by days overdue (1-30, 31-60, 61-90, and 90+ days). Select a column heading or an amount to see those invoices.</p>${agingLc.html()}
      </div></div>
      <div class="integ-body">
        <div class="money-table-scroll"><table class="sl money-aging"><tr><th>Customer</th>${B.map(([k, n]) => `<th class="right"><a href="#/money?${qsr}&bucket=${k}">${n}</a></th>`).join('')}<th class="right">Total</th></tr>
        ${a.customers.map(c => `<tr><td data-label="Customer"><a href="#/customers/${c.customer_id}"><b>${esc(c.customer)}</b></a><div class="small">${c.invoices.map(i => `<a class="money-invoice" href="#/documents/${i.document_id}">${esc(i.number)}</a> ${money(i.balance)} (${i.days_overdue > 0 ? i.days_overdue + 'd overdue' : 'not overdue'})`).join(' · ')}</div></td>${B.map(([k, n]) => `<td class="right" data-label="${n}">${c[k] ? `<a href="#/money?${qsr}&bucket=${k}">${money(c[k])}</a>` : '—'}</td>`).join('')}<td class="right" data-label="Total"><b>${money(c.total)}</b></td></tr>`).join('') || `<tr><td colspan=7 class="muted">No unpaid invoices as of this date.</td></tr>`}
        <tr class="tot"><td><b>Total</b></td>${B.map(([k]) => `<td class="right"><a href="#/money?${qsr}&bucket=${k}"><b>${money(a.buckets[k])}</b></a></td>`).join('')}<td class="right"><b>${money(t.outstanding)}</b></td></tr></table></div>
        <p class="small muted">Aging uses each invoice’s due date. Current means the due date is today or later, or the invoice has no due date.</p>
        ${bucket && B.some(([k]) => k === bucket) ? (() => { const label = B.find(([k]) => k === bucket)[1]; const rows = a.customers.flatMap(c => c.invoices.filter(i => i.bucket === bucket).map(i => ({ ...i, customer: c.customer, customer_id: c.customer_id }))); return `<div class="card" id="money-aging-drill"><div class="row"><h3>${esc(bucket === 'current' ? 'Current invoices' : 'Invoices ' + label + ' days overdue')}</h3><span class="sp"></span><a class="btn ghost sm" href="#/money?${qsr}">Show all unpaid invoices</a></div><div class="money-table-scroll"><table class="sl money-aging"><tr><th>Customer</th><th>Invoice</th><th>Due</th><th class="right">Days overdue</th><th class="right">Balance</th></tr>${rows.map(i => `<tr><td><a href="#/customers/${i.customer_id}">${esc(i.customer)}</a></td><td><a class="money-invoice" href="#/documents/${i.document_id}">${esc(i.number)}</a></td><td>${esc(i.due_date || '—')}</td><td class="right">${i.days_overdue || 0}</td><td class="right">${money(i.balance)}</td></tr>`).join('') || '<tr><td colspan=5 class="muted">There are no invoices in this group.</td></tr>'}</table></div>`; })() : ''}
      </div>
    </li>
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">4</span><div class="integ-step-t">
        <h2>Sales</h2>
        <p class="muted">Invoiced work in this date range, by tech, job type, and month. Each table has its own spreadsheet download.</p>
      </div></div>
      <div class="integ-body">
        ${salesTbl('by_tech', 'Sales by tech', 'by_tech')}${salesTbl('by_job_type', 'Sales by job type', 'by_job_type')}
        ${salesTbl('by_month', 'Sales by month', 'by_month')}
      </div>
    </li>
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">5</span><div class="integ-step-t">
        <h2>Payments and sales tax</h2>
        <p class="muted">Payments received by payment method, and sales tax billed and collected each month.</p>
      </div></div>
      <div class="integ-body">
        <div class="grid g2"><div class="card"><div class="row"><h2>Payments by method</h2><span class="sp"></span>${csvLink('payments')}</div><table class="sl"><tr><th>Method</th><th class="right">Payments</th><th class="right">Amount</th><th class="right">Included card fees</th></tr>
          ${r.payments.by_method.map(m => `<tr><td data-label="Method">${esc(new Map([['check', 'Check'], ['card', 'Card'], ['cash', 'Cash'], ['other', 'Other'], ['ach', 'ACH']]).get(m.method) || m.method)}</td><td class="right" data-label="Payments">${m.payments}</td><td class="right" data-label="Amount">${money(m.amount)}</td><td class="right" data-label="Card fees">${m.card_fees ? money(m.card_fees) : '—'}</td></tr>`).join('') || '<tr><td colspan=4 class="muted">No payments for the selected dates.</td></tr>'}</table></div>
          <div class="card"><div class="row"><h2>Sales tax by month</h2><span class="sp"></span>${csvLink('sales_tax')}</div><table class="sl"><tr><th>Month</th><th class="right">Taxable sales</th><th class="right">Tax billed</th><th class="right">Tax collected</th></tr>
          ${r.sales_tax.by_month.map(m => `<tr><td data-label="Month">${monthLabel(m.month)}</td><td class="right" data-label="Taxable">${money(m.taxable_sales)}</td><td class="right" data-label="Billed">${money(m.tax_billed)}</td><td class="right" data-label="Collected">${money(m.tax_collected)}</td></tr>`).join('') || '<tr><td colspan=4 class="muted">No invoices for the selected dates.</td></tr>'}</table>
          <p class="small muted">${esc(r.sales_tax.note === 'Filing reference only: confirm rates and amounts with your tax return / QuickBooks.' ? 'Use these figures as a reference. Before filing, check the rates and amounts against your tax return or QuickBooks.' : r.sales_tax.note)}</p></div></div>
      </div>
    </li>
  </ol>
  </div>`, _rt)) return;
  $('#mr').onsubmit = e => { e.preventDefault(); location.hash = `#/money?from=${e.target.from.value}&to=${e.target.to.value}`; };
  $('#money-preset').onchange = e => {
    const k = e.target.value; if (!k) return;
    const rg = resolveRange({ preset: k });
    location.hash = '#/money?' + new URLSearchParams({ from: rg.from || '1970-01-01', to: rg.to || today(), preset: k, terms: p.get('terms') || '' }).toString();
  };
  [agingLc, salesLc].forEach(x => x.bind());
}

// ---------------- Agreements ----------------
async function agreements() {
  const _rt = ROUTE_GEN;
  const lc = listControl({ key: 'agreements', route, options: [
    ['default', 'Next visit (soonest)'], ['due_desc', 'Next visit (latest)', g => g.next_visit_due, 'desc'],
    ['newest', 'Newest', g => phoenixTime(g.enrolled_at || g.start_date), 'desc'], ['oldest', 'Oldest', g => phoenixTime(g.enrolled_at || g.start_date)],
    ['customer', 'Customer A–Z', g => g.customer], ['plan', 'Plan A–Z', g => g.plan_name],
    ['price_desc', 'Price high→low', g => g.price == null ? null : +g.price, 'desc'], ['price_asc', 'Price low→high', g => g.price == null ? null : +g.price]
  ], date: { fields: [['next', 'Next visit due'], ['start', 'Start date'], ['end', 'End date'], ['enrolled', 'Enrolled date']], get: (g, field) => field === 'start' ? g.start_date : field === 'end' ? g.end_date : field === 'enrolled' ? g.enrolled_at : g.next_visit_due } });
  const allPlans = await api('/agreements?include_all=1');
  const rows = lc.apply(allPlans.filter(g => planState(g) === 'active'));
  const futurePlans = lc.apply(allPlans.filter(g => planState(g) === 'upcoming'));
  const pastPlans = lc.apply(allPlans.filter(g => pppClosed(g)));
  if (!setApp(`<h1>Maintenance plans</h1>${ME?.role === 'admin' ? `<div class="card"><h2>★ Enroll a customer in PPP</h2><p class="small muted">Choose one to four service windows, or use two visits in summer and winter. The office gets a note and an alert before each visit.</p>${pppForm({ pick: true })}</div>` : ''}${lc.html()}<p class="small muted lc-summary">${rows.length} maintenance plan${rows.length === 1 ? '' : 's'} · Annual price total: <b>${money(rows.reduce((s, g) => s + (+(g.annual_price ?? g.price) || 0), 0))}</b></p><div class="card">${agreementTable(rows)}<p class="small muted">"Create visit" books a maintenance job and moves the next due date to the customer's other window (older plans without windows: 12 ÷ visits per year months).</p></div>
  ${futurePlans.length ? `<div class="card"><h2>Upcoming plan${futurePlans.length === 1 ? '' : 's'} (${futurePlans.length})</h2>${agreementTable(futurePlans)}</div>` : ''}
  <details class="card plan-history" ${pastPlans.length && !rows.length && !futurePlans.length ? 'open' : ''}><summary>Expired / history (${pastPlans.length})</summary>${agreementTable(pastPlans)}</details>`, _rt)) return;
  bindApprovals();
  lc.bind();
}

// ---------------- Truck map ----------------
let mapTimer;
async function truckMap() {
  const _rt = ROUTE_GEN;
  clearInterval(mapTimer);
  const trucks = await api('/trucks/positions');
  const sample = trucks.some(t => t.sample);
  if (!setApp(`<div class="row"><h1>Map</h1><span class="muted">${esc(ME.business.area || ME.business.city)} · trucks and their current job</span><span class="sp"></span><span class="small muted" id="upd"></span></div>
  ${sample ? '<div class="banner"><b>SAMPLE DATA.</b> These are made-up positions for demo. Live positions appear once Verizon Connect Reveal API keys are added (see GPS automation).</div>' : ''}
  <div class="grid" style="grid-template-columns:minmax(0,3fr) minmax(240px,1fr)"><div id="map"></div><div class="card" id="tl"></div></div>`, _rt)) return;
  const map = L.map('map').setView([32.2540, -110.9442], 11);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin', attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
  const markers = {};
  const draw = list => {
    $('#tl').innerHTML = '<h2>Trucks</h2>' + list.map(t => `<div style="padding:6px 0;border-bottom:1px solid var(--line)"><b>${esc(t.name)}</b> ${t.sample ? '<span class="pill pend">sample</span>' : ''}<div class="small">${esc(t.driver || 'No driver')} · ${t.status}${t.job ? ' ' + pill(t.job.status) : ''}${t.speed_mph ? ` · ${Math.round(t.speed_mph)} mph` : ''}</div>${t.job ? `<div class="small"><a href="#/jobs/${t.job.id}">${esc(t.job.customer)}</a> ${pill(t.job.status)}</div>` : ''}</div>`).join('');
    for (const t of list) {
      if (t.lat == null) continue;
      const html = `<b>${esc(t.name)}</b>${t.sample ? ' (SAMPLE)' : ''}<br>${esc(t.driver || '')}<br>${t.status}${t.job ? `<br>${esc(t.job.customer)} – ${STATUS[t.job.status]}` : ''}`;
      if (markers[t.truck_id]) markers[t.truck_id].setLatLng([t.lat, t.lng]).setPopupContent(html);
      else markers[t.truck_id] = L.marker([t.lat, t.lng], { icon: L.divIcon({ className: 'truck-icon', html: esc(t.name).replace('Truck ', 'T'), iconSize: [30, 26] }) }).addTo(map).bindPopup(html).bindTooltip(`${esc(t.name)}${t.sample ? ' · sample' : ''}`, { permanent: true, direction: 'top', offset: [0, -14] });
    }
    $('#upd').textContent = 'Updated ' + clockText(clockZone()) + ' · refreshes every 30 s';
  };
  draw(trucks);
  mapTimer = setInterval(async () => { if (!location.hash.startsWith('#/map')) return clearInterval(mapTimer); draw(await api('/trucks/positions')); }, 30000);
}

// ---------------- GPS automation settings ----------------
async function automation() {
  const _rt = ROUTE_GEN;
  const [a, techs] = await Promise.all([api('/automation'), api('/techs')]);
  const s = a.settings, R = s.rules, rv = a.reveal;
  const yes = b => b ? '<span class="pill s-done">yes</span>' : '<span class="pill s-canceled" style="text-decoration:none">no</span>';
  const live = rv.provider === 'reveal' || rv.credentials_present;
  const badge = live && s.enabled ? ['Connected', 'is-ok'] : live ? ['Off', 'is-off'] : ['Not set up', 'is-warn'];
  const connChip = live ? '<span class="chip ok">Connected</span>' : '<span class="chip">Not set up</span>';
  const connCopy = live
    ? 'Verizon Reveal is connected. Truck positions come from your live GPS.'
    : 'Truck positions are sample data until your Verizon Reveal login is added. A technician can set that up for you.';
  if (!setApp(`<div class="integ">
  <div class="integ-head">
    <div><h1>GPS tracking</h1><p class="integ-lead">Automatically update a job when a truck leaves the shop, arrives at the job, or drives away.</p></div>
    <span class="integ-status ${badge[1]}">${badge[0]}</span>
  </div>
  ${live && !s.enabled ? '<div class="banner small">Verizon Reveal is connected, but automatic status updates are turned off. Turn them on in step 4 when you are ready.</div>' : ''}
  ${!live && s.enabled ? '<div class="banner small">Automatic updates are on, but the map is still using sample truck positions until Verizon Reveal is connected.</div>' : ''}
  <ol class="integ-steps">
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">1</span><div class="integ-step-t">
        <div class="row"><h2>Connect Verizon Reveal</h2>${connChip}</div>
        <p class="muted">${connCopy}</p>
      </div></div>
      <div class="integ-body">
        <div class="row"><button class="btn ghost" id="rt" type="button">Test Reveal login</button></div>
        <details class="integ-adv"><summary>Advanced connection details</summary>
          <div class="integ-adv-body">
            <table class="sl integ-kv">
              <tr><td data-label="Source">Truck data source</td><td><b>${live ? 'Verizon Connect Reveal' : 'Sample data (no Reveal keys yet)'}</b></td></tr>
              <tr><td data-label="API login">API login on file</td><td>${yes(rv.credentials_present)} <span class="small muted">REVEAL_CLIENT_ID / REVEAL_CLIENT_SECRET</span></td></tr>
              <tr><td data-label="Webhook">Webhook secret on file</td><td>${yes(rv.webhook_secret_set)} <span class="small muted mono">POST /api/reveal/webhook</span></td></tr>
              <tr><td data-label="Polling">Backup polling URL</td><td>${yes(rv.location_url_set)} <span class="small muted">cron Worker fallback</span></td></tr>
              <tr><td data-label="Last webhook">Last webhook</td><td class="small">${rv.last_webhook ? `${esc(rv.last_webhook.value)} · ${fmtAt(rv.last_webhook.at)}` : '—'}</td></tr>
              <tr><td data-label="Last poll">Last poll</td><td class="small">${rv.last_poll ? `${esc(rv.last_poll.value)} · ${fmtAt(rv.last_poll.at)}` : '—'}</td></tr>
              <tr><td data-label="Last test">Last login test</td><td class="small">${rv.last_token ? `${esc(rv.last_token.value)} · ${fmtAt(rv.last_token.at)}` : '—'}</td></tr>
            </table>
          </div>
        </details>
      </div>
    </li>
    <li class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">2</span><div class="integ-step-t">
        <h2>Match trucks to GPS vehicles</h2>
        <p class="muted">Each truck needs the same vehicle number as in Verizon Reveal, and the tech who usually drives it. <a href="#/trucks">Full truck list</a></p>
      </div></div>
      <div class="integ-body">
        <table class="sl"><tr><th>Truck</th><th>Reveal vehicle #</th><th>Tech</th><th>Zone now</th><th></th></tr>
        ${a.trucks.map(t => `<tr><td data-label="Truck">${esc(t.name)}</td><td data-label="Reveal vehicle #"><input data-vn="${t.id}" value="${esc(t.vehicle_no || '')}" size="10" placeholder="as shown in Verizon Reveal"></td><td data-label="Tech"><select data-tt="${t.id}"><option value="">—</option>${techs.map(u => `<option value="${u.id}" ${u.id === t.tech_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></td>
        <td data-label="Zone now" class="small">${esc(t.zone || (t.at ? 'on the road' : '—'))}${t.speed_mph != null ? ` · ${Math.round(t.speed_mph)} mph` : ''}</td><td><button class="btn ghost sm" data-tsave="${t.id}">Save</button></td></tr>`).join('')}</table>
      </div>
    </li>
  </ol>
  <form id="af" class="integ-steps">
    <div class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">3</span><div class="integ-step-t">
        <h2>Mark the shop</h2>
        <p class="muted">This is how the app knows a truck has left for the day. Type the address or move the pin. The circle is the shop geofence.</p>
      </div></div>
      <div class="integ-body">
          <label>Shop address<input name="shop_address" value="${esc(s.shop.address || '')}" placeholder="Street, city, ZIP"></label>
          ${geoPickerHtml({ id: 'shop-pin', lat: s.shop.lat, lng: s.shop.lng, radius: s.shop.radius_m || 200, compact: true })}
          <input type="hidden" name="shop_label" value="${esc(s.shop.label || 'Shop')}">
          <input type="hidden" name="shop_lat" value="${s.shop.lat ?? ''}">
          <input type="hidden" name="shop_lng" value="${s.shop.lng ?? ''}">
          <input type="hidden" name="shop_r" value="${s.shop.radius_m || 200}">
          <div class="row">Default job geofence <input name="default_radius_m" type="number" min="30" max="2000" value="${s.default_radius_m}" style="width:90px"> meters
            <span class="small muted">How close a truck must be to a job to count as on site.</span></div>
      </div>
    </div>
    <div class="card integ-step">
      <div class="integ-step-h"><span class="integ-n">4</span><div class="integ-step-t">
        <h2>Choose automatic status updates</h2>
        <p class="muted">When these are on, the truck's GPS can change a job to En route, On site, or Done. A person can always override it.</p>
      </div></div>
      <div class="integ-body">
          <label class="integ-master"><input type="checkbox" name="enabled" ${s.enabled ? 'checked' : ''}> Turn automatic status updates on</label>
          <div class="integ-rule">
            <h3>En route</h3>
            <p class="small muted">When a truck leaves the shop or last job and keeps moving, mark the next scheduled job En route.</p>
            <label class="row" style="flex-direction:row;font-weight:600"><input type="checkbox" name="er_on" ${R.en_route.on ? 'checked' : ''}> Use this rule</label>
            <div class="integ-fine"><label>Wait (seconds)<input name="er_dwell" type="number" value="${R.en_route.dwell_s}"></label><label>Minimum speed (mph)<input name="er_speed" type="number" value="${R.en_route.min_speed_mph}"></label></div>
          </div>
          <div class="integ-rule">
            <h3>On site</h3>
            <p class="small muted">When a truck stays inside the job geofence, mark the job On site.</p>
            <label class="row" style="flex-direction:row;font-weight:600"><input type="checkbox" name="os_on" ${R.on_site.on ? 'checked' : ''}> Use this rule</label>
            <div class="integ-fine"><label>Wait (seconds)<input name="os_dwell" type="number" value="${R.on_site.dwell_s}"></label><label>Maximum speed (mph)<input name="os_speed" type="number" value="${R.on_site.max_speed_mph}"></label></div>
          </div>
          <div class="integ-rule">
            <h3>Done</h3>
            <p class="small muted">When a truck leaves the job after being On site, mark the job Done.</p>
            <label class="row" style="flex-direction:row;font-weight:600"><input type="checkbox" name="ed_on" ${R.exit_done.on ? 'checked' : ''}> Use this rule</label>
            <div class="integ-fine"><label>Wait (seconds)<input name="ed_dwell" type="number" value="${R.exit_done.dwell_s}"></label></div>
            <label class="row" style="flex-direction:row;font-weight:600;align-items:center;flex-wrap:wrap"><input type="checkbox" name="ed_auto" ${R.exit_done.auto_complete ? 'checked' : ''}> Mark Done automatically <span class="small muted" style="font-weight:400">(otherwise the office gets a suggestion)</span></label>
          </div>
          <p class="small muted">If someone in the office or a tech moves a job backward or cancels it, automation pauses for that job. Every automatic change is logged in the job's history as <span class="src src-verizon">verizon</span> with the GPS point.</p>
          <button class="btn red">Save GPS settings</button>
      </div>
    </div>
  </form>
  <details class="integ-adv" style="margin-top:14px"><summary>Practice with sample GPS (no Reveal login needed)</summary>
          <div class="integ-adv-body">
            <p class="small">Replays a sample GPS track through the same rules: shop → drive to the truck's next job → park → drive away. Status changes are logged as Verizon events tagged [SIMULATED TRACK].</p>
            <div class="row"><select id="simt">${a.trucks.filter(t => t.tech_id).map(t => `<option value="${t.id}">${esc(t.name)} · ${esc(t.tech)}</option>`).join('')}</select><button class="btn blue" id="sim1" type="button">Replay track</button><button class="btn ghost" id="simall" type="button">Replay all trucks</button><button class="btn ghost sm" id="simreset" type="button">Reset practice state</button></div>
            <pre id="simout" class="mono small" style="white-space:pre-wrap;max-height:220px;overflow:auto"></pre>
          </div>
        </details>
  </div>`, _rt)) return;
  mountPinMap($('#shop-pin'), {
    addressOf: () => { const raw = $('#af [name=shop_address]').value.trim(); return { address: raw }; },
    onSave: body => {
      const f = $('#af');
      if (body.lat != null) f.shop_lat.value = body.lat;
      if (body.lng != null) f.shop_lng.value = body.lng;
      if (body.geofence_radius_m != null) f.shop_r.value = body.geofence_radius_m;
    },
  });
  $('#rt').onclick = async () => { const r = await post('/automation/reveal-test'); toast(r.message); route(); };
  $('#af').onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    const shopLat = +(f.querySelector('[data-geolat="shop-pin"]')?.value || f.shop_lat.value);
    const shopLng = +(f.querySelector('[data-geolng="shop-pin"]')?.value || f.shop_lng.value);
    const shopR = +(f.querySelector('[data-geor="shop-pin"]')?.value || f.shop_r.value);
    await api('/automation', { method: 'PUT', body: { enabled: f.enabled.checked, default_radius_m: +f.default_radius_m.value,
      shop: { label: f.shop_label.value, address: f.shop_address.value, lat: shopLat, lng: shopLng, radius_m: shopR },
      rules: { en_route: { on: f.er_on.checked, dwell_s: +f.er_dwell.value, min_speed_mph: +f.er_speed.value }, on_site: { on: f.os_on.checked, dwell_s: +f.os_dwell.value, max_speed_mph: +f.os_speed.value },
        exit_done: { on: f.ed_on.checked, dwell_s: +f.ed_dwell.value, auto_complete: f.ed_auto.checked } } } });
    toast('Rules saved');
  };
  document.querySelectorAll('[data-tsave]').forEach(b => b.onclick = async () => { const id = b.dataset.tsave; const tt = $(`[data-tt="${id}"]`).value;
    await patch(`/trucks/${id}`, { vehicle_no: $(`[data-vn="${id}"]`).value, tech_id: tt ? +tt : null }); toast('Saved'); });
  const show = r => { $('#simout').textContent = r.results.map(x => `Truck ${x.truck_id}${x.job_id ? ` → job #${x.job_id}` : ''}: ${x.note || (x.actions.map(a => a.status || ('suggest ' + a.suggestion)).join(' → ') || 'no changes')}`).join('\\n'); };
  $('#sim1').onclick = async () => show(await post('/automation/simulate', { truck_id: +$('#simt').value }));
  $('#simall').onclick = async () => show(await post('/automation/simulate', { all: true }));
  $('#simreset').onclick = async () => { await post('/automation/simulate', { reset: true, truck_id: 0 }); toast('Simulator state cleared'); };
}
// ---------------- AI agents ----------------
async function agents() {
  const _rt = ROUTE_GEN;
  const [a, audit] = await Promise.all([api('/agents'), api('/audit?limit=40')]); const log = audit.rows || audit || [];
  if (!setApp(`<h1>AI agents</h1>
  <div class="banner blue">Agents connect to <span class="mono">${location.origin}${BASE}/mcp</span> (MCP) or <span class="mono">${location.origin}${BASE}/api/v1</span> (REST, <a href="${BASE}/api/v1/openapi.json" target="_blank">OpenAPI</a>). Setup guide: <a href="${BASE}/AGENTS.md" target="_blank">AGENTS.md</a>.</div>
  <div class="grid g2">
  <div class="card"><h2>Safety settings</h2>
    <label class="row" style="flex-direction:row"><input type="checkbox" id="ra" ${a.settings.require_approval ? 'checked' : ''}> Require office approval for agent bookings (agents can never finalize, present, send, collect or turn on customer notify)</label>
    <div class="row small" style="margin-top:8px">Rate limit <input id="rl" type="number" value="${a.settings.rate_limit_per_min}" style="width:70px"> requests / minute per agent <button class="btn ghost sm" id="ss">Save</button></div></div>
  <div class="card"><h2>New agent key</h2><form class="row" id="nf"><input name="name" placeholder="Agent name, e.g. Phone booking agent" required style="flex:1">
    ${['read', 'schedule', 'invoice', 'chat', 'import', 'status'].map(s => `<label class="row" style="flex-direction:row;font-weight:400"><input type="checkbox" name="${s}" ${s === 'read' ? 'checked disabled' : ''}> ${s}</label>`).join('')}<input name="signature" placeholder="Signature (default: Entered By Work Flow.)" size="26"><button class="btn red sm">Create</button></form>
    <div class="row small" style="margin-top:6px">or register a Cloudflare Access service token Client ID instead: <input id="cid" placeholder="xxxx.access" size="16"></div><div id="newkey"></div></div>
  <div class="card" style="grid-column:1/-1"><h2>Agents</h2><table><tr><th>Name</th><th>Credential</th><th>Scopes</th><th>Signature</th><th>Last used</th><th></th></tr>
    ${a.agents.map(g => `<tr><td>${esc(g.name)}</td><td class="mono">${g.key_prefix ? esc(g.key_prefix) + '…' : 'Access token ' + esc(g.access_client_id)}</td><td>${esc(g.scopes)}</td><td class="small"><input data-sig="${g.id}" value="${esc(g.signature)}" size="22"></td><td class="small">${fmtAt(g.last_used_at) || 'never'}</td>
    <td>${g.active ? `<button class="btn ghost sm" data-rev="${g.id}">Revoke</button>` : '<span class="muted">revoked</span>'}</td></tr>`).join('') || '<tr><td colspan=5 class="muted">No agents yet.</td></tr>'}</table></div>
  <div class="card" style="grid-column:1/-1"><h2>Audit log <a class="small" href="#/activity">Full activity log</a></h2><table><tr><th>When</th><th>Who</th><th>Via</th><th>Action</th><th>Detail</th></tr>
    ${log.map(l => `<tr><td class="small">${fmtAt(l.at)}</td><td>${l.actor_type === 'agent' ? '🤖 ' : ''}${esc(l.actor_name)}</td><td>${esc(l.via)}</td><td><b>${esc(l.action)}</b> ${l.entity ? `${esc(l.entity)} #${l.entity_id ?? ''}` : ''}</td><td class="mono small" style="max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(l.detail || '')}</td></tr>`).join('')}</table></div></div>`, _rt)) return;
  $('#ss').onclick = async () => { await api('/agents/settings', { method: 'PUT', body: { require_approval: $('#ra').checked, rate_limit_per_min: +$('#rl').value } }); toast('Saved'); };
  $('#ra').onchange = () => $('#ss').click();
  $('#nf').onsubmit = async e => { e.preventDefault(); const f = e.target;
    const r = await post('/agents', { name: f.name.value, scopes: ['read', ...['schedule', 'invoice', 'chat', 'import', 'status'].filter(s => f[s].checked)], signature: f.signature.value || undefined, access_client_id: $('#cid').value || undefined });
    await agents(); $('#newkey').innerHTML = r.api_key ? `<p><b>Copy this key now — it won't be shown again:</b></p><div class="key">${esc(r.api_key)}</div>` : `<p>${esc(r.note)}</p>`; };
  document.querySelectorAll('[data-sig]').forEach(i => i.onchange = async () => { await patch(`/agents/${i.dataset.sig}`, { signature: i.value }); toast('Signature saved'); });
  document.querySelectorAll('[data-rev]').forEach(b => b.onclick = async () => { if (!await sureDialog({ message: 'This will revoke this agent.', ok: 'Revoke' })) return; try { await post(`/agents/${b.dataset.rev}/revoke`); route(); } catch (er) { toast(er.message); } });
}


async function activityPage() {
  const _rt = ROUTE_GEN;
  const q = qs();
  const params = new URLSearchParams();
  for (const k of ['entity', 'actor', 'action', 'q', 'from', 'to']) if (q.get(k)) params.set(k, q.get(k));
  const lc = listControl({ key: 'activity', route, paged: true, options: [
    ['newest', 'Newest'], ['oldest', 'Oldest'], ['actor', 'Who A–Z'], ['action', 'Action A–Z'], ['entity', 'Record type'], ['via', 'Source']
  ], date: { label: 'Activity date' } });
  for (const [k, v] of lc.params()) params.set(k, v);
  const data = await api('/audit?' + params.toString());
  const pager = lc.pager(data, 'activity entries');
  const rows = data.rows || [];
  const recLink = l => {
    if (l.entity === 'job' && l.entity_id) return `<a href="#/jobs/${l.entity_id}">${esc(l.entity_number || ('job ' + l.entity_id))}</a>`;
    if (l.entity === 'customer' && l.entity_id) return `<a href="#/customers/${l.entity_id}">customer #${l.entity_id}</a>`;
    if (l.entity === 'document' && l.entity_id) return `<a href="#/documents/${l.entity_id}">${esc(l.entity_number || ('doc ' + l.entity_id))}</a>`;
    return `${esc(l.entity || '')} ${l.entity_number ? esc(l.entity_number) : (l.entity_id ?? '')}`;
  };
  if (!setApp(`<div class="row"><h1>Activity log</h1></div>
    <p class="muted small">Append-only record of creates, updates and deletes. Times shown in ${esc(clockZone())}.</p>
    <form class="card row filt" id="af" style="flex-wrap:wrap;gap:8px">
      <input name="q" value="${esc(q.get('q') || '')}" placeholder="Search">
      <input name="actor" value="${esc(q.get('actor') || '')}" placeholder="Who" size="14">
      <select name="entity"><option value="">Any record</option>${['job','customer','location','document','user','attachment','settings'].map(e => `<option ${q.get('entity')===e?'selected':''}>${e}</option>`).join('')}</select>
      <input name="action" value="${esc(q.get('action') || '')}" placeholder="Action" size="12">
      <button class="btn sm">Filter</button></form>
    ${lc.html(data.date_range)}${pager}
    <div class="card"><table class="sl"><tr><th>When</th><th>Who</th><th>Via</th><th>Action</th><th>Record</th><th>Changes</th></tr>
      ${rows.map(l => `<tr><td class="small nw">${fmtAt(l.at)}</td><td>${esc(l.actor_name)}</td><td class="small">${esc(String(l.via||'').split(':')[0])}</td><td><b>${esc(l.action)}</b></td><td>${recLink(l)}</td><td class="small">${esc(fmtChanges(l.detail))}</td></tr>`).join('') || '<tr><td colspan=6 class="muted">Nothing matches</td></tr>'}</table></div>${data.pages > 1 ? pager : ''}`, _rt)) return;
  $('#af').onsubmit = e => { e.preventDefault(); const b = formData(e.target); const p = new URLSearchParams(Object.fromEntries(Object.entries(b).filter(([,v]) => v))); location.hash = '#/activity?' + p.toString(); };
  lc.bind();
}



// ================= Round 3: price book management, costs, catalog, markup, duplicates, files, checklists, equipment =================
const kbOf = n => n == null ? '' : n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const devHdr = () => { const h = {}; if (localStorage.devUser) h['X-Dev-User'] = localStorage.devUser; return h; };
/** Shared dismiss for every overlay: tap outside, X/Cancel, Escape, and the phone back gesture (history popstate) close it without saving. */
const dismissStack = [];
function closeOverlays({ fromRoute = false } = {}) {
  [...dismissStack].reverse().forEach(e => e.close({ fromRoute }));
}
function syncDlgOpen() {
  document.body.classList.toggle('dlg-open', !!document.querySelector('.dlg-back'));
}
function attachDismiss(el, { onClose, backdrop, ignore = [] } = {}) {
  const entry = { close };
  function close(opts = {}) {
    if (entry.closed) return;
    entry.closed = true;
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onOut, true);
    window.removeEventListener('popstate', onPop);
    const i = dismissStack.indexOf(entry);
    if (i >= 0) dismissStack.splice(i, 1);
    if (entry.pushed && !opts.fromPop && !opts.fromRoute) { try { history.back(); } catch {} }
    onClose?.();
    syncDlgOpen();
  }
  const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  const onOut = e => {
    if ((ignore || []).filter(Boolean).some(n => n === e.target || n.contains?.(e.target))) return;
    if (e.target === el || e.target === backdrop) { close(); return; }  // tap the dimmed backdrop
    if (el.contains(e.target)) return;
    close();
  };
  const onPop = () => close({ fromPop: true });
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', onOut, true);
  try { history.pushState({ dismiss: 1 }, ''); entry.pushed = true; window.addEventListener('popstate', onPop); } catch { entry.pushed = false; }
  dismissStack.push(entry);
  el.close = close;
  el.querySelectorAll('[data-dismiss], .dlg-x').forEach(b => b.addEventListener('click', ev => { ev.preventDefault(); close(); }));
  syncDlgOpen();
  return el;
}

const dlgBox = (html, onDismiss) => {
  const d = document.createElement('div'); d.className = 'dlg-back'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
  d.innerHTML = `<div class="dlg card"><button type="button" class="dlg-x" data-dismiss aria-label="Close">×</button>${html}</div>`;
  document.body.appendChild(d);
  attachDismiss(d, { backdrop: d, onClose: () => { d.remove(); onDismiss?.(); } });
  return d;
};
// ---- v40.30.0 Contacts pop-up: replaces the Call buttons. Lists every number on file for the job (or customer),
// labeled by role, plus tenant numbers written in this job's own notes. Read-only (GET).
const cpBtn = (kind, id, cls, inner) => '<button type="button" class="' + cls + '" data-cp-' + kind + '="' + esc(id) + '" aria-haspopup="dialog">' + inner + '</button>';
async function openContactsPicker({ jobId = null, customerId = null } = {}) {
  const d = dlgBox('<div class="cpick"><h2>Contacts</h2><p class="muted small cpick-loading">Loading contacts…</p></div>');
  const box = d.querySelector('.cpick');
  let r;
  try {
    r = jobId ? await api('/jobs/' + jobId + '/contact-picker') : await api('/customers/' + customerId + '/contact-picker');
  } catch (e) {
    if (!d.isConnected) return;
    box.innerHTML = '<h2>Contacts</h2><p class="muted">' + esc(e.message || 'Could not load contacts') + '</p><div class="row" style="margin-top:12px"><button type="button" class="btn ghost" data-dismiss>Close</button></div>';
    box.querySelector('[data-dismiss]').onclick = () => d.close();
    return;
  }
  if (!d.isConnected) return;
  let access=null, accessError='';
  if(jobId)try { access=await api('/jobs/'+jobId+'/access-info'); } catch(e) { accessError=e.message; }
  if(!d.isConnected)return;
  const items = r.items || [];
  const rows = items.map(it => {
    const note = it.source === 'note';
    return '<a class="cpick-row' + (note ? ' cpick-note' : '') + '" href="tel:' + esc(it.tel) + '">'
      + '<span class="cpick-main"><span class="cpick-role">' + esc((it.labels || []).join(' · ')) + '</span>'
      + (it.name ? '<span class="cpick-name">' + esc(it.name) + '</span>' : '')
      + '<span class="cpick-num">' + esc(it.phone) + '</span>'
      + (note ? '<span class="cpick-hint">Found in a note, not saved as a contact</span>' : '')
      + '</span><span class="cpick-call" aria-hidden="true">' + ico('call', 22) + '</span></a>';
  }).join('');
  box.innerHTML = '<h2>'+ (jobId?'Access & contacts':'Contacts') +'</h2>'
    + (jobId?accessPanelHtml(access,accessError):'')
    + (items.length ? '<p class="small muted cpick-sub">Tap a contact to call.</p><div class="cpick-list">' + rows + '</div>' : '<p class="muted cpick-none">No numbers on file</p>')
    + '<div class="row" style="margin-top:12px"><button type="button" class="btn ghost" data-dismiss>Close</button></div>';
  box.querySelector('[data-dismiss]').onclick = () => d.close();
  if(jobId&&access) {
    box.querySelectorAll('[data-save-access]').forEach(btn=>btn.onclick=async()=>{
      const wrap=btn.closest('.access-field');
      try { await api('/jobs/'+jobId+'/access-info',{method:'PUT',body:{field_key:btn.dataset.saveAccess,value:wrap.querySelector('input').value,scope:wrap.querySelector('select').value}}); toast('Access field saved'); d.close(); openContactsPicker({jobId}); } catch(e) { toast(e.message); }
    });
    box.querySelectorAll('[data-accept-candidate]').forEach(btn=>btn.onclick=()=>{
      btn.closest('.access-field').querySelector('input').value=btn.dataset.acceptCandidate;
    });
    box.querySelector('[data-access-config]')?.addEventListener('click',()=>{d.close();openAccessConfig();});
  }
}
function accessPanelHtml(access,error) {
  if(!access)return '<p class="small muted">Access details unavailable: '+esc(error)+'</p>';
  const admin=ME.role==='admin';
  return '<section class="access-panel"><div class="row"><h3>Property access</h3><span class="sp"></span>'+(admin?'<button class="btn ghost sm" data-access-config>Customize</button>':'')+'</div>'
    +access.fields.map(f=>{
      const candidates=f.candidates||[];
      const candidateRows=candidates.map(c=>`<div class="access-candidate"><span>${esc(c.value)} <small>· ${esc(c.source)}${c.at?' · '+esc(String(c.at).slice(0,10)):''}</small></span>${admin?`<button type="button" class="btn ghost sm" data-accept-candidate="${esc(c.value)}">Use</button>`:''}</div>`).join('');
      const shown=f.value?(f.type==='phone'?`<a href="tel:${esc(scheduleTelHref(f.value))}">${esc(f.value)}</a>`:esc(f.value)):'<span class="muted">Not on file</span>';
      return `<div class="access-field"><div class="access-label">${esc(f.label)}${f.source?' <small>· '+esc(f.source)+'</small>':''}</div><div class="access-value">${shown}</div>
        ${f.conflict?'<div class="access-warning">Conflicting note suggestions — check with office.</div>':''}
        ${f.requires_review&&!admin?'<div class="access-warning">Code found in notes; office verification needed.</div>':''}
        ${candidateRows?'<div class="access-suggestions"><small>Unverified from notes</small>'+candidateRows+'</div>':''}
        ${admin?`<div class="access-edit"><input aria-label="Confirmed ${esc(f.label)}" placeholder="Confirm or enter value" value="${esc(f.value||'')}"><select aria-label="Save scope"><option value="job">This job</option>${access.location_available?'<option value="location">This location</option>':''}</select><button class="btn sm" data-save-access="${esc(f.key)}">Save</button></div>`:''}</div>`;
    }).join('')+'</section>';
}
async function openAccessConfig() {
  let c;try{c=await api('/settings/access-fields');}catch(e){toast(e.message);return;}
  const d=dlgBox('<div class="access-config"><h2>Access fields & team visibility</h2><label class="inl"><input type="checkbox" id="team-access-read"> All technicians can read every job, even unscheduled jobs</label><label class="inl"><input type="checkbox" id="access-unverified"> Show unverified codes from property history to permitted technicians (clearly labeled)</label><div id="access-defs"></div><div class="row"><button class="btn ghost" id="access-add">+ Add field</button><span class="sp"></span><button class="btn" id="access-config-save">Save settings</button></div></div>');
  const host=d.querySelector('#access-defs');
  d.querySelector('#team-access-read').checked=c.team_job_read;d.querySelector('#access-unverified').checked=!!c.show_unverified_secrets;
  const fieldRow=f=>`<div class="access-def"><input data-f="key" aria-label="Field key" placeholder="field_key" value="${esc(f.key||'')}"><input data-f="label" aria-label="Field label" placeholder="Field label" value="${esc(f.label||'')}"><select data-f="type" aria-label="Type">${['secret','phone','text'].map(v=>`<option ${f.type===v?'selected':''}>${v}</option>`).join('')}</select><select data-f="visibility" aria-label="Visibility">${['team','assigned','office'].map(v=>`<option value="${v}" ${f.visibility===v?'selected':''}>${({team:'All techs',assigned:'Assigned techs',office:'Office only'})[v]}</option>`).join('')}</select><input data-f="aliases" aria-label="Note labels" placeholder="Note labels, comma separated" value="${esc((f.aliases||[]).join(', '))}"><button class="btn ghost sm" type="button" data-remove-field aria-label="Remove field">Remove</button></div>`;
  host.innerHTML=c.fields.map(fieldRow).join('');
  host.addEventListener('click',e=>{if(e.target.matches('[data-remove-field]'))e.target.closest('.access-def').remove();});
  d.querySelector('#access-add').onclick=()=>host.insertAdjacentHTML('beforeend',fieldRow({type:'text',visibility:'team'}));
  d.querySelector('#access-config-save').onclick=async()=>{
    const fields=[...host.querySelectorAll('.access-def')].map(r=>{const f={};r.querySelectorAll('[data-f]').forEach(e=>f[e.dataset.f]=e.value);f.aliases=f.aliases.split(',').map(s=>s.trim()).filter(Boolean);return f;});
    try{await api('/settings/access-fields',{method:'PUT',body:{fields,team_job_read:d.querySelector('#team-access-read').checked,show_unverified_secrets:d.querySelector('#access-unverified').checked}});toast('Access settings saved');d.close();SCHED_CACHE.clear();}catch(e){toast(e.message);}
  };
}
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('[data-cp-job],[data-cp-customer]');
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  if (b.dataset.cpJob) openContactsPicker({ jobId: b.dataset.cpJob });
  else openContactsPicker({ customerId: b.dataset.cpCustomer });
}, true);
/** Confirm a remove/delete. Always starts with "Are you sure?" and names what will be removed. */
function sureDialog({ title = 'Are you sure?', message = '', ok = 'Remove' } = {}) {
  return new Promise(resolve => {
    let settled = false;
    const d = document.createElement('div');
    d.className = 'dlg-back'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
    d.innerHTML = `<div class="dlg card"><button type="button" class="dlg-x" data-dismiss aria-label="Close">×</button><h2>${esc(title)}</h2><p class="sure-msg">${esc(message).replace(/\n/g, '<br>')}</p><div class="row" style="gap:8px;margin-top:12px"><button type="button" class="btn red" id="sure-ok">${esc(ok)}</button><button type="button" class="btn ghost" data-dismiss>Cancel</button></div></div>`;
    document.body.appendChild(d);
    const finish = v => { if (settled) return; settled = true; resolve(!!v); d.close(); };
    attachDismiss(d, { backdrop: d, onClose: () => { d.remove(); if (!settled) { settled = true; resolve(false); } } });
    d.querySelector('#sure-ok').onclick = () => finish(true);
  });
}
const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ---- photos are shrunk in the browser (about 300 KB) before they go to the database; PDFs keep their size and are capped by the server limits
async function shrinkImage(file, maxBytes = 300000) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size <= maxBytes) return file;
  const bmp = await createImageBitmap(file).catch(() => null); if (!bmp) return file;
  let scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height)), q = 0.82, out = file;
  for (let i = 0; i < 8; i++) {
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * scale)); c.height = Math.max(1, Math.round(bmp.height * scale));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
    out = new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
    if (blob.size <= maxBytes) break; q = Math.max(0.45, q - 0.1); scale *= 0.85;
  }
  return out;
}
async function uploadFileTo(links, file, note) {
  const f = await shrinkImage(file);
  if (links.job_id) { try { await OPS_UI.scanJobReceipt?.(links.job_id, file, note); } catch (e) { console.warn('Receipt check skipped', e); } }
  const fd = new FormData(); fd.append('file', f, f.name); for (const [k, v] of Object.entries(links)) if (v) fd.append(k, v); if (note) fd.append('note', note);
  const r = await fetch(BASE + '/api/files', { method: 'POST', body: fd, headers: devHdr() });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error?.message || d.error || r.statusText);
  return d;
}
/** Files linked to a customer / location / job / equipment unit: list (photos show a thumbnail) + upload. links = { job_id } etc. */
async function filesPanel(host, links, { title = 'Files', canUpload = true } = {}) {
  if (!host) return;
  const qsx = Object.entries(links).map(([k, v]) => `${k}=${v}`).join('&');
  const [res, lim] = await Promise.all([api('/files?' + qsx), api('/files/limits').catch(() => null)]);
  const items = res.items || [];
  host.innerHTML = `<h2>${esc(title)} <span class="small muted">(${items.length})</span></h2>
    ${items.length ? `<ul class="att-list">${items.map(p => { const href = BASE + p.url; const img = /^image\//.test(p.content_type || '');
      return `<li>${img ? `<a class="att-preview" href="${href}" target="_blank" rel="noopener"><img loading="lazy" src="${href}" alt=""></a>` : `<a class="btn ghost sm" href="${href}" target="_blank" rel="noopener">${/pdf/.test(p.content_type || '') ? 'PDF' : 'Open'}</a>`}<div><b>${esc(p.filename || 'file')}</b>${p.note ? `<div class="small">${esc(p.note)}</div>` : ''}<div class="small muted">${fmtAt(p.at)}${p.job_no ? ' · ' + esc(p.job_no) : ''} · ${esc(p.uploaded_by || '')} · ${kbOf(p.size)}</div></div></li>`; }).join('')}</ul>` : '<p class="muted">No files yet</p>'}
    ${canUpload ? `<form class="att-form noprint"><div class="row"><input type="file" name="file" accept="image/*,application/pdf"><input name="note" placeholder="Note (optional)" style="flex:1;min-width:120px"><button class="btn sm">Upload</button></div>
      <p class="small muted">${esc(lim?.message || 'Photos are shrunk to about 300 KB before upload; PDFs up to 2 MB.')}${lim ? ` Used ${kbOf(lim.used_bytes)} of ${kbOf(lim.total_bytes)}.` : ''}</p></form>` : ''}`;
  host.querySelector('form')?.addEventListener('submit', async e => { e.preventDefault(); const f = e.target.file.files[0]; if (!f) return toast('Choose a photo or PDF'); const b = e.target.querySelector('button'); b.disabled = true;
    try { await uploadFileTo(links, f, e.target.note.value); toast('File added'); filesPanel(host, links, { title, canUpload }); } catch (er) { toast(er.message); b.disabled = false; } });
}

// ---- checklists on a job: suggestions (accepted by a person), searchable picker, typed answers
async function checklistsPanel(host, jobId) {
  if (!host) return;
  const admin = ME.role === 'admin';
  const [list, sug, staff] = await Promise.all([api(`/jobs/${jobId}/checklists`), api(`/jobs/${jobId}/checklists/suggestions`).catch(() => ({ items: [] })), techs().catch(() => [])]);
  const cls = list.items || [];
  const itemHtml = (c, i) => {
    const a = `data-c="${c.checklist_id}" data-jc="${c.id}" data-i="${i.id}"`, v = esc(i.value_text ?? '');
    let ctl;
    if (i.type === 'dropdown') ctl = `<select ${a} data-k="val"><option value="">— choose —</option>${(i.options || []).map(o => `<option ${i.value_text === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    else if (i.type === 'pass_fail') ctl = `<select ${a} data-k="pf"><option value="">—</option>${['pass', 'fail', 'na'].map(o => `<option value="${o}" ${i.result === o ? 'selected' : ''}>${o === 'na' ? 'N/A' : o[0].toUpperCase() + o.slice(1)}</option>`).join('')}</select>`;
    else if (i.type === 'number') ctl = `<input type="number" step="any" ${a} data-k="num" value="${i.value_number ?? ''}" style="width:90px"> <span class="small muted">${esc(i.unit || '')}</span>`;
    else if (i.type === 'text') ctl = `<input ${a} data-k="txt" value="${v}" placeholder="Type…" style="flex:1;min-width:140px">`;
    else ctl = `<label class="row" style="flex-direction:row;font-weight:400;gap:6px"><input type="checkbox" ${a} data-k="chk" ${i.checked ? 'checked' : ''}> <span>${esc(i.label)}</span></label><input ${a} data-k="data" value="${v}" placeholder="Data input (optional)" style="flex:1;min-width:120px">`;
    return `<div class="ck-item ${i.skipped ? 'skipped' : ''}"><div class="row" style="gap:6px">${i.type === 'checkbox' ? '' : `<span>${esc(i.label)}${i.required ? ' *' : ''}</span>`}${ctl}<button class="btn ghost sm" data-skip="${c.checklist_id}:${i.id}:${c.id}" title="Skip this item">${i.skipped ? 'Skipped ✓' : 'Skip'}</button></div>${i.completed_by && i.answered && !i.skipped ? `<div class="small muted">${esc(i.completed_by)} · ${fmtAt(i.completed_at)}</div>` : ''}</div>`;
  };
  host.innerHTML = `<h2>Checklists <span class="small muted">(${cls.length})</span></h2>${cls.length ? `<p class="noprint"><a target="_blank" rel="noopener" href="${BASE}/api/print/checklists/${jobId}">Print checklists / Save as PDF</a></p>` : ''}
    ${sug.items?.length ? `<div class="banner blue noprint"><b>Suggested for this job type</b> <span class="small">(nothing is added until you tap)</span>${sug.items.map(s => `<div class="row" style="gap:8px;margin:4px 0"><span style="flex:1"><b>${esc(s.name)}</b> <span class="small muted">${s.items_pending ? `items not filled in yet (${s.item_count} in WEX)` : s.item_count + ' items'} · ${esc(s.because)}</span></span><button class="btn sm" data-acc="${s.checklist_id}">Add</button></div>`).join('')}
      <div class="row" style="gap:8px">${sug.items.length > 1 ? '<button class="btn red sm" data-acc="all">Add all</button>' : ''}<button class="btn ghost sm" data-dismiss="1">Not for this job</button></div></div>` : ''}
    ${cls.map(c => `<details class="ck-card" ${c.status !== 'complete' ? 'open' : ''}><summary><b>${esc(c.display_name || c.name)}</b> <span class="pill ${c.status === 'complete' ? 'ok' : ''}">${c.status === 'complete' ? 'Complete' : 'Open'}</span> <span class="small muted">${c.done}/${c.total}${c.skipped ? ` · ${c.skipped} skipped` : ''}${c.document_ids?.length ? ' · on invoice/proposal' : ''}</span></summary>
      ${c.items.filter(i => i.active).map(i => itemHtml(c, i)).join('') || '<p class="muted small">No items filled in yet for this template.</p>'}
      <div class="row" style="gap:8px;margin-top:8px"><label style="flex:1">Completed by<select data-cby="${c.checklist_id}" data-jc="${c.id}"><option value="">—</option>${[...new Set([...(staff || []).map(t => t.name), c.completed_by].filter(Boolean))].map(n => `<option ${c.completed_by === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>${c.completed_at ? `<span class="small muted">${fmtAt(c.completed_at)}</span>` : ''}</div>
      <label>Comments<textarea data-cmt="${c.checklist_id}" data-jc="${c.id}" rows="2">${esc(c.comment || '')}</textarea></label>
      ${admin || ME.role === 'tech' ? `<div class="row noprint" style="margin-top:6px"><button type="button" class="btn ghost sm" data-ckcopy="${c.checklist_id}">Add another copy</button></div>` : ''}</details>`).join('')}
    ${admin || ME.role === 'tech' ? `<div class="ck-picker noprint" id="ckpicker"><div class="row" style="gap:8px;align-items:center"><input id="ckq" placeholder="Add a checklist: search templates…" autocomplete="off" style="flex:1"><button type="button" class="btn ghost sm" id="ckcancel" data-dismiss hidden>Cancel</button></div><div id="ckres" class="ck-pop" hidden></div></div>` : ''}`;
  const redo = () => checklistsPanel(host, jobId);
  host.querySelectorAll('[data-acc]').forEach(b => b.onclick = async () => { try { await post(`/jobs/${jobId}/checklists/suggestions/accept`, b.dataset.acc === 'all' ? { all: true } : { checklist_ids: [+b.dataset.acc] }); toast('Added'); redo(); } catch (e) { toast(e.message); } });
  host.querySelector('[data-dismiss]')?.addEventListener('click', async () => { await post(`/jobs/${jobId}/checklists/suggestions/dismiss`, { all: true }); redo(); });
  const send = async (el, body) => { try { await post(`/jobs/${jobId}/checklists/${el.dataset.c}/items`, { item_id: +el.dataset.i, job_checklist_id: +el.dataset.jc, ...body }); redo(); } catch (e) { toast(e.message); redo(); } };
  host.querySelectorAll('[data-k]').forEach(el => el.onchange = () => {
    const k = el.dataset.k;
    if (k === 'chk') send(el, { done: el.checked, value: el.closest('.ck-item').querySelector('[data-k=data]')?.value || undefined });
    else if (k === 'data') { if (el.closest('.ck-item').querySelector('[data-k=chk]')?.checked) send(el, { done: true, value: el.value }); }
    else if (k === 'pf') send(el, { result: el.value, done: !!el.value });
    else if (k === 'num') send(el, { value_number: el.value === '' ? undefined : +el.value, done: el.value !== '' });
    else send(el, { value: el.value, done: !!el.value });
  });
  host.querySelectorAll('[data-skip]').forEach(b => b.onclick = async () => { const [cid, iid] = b.dataset.skip.split(':'); try { await post(`/jobs/${jobId}/checklists/${cid}/items`, { item_id: +iid, job_checklist_id: +b.dataset.skip.split(":")[2], skipped: !b.textContent.includes('✓') }); redo(); } catch (e) { toast(e.message); } });
  host.querySelectorAll('[data-cby]').forEach(s => s.onchange = async () => { await patch(`/jobs/${jobId}/checklists/${s.dataset.cby}`, { completed_by: s.value, job_checklist_id: +s.dataset.jc }); toast('Saved'); });
  host.querySelectorAll('[data-ckcopy]').forEach(b => b.onclick = async () => { b.disabled = true; try { await post(`/jobs/${jobId}/checklists`, { checklist_id: +b.dataset.ckcopy, another_copy: true }); toast('Copy added'); redo(); } catch (e) { toast(e.message); b.disabled = false; } });
  host.querySelectorAll('[data-cmt]').forEach(t => t.onchange = async () => { await patch(`/jobs/${jobId}/checklists/${t.dataset.cmt}`, { comment: t.value, job_checklist_id: +t.dataset.jc }); toast('Saved'); });
  const q = $('#ckq'), box = $('#ckpicker'), res = $('#ckres'), cancel = $('#ckcancel');
  if (q) {
    const fill = async () => {
      const r = await api(`/checklists?q=${encodeURIComponent(q.value)}`), have = new Set(cls.map(c => c.checklist_id));
      res.innerHTML = r.slice(0, 12).map(t => `<div class="row" style="gap:8px;margin:3px 0"><span style="flex:1">${esc(t.name)} <span class="small muted">${t.items_pending ? `${t.expected_item_count || 0} items (not filled in)` : t.item_count + ' items'}${t.applies_to_types.length ? ' · ' + esc(t.applies_to_types.join(', ')) : ''}${have.has(t.id) ? ' · already on this job' : ''}</span></span>${have.has(t.id) ? `<button class="btn ghost sm" data-add="${t.id}" data-copy="1">Add another copy</button>` : `<button class="btn sm" data-add="${t.id}">Add</button>`}</div>`).join('') || '<p class="small muted">No match — keep typing or Cancel</p>';
      res.hidden = false; cancel.hidden = false;
      res.querySelectorAll('[data-add]').forEach(b => b.onclick = async ev => { ev.stopPropagation(); await post(`/jobs/${jobId}/checklists`, { checklist_id: +b.dataset.add, ...(b.dataset.copy ? { another_copy: true } : {}) }); redo(); });
    };
    const openPicker = () => {
      if (box._open) return;
      box._open = true;
      attachDismiss(box, { onClose: () => { box._open = false; res.hidden = true; res.innerHTML = ''; cancel.hidden = true; q.blur(); } });
    };
    q.addEventListener('focus', () => { openPicker(); fill(); });
    q.addEventListener('click', () => { openPicker(); fill(); });
    q.oninput = debounce(() => { openPicker(); fill(); }, 200);
  }
}

// ---- internal cost / margin card (admin only, never printed)
const marginTxt = c => `${money(c.revenue)} revenue − ${money(c.cost)} cost = <b>${money(c.margin)}</b> margin${c.margin_pct != null ? ` (${c.margin_pct}%)` : ''}`;
async function costCard(host, kind, id) {
  if (!host || ME.role !== 'admin') return;
  let c; try { c = await api(`/${kind}/${id}/costs`); } catch { return; }
  host.innerHTML = `<h2>🔒 Job cost &amp; margin <span class="small muted">(internal — never on the invoice, print or customer views)</span></h2><p>${marginTxt(c)}</p>${c.lines_missing_cost ? `<p class="small muted">${c.lines_missing_cost} line(s) have no cost on file, so margin is overstated.</p>` : ''}
    ${(c.invoices || []).length ? `<table class="sl"><tr><th>Invoice</th><th>Status</th><th class="right">Revenue</th><th class="right">Cost</th><th class="right">Margin</th></tr>${c.invoices.map(x => `<tr><td data-label="Invoice"><a href="#/documents/${x.document_id}">${esc(x.number)}</a></td><td data-label="Status">${esc(x.status)}</td><td data-label="Revenue" class="right">${money(x.revenue)}</td><td data-label="Cost" class="right">${money(x.cost)}</td><td data-label="Margin" class="right">${money(x.margin)}${x.margin_pct != null ? ` <span class="small muted">${x.margin_pct}%</span>` : ''}</td></tr>`).join('')}</table>` : ''}
    ${(c.lines || []).length ? `<div class="lines costlines"><div class="linehead"><span>Line</span><span class="right">Qty</span><span class="right">Sell</span><span class="right">Unit cost</span></div>${c.lines.map(l => `<div class="linecard"><div class="lc-desc"><b>${esc(l.name || l.description || '')}</b>${l.cost_category ? ` <span class="small muted">${esc(l.cost_category)}</span>` : ''}</div><div class="lc-nums"><div class="lc-field"><span class="lc-lab">Qty</span><span class="lc-val">${l.qty}</span></div><div class="lc-field"><span class="lc-lab">Sell</span><span class="lc-val">${money(l.unit_price)}</span></div><div class="lc-field"><span class="lc-lab">Unit cost</span><span class="lc-val">${l.unit_cost == null ? '—' : money(l.unit_cost)}</span></div></div></div>`).join('')}</div>` : ''}`;
}

// ---- invoice / proposal: dates (issued, terms, due), print link, cost card
/** Files attached to an invoice/proposal, each with an office toggle "Include with customer invoice". */
async function docFilesPanel(host, docId, jobId, admin) {
  const [res, jobRes] = await Promise.all([api('/files?document_id=' + docId).catch(() => ({ items: [] })), jobId ? api('/files?job_id=' + jobId).catch(() => ({ items: [] })) : Promise.resolve({ items: [] })]);
  const onDoc = (res.items || []).filter(f => f.source === 'files');
  const ids = new Set(onDoc.map(f => f.id));
  const jobOnly = (jobRes.items || []).filter(f => f.source === 'files' && !ids.has(f.id) && !f.document_id);
  const row = (f, linked) => { const href = BASE + f.url; const img = /^image\//.test(f.content_type || '');
    return '<li>' + (img ? '<a class="att-preview" href="' + href + '" target="_blank" rel="noopener"><img loading="lazy" src="' + href + '" alt=""></a>' : '<a class="btn ghost sm" href="' + href + '" target="_blank" rel="noopener">' + (/pdf/.test(f.content_type || '') ? 'PDF' : 'Open') + '</a>') +
      '<div><b>' + esc(f.filename || 'file') + '</b>' + (f.customer_visible && linked ? ' <span class="pill ok">Included with customer invoice</span>' : '') + (f.note ? '<div class="small">' + esc(f.note) + '</div>' : '') +
      '<div class="small muted">' + fmtAt(f.at) + ' \u00b7 ' + esc(f.uploaded_by || '') + ' \u00b7 ' + kbOf(f.size) + '</div>' +
      (admin && linked ? '<label class="row small" style="flex-direction:row;font-weight:400;gap:6px;margin-top:4px"><input type="checkbox" data-cv="' + f.id + '" ' + (f.customer_visible ? 'checked' : '') + '> Include with customer invoice</label>' : '') +
      (admin && !linked ? '<div class="small muted">On the job, not attached to this invoice</div>' : '') + '</div></li>'; };
  host.innerHTML = '<h2>Files &amp; receipts <span class="small muted">(' + onDoc.length + ')</span></h2>' +
    '<p class="small muted">Tick <b>Include with customer invoice</b> to show a photo or receipt on the customer\'s invoice page and in the invoice email. Unticked files stay staff-only.</p>' +
    (onDoc.length ? '<ul class="att-list">' + onDoc.map(f => row(f, true)).join('') + '</ul>' : '<p class="muted">No files attached to this invoice</p>') +
    (jobOnly.length ? '<details><summary class="small">Files on the job (' + jobOnly.length + ')</summary><ul class="att-list">' + jobOnly.map(f => row(f, false)).join('') + '</ul></details>' : '');
  host.querySelectorAll('[data-cv]').forEach(cb => cb.onchange = async () => { cb.disabled = true;
    try { await api('/files/' + cb.dataset.cv, { method: 'PATCH', body: { customer_visible: cb.checked } }); toast(cb.checked ? 'Included with customer invoice' : 'Now staff-only'); }
    catch (e) { toast(e.message); }
    docFilesPanel(host, docId, jobId, admin); });
}

async function docExtras(id) {
  const d = await api(`/documents/${id}`), admin = ME.role === 'admin', draft = d.status === 'draft';
  const box = document.createElement('div'); box.className = 'noprint'; box.style.cssText = 'max-width:820px;margin:10px auto';
  box.innerHTML = `<div class="card" id="doc-issued"><div class="row" style="gap:12px;flex-wrap:wrap"><span>Issued <b>${esc(d.issue_date || '—')}</b></span><span>Terms <b>${esc(d.payment_terms || '—')}</b></span><span>Due <b>${esc(d.due_date || '—')}</b></span>${d.overdue ? ` <span class="pill d-overdue">Overdue ${d.days_overdue}d</span>` : ''}${d.invoice_name ? `<span>Name <b>${esc(d.invoice_name)}</b></span>` : ''}${d.wex_number ? `<span class="small muted">WEX ${esc(d.wex_number)}</span>` : ''}<span class="sp"></span>
    ${d.customer_po ? `<span>PO <b>${esc(d.customer_po)}</b></span>` : ''}
    <a class="btn red sm" target="_blank" rel="noopener" href="${BASE}/api/print/document/${id}">Print view (customer copy)</a></div>
    ${admin ? `<details style="margin-top:6px"><summary class="small">Edit dates / terms</summary><form class="row" id="ddf" style="gap:8px;margin-top:6px"><label>Issued<input type="date" name="issue_date" value="${esc(d.issue_date || '')}"></label><label>Terms<input name="payment_terms" value="${esc(d.payment_terms || '')}" placeholder="Net 30, Upon Receipt" list="terms"><datalist id="terms"><option>Upon Receipt</option><option>Net 15</option><option>Net 30</option></datalist></label><label>Due<input type="date" name="due_date" value="${esc(d.due_date || '')}"></label><label>Invoice name<input name="invoice_name" maxlength="80" value="${esc(d.invoice_name || '')}" placeholder="e.g. AC repair, Smith"></label><label>Customer PO<input name="customer_po" maxlength="80" value="${esc(d.customer_po || '')}" placeholder="Customer PO #"></label><button class="btn sm">Save</button></form><p class="small muted">Leave Due empty to calculate it from Issued + Net days.</p></details>` : ''}</div>
    <div class="card" id="r3-cost"></div><div class="card" id="r3-doc-ck"></div>`;
  $('#app').appendChild(box);
  $('#ddf')?.addEventListener('submit', async e => { e.preventDefault(); const b = formData(e.target); const body = { issue_date: b.issue_date || null, payment_terms: b.payment_terms || null, invoice_name: b.invoice_name || '', customer_po: b.customer_po || '' }; if (b.due_date && b.due_date !== d.due_date) body.due_date = b.due_date; try { await patch(`/documents/${id}`, body); toast('Saved'); route(); } catch (er) { toast(er.message); } });
  costCard($('#r3-cost'), 'documents', id).then(() => { if (!$('#r3-cost').innerHTML) $('#r3-cost').remove(); });
  const cks = await api(`/documents/${id}/checklists`).catch(() => ({ items: [] }));
  { const fb = document.createElement('div'); fb.className = 'card noprint'; fb.id = 'doc-files'; $('#r3-doc-ck').insertAdjacentElement('beforebegin', fb); docFilesPanel(fb, id, d.job_id, admin); }
  $('#r3-doc-ck').innerHTML = (cks.items || []).length ? `<h2>Checklists on this ${d.kind === 'estimate' ? 'proposal' : 'invoice'}</h2>${cks.items.map(c => `<p><b>${esc(c.display_name || c.name)}</b> <span class="pill">${c.status}</span> <span class="small muted">${c.done}/${c.total}</span></p>`).join('')}` : '';
  if (!(cks.items || []).length) $('#r3-doc-ck').remove();
}

// ---- job page extras
async function jobExtras(id) {
  const j = await api(`/jobs/${id}`), admin = ME.role === 'admin';
  checklistsPanel($('#r3-checklists'), id);
  filesPanel($('#r3-files'), { job_id: id }, { title: 'Attachments' });
  if (admin) costCard($('#r3-jobcost'), 'jobs', id).then(() => { if (!$('#r3-jobcost').innerHTML) $('#r3-jobcost').remove(); });
  const eq = $('#r3-equipment'); if (eq) {
    const cur = j.linked_equipment || [];
    eq.innerHTML = `<h2>Equipment on this job <span class="small muted">(${cur.length})</span></h2>${cur.map(e => `<div class="small"><b>${esc(e.label || e.unit_type || e.equip_type || 'Unit')}</b> ${esc([e.brand, e.model].filter(Boolean).join(' '))} ${e.serial ? `<span class="muted">S/N ${esc(e.serial)}</span>` : ''}</div>`).join('') || '<p class="muted">None linked</p>'}
      <div class="noprint"><select id="eqsel"><option value="">+ Link a unit from this customer…</option></select></div>`;
    api(`/customers/${j.customer_id}/equipment`).then(r => { const have = new Set(cur.map(c => c.id)); $('#eqsel').innerHTML += (r.items || []).filter(e => !have.has(e.id)).map(e => `<option value="${e.id}">${esc([e.label || e.unit_type, e.make, e.model, e.serial].filter(Boolean).join(' · '))}</option>`).join(''); });
    $('#eqsel').onchange = async ev => { if (!ev.target.value) return; await post(`/jobs/${id}/equipment`, { equipment_id: +ev.target.value }); route(); };
  }
}

// ---- customer page: files tab content
// Keep customer-profile file counts (Notes & Files KPI, Notes & Files tab, Files & photos badge) in sync after uploads.
async function refreshProfileFileCounts(cid) {
  if (!document.querySelector('#profbody .cpsec[data-sec="files"]')) return;
  try {
    const n = ((await api('/files?customer_id=' + cid)).items || []).length;
    const fb = document.querySelector('.cpsec[data-sec="files"] > .cpsec-toggle .sc-count'); if (fb) fb.textContent = n;
    const kpi = document.querySelector('.prof .kpis .cpk-nf');
    if (kpi) { const notesN = +(kpi.dataset.notes || 0); kpi.querySelector('b').textContent = notesN + n; kpi.querySelector('small').textContent = notesN + ' notes · ' + n + ' files'; }
    const tb = document.querySelector('.cptab[data-cptab="notes"] .cptab-n');
    if (tb) tb.textContent = +((kpi && kpi.dataset.notes) || 0) + n;
  } catch {}
}
async function customerFiles(host, cid) {
  if (!host) return;
  const links = { customer_id: cid }, title = 'Files (all jobs, locations and equipment)';
  const [res, lim, prof, cust] = await Promise.all([api('/files?customer_id=' + cid), api('/files/limits').catch(() => null),
    api(`/customers/${cid}/profile`).catch(() => ({ locations: [] })), api(`/customers/${cid}`).catch(() => ({ jobs: [], documents: [] }))]);
  const items = res.items || [];
  const locs = prof.locations || [];
  const locName = l => locationPropertyName(l.label, l.address) || l.address || ('Location ' + l.id);
  const locById = new Map(locs.map(l => [l.id, l]));
  const eqLoc = new Map(); for (const l of locs) for (const e of (l.equipment || [])) eqLoc.set(e.id, l.id);
  const jobLoc = new Map((cust.jobs || []).filter(jb => jb.location_id).map(jb => [jb.id, jb.location_id]));
  const docJob = new Map((cust.documents || []).filter(d => d.job_id).map(d => [d.id, d.job_id]));
  // A file's location: its own location_id, else its equipment's location, else its job's location (directly or through its invoice).
  const fileLoc = p => {
    let lid = p.location_id || (p.equipment_id && eqLoc.get(p.equipment_id)) || (p.job_id && jobLoc.get(p.job_id)) || null;
    if (!lid && p.document_id && docJob.get(p.document_id)) lid = jobLoc.get(docJob.get(p.document_id)) || null;
    return lid && locById.has(lid) ? lid : null;
  };
  const rows = items.map(p => { const lid = fileLoc(p); return { p, lid, lname: lid ? locName(locById.get(lid)) : '' }; });
  const newest = (a, b) => String(b.p.at || '').localeCompare(String(a.p.at || '')) || (b.p.id - a.p.id);
  let sortMode = localStorage['fx.custFilesSort'] === 'location' ? 'location' : 'newest';
  let filter = 'all';
  const usedIds = [...new Set(rows.map(r => r.lid).filter(Boolean))];
  const hasNone = rows.some(r => !r.lid);
  const item = r => { const p = r.p; const href = BASE + p.url; const img = /^image\//.test(p.content_type || '');
    return `<li data-file="${p.id}">${img ? `<a class="att-preview" href="${href}" target="_blank" rel="noopener"><img loading="lazy" src="${href}" alt=""></a>` : `<a class="btn ghost sm" href="${href}" target="_blank" rel="noopener">${/pdf/.test(p.content_type || '') ? 'PDF' : 'Open'}</a>`}<div class="cf-main"><b>${esc(p.filename || 'file')}</b>${p.note ? `<div class="small">${esc(p.note)}</div>` : ''}<div class="small muted">${fmtAt(p.at)}${p.job_no ? ' · ' + esc(p.job_no) : ''} · ${esc(p.uploaded_by || '')} · ${kbOf(p.size)}</div><div class="cf-loc"><span class="chip cf-locbadge ${r.lid ? '' : 'cf-noloc'}">📍 ${esc(r.lid ? r.lname : 'General / No location')}</span></div></div></li>`; };
  const controls = rows.length ? `<div class="cf-controls noprint">
      <div class="cf-sort" role="group" aria-label="Sort files"><span class="small muted">Sort by:</span><button type="button" class="qchip" data-cfsort="newest">Newest</button><button type="button" class="qchip" data-cfsort="location">Location (A–Z)</button></div>
      <label class="cf-filter small">Filter by location <select data-cffilter><option value="all">All locations</option>${locs.map(l => '<option value="' + l.id + '">' + esc(locName(l)) + (usedIds.includes(l.id) ? ' (' + rows.filter(r => r.lid === l.id).length + ')' : '') + '</option>').join('')}${hasNone ? '<option value="none">No location (' + rows.filter(r => !r.lid).length + ')</option>' : ''}</select></label>
    </div>` : '';
  host.innerHTML = `<h2>${esc(title)} <span class="small muted">(${items.length})</span></h2>${controls}<div class="cf-list"></div>
    <form class="att-form noprint"><div class="row"><input type="file" name="file" accept="image/*,application/pdf"><input name="note" placeholder="Note (optional)" style="flex:1;min-width:120px"><button class="btn sm">Upload</button></div>
      <p class="small muted">${esc(lim?.message || 'Photos are shrunk to about 300 KB before upload; PDFs up to 2 MB.')}${lim ? ` Used ${kbOf(lim.used_bytes)} of ${kbOf(lim.total_bytes)}.` : ''}</p></form>`;
  const paint = () => {
    let list = rows.filter(r => filter === 'all' || (filter === 'none' ? !r.lid : String(r.lid) === String(filter)));
    let html = '';
    if (!list.length) html = list.length ? '' : `<p class="muted">${rows.length ? 'No files for this location.' : 'No files yet'}</p>`;
    else if (sortMode === 'location') {
      const groups = new Map();
      for (const r of list) { const k = r.lid || 0; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
      const nm = k => k ? locName(locById.get(k)) : '';
      const keys = [...groups.keys()].sort((a, b) => (a === 0) - (b === 0) || nm(a).localeCompare(nm(b), undefined, { sensitivity: 'base' }));
      html = keys.map(k => `<div class="cf-group"><div class="cf-group-h">📍 ${esc(k ? nm(k) : 'General / No location')} <span class="sc-count">${groups.get(k).length}</span></div><ul class="att-list">${groups.get(k).sort(newest).map(item).join('')}</ul></div>`).join('');
    } else html = `<ul class="att-list">${list.sort(newest).map(item).join('')}</ul>`;
    host.querySelector('.cf-list').innerHTML = html;
    host.querySelectorAll('[data-cfsort]').forEach(b => b.classList.toggle('on', b.dataset.cfsort === sortMode));
  };
  host.querySelectorAll('[data-cfsort]').forEach(b => b.onclick = () => { sortMode = b.dataset.cfsort; localStorage['fx.custFilesSort'] = sortMode; paint(); });
  const fsel = host.querySelector('[data-cffilter]'); if (fsel) fsel.onchange = () => { filter = fsel.value; paint(); };
  paint();
  host.querySelector('form')?.addEventListener('submit', async e => { e.preventDefault(); const f = e.target.file.files[0]; if (!f) return toast('Choose a photo or PDF'); const b = e.target.querySelector('button'); b.disabled = true;
    try { await uploadFileTo(links, f, e.target.note.value); toast('File added'); await customerFiles(host, cid); refreshProfileFileCounts(cid); } catch (er) { toast(er.message); b.disabled = false; } });
}

// ================= Price book (manual management, costs, duplicates, supplier catalog, markup) =================
const PBV = [['items', 'Items'], ['dups', 'Find duplicates'], ['catalog', 'Supplier catalog'], ['markup', 'Markup matrix']];
const pctTxt = v => v == null ? '' : v + '%';
async function priceBookPage() {
  const _rt = ROUTE_GEN;
  const admin = ME.role === 'admin', view = admin ? (qs().get('view') || 'items') : 'items';
  const tabs = admin ? `<div class="row chips-wrap" style="margin:8px 0 12px">${PBV.map(([k, t]) => `<a class="qchip ${view === k ? 'on' : ''}" href="#/pricebook?view=${k}">${t}</a>`).join('')}</div>` : '';
  if (!setApp(`<div class="row"><h1>Price book</h1></div>${tabs}<div id="pbv"><p class="muted">Loading…</p></div>`, _rt)) return;
  const host = $('#pbv');
  if (view === 'dups') return pbDups(host);
  if (view === 'catalog') return pbCatalog(host);
  if (view === 'markup') return pbMarkup(host);
  return pbItems(host, admin);
}
function pbForm(p, admin) {
  const v = f => esc(p?.[f] ?? '');
  return `<form class="f pbform" data-id="${p?.id || ''}"><label>Name<input name="name" required maxlength="200" value="${v('name')}"></label><label>SKU / code<input name="sku" maxlength="80" value="${v('sku')}"></label>
    <label style="grid-column:1/-1">Description<input name="description" maxlength="500" value="${v('description')}"></label><label>Category<input name="category" list="pbcats" value="${v('category')}"></label><label>Unit<input name="unit" placeholder="ea, hr, visit" value="${v('unit')}"></label>
    <label>Type<select name="kind">${['service', 'part', 'checklist'].map(k => `<option ${(p?.kind || 'part') === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
    <label>Unit price<input name="regular_price" type="number" step="0.01" min="0" value="${v('regular_price')}"></label>
    <label>🔒 Unit cost<input name="cost" type="number" step="0.01" min="0" value="${v('cost')}"></label><label>🔒 Vendor / supplier<input name="vendor" value="${v('vendor')}"></label><label>🔒 Supplier part #<input name="supplier_sku" value="${v('supplier_sku')}"></label><label>🔒 Cost category<input name="cost_category" value="${v('cost_category')}"></label>
    <label style="grid-column:1/-1">🔒 Internal note<input name="internal_note" maxlength="500" value="${v('internal_note')}"></label>
    <label class="row" style="flex-direction:row;gap:6px;font-weight:400"><input type="checkbox" name="taxable" ${p?.taxable === 0 ? '' : 'checked'}> Taxable</label><label class="row" style="flex-direction:row;gap:6px;font-weight:400"><input type="checkbox" name="active" ${p?.active === 0 ? '' : 'checked'}> Active</label>
    <label class="row" style="flex-direction:row;gap:6px;font-weight:400"><input type="checkbox" name="price_locked" ${p?.price_locked ? 'checked' : ''}> Lock price (supplier updates and the markup matrix will not change it)</label>
    <div class="row" style="grid-column:1/-1;gap:8px"><button class="btn red">${p ? 'Save' : 'Add item'}</button><span class="small muted">🔒 = staff only; never on invoices, estimates, print views or customer pages.</span></div></form>`;
}
function pbBody(f) {
  const b = formData(f); b.taxable = f.taxable.checked; b.active = f.active.checked; b.price_locked = f.price_locked.checked;
  for (const k of ['regular_price', 'cost']) if (b[k] === undefined || b[k] === '') delete b[k]; else b[k] = +b[k];
  for (const k of ['sku', 'description', 'category', 'unit', 'vendor', 'supplier_sku', 'cost_category', 'internal_note']) if (b[k] === undefined && f.dataset.id) b[k] = '';
  return b;
}
/** Create/save with the duplicate guard: the server answers 409 with candidates; the person picks merge / keep both / skip. */
async function pbSave(body, id) {
  try { return id ? await patch(`/price-book/${id}`, body) : await post('/price-book', body); }
  catch (er) {
    const dups = er.data?.duplicates; if (er.status !== 409 || !dups?.length) throw er;
    return new Promise((res, rej) => {
      const d = dlgBox(`<h2>Looks like an item you already have</h2><p class="small muted">${esc(er.message)}</p>${dups.map(x => `<div class="row" style="gap:8px;margin:6px 0"><span style="flex:1"><b>${esc(x.name)}</b> <span class="small muted">${esc(x.sku || '')} · ${x.regular_price != null ? money(x.regular_price) : ''} · ${Math.round(x.score * 100)}% · ${esc((x.reasons || []).join(', '))}</span></span><button class="btn sm" data-merge="${x.id}">Merge into this</button></div>`).join('')}
        <div class="row" style="gap:8px;margin-top:10px"><button class="btn red" id="kb">Keep both</button><button class="btn ghost" id="sk">Skip (don’t add)</button></div>`);
      d.querySelectorAll('[data-merge]').forEach(b => b.onclick = async () => { d.close(); try { res(await post('/price-book', { ...body, merge_into: +b.dataset.merge })); } catch (e2) { rej(e2); } });
      d.querySelector('#kb').onclick = async () => { d.close(); try { res(await post('/price-book', { ...body, on_duplicate: 'keep_both' })); } catch (e2) { rej(e2); } };
      d.querySelector('#sk').onclick = () => { d.close(); rej(Object.assign(new Error('Skipped'), { handled: true })); };
    });
  }
}
async function pbItems(host, admin) {
  const q = qs(), p = { q: q.get('q') || '', category: q.get('category') || '', status: q.get('status') || 'active', page: +(q.get('page') || 0) }, LIM = 50;
  const lc = listControl({ key: 'pricebook', route, zeroBased: true, options: [
    ['default', 'Default order'], ['name', 'Name A–Z'], ['name_desc', 'Name Z–A'], ['newest', 'Newest'], ['oldest', 'Oldest'],
    ['price_desc', 'Price high→low'], ['price_asc', 'Price low→high'], ['category', 'Category A–Z'], ['sku', 'SKU'], ['kind', 'Type'], ['status', 'Active first'],
    ...(admin ? [['cost_desc', 'Cost high→low'], ['cost_asc', 'Cost low→high'], ['margin_desc', 'Margin high→low'], ['vendor', 'Vendor A–Z']] : [])
  ], date: admin ? { label: 'Cost updated' } : undefined });
  const [res, fac] = await Promise.all([api(`/price-book?paged=1&limit=${LIM}&offset=${p.page * LIM}&q=${encodeURIComponent(p.q)}&category=${encodeURIComponent(p.category)}${admin ? '&status=' + p.status : ''}&${lc.params().toString()}`), api('/price-book/facets').catch(() => ({ categories: [] }))]);
  const cats = (fac.categories || []).map(c => typeof c === 'string' ? c : c.category || c.name).filter(Boolean);
  const href = o => '#/pricebook?' + new URLSearchParams({ q: p.q, category: p.category, status: p.status, page: 0, ...o }).toString();
  host.innerHTML = `<form id="pq" class="row pb-filters" style="gap:8px;flex-wrap:wrap"><input name="q" value="${esc(p.q)}" placeholder="Search name, SKU, alias, description" style="flex:1;min-width:180px"><select name="category"><option value="">All categories</option>${cats.map(c => `<option ${p.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
      ${admin ? `<select name="status">${['active', 'inactive', 'all'].map(s => `<option ${p.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>` : ''}<button class="btn sm">Search</button></form>
    <datalist id="pbcats">${cats.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
    ${lc.html()}
    <p class="small muted">${res.total} item(s)${p.page ? ` · page ${p.page + 1}` : ''}</p>
    <div class="card"><table class="sl"><tr><th>Item</th><th>SKU</th><th>Category</th><th class="right">Price</th>${admin ? '<th class="right">🔒 Cost</th><th class="right">🔒 Margin</th><th></th>' : ''}</tr>
    ${res.items.map(i => `<tr class="${i.active === 0 ? 'inactive' : ''}"><td data-label="Item"><b>${esc(i.name)}</b>${i.active === 0 ? ' <span class="pill">inactive</span>' : ''}${i.price_locked ? ' 🔒' : ''}${i.description ? `<div class="small muted">${esc(i.description)}</div>` : ''}${admin && i.vendor ? `<div class="small muted">🔒 ${esc(i.vendor)}${i.supplier_sku ? ' · ' + esc(i.supplier_sku) : ''}</div>` : ''}</td><td data-label="SKU" class="mono small">${esc(i.sku || '')}</td><td data-label="Category">${esc(i.category || '')}</td>
      <td data-label="Price" class="right">${i.regular_price == null ? '<span class="muted">not set</span>' : money(i.regular_price)}${i.lower_price != null ? `<div class="small muted">plan ${money(i.lower_price)}</div>` : ''}</td>
      ${admin ? `<td data-label="Cost" class="right">${i.cost == null ? '' : money(i.cost)}${i.cost_updated_at ? `<div class="small muted">${esc(String(i.cost_updated_at).slice(0, 10))}</div>` : ''}</td><td data-label="Margin" class="right">${i.cost != null && i.regular_price ? Math.round((i.regular_price - i.cost) / i.regular_price * 100) + '%' : ''}</td>
      <td class="noprint" style="white-space:nowrap"><button class="btn ghost sm" data-edit="${i.id}">Edit</button> <button class="btn ghost sm" data-dup="${i.id}">Duplicate</button> <button class="btn ghost sm" data-act="${i.id}:${i.active === 0 ? 1 : 0}">${i.active === 0 ? 'Reactivate' : 'Deactivate'}</button></td>` : ''}</tr>`).join('') || `<tr><td colspan="7" class="muted">Nothing matches</td></tr>`}</table>
    <div class="row" style="margin-top:8px">${p.page > 0 ? `<a class="btn ghost sm" href="${href({ page: p.page - 1 })}">← Previous</a>` : ''}<span class="sp"></span>${(p.page + 1) * LIM < res.total ? `<a class="btn ghost sm" href="${href({ page: p.page + 1 })}">Next →</a>` : ''}</div></div>
    ${admin ? `<details class="card" id="pbadd" style="margin-top:10px"><summary class="btn ghost sm">+ Add price book item</summary>${pbForm(null, true)}</details>` : ''}`;
  lc.bind(host);
  $('#pq').onsubmit = e => { e.preventDefault(); const f = e.target; location.hash = href({ q: f.q.value, category: f.category.value, status: f.status?.value || 'active', page: 0 }); };
  if (!admin) return;
  const wire = f => f.onsubmit = async e => { e.preventDefault(); try { await pbSave(pbBody(e.target), +e.target.dataset.id || 0); toast('Saved'); route(); } catch (er) { if (!er.handled) toast(er.message); } };
  wire($('#pbadd form'));
  host.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => { const it = res.items.find(x => x.id === +b.dataset.edit); const d = dlgBox(`<h2>Edit item</h2>${pbForm(it, true)}<button class="btn ghost sm" id="xx">Close</button>`); d.querySelector('#xx').onclick = d.close; wire(d.querySelector('form')); });
  host.querySelectorAll('[data-dup]').forEach(b => b.onclick = async () => { try { await post(`/price-book/${b.dataset.dup}/duplicate`); toast('Copied as “(copy)”'); route(); } catch (er) { toast(er.message); } });
  host.querySelectorAll('[data-act]').forEach(b => b.onclick = async () => { const [id, a] = b.dataset.act.split(':'); const it = res.items.find(x => x.id === +id); if (a !== '1' && !await sureDialog({ message: `This will deactivate ${it ? '“' + it.name + '”' : 'this price book item'}. It can be reactivated later.`, ok: 'Deactivate' })) return; try { await patch(`/price-book/${id}`, { active: a === '1' }); route(); } catch (er) { toast(er.message); } });
}
async function pbDups(host) {
  const r = await api('/price-book/duplicates?limit=40');
  host.innerHTML = `<p class="small muted">Items that look like the same thing written differently (SKU formatting, units, word order). Nothing is merged unless you press Merge. Merging keeps the history, moves invoice lines to the item you keep and leaves the other inactive. ${r.total_groups} group(s) across ${r.items_checked} items.</p>
    ${r.groups.map((g, gi) => `<div class="card"><div class="small muted">${Math.round(g.score * 100)}% · ${esc((g.reasons || []).join(', '))}</div>${g.items.map(i => `<label class="row" style="flex-direction:row;gap:8px;font-weight:400;margin:4px 0"><input type="radio" name="keep${gi}" value="${i.id}" ${i === g.items[0] ? 'checked' : ''}> <span><b>${esc(i.name)}</b> <span class="small muted">${esc(i.sku || '')}${i.supplier_sku ? ' · ' + esc(i.supplier_sku) : ''} · ${i.regular_price != null ? money(i.regular_price) : 'no price'}${i.vendor ? ' · 🔒 ' + esc(i.vendor) : ''}${i.cost != null ? ' · 🔒 cost ' + money(i.cost) : ''}</span></span></label>`).join('')}
      <div class="row" style="gap:8px;margin-top:6px"><button class="btn red sm" data-merge="${gi}">Merge into the selected item</button><button class="btn ghost sm" data-no="${gi}">Not a duplicate</button></div></div>`).join('') || '<div class="card">No likely duplicates found.</div>'}`;
  host.querySelectorAll('[data-merge]').forEach(b => b.onclick = async () => { const gi = +b.dataset.merge, g = r.groups[gi], keep = +host.querySelector(`input[name=keep${gi}]:checked`).value; if (!await sureDialog({ message: 'This will merge these items. Invoice lines move to the one you keep; the others become inactive (nothing is deleted).', ok: 'Merge' })) return; try { await post('/price-book/merge', { keep_id: keep, remove_ids: g.items.map(i => i.id).filter(x => x !== keep) }); toast('Merged'); route(); } catch (e) { toast(e.message); } });
  host.querySelectorAll('[data-no]').forEach(b => b.onclick = async () => { const g = r.groups[+b.dataset.no]; for (let i = 1; i < g.items.length; i++) await post('/duplicates/dismiss', { kind: 'item', a_id: g.items[0].id, b_id: g.items[i].id }).catch(() => {}); route(); });
}

let CAT = { file: null, b64: null, name: '', resp: null };
const catBody = () => { const f = $('#catf'); const o = { supplier: f.supplier.value.trim(), rules: { mode: f.rmode.value, global_pct: f.rpct.value === '' ? undefined : +f.rpct.value }, options: { add_new: f.add_new.checked, deactivate_missing: f.deact.checked, cost_policy: f.policy.value } };
  if (f.header_row.value !== '') o.header_row = +f.header_row.value; if (CAT.map) o.mapping = CAT.map; if (CAT.decisions) o.decisions = CAT.decisions;
  if (CAT.b64) { o.data_base64 = CAT.b64; o.filename = CAT.name; } return o; };
async function pbCatalog(host) {
  const sups = await api('/price-book/catalog/suppliers').catch(() => []);
  host.innerHTML = `<div class="card"><h2>Update costs from a supplier catalog</h2><p class="small muted">CSV or Excel (all sheets are read). PDFs: convert first with <span class="mono">tools/catalog-pdf-to-csv.py</span>. You see a preview of every change and nothing is saved until you confirm. Costs stay internal.</p>
    <form id="catf" class="f"><label>Supplier<input name="supplier" list="sups" required placeholder="e.g. Goodman, Ruud"><datalist id="sups">${sups.map(s => `<option value="${esc(s.supplier)}">`).join('')}</datalist></label><label>File<input type="file" name="file" accept=".csv,.xlsx,.txt"></label>
      <label>Header row (blank = first)<input name="header_row" type="number" min="0"></label><label>Selling price<select name="rmode"><option value="none">Update cost only</option><option value="global_pct">Cost + markup %</option><option value="matrix">Use the markup matrix</option></select></label><label>Markup %<input name="rpct" type="number" step="0.1"></label>
      <label>If a part is in several places<select name="policy"><option value="latest">Use the most recent cost</option><option value="lowest">Use the lowest cost</option></select></label>
      <label class="row" style="flex-direction:row;gap:6px;font-weight:400"><input type="checkbox" name="add_new"> Add new items</label><label class="row" style="flex-direction:row;gap:6px;font-weight:400"><input type="checkbox" name="deact"> Deactivate this supplier’s items that are missing from the file</label>
      <div class="row" style="grid-column:1/-1;gap:8px"><button class="btn red" id="prev">Preview changes</button><a class="small" href="${BASE}/api/print/catalog-template.csv">Download the standard CSV template</a></div></form></div><div id="catout"></div>`;
  CAT = { b64: null, name: '', map: null, decisions: null };
  $('#catf').file.onchange = async e => { const f = e.target.files[0]; if (!f) return; CAT.name = f.name; const buf = new Uint8Array(await f.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000)); CAT.b64 = btoa(s); CAT.map = null; CAT.decisions = null; if (!$('#catf').supplier.value) $('#catf').supplier.value = f.name.replace(/\.\w+$/, '').replace(/[-_]\d.*$/, ''); };
  $('#catf').onsubmit = async e => { e.preventDefault(); if (!CAT.b64) return toast('Choose a file'); $('#catout').innerHTML = '<p class="muted">Reading…</p>'; try { catShow(await post('/price-book/catalog/preview', catBody())); } catch (er) { $('#catout').innerHTML = `<div class="card banner">${esc(er.message)}${er.status === 415 ? '' : ` <a href="${BASE}/api/print/catalog-template.csv">Standard CSV template</a>`}</div>`; } };
}
const FIELDS = [['sku', 'Supplier part #'], ['item_code', 'Our item code'], ['description', 'Description'], ['name', 'Name'], ['cost', 'Cost'], ['unit', 'Unit'], ['category', 'Category'], ['vendor', 'Vendor / brand']];
function catShow(p) {
  const out = $('#catout'), n = p.counts || {};
  if (p.needs_mapping) {
    out.innerHTML = `<div class="card"><h2>Match the columns</h2><p class="small muted">${esc(p.fallback || '')} <a href="${BASE}${p.template_url}">Standard CSV template</a></p><form id="mapf" class="f">${FIELDS.map(([k, t]) => `<label>${t}<select name="${k}"><option value="">—</option>${p.headers.map((h, i) => `<option value="${i}" ${(p.suggested_mapping || {})[k] === i ? 'selected' : ''}>${esc(h || '(blank ' + (i + 1) + ')')}</option>`).join('')}</select></label>`).join('')}<div><button class="btn red">Use these columns</button></div></form><p class="small muted">First rows: ${p.sample.slice(0, 3).map(r => esc(r.join(' | '))).join('<br>')}</p></div>`;
    $('#mapf').onsubmit = async e => { e.preventDefault(); CAT.map = Object.fromEntries([...new FormData(e.target)].filter(([, v]) => v !== '').map(([k, v]) => [k, +v])); try { catShow(await post('/price-book/catalog/preview', catBody())); } catch (er) { toast(er.message); } };
    return;
  }
  const sell = r => r.sell_new != null ? `<span class="small">→ sell ${money(r.sell_new)} (${r.markup_pct}% markup${r.margin_pct != null ? `, ${r.margin_pct}% margin` : ''})${(r.example || r.example_tiers) ? ' <span class="pill pend">example tiers</span>' : ''}</span>` : '';
  out.innerHTML = `<div class="card"><h2>Preview — ${esc(p.supplier)} <span class="small muted">${p.workbook ? 'workbook' : 'mapped columns'} · nothing saved yet</span></h2>
    <div class="row chips-wrap"><span class="qchip on">${n.cost_changes} cost change(s)</span><span class="qchip">${n.new} new</span><span class="qchip">${n.held_for_review} to review</span><span class="qchip">${n.unchanged} unchanged</span><span class="qchip">${n.missing_from_file} missing from file</span><span class="qchip">${n.invalid} invalid</span><span class="qchip">${n.skipped} skipped</span></div>
    ${p.workbook_note ? `<p class="small muted">${esc(p.workbook_note)}</p>` : ''}${p.sheets ? `<details><summary class="small">Sheets (${p.sheets.length})</summary><table class="sl"><tr><th>Sheet</th><th class="right">Parts</th><th class="right">Kits</th><th class="right">No price</th><th>Notes</th></tr>${p.sheets.map(s => `<tr><td data-label="Sheet">${esc(s.sheet)}</td><td data-label="Parts" class="right">${s.parsed}</td><td data-label="Kits" class="right">${s.kits}</td><td data-label="No price" class="right">${s.skipped_no_price}</td><td data-label="Notes" class="small">${s.discount_hint ? 'Discount hint: ' + esc(s.discount_hint.label) + '. ' : ''}${s.subtotal_mismatches ? s.subtotal_mismatches + ' kit subtotal(s) differ. ' : ''}</td></tr>`).join('')}</table></details>` : ''}
    ${p.duplicates_in_file ? `<p class="small">${p.duplicates_in_file.in_file} repeated part(s) across sheets; ${p.duplicates_in_file.price_conflicts} with different prices (the ${p.options.cost_policy === 'lowest' ? 'lowest' : 'most recent'} cost is used).</p>` : ''}
    ${p.cost_changes.length ? `<h3>Cost changes</h3><table class="sl"><tr><th>Item</th><th class="right">Old cost</th><th class="right">New cost</th><th>Matched by</th></tr>${p.cost_changes.slice(0, 100).map(c => `<tr><td data-label="Item"><b>${esc(c.name)}</b> <span class="small muted">${esc(c.supplier_sku || c.sku || '')}</span>${c.price_locked ? ' 🔒 price locked' : ''}</td><td data-label="Old" class="right">${c.old_cost == null ? '—' : money(c.old_cost)}</td><td data-label="New" class="right">${money(c.new_cost)} ${c.change_pct != null ? `<span class="small muted">${c.change_pct > 0 ? '+' : ''}${c.change_pct}%</span>` : ''}<div>${sell(c)}</div></td><td data-label="By" class="small">${esc(c.matched_by)}</td></tr>`).join('')}</table>${p.cost_changes.length > 100 ? `<p class="small muted">Showing 100 of ${p.cost_changes_total || p.cost_changes.length}.</p>` : ''}` : ''}
    ${p.held.length ? `<h3>Possible duplicates — decide each one</h3>${p.held.map(h => `<div class="card"><b>${esc(h.name)}</b> <span class="small muted">${esc(h.sku || h.item_code || '')} · row ${esc(h.row)}</span>${h.cost != null ? ` 🔒 ${money(h.cost)}` : ''}${(h.possible_duplicates || []).map(d => `<div class="small">Looks like <b>${esc(d.name)}</b> (${Math.round(d.score * 100)}%, ${esc((d.reasons || []).join(', '))})</div>`).join('')}<select data-dec="${esc(h.row)}"><option value="hold">Hold (skip for now)</option><option value="new">Keep both (add as new)</option><option value="skip">Skip</option>${(h.possible_duplicates || []).map(d => `<option value="merge:${d.id}">Merge into ${esc(d.name)}</option>`).join('')}</select></div>`).join('')}<div class="row"><button class="btn sm" id="redec">Update preview with my choices</button></div>` : ''}
    ${p.new.length ? `<h3>New items (${p.new_total || p.new.length})</h3><table class="sl"><tr><th>Item</th><th class="right">Cost</th></tr>${p.new.slice(0, 40).map(c => `<tr><td data-label="Item"><b>${esc(c.name)}</b> <span class="small muted">${esc(c.category || '')} ${c.kind === 'kit' ? '· kit' : ''}</span></td><td data-label="Cost" class="right">${c.cost == null ? 'no price' : money(c.cost)} ${sell(c)}</td></tr>`).join('')}</table>${p.new_total > 40 ? `<p class="small muted">…and ${p.new_total - 40} more.</p>` : ''}` : ''}
    ${p.invalid.length ? `<details><summary class="small">${p.invalid.length} invalid row(s)</summary>${p.invalid.slice(0, 30).map(x => `<div class="small">row ${esc(x.row)}: ${esc(x.reason)}</div>`).join('')}</details>` : ''}
    ${p.missing.length ? `<details><summary class="small">${p.missing.length} of this supplier’s items are not in the file</summary>${p.missing.slice(0, 40).map(x => `<div class="small">${esc(x.name)}</div>`).join('')}</details>` : ''}
    <div class="row" style="margin-top:12px;gap:8px"><button class="btn red big" id="apply" ${n.cost_changes || (p.options.add_new && n.new) || (p.options.deactivate_missing && n.missing_from_file) ? '' : 'disabled'}>Apply these changes</button><button class="btn ghost" id="cancelcat">Cancel</button></div>
    <p class="small muted">Applying writes an activity-log entry per change with the supplier and today’s cost date. Nothing is deleted.</p></div>`;
  $('#cancelcat')?.addEventListener('click', () => { out.innerHTML = ''; });
  $('#redec')?.addEventListener('click', async () => { CAT.decisions = Object.fromEntries([...out.querySelectorAll('[data-dec]')].map(s => [s.dataset.dec, s.value]).filter(([, v]) => v !== 'hold')); try { catShow(await post('/price-book/catalog/preview', catBody())); } catch (e) { toast(e.message); } });
  $('#apply')?.addEventListener('click', async () => { if (!await sureDialog({ message: 'This will apply these catalog changes to the price book.', ok: 'Apply' })) return; $('#apply').disabled = true; try { const r = await post('/price-book/catalog/apply', { ...catBody(), confirm: true, expected_hash: p.hash }); out.innerHTML = `<div class="card"><h2>Applied</h2><p>${r.cost_updated} cost(s) updated, ${r.created} added, ${r.merged_into_existing} merged, ${r.deactivated} deactivated. ${r.held_for_review} duplicate(s) left for review.</p><p class="small muted">Cost date ${esc(r.cost_date)}.</p></div>`; } catch (e) { toast(e.message); $('#apply').disabled = false; } });
}
async function pbMarkup(host) {
  const m = await api('/price-book/markup');
  pbMarkupDraw(host, m.matrices || [], m.rounding_options || {});
}
function pbMarkupDraw(host, list, rounds) {
  const one = x => `<div class="card mkcard" data-id="${x.id}"><div class="row"><b>${x.scope === 'global' ? 'Global matrix' : x.scope === 'supplier' ? 'Supplier: ' + esc(x.scope_key) : x.scope === 'category' ? 'Category: ' + esc(x.scope_key) : 'Supplier + category: ' + esc(x.scope_key.replace('||', ' / '))}</b>${x.is_example ? ' <span class="pill pend">EXAMPLE tiers — edit me</span>' : ''}<span class="sp"></span><label class="row" style="flex-direction:row;gap:4px;font-weight:400"><input type="checkbox" data-mact ${x.active ? 'checked' : ''}> active</label></div>
    <table class="sl mk"><tr><th>Cost from</th><th>To</th><th>Markup %</th><th>Min sell</th></tr>${x.bands.map((b, i) => `<tr data-b="${i}"><td data-label="From"><input type="number" step="0.01" min="0" value="${b.from}" ${i === 0 ? 'readonly' : ''} data-f="from"></td><td data-label="To"><input type="number" step="0.01" value="${b.to ?? ''}" placeholder="and up" data-f="to"></td><td data-label="Markup %"><input type="number" step="0.1" value="${b.markup_pct}" data-f="markup_pct"></td><td data-label="Min sell"><input type="number" step="0.01" value="${b.min_sell ?? ''}" data-f="min_sell"></td></tr>`).join('')}</table>
    <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn ghost sm" data-addband>+ Band</button><label>Rounding<select data-rnd>${Object.entries(rounds).map(([k, t]) => `<option value="${k}" ${x.rounding === k ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>${x.scope === 'global' ? `<label class="row" style="flex-direction:row;gap:4px;font-weight:400"><input type="checkbox" data-auto ${x.auto_on_cost ? 'checked' : ''}> Re-price manual items when I change their cost (unlocked items only)</label>` : ''}<button class="btn red sm" data-save>Save</button></div></div>`;
  host.innerHTML = `<p class="small muted">Cost → sell price by cost band. 🔒 Internal: cost, markup and margin never appear on invoices, estimates, print views or customer pages. A band applies from its “from” cost up to the next band. Supplier / category overrides win over the global matrix. Items with a locked price are never changed.</p>
    ${list.map(one).join('')}
    <div class="card"><h3>Add an override</h3><form id="mkadd" class="row" style="gap:8px;flex-wrap:wrap"><input name="supplier" placeholder="Supplier (optional)"><input name="category" placeholder="Category (optional)"><button class="btn sm">Create from the global tiers</button></form></div>
    <div class="card"><h3>Try it</h3><form id="mkprev" class="row" style="gap:8px;flex-wrap:wrap"><input name="cost" type="number" step="0.01" placeholder="Cost" required style="width:110px"><input name="supplier" placeholder="Supplier"><input name="category" placeholder="Category"><button class="btn sm">Preview</button></form><div id="mkout" class="small" style="margin-top:6px"></div></div>`;
  host.querySelectorAll('.mkcard').forEach(card => {
    const x = list.find(y => y.id === +card.dataset.id);
    card.querySelector('[data-addband]').onclick = () => { readBands(card, x); const last = x.bands[x.bands.length - 1]; if (last.to == null) last.to = +(last.from + 100).toFixed(2); x.bands.push({ from: +(last.to + 0.01).toFixed(2), to: null, markup_pct: last.markup_pct, min_sell: null }); pbMarkupDraw(host, list, rounds); };
    card.querySelector('[data-save]').onclick = async () => { readBands(card, x); const body = { scope: x.scope, bands: x.bands, rounding: card.querySelector('[data-rnd]').value, active: card.querySelector('[data-mact]').checked }; if (x.scope === 'supplier') body.supplier = x.scope_key; else if (x.scope === 'category') body.category = x.scope_key; else if (x.scope === 'supplier_category') body.scope_key = x.scope_key; if (x.scope === 'global') body.auto_on_cost = card.querySelector('[data-auto]').checked;
      try { await api('/price-book/markup', { method: 'PUT', body }); toast('Saved (logged in the activity log)'); route(); } catch (e) { toast(e.message); } };
  });
  $('#mkadd').onsubmit = async e => { e.preventDefault(); const b = formData(e.target); if (!b.supplier && !b.category) return toast('Enter a supplier and/or a category'); const g = list.find(x => x.scope === 'global'); const scope = b.supplier && b.category ? 'supplier_category' : b.supplier ? 'supplier' : 'category'; try { await api('/price-book/markup', { method: 'PUT', body: { scope, supplier: b.supplier, category: b.category, bands: g.bands, rounding: g.rounding } }); route(); } catch (er) { toast(er.message); } };
  $('#mkprev').onsubmit = async e => { e.preventDefault(); const b = formData(e.target); b.cost = +b.cost; try { const r = await post('/price-book/markup/preview', b); $('#mkout').innerHTML = `Cost <b>${money(r.cost)}</b> → band ${esc(r.band_label)} at <b>${r.markup_pct}%</b> → sell <b>${money(r.sell)}</b> · margin <b>${r.margin_pct}%</b>${r.min_applied ? ' (minimum sell applied)' : ''}${r.example ? ' <span class="pill pend">example tiers</span>' : ''}`; } catch (er) { toast(er.message); } };
}
function readBands(card, x) { x.bands = [...card.querySelectorAll('tr[data-b]')].map(tr => { const g = f => tr.querySelector(`[data-f=${f}]`).value; return { from: +g('from'), to: g('to') === '' ? null : +g('to'), markup_pct: +g('markup_pct'), min_sell: g('min_sell') === '' ? null : +g('min_sell') }; }); }

// ---- Customer create: duplicate warning (same phone / email / name + address)
async function createCustomerGuarded(body, key) {
  const send = b => api('/customers', { method: 'POST', headers: key ? { 'Idempotency-Key': key } : {}, body: b });
  try { return await send(body); }
  catch (er) {
    const dups = er.data?.duplicates; if (er.status !== 409 || !dups?.length) throw er;
    return new Promise((res, rej) => {
      let creating = false;
      const d = dlgBox(`<h2>This may be a customer you already have</h2>${dups.map(x => `<div class="row" style="gap:8px;margin:6px 0"><span style="flex:1"><a href="#/customers/${x.id}"><b>${esc(x.name)}</b></a> <span class="small muted">${esc(x.phone || '')} ${esc(x.address || '')} · ${esc((x.reasons || []).join(', '))}</span></span><a class="btn sm" href="#/customers/${x.id}" id="use${x.id}">Use this one</a></div>`).join('')}<div class="row" style="gap:8px;margin-top:10px"><button class="btn red" id="cnew">Create a new customer anyway</button><button class="btn ghost" id="ccan">Cancel</button></div>`, () => {
        if (!creating) rej(Object.assign(new Error('Cancelled'), { handled: true }));
      });
      d.querySelectorAll('a.btn').forEach(a => a.addEventListener('click', () => { d.close(); rej(Object.assign(new Error('Using the existing customer'), { handled: true })); }));
      d.querySelector('#cnew').onclick = async () => { creating = true; d.close(); try { res(await send({ ...body, force_duplicate: true })); } catch (e2) { rej(e2); } };
      d.querySelector('#ccan').onclick = () => { d.close(); rej(Object.assign(new Error('Cancelled'), { handled: true })); };
    });
  }
}



// ---- checklist templates + the "suggest on these job types" rules (admin)
async function checklistTemplatesPage() {
  const _rt = ROUTE_GEN;
  if (ME.role !== 'admin') { if (!setApp('<div class="card">Office only.</div>', _rt)) return; return; }
  const q = qs().get('q') || '', list = [...await api(`/checklists?all=1&q=${encodeURIComponent(q)}`)].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  if (!setApp(`<h1>Checklists</h1><p class="small muted">A checklist is never added to a job on its own. When a job’s type matches a rule below, it is <b>suggested</b> on the job and someone taps Add. Leave the rule empty and turn suggestions off to only add it by hand. Types are matched ignoring case and punctuation (e.g. “Maintenance”, “System Checkup”).</p>
    <form id="tq" class="row" style="gap:8px"><input name="q" value="${esc(q)}" placeholder="Search templates" style="flex:1"><button class="btn sm">Search</button></form>
    <div class="card">${list.map(t => `<div class="ckrule" data-id="${t.id}" style="border-bottom:1px solid #eee;padding:8px 0"><div class="row" style="gap:8px"><b style="flex:1">${esc(t.name)}</b><span class="small muted">${t.items_pending ? `${t.expected_item_count || 0} items (not filled in yet)` : t.item_count + ' items'}${t.active ? '' : ' · inactive'}</span></div>
      <div class="row" style="gap:8px;flex-wrap:wrap"><label style="flex:1;min-width:200px">Suggest on job types (comma separated)<input data-f="types" value="${esc((t.applies_to_types || []).join(', '))}" placeholder="e.g. Maintenance, Inspection"></label><label class="row" style="flex-direction:row;gap:4px;font-weight:400"><input type="checkbox" data-f="auto" ${t.auto_add ? 'checked' : ''}> Suggest</label><button class="btn sm" data-save>Save</button></div></div>`).join('') || '<p class="muted">No templates</p>'}</div>`, _rt)) return;
  $('#tq').onsubmit = e => { e.preventDefault(); location.hash = '#/checklists?q=' + encodeURIComponent(e.target.q.value); };
  document.querySelectorAll('.ckrule').forEach(r => r.querySelector('[data-save]').onclick = async () => { try { await patch(`/checklists/${r.dataset.id}`, { applies_to_types: r.querySelector('[data-f=types]').value.split(',').map(x => x.trim()).filter(Boolean), auto_add: r.querySelector('[data-f=auto]').checked }); toast('Saved'); } catch (e) { toast(e.message); } });
}

boot();


// ================= Clearer pages: type tags, summary cards, dedicated screens, collapsible profile =================
// Every thing on screen carries a type tag (icon + color + plain label) so staff can tell WHAT it is without tapping.
// Three kinds of notes stay separate: JOB notes (one job), CUSTOMER notes (travel across all of a customer's jobs), INVOICE notes (one invoice).
const TAGS = { job: ['🛠', 'Job'], visit: ['📅', 'Visit'], jobnote: ['📝', 'Job note'], callnote: ['📞', 'Call note'], custnote: ['📌', 'Customer note'], invnote: ['🧾', 'Invoice note'],
  invoice: ['🧾', 'Invoice'], estimate: ['📄', 'Proposal'], payment: ['💵', 'Payment'], equipment: ['❄️', 'Equipment'], photo: ['📷', 'Photo'], checklist: ['✅', 'Checklist'],
  flag: ['🚩', 'Follow-up'], status: ['🔔', 'Status'], edit: ['✏️', 'Edit'], file: ['📎', 'File'], place: ['📍', 'Location'], person: ['👤', 'Person'], plan: ['🛡', 'Plan'],
  request: ['📥', 'Request'], timeline: ['🕘', 'Timeline'], money: ['💲', 'Money'], fields: ['🏷', 'Fields'], pm: ['🏢', 'Property mgmt'], document: ['🧾', 'Invoice'], note: ['📝', 'Note'], allnotes: ['🗒', 'All notes'], wexnotes: ['🗒', 'WEX notes'] };
const tag = (k, label) => { const t = TAGS[k] || TAGS.note; return `<span class="tag tg-${k}"><span aria-hidden="true">${t[0]}</span> ${esc(label || t[1])}</span>`; };
const noteTagKey = t => t === 'customer' ? 'custnote' : t === 'invoice' ? 'invnote' : (t === 'call' || t === 'initial_call') ? 'callnote' : 'jobnote';
const noteTag = n => tag(noteTagKey(n.note_type || n.type), (n.note_type || n.type) === 'initial_call' ? 'Initial call' : ({ proposal: 'Proposal note', appointment: 'Appointment note' })[n.note_type || n.type]);
const dayOf = iso => iso ? new Date(iso).toLocaleDateString('en-US', { timeZone: clockZone(), month: 'short', day: 'numeric' }) : '';
const whoIs = s => { const w = String(s || '').replace(/^(user|agent):/, '').replace(/^ai-draft approved by /, 'AI draft, ').split('@')[0]; return w.replace(/\./g, ' ').replace(/\b\w/g, c => c.toUpperCase()); };
const plural = (n, a, b) => `${n} ${n === 1 ? a : (b || a + 's')}`;
// Long free text: 2 lines, tap to expand. Short key fields are never clamped.
const xp = (t, cls = '') => `<div class="xp ${cls}" data-xp tabindex="0" role="button" aria-expanded="false" title="Tap to expand">${esc(t)}</div>`;
document.addEventListener('click', e => { const x = e.target.closest?.('[data-xp]'); if (x && !e.target.closest('a')) { x.classList.toggle('open'); x.setAttribute('aria-expanded', x.classList.contains('open')); } });
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-xp]')) { e.preventDefault(); e.target.click(); } });

function canManageNote(n) {
  if (!n || !ME || ME.read_only) return false;
  if (n.can_manage === true) return true;
  if (n.can_manage === false) return false;
  if (ME.role === 'admin') return true;
  const by = n.created_by || n.author || '';
  return !!(ME.email && (by === 'user:' + ME.email || by === ME.email));
}
function noteKindLabel(n) {
  const t = n.note_type || n.type || n.kind;
  if (t === 'customer' || n.kind === 'customer') return 'customer note';
  if (t === 'invoice' || n.kind === 'invoice') return 'invoice note';
  if (t === 'initial_call') return 'initial call note';
  if (t === 'call') return 'call note';
  if (t === 'proposal') return 'proposal note';
  if (t === 'appointment') return 'appointment note';
  return 'job note';
}
function noteEdited(n) {
  return n.edited_at ? ` · <span class="n-edited">Edited ${fmtAt(n.edited_at)}</span>` : '';
}
function noteActions(n) {
  if (!canManageNote(n)) return '';
  const kind = noteKindLabel(n);
  return `<span class="n-actions noprint"><button type="button" class="btn ghost sm" data-nedit="${n.id}" data-nkind="${esc(kind)}">Edit</button><button type="button" class="btn ghost sm" data-ndel="${n.id}" data-nkind="${esc(kind)}">Delete</button></span>`;
}
function bindNoteActions(root, after) {
  if (!root) return;
  root.querySelectorAll('[data-ndel]').forEach(b => b.onclick = async ev => {
    ev.preventDefault(); ev.stopPropagation();
    const item = b.closest('.nitem');
    const text = (item?.querySelector('[data-xp]')?.textContent || '').trim();
    const kind = b.dataset.nkind || 'note';
    const snippet = text ? `\n\n“${text.slice(0, 160)}${text.length > 160 ? '…' : ''}”` : '';
    if (!await sureDialog({ message: `This will remove this ${kind}.${snippet}`, ok: 'Delete note' })) return;
    try { await del(`/notes/${b.dataset.ndel}`); toast('Note removed'); after && after(); } catch (e) { toast(e.message); }
  });
  root.querySelectorAll('[data-nedit]').forEach(b => b.onclick = ev => {
    ev.preventDefault(); ev.stopPropagation();
    const item = b.closest('.nitem');
    const current = item?.querySelector('[data-xp]')?.textContent || '';
    const kind = b.dataset.nkind || 'note';
    const d = dlgBox(`<h2>Edit ${esc(kind)}</h2><form id="neditf" class="f"><label>Note<textarea name="body" required rows="6">${esc(current)}</textarea></label><div class="row" style="gap:8px"><button class="btn red">Save</button><button type="button" class="btn ghost" data-dismiss>Cancel</button></div></form>`);
    d.querySelector('#neditf').onsubmit = async e => {
      e.preventDefault();
      try { await patch(`/notes/${b.dataset.nedit}`, { body: e.target.body.value }); d.close(); toast('Note updated'); after && after(); } catch (er) { toast(er.message); }
    };
  });
}
function sumCard({ href, k, title, count, line, items = [], sub, ro, go = 'Open' }) {
  return `<a class="sumcard ${ro ? 'ro' : ''}" href="${href}"><div class="sc-head">${tag(k)}<span class="sc-count" aria-label="${count} items">${count}</span></div>
    <div class="sc-title">${esc(title)}</div>${sub ? `<div class="sc-sub">${esc(sub)}</div>` : ''}<div class="sc-line">${line}</div>
    ${items.length ? `<ul class="sc-prev">${items.slice(0, 3).map(i => `<li class="${i.key ? 'keyli' : 'clamp1'}" title="${esc(i.full || i.text)}">${i.tag ? `<span class="sc-dot ${i.tag}"></span>` : ''}${esc(i.text)}</li>`).join('')}</ul>` : ''}
    <span class="sc-go">${go} ›</span></a>`;
}
const noteItems = ns => ns.slice(0, 3).map(n => ({ text: `${n.body}`, full: `${dayOf(n.created_at || n.at)} · ${whoIs(n.created_by || n.author)}: ${n.body}`, tag: noteTagKey(n.type || n.note_type) }));
const noteLine = (ns, what) => ns.length ? `<b>${plural(ns.length, what)}</b>, latest ${dayOf(ns[0].created_at || ns[0].at)} by ${esc(whoIs(ns[0].created_by || ns[0].author))}` : `<span class="muted">No ${what}s yet</span>`;

const JOB_SCREENS = { notes: ['jobnote', 'Job notes'], visits: ['visit', 'Visits'], checklists: ['checklist', 'Checklists'], files: ['photo', 'Files & photos'], invoices: ['invoice', 'Invoices & proposals'],
  history: ['timeline', 'History'], equipment: ['equipment', 'Equipment'], followups: ['flag', 'Follow-ups & parts'], details: ['place', 'Address & contacts'] };


function enhancePhoneJob(j, id) {
  const app = $('#app'); if (!app) return;
  const eq = (j.linked_equipment || []);
  const eqLine = eq.length
    ? eq.slice(0, 3).map(e => esc([e.label || e.unit_type || e.equip_type, e.brand, e.model].filter(Boolean).join(' '))).join(' · ')
    : 'No equipment linked at this address';
  const last = lastVisitLine(j);
  const access = phoneAccessChip(j);
  const { visits, invoices } = jobCounts(j);
  const facts = `<div class="ph-facts">
    ${access}
    <div class="ph-fact"><span class="ph-k">Visits &amp; invoices</span><span>Visits: ${visits} · Invoices: ${invoices}</span></div>
    <div class="ph-fact"><span class="ph-k">Equipment</span><span>${eqLine}${eq.length ? ` <a href="#/jobs/${id}/equipment">See all</a>` : ''}</span></div>
    <div class="ph-fact"><span class="ph-k">Last visit</span><span>${last ? esc(last) : 'No earlier visit on this job'}</span></div>
  </div>`;
  const bar = `<div class="ph-job-actions">${phoneActionGrid(j)}</div>`;
  const host = document.createElement('div');
  host.className = 'ph-job-top';
  host.innerHTML = facts + bar;
  const jhead = app.querySelector('.jhead');
  if (jhead) jhead.after(host);
  else app.prepend(host);
  wirePhoneActions(host, { ...j, visit_id: j.visit_id || '' }, route);
  wireAccessChip(host);
}

function jobArrange(j, screen, id, admin, isTech) {
  const app = $('#app'), grid = app.querySelector('.grid.g2'), no = j.job_no || '';
  const q = { sched: '#job-schedule', visits: '#job-visits', addr: '#job-address', contacts: '#job-contacts', checks: '#r3-checklists', equip: '#r3-equipment', flags: '#job-flags', inv: '#job-invoice', files: '#r3-files', cost: '#r3-jobcost', hist: '#job-history' };
  const cards = Object.fromEntries(Object.entries(q).map(([k, sel]) => [k, app.querySelector(sel)]));
  $('#job-notes-old')?.remove();
  const hold = document.createElement('div'); hold.hidden = true; hold.id = 'jobhold'; app.appendChild(hold);   // kept in the page so existing handlers still bind
  Object.values(cards).forEach(c => c && hold.appendChild(c));
  const show = (...ks) => ks.forEach(k => cards[k] && grid.appendChild(cards[k]));
  const docs = j.documents || [], visits = (j.visits || []).filter(v => !v.deleted_at && v.status !== 'canceled');
  const jobNotes = (j.notes_list || []).filter(n => n.type !== 'invoice' && n.type !== 'customer').slice().reverse();
  const invNotes = (j.notes_list || []).filter(n => n.type === 'invoice').slice().reverse();
  const keyLine = `<div class="keyline"><span class="kl-no">${jnPlain(j)}</span><span class="kl-cust"><a href="#/customers/${j.customer_id}">${esc(j.customer)}</a></span><span class="kl-addr">${esc(withUnit(j.address, j.unit))}${j.city ? ', ' + esc(j.city) : ''}</span>${pill(j.status)}</div>`;
  if (screen !== 'home') {
    const [tk, title] = JOB_SCREENS[screen] || ['job', 'Job'];
    app.querySelector('.jhead').outerHTML = `<div class="scr-top"><a class="btn ghost sm" href="#/jobs/${id}">← Back to job ${esc(no)}</a></div><div class="scr-head">${tag(tk)}<h1>${esc(title)}</h1></div>${keyLine}`;
    app.querySelectorAll(':scope > .row.small, :scope > .stages').forEach(r => r.hidden = true);
  }
  if (screen === 'home') {
    grid.hidden = false; show('sched');
    const cn = document.createElement('div'); cn.className = 'sumgrid';
    const nextV = visits.filter(v => v.status !== 'complete').sort((a, b) => (a.date || '').localeCompare(b.date || ''))[0];
    const openFl = (j.flags || []).filter(f => !f.complete);
    const chk = j.checklists || [], files = j.files || [], eq = j.linked_equipment || [];
    const canSeeMoney = true;
    cn.innerHTML = [
      sumCard({ href: `#/jobs/${id}/visits`, k: 'visit', title: 'Visits', count: visits.length, line: `${jobCountsHtml(j)}${visits.length && nextV ? ` · next ${esc(fmtVisitDay(nextV.date))} ${esc(hm(nextV.scheduled_start))}` : visits.length ? ' · all complete' : ''}`,
        items: visits.slice(0, 3).map(v => ({ text: `#${v.seq} ${fmtVisitDay(v.date)} ${hm(v.scheduled_start)} · ${(v.techs || []).map(shortTech).join(', ') || 'no tech'} · ${VST[v.status] || v.status}${((j.documents || []).some(d => d.kind === 'invoice' && d.status !== 'void' && d.visit_id === v.id)) ? ' · invoiced' : ''}`, key: 1 })) }),
      sumCard({ href: `#/jobs/${id}/notes`, k: 'jobnote', title: 'Job notes', sub: 'Only on this job', count: jobNotes.length, line: noteLine(jobNotes, 'note'), items: noteItems(jobNotes) }),
      `<div id="sc-custnotes">${sumCard({ href: `#/customers/${j.customer_id}/all-notes?kind=customer`, k: 'custnote', title: 'Customer notes', sub: 'Shared across all this customer\'s jobs · read-only here', count: '…', line: '<span class="muted">Loading…</span>', ro: true, go: 'Manage on customer profile' })}</div>`,
      ...(ME.role === 'admin' && (j.wex_notes || []).length ? [sumCard({ href: `#/jobs/${id}/notes`, k: 'wexnotes', title: 'WEX Notes', sub: 'WEX intake info · office only', count: j.wex_notes.length, line: noteLine(j.wex_notes, 'note'), items: noteItems(j.wex_notes) })] : []),
      sumCard({ href: `#/jobs/${id}/checklists`, k: 'checklist', title: 'Checklists', count: chk.length, line: chk.length ? `<b>${plural(chk.length, 'checklist')}</b>` : '<span class="muted">None attached</span>', items: chk.slice(0, 3).map(c => ({ text: c.display_name || c.name || c.title || 'Checklist' })) }),
      sumCard({ href: `#/jobs/${id}/files`, k: 'photo', title: 'Files & photos', count: files.length, line: files.length ? `<b>${plural(files.length, 'file')}</b>, latest ${dayOf(files[0].at)}` : '<span class="muted">No files yet</span>', items: files.slice(0, 3).map(f => ({ text: f.filename || 'file' })) }),
      sumCard({ href: `#/jobs/${id}/invoices`, k: 'invoice', title: 'Invoices & proposals', count: docs.length, line: docs.length ? `<b>${plural(docs.length, 'document')}</b>${j.visit_rollup?.charges_total != null ? `, ${money(j.visit_rollup.charges_total)} billed` : ''}` : '<span class="muted">None yet</span>',
        items: docs.slice(0, 3).map(d => ({ text: `${d.kind === 'estimate' ? 'Proposal' : 'Invoice'} ${d.number} · ${d.display_status || d.status}${d.kind === 'invoice' && d.totals ? ' · ' + (d.totals.balance > 0 ? 'owes ' + money(d.totals.balance) : money(d.totals.total)) : ''}`, key: 1 })) }),
      sumCard({ href: `#/jobs/${id}/followups`, k: 'flag', title: 'Follow-ups & parts', count: openFl.length, line: openFl.length ? `<b>${plural(openFl.length, 'open follow-up')}</b>` : '<span class="muted">Nothing open</span>', items: openFl.slice(0, 3).map(f => ({ text: `${f.type}${f.note ? ': ' + f.note : ''}` })) }),
      sumCard({ href: `#/jobs/${id}/equipment`, k: 'equipment', title: 'Equipment', count: eq.length, line: eq.length ? `<b>${plural(eq.length, 'unit')}</b> linked` : '<span class="muted">None linked</span>', items: eq.slice(0, 3).map(e => ({ text: [e.label || e.unit_type || e.equip_type, e.brand, e.model].filter(Boolean).join(' ') })) }),
      sumCard({ href: `#/jobs/${id}/history`, k: 'timeline', title: 'History', count: (j.history?.count || 0) + (j.events?.length || 0), line: j.history?.last ? `Last edit ${dayOf(j.history.last.at)} by ${esc(j.history.last.actor_name)}` : '<span class="muted">No edits yet</span>', items: (j.events || []).slice(-3).reverse().map(e => ({ text: `${dayOf(e.at)} · ${TECH[e.status] || e.status || 'Note'}` })) }),
      sumCard({ href: `#/jobs/${id}/details`, k: 'place', title: 'Address & contacts', count: (j.contacts || []).length, line: `<b>${esc(withUnit(j.address, j.unit) || 'No address')}</b>`, items: (j.contacts || []).slice(0, 3).map(c => ({ text: `${ROLE[c.role] || c.role}: ${c.name}${c.phone ? ' ' + c.phone : ''}`, key: 1 })) }),
    ].join('');
    grid.after(cn);
    api(`/customers/${j.customer_id}/notes?type=customer`).then(r => {
      const ns = (r.items || []).map(n => ({ ...n, created_by: n.author, created_at: n.at }));
      const host = $('#sc-custnotes'); if (!host) return;
      host.innerHTML = sumCard({ href: `#/customers/${j.customer_id}/all-notes?kind=customer`, k: 'custnote', title: 'Customer notes', sub: 'Shared across all this customer\'s jobs · read-only here', count: ns.length, line: noteLine(ns, 'note'), items: noteItems(ns), ro: true, go: 'Manage on customer profile' });
    }).catch(() => {});
    return;
  }
  grid.className = 'grid scrgrid';
  if (screen === 'visits') show('visits');
  else if (screen === 'checklists') show('checks');
  else if (screen === 'files') show('files');
  else if (screen === 'equipment') show('equip');
  else if (screen === 'followups') show('flags');
  else if (screen === 'details') show('addr', 'contacts');
  else if (screen === 'invoices') {
    show('inv', 'cost');
    const loose = invNotes.filter(n => !n.document_id);
    if (loose.length) { const c = document.createElement('div'); c.className = 'card'; c.innerHTML = `<h2>${tag('invnote')} Invoice notes not filed to one invoice</h2><p class="small muted">Older notes from imports. New invoice notes stay on their own invoice.</p><div class="nlist">${loose.map(n => `<div class="nitem"><div class="ni-top">${tag('invnote')}${noteActions({ ...n, type: 'invoice' })}</div>${xp(n.body)}<div class="small muted">${dayOf(n.created_at)} · ${esc(whoIs(n.created_by))}${noteEdited(n)}</div></div>`).join('')}</div>`; grid.appendChild(c); bindNoteActions(c, route); }
  } else if (screen === 'history') {
    const c = document.createElement('div'); c.className = 'card'; c.style.gridColumn = '1/-1'; c.innerHTML = '<p class="muted">Loading history…</p>'; grid.appendChild(c); show('hist');
    api(`/jobs/${id}/timeline`).then(r => {
      const kinds = [...new Set(r.items.map(e => e.kind))], f = qs().get('k') || '';
      const list = r.items.filter(e => !f || e.kind === f);
      c.innerHTML = `<h2>Everything that happened on this job <span class="small muted">(${r.count}, newest first)</span></h2>
        <div class="row chips-wrap" style="margin-bottom:10px"><a class="qchip ${!f ? 'on' : ''}" href="#/jobs/${id}/history">All</a>${kinds.map(k => `<a class="qchip ${f === k ? 'on' : ''}" href="#/jobs/${id}/history?k=${k}">${tag(k === 'job' ? 'job' : k === 'document' ? 'invoice' : k === 'file' ? 'photo' : k)}</a>`).join('')}</div>
        <ul class="tlist">${list.map(e => `<li>${tag(e.kind === 'document' ? 'invoice' : e.kind === 'file' ? 'photo' : e.kind === 'note' ? (e.note_kind === 'invoice' ? 'invnote' : 'jobnote') : e.kind)}<div class="tl-main"><b>${esc(e.title)}</b>${e.body ? xp(e.body) : ''}<div class="small muted">${fmtAt(e.at)}${e.by ? ' · ' + esc(whoIs(e.by)) : ''}${e.document_id ? ` · <a href="#/documents/${e.document_id}">open invoice</a>` : ''}</div></div></li>`).join('') || '<li class="muted">Nothing here</li>'}</ul>`;
    }).catch(e => { c.innerHTML = `<p>⚠️ ${esc(e.message)}</p>`; });
  } else if (screen === 'notes') {
    const c1 = document.createElement('div'); c1.className = 'card notecard'; c1.style.gridColumn = '1/-1';
    c1.innerHTML = `<div class="nc-head">${tag('jobnote')}<h2>Job notes</h2></div><p class="small muted">These belong to job <b>${esc(no)}</b> only. They never show on other jobs.</p>
      <form id="njob" class="notef"><select name="type" aria-label="Kind of job note"><option value="job">Job note</option><option value="call">Call note</option><option value="initial_call">Initial call</option></select><input name="body" placeholder="Write a job note…" required><button class="btn red">Add job note</button></form>
      <div class="nlist">${jobNotes.map(n => `<div class="nitem"><div class="ni-top">${noteTag(n)}${n.flagged ? ' 🚩' : ''}${noteActions(n)}</div>${xp(n.body)}<div class="small muted">${fmtAt(n.created_at)} · ${esc(whoIs(n.created_by))}${noteEdited(n)}</div></div>`).join('') || '<p class="muted">No job notes yet.</p>'}</div>`;
    grid.appendChild(c1);
    bindDraftNote($('#njob'), `/jobs/${id}/notes`);
    bindNoteActions(c1, route);
    const c2 = document.createElement('div'); c2.className = 'card notecard ro'; c2.innerHTML = `<div class="nc-head">${tag('custnote')}<h2>Customer notes</h2></div><p class="small muted">Shared with every job for ${esc(j.customer)}. Read-only here. <a href="#/customers/${j.customer_id}/all-notes?kind=customer">Manage on the customer profile ›</a></p><div class="nlist" id="njc"><p class="muted">Loading…</p></div>`;
    grid.appendChild(c2);
    api(`/customers/${j.customer_id}/notes?type=customer`).then(r => { $('#njc').innerHTML = (r.items || []).map(n => `<div class="nitem">${tag('custnote')}${xp(n.body)}<div class="small muted">${fmtAt(n.at)} · ${esc(whoIs(n.author))}${n.location ? ' · ' + esc(n.location) : ''}</div></div>`).join('') || '<p class="muted">No customer notes.</p>'; }).catch(() => {});
    const c3 = document.createElement('div'); c3.className = 'card notecard ro';
    c3.innerHTML = `<div class="nc-head">${tag('invnote')}<h2>Invoice notes</h2></div><p class="small muted">Invoice notes stay on their own invoice and are not listed here.</p>${docs.filter(d => d.kind === 'invoice').map(d => `<div><a href="#/documents/${d.id}">${esc(d.number)}</a> <span class="small muted">${plural(invNotes.filter(n => n.document_id === d.id).length, 'note')}</span></div>`).join('') || '<p class="muted small">No invoices on this job.</p>'}`;
    if (!isTech) grid.appendChild(c3);
    if (ME.role === 'admin' && (j.wex_notes || []).length) { const c4 = document.createElement('div'); c4.className = 'card notecard ro'; c4.id = 'job-wex-notes'; c4.innerHTML = `<div class="nc-head">${tag('wexnotes')}<h2>WEX Notes</h2></div>${wexNotesHtml(j.wex_notes, false)}`; grid.appendChild(c4); }
  }
}

// ---- customer profile: collapsible sections, each with a type tag, count and one-line summary
function accSection({ key, kind, title, count, summary, open, body = '', lazy }) {
  return `<details class="acc" data-sec="${key}" ${open ? 'open' : ''}><summary><span class="acc-main">${tag(kind)}<b class="acc-title">${esc(title)}</b>${count != null ? `<span class="sc-count">${count}</span>` : ''}</span><span class="acc-sum">${summary || ''}</span></summary><div class="acc-body" id="acc-${key}">${body}</div></details>`;
}
async function profileSections(c, id, P, fill, fin) {
  const host = $('#profbody'); const want = qs().get('open') || '';
  const [notes, cust] = await Promise.all([api(`/customers/${id}/all-notes`).catch(() => ({ counts: { job: 0, customer: 0, invoice: 0 }, count: 0, items: [] })), api(`/customers/${id}`).catch(() => ({ jobs: [], documents: [] }))]);
  const tmp = document.createElement('div'); tmp.hidden = true; tmp.id = 'ovtmp'; document.body.appendChild(tmp);
  await fill.overview(tmp);
  const part = re => [...tmp.querySelectorAll('.card')].find(x => re.test(x.querySelector('h2')?.textContent || ''));
  const grab = re => { const x = part(re); if (!x) return ''; x.querySelector('h2')?.remove(); x.className = 'inner'; return x; };
  const locs = c.locations || [], units = locs.reduce((n, l) => n + (l.equipment || []).length, 0);
  const jobs = cust.jobs || [], docs = cust.documents || [];
  const openN = c.open_requests.length, ag = c.agreements || [], cf = Object.keys(c.custom_fields || {}).length;
  const pmOn = c.manager || (c.managed_customers || []).length || c.customer_type === 'property_manager';
  const sections = [
    { key: 'requests', kind: 'request', title: 'Open requests', count: openN, summary: openN ? `Next: ${c.open_requests[0].job_no} ${esc(c.open_requests[0].summary || '')}` : 'No open requests', open: openN > 0, el: grab(/^Open requests/) },
    { key: 'cnotes', kind: 'custnote', title: 'Customer notes', count: notes.counts.customer, summary: 'Shared across all this customer\'s jobs · edit here', lazy: fill.cnotes },
    { key: 'plan', kind: 'plan', title: 'Maintenance plan', count: ag.length, summary: (() => { if (!ag.length) return 'No plan'; const g = ag.find(x => planState(x) === 'active') || ag.find(x => planState(x) === 'upcoming'); return g ? `${esc(g.plan_name)} · ${planState(g) === 'upcoming' ? 'Upcoming plan · ' : ''}next visit ${esc(g.next_visit_due || '—')}` : 'No active plan · Expired / history'; })() , el: grab(/^Maintenance plan/) },
    ...(pmOn ? [{ key: 'pm', kind: 'pm', title: 'Property management', count: (c.managed_customers || []).length, summary: c.manager ? `Managed by ${esc(c.manager.name)}` : ((c.managed_customers || []).length ? plural((c.managed_customers || []).length, 'managed customer') : 'Managed by / billing settings'), el: grab(/^Property management/) }] : []),
    { key: 'custom', kind: 'fields', title: 'Custom fields', count: cf, summary: cf ? Object.keys(c.custom_fields).slice(0, 3).map(esc).join(', ') : 'None yet', el: grab(/^Custom fields/) },
    { key: 'places', kind: 'place', title: 'Locations & equipment', count: locs.length, summary: `${plural(locs.length, 'location')} · ${plural(units, 'unit')}`, lazy: fill.places },
    { key: 'people', kind: 'person', title: 'People', count: c.contacts.length, summary: c.contacts.slice(0, 3).map(x => esc(x.name)).join(', ') || 'No one yet', lazy: fill.people },
    { key: 'jobs', kind: 'job', title: 'Jobs', count: jobs.length, summary: jobs.length ? `${jobs.filter(j => j.job_status !== 'closed' && j.status !== 'complete' && j.status !== 'canceled').length} open · newest work date: ${esc([...jobs].sort((a, b) => compareJobs(a, b, 'desc'))[0].summary || [...jobs].sort((a, b) => compareJobs(a, b, 'desc'))[0].label || '')}` : 'No jobs yet',
      html: `${jobs.length ? '<label class="lc-field"><span>Sort by</span><select id="customer-jobs-sort" aria-label="Sort customer jobs"><option value="work_desc">Work date (newest to oldest)</option><option value="work_asc">Work date (oldest to newest)</option><option value="newest">Newest (created date)</option><option value="oldest">Oldest (created date)</option></select></label>' : ''}<div class="joblist" id="customer-jobs-list">${jobs.map(j => `<div class="jrow" data-customer-job="${j.id}">${jn({ id: j.id, job_no: j.job_no || j.job_number })}${typeLbl(j)}<span class="jr-sum clamp1" title="${esc(j.summary)}">${esc(j.summary)}</span>${pill(j.status)}${jobCountsHtml(j)}<span class="jr-when nw small muted">${esc(jobWorkDay(j))}</span></div>`).join('') || '<p class="muted">No jobs yet.</p>'}</div>` },
    ...(fin ? [{ key: 'docs', kind: 'invoice', title: 'Invoices & payments', count: docs.length, summary: `${plural(docs.length, 'document')} · balance owed ${money(c.balance_owed)} · ${plural(c.payments_count || 0, 'payment')}`,
      html: `<div class="joblist">${docs.map(d => `<div class="jrow">${tag(d.kind === 'estimate' ? 'estimate' : 'invoice')}<a href="#/documents/${d.id}"><b>${esc(d.number)}</b></a><span class="pill d-${d.status}">${esc(d.status)}</span><span class="small muted">${esc((d.issue_date || d.created_at || '').slice(0, 10) || '—')}</span><span class="small">${money(d.total)}</span><span class="small">${d.kind === 'invoice' ? money(d.balance) : ''}</span><span class="small muted">${d.due_date ? 'Due ' + esc(d.due_date) : ''}</span></div>`).join('') || '<p class="muted">No invoices or proposals yet.</p>'}</div>` }] : []),
    { key: 'files', kind: 'photo', title: 'Files & photos', count: (c.attachments || []).length, summary: (c.attachments || []).length ? 'Photos and documents from all jobs' : 'None yet', lazy: fill.attachments },
    { key: 'timeline', kind: 'timeline', title: 'Timeline', summary: 'Calls, notes, jobs, invoices and payments, newest first', lazy: fill.timeline },
  ];
  const nCard = `<a class="sumcard wide" href="#/customers/${id}/all-notes"><div class="sc-head">${tag('allnotes')}<span class="sc-count">${notes.count}</span></div><div class="sc-title">All notes</div>
    <div class="sc-sub">Job notes, customer notes and invoice notes in one list</div>
    <div class="sc-line"><span class="chipc k-job">📝 ${notes.counts.job} job</span><span class="chipc k-cust">📌 ${notes.counts.customer} customer</span>${fin ? `<span class="chipc k-inv">🧾 ${notes.counts.invoice} invoice</span>` : ''}</div>
    <ul class="sc-prev">${notes.items.slice(0, 3).map(n => `<li class="clamp1" title="${esc(n.body)}"><span class="sc-dot ${noteTagKey(n.note_type)}"></span><b>${esc(n.type_label)}</b> · <span class="muted">${esc(n.source.label)}</span> · ${esc(n.body)}</li>`).join('') || '<li class="muted">No notes yet</li>'}</ul><span class="sc-go">Open all notes ›</span></a>`;
  // CB-122: tabbed, always-visible sections (no accordions) so everything is one tap away.
  const GROUP = { places: 'places', people: 'people', requests: 'jobs', jobs: 'jobs', docs: 'jobs', plan: 'jobs', pm: 'jobs', cnotes: 'notes', files: 'notes', timeline: 'notes', custom: 'notes' };
  const ORDER = ['places', 'people', 'requests', 'jobs', 'docs', 'plan', 'pm', 'cnotes', 'files', 'timeline', 'custom'];
  sections.sort((x, y) => ORDER.indexOf(x.key) - ORDER.indexOf(y.key));
  const tabOf = { places: 'places', people: 'people', jobs: 'jobs', requests: 'jobs', docs: 'jobs', notes: 'notes', cnotes: 'notes', files: 'notes', timeline: 'notes', attachments: 'notes', wex: 'wex' };
  const q = qs(); let tab = tabOf[q.get('tab')] || tabOf[want] || 'overview';
  const nNotesFiles = notes.count + (c.attachments || []).length;
  const officeWex = ME.role === 'admin';
  const tabs = [['overview', 'Overview', null], ['places', 'Locations & Equipment', locs.length], ['jobs', 'Jobs & Billing', jobs.length + docs.length], ['people', 'Contacts', c.contacts.length], ['notes', 'Notes & Files', nNotesFiles], ...(officeWex ? [['wex', 'WEX Notes', notes.wex_notes_count ?? null]] : [])];
  const tabBar = `<nav class="cptabs" aria-label="Customer sections">${tabs.map(([k, t, n]) => `<button type="button" class="cptab ${tab === k ? 'on' : ''}" data-cptab="${k}">${esc(t)}${n != null ? ` <span class="cptab-n">${n}</span>` : ''}</button>`).join('')}</nav>`;
  const chev = '<span class="cpsec-chev" aria-hidden="true">▾</span>';
  const sec = sc => `<section class="cpsec cpcol" data-sec="${sc.key}" data-grp="${GROUP[sc.key]}"><button type="button" class="cpsec-h cpsec-toggle" aria-expanded="true" aria-controls="acc-${sc.key}">${tag(sc.kind)}<span class="cpsec-t">${esc(sc.title)}</span>${sc.count != null ? `<span class="sc-count">${sc.count}</span>` : ''}${chev}</button>${sc.summary && sc.key !== 'places' ? `<div class="cpsec-s small muted">${sc.summary}</div>` : ''}<div class="cpsec-b acc-body" id="acc-${sc.key}">${sc.html || ''}</div></section>`;
  const notesSec = `<section class="cpsec cpcol cp-notes" data-sec="allnotes" data-grp="notes"><button type="button" class="cpsec-h cpsec-toggle" aria-expanded="true" aria-controls="acc-allnotes">${tag('allnotes')}<span class="cpsec-t">All notes</span><span class="sc-count">${notes.count}</span>${chev}</button><div class="cpsec-b" id="acc-allnotes">${nCard.replace(/^<a class="sumcard wide"/, '<a class="sumcard wide cp-notes-inner"')}</div></section>`;
  const wexSec = officeWex ? `<section class="cpsec cpcol cp-wex" data-sec="wexnotes" data-grp="wex"><button type="button" class="cpsec-h cpsec-toggle" aria-expanded="true" aria-controls="acc-wexnotes">${tag('wexnotes')}<span class="cpsec-t">WEX Notes</span><span class="sc-count">${notes.wex_notes_count ?? ''}</span>${chev}</button><div class="cpsec-b" id="acc-wexnotes"><p class="muted">Loading…</p></div></section>` : '';
  host.innerHTML = tabBar + `<div class="cpsecs">${notesSec}${sections.map(sec).join('')}${wexSec}</div>`;
  const setOpen = (secEl, open) => {
    secEl.classList.toggle('is-open', open);
    const b = secEl.querySelector(':scope > .cpsec-b'), h = secEl.querySelector(':scope > .cpsec-toggle');
    if (b) b.hidden = !open;
    if (h) h.setAttribute('aria-expanded', open ? 'true' : 'false');
    const sm = secEl.querySelector(':scope > .cpsec-s'); if (sm) sm.hidden = open;
  };
  const applyTab = t => {
    tab = t;
    host.querySelectorAll('.cptab').forEach(x => x.classList.toggle('on', x.dataset.cptab === t));
    host.querySelectorAll('.cpsec').forEach(x => {
      const inTab = t === 'overview' || x.dataset.grp === t;
      x.hidden = !inTab;
      // Overview: every section starts collapsed. Dedicated tabs: their sections start open (still collapsible).
      setOpen(x, t !== 'overview');
    });
  };
  host.querySelectorAll('.cpsec-toggle').forEach(h => h.onclick = () => { const secEl = h.closest('.cpsec'); setOpen(secEl, !secEl.classList.contains('is-open')); });
  host.querySelectorAll('.cptab').forEach(btn => btn.onclick = () => { applyTab(btn.dataset.cptab); try { const u = new URL(location.href); u.hash = `#/customers/${id}${btn.dataset.cptab === 'overview' ? '' : '?tab=' + btn.dataset.cptab}`; history.replaceState(null, '', u); } catch {} });
  for (const sc of sections) {
    const box = $('#acc-' + sc.key);
    if (sc.el) box.appendChild(sc.el);
    if (sc.lazy) {
      box.innerHTML = '<p class="muted">Loading…</p>';
      try { await sc.lazy(box); bindInline(box, route); } catch (e) { box.innerHTML = `<p>⚠️ ${esc(e.message)}</p>`; }
    }
  }
  if (officeWex) {
    const wb = host.querySelector('#acc-wexnotes');
    try { const wr = await api(`/customers/${id}/wex-notes`); if (wb) wb.innerHTML = wexNotesHtml(wr.items, true); } catch (e) { if (wb) wb.innerHTML = `<p>⚠️ ${esc(e.message)}</p>`; }
  }
  applyTab(tab);
  // KPI strip: Jobs + Notes & Files, tappable
  const kpis = document.querySelector('.prof .kpis');
  if (kpis && !kpis.querySelector('.cpk-jobs')) {
    kpis.insertAdjacentHTML('beforeend', `<button type="button" class="kpi cpk cpk-jobs" data-cpgo="jobs"><span>Jobs</span><b>${jobs.length}</b><small>${jobs.filter(j => j.job_status !== 'closed' && j.status !== 'complete' && j.status !== 'canceled').length} open</small></button><button type="button" class="kpi cpk cpk-nf" data-notes="${notes.count}" data-cpgo="notes"><span>Notes &amp; files</span><b>${nNotesFiles}</b><small>${notes.count} notes · ${(c.attachments || []).length} files</small></button>`);
    kpis.querySelectorAll('[data-cpgo]').forEach(btn => btn.onclick = () => { const t = host.querySelector(`[data-cptab="${btn.dataset.cpgo}"]`); if (t) { t.click(); host.querySelector('.cptabs').scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
    [...kpis.querySelectorAll('.kpi')].forEach((k, i) => { if (!k.dataset.cpgo && /Balance owed/.test(k.textContent)) { k.classList.add('cpk'); k.style.cursor = 'pointer'; k.onclick = () => { const t = host.querySelector('[data-cptab="jobs"]'); if (t) { t.click(); host.querySelector('.cptabs').scrollIntoView({ behavior: 'smooth', block: 'start' }); } }; } });
  }
  const customerSort = host.querySelector('#customer-jobs-sort');
  if (customerSort) {
    const applyCustomerSort = () => {
      const sort = customerSort.value;
      const desc = sort === 'work_desc' || sort === 'newest';
      const get = sort === 'newest' || sort === 'oldest' ? (j => phoenixTime(j.created_at)) : jobWorkDay;
      const list = host.querySelector('#customer-jobs-list');
      const byId = new Map([...list.children].map(n => [+n.dataset.customerJob, n]));
      for (const j of [...jobs].sort((a, b) => compareJobs(a, b, desc ? 'desc' : 'asc', get))) {
        const n = byId.get(+j.id); if (n) list.appendChild(n);
      }
    };
    const saved = jobSortLabel('fsm-sort-customer-jobs-work-new');
    if (['work_asc','work_desc','newest','oldest'].includes(saved)) customerSort.value = saved;
    applyCustomerSort();
    customerSort.onchange = () => { saveJobSort('fsm-sort-customer-jobs-work-new', customerSort.value); applyCustomerSort(); };
  }
  tmp.remove();
  bindInline(document, route);
}

// v40.29.0: office-only WEX Notes (WEX-generated intake / job-type info).
function wexNotesHtml(items, showJob) {
  const list = items || [];
  return `<p class="small muted">WEX-generated intake and job-type info from the WEX import. Only office users can see this.</p><div class="nlist">${list.map(n => `<div class="nitem k-wex"><div class="ni-top"><span class="ntag">WEX Notes</span>${showJob && n.job_id ? `<span class="ni-src"><a class="jn" href="#/jobs/${n.job_id}">${esc(n.job_no || '')}</a></span>` : ''}</div><div class="wexnote-body">${esc(n.body).replace(/ \| /g, '\n')}</div><div class="small muted">${fmtAt(n.at)}${n.job_summary ? ' · ' + esc(n.job_summary) : ''}</div></div>`).join('') || '<p class="muted">No WEX notes.</p>'}</div>`;
}

async function customerNotesScreen(cid) {
  const _rt = ROUTE_GEN;
  const kind = qs().get('kind') || '';
  const c = await api(`/customers/${cid}/profile`), r = await api(`/customers/${cid}/all-notes${kind ? '?kind=' + kind : ''}`), all = kind ? await api(`/customers/${cid}/all-notes`) : r;
  const tech = ME.role === 'tech';
  const chips = [['', 'All', all.count, 'allnotes'], ['job', 'Job notes', all.counts.job, 'jobnote'], ['customer', 'Customer notes', all.counts.customer, 'custnote'], ...(tech ? [] : [['invoice', 'Invoice notes', all.counts.invoice, 'invnote']])];
  if (!setApp(`<div class="scr-top"><a class="btn ghost sm" href="#/customers/${cid}">← Back to ${esc(c.name)}</a></div><div class="scr-head">${tag('allnotes')}<h1>All notes</h1></div>
    <div class="keyline"><span class="kl-cust"><a href="#/customers/${cid}">${esc(c.name)}</a></span><span class="small muted">Each note shows its type and where it lives. Job and invoice notes are edited in their own place.</span></div>
    <div class="row chips-wrap" style="margin:10px 0">${chips.map(([k, t, n, tk]) => `<a class="qchip ${kind === k ? 'on' : ''}" href="#/customers/${cid}/all-notes${k ? '?kind=' + k : ''}">${tag(tk, t)} <b>${n}</b></a>`).join('')}</div>
    ${!kind || kind === 'customer' ? `<div class="card notecard"><div class="nc-head">${tag('custnote')}<h2>Add a customer note</h2></div><p class="small muted">Customer notes show on the profile and on every job for this customer.</p><form id="ncust" class="notef"><input name="body" placeholder="Call ahead, preferences, access notes live on the location…" required><button class="btn red">Add customer note</button></form></div>` : ''}
    <div class="card"><div class="nlist">${r.items.map(n => `<div class="nitem k-${n.kind}"><div class="ni-top">${noteTag(n)}<span class="ni-src">${n.kind === 'customer' ? `<a href="#/customers/${cid}?open=cnotes">Customer record</a>` : n.kind === 'invoice' ? (n.source.document_id ? `<a href="#/documents/${n.source.document_id}">${esc(n.source.label)}</a>` : esc(n.source.label)) : `<a class="jn" href="#/jobs/${n.source.job_id}/notes">${esc(n.source.job_no)}</a>`}</span>${n.flagged ? '<span>🚩</span>' : ''}${noteActions(n)}</div>
      ${xp(n.body)}<div class="small muted">${n.from_document && n.invoice_date ? 'Invoice date ' + new Date(n.invoice_date + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }) : fmtAt(n.at) + ' · ' + esc(whoIs(n.author))}${noteEdited(n)}${n.location ? ' · ' + esc(n.location) : ''}${n.kind === 'job' ? ` · <a href="#/jobs/${n.source.job_id}/notes">Open job notes</a>` : ''}${n.kind === 'invoice' && n.source.document_id ? ` · <a href="#/documents/${n.source.document_id}">Open invoice</a>` : ''}</div></div>`).join('') || '<p class="muted">No notes match.</p>'}</div></div>`, _rt)) return;
    bindDraftNote($('#ncust'), `/customers/${cid}/notes`);
  bindNoteActions(document.getElementById('app'), route);
}

function bindDraftNote(form,path) {
  if (!form) return;
  const draft = drafts.draft(path);
  const data = draft.read();
  if (data) for (const f of form.elements) if (f.name && data[f.name]) f.value = data[f.name];
  const status = document.createElement('p');
  status.role = 'status';
  status.hidden = !data;
  status.textContent = 'Note restored';
  form.after(status);
  form.oninput = () => draft.write(form.elements.body.value ? formData(form) : null);
  form.onsubmit = async e => {
    e.preventDefault();
    if (form.inert) return;
    form.inert = true;
    try {
      await post(path, formData(form));
      draft.remove();
      if (form.isConnected) route();
    } catch (error) {
      status.hidden = false;
      status.textContent = error.message + '. Check existing notes before retrying.';
      form.inert = false;
    }
  };
}
