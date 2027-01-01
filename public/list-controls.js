
// Shared sorting, date-range and pagination controls for list pages.
const mem = new Map();
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtN = n => Number(n || 0).toLocaleString('en-US');
export const DATE_OPTIONS = [
  ['all', 'All time'], ['today', 'Today'], ['this_week', 'This week'], ['last_7', 'Last 7 days'],
  ['this_month', 'This month'], ['last_month', 'Last month'], ['last_30', 'Last 30 days'],
  ['last_90', 'Last 90 days'], ['this_year', 'This year'], ['custom', 'Custom']
];
const collator = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' });
const empty = v => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (typeof v === 'number' && !Number.isFinite(v));

function read(store, key) {
  try { const v = window[store].getItem(key); if (v !== null) return v; } catch {}
  return mem.has(store + key) ? mem.get(store + key) : null;
}
function write(store, key, value) {
  mem.set(store + key, value);
  try { window[store].setItem(key, value); } catch {}
}
const add = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
export function phoenixDay(v) {
  if (empty(v)) return '';
  const s = String(v).trim();
  if (s.length <= 10) return s;
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s.slice(10))) {
    const t = Date.parse(s);
    if (Number.isFinite(t)) return new Date(t - 7 * 3600e3).toISOString().slice(0, 10);
  }
  return s.slice(0, 10);
}
export function phoenixTime(v) {
  if (empty(v)) return '';
  const s = String(v).trim();
  if (s.length > 10 && /(Z|[+-]\d{2}:?\d{2})$/i.test(s.slice(10))) {
    const t = Date.parse(s);
    if (Number.isFinite(t)) return new Date(t - 7 * 3600e3).toISOString().slice(0, 19);
  }
  return s.replace(' ', 'T');
}
export function resolveRange(d) {
  const t = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
  const y = +t.slice(0, 4), m = +t.slice(5, 7);
  const first = (yy, mm) => new Date(Date.UTC(yy, mm - 1, 1)).toISOString().slice(0, 10);
  let from = '', to = '';
  switch (d.preset) {
    case 'today': from = to = t; break;
    case 'this_week': { const dow = new Date(t + 'T00:00:00Z').getUTCDay(); from = add(t, -((dow + 6) % 7)); to = add(from, 6); break; }
    case 'last_7': from = add(t, -6); to = t; break;
    case 'this_month': from = first(y, m); to = add(first(y, m + 1), -1); break;
    case 'last_month': from = first(y, m - 1); to = add(first(y, m), -1); break;
    case 'last_30': from = add(t, -29); to = t; break;
    case 'last_90': from = add(t, -89); to = t; break;
    case 'this_year': from = y + '-01-01'; to = y + '-12-31'; break;
    case 'custom': from = d.from || ''; to = d.to || ''; break;
  }
  return { from, to, active: !!(from || to) };
}
const nice = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });

function hashParts() {
  const h = location.hash || '#/';
  const i = h.indexOf('?');
  return { path: i < 0 ? h : h.slice(0, i), params: new URLSearchParams(i < 0 ? '' : h.slice(i + 1)) };
}
export function changeHash(changes) {
  const { path, params } = hashParts();
  for (const [k, v] of Object.entries(changes)) {
    if (v === null || v === undefined || v === '' || v === false) params.delete(k);
    else params.set(k, String(v));
  }
  const s = params.toString();
  return path + (s ? '?' + s : '');
}

/**
 * cfg: { key, options: [[value,label,getter?,dir?]], defaultSort?, date?: {label, get?, fields?: [[value,label]]},
 *        paged?: boolean, pageParam?: string, zeroBased?: boolean, reload?: function }
 */
export function listControl(cfg) {
  const key = cfg.key;
  const pageParam = cfg.pageParam || 'page';
  const limitParam = cfg.limitParam || 'limit';
  const options = cfg.options;
  const valid = v => options.some(o => o[0] === v);
  const sortKey = cfg.sortStorage || ('fsm-sort-' + key);
  let sort = read('localStorage', sortKey);
  if (cfg.urlSort && valid(hashParts().params.get('sort'))) sort = hashParts().params.get('sort');
  if (!valid(sort)) sort = cfg.defaultSort ?? options[0][0];
  let date = { preset: 'all', from: '', to: '', field: cfg.date?.fields?.[0]?.[0] || '' };
  if (cfg.date) {
    try {
      const saved = JSON.parse(read('sessionStorage', 'fsm-date-' + key) || 'null');
      if (saved && DATE_OPTIONS.some(o => o[0] === saved.preset)) date = { ...date, ...saved };
    } catch {}
  }
  const hp = hashParts().params;
  let page = parseInt(hp.get(pageParam) || (cfg.zeroBased ? '0' : '1'), 10);
  if (cfg.zeroBased) page += 1;
  if (!Number.isFinite(page) || page < 1) page = 1;
  let limit = parseInt(hp.get(limitParam) || '50', 10);
  if (![50, 100, 200].includes(limit)) limit = 50;

  const range = () => resolveRange(date);
  const dateLabel = () => cfg.date?.fields?.find(f => f[0] === date.field)?.[1] || cfg.date?.label || 'Date';
  const saveDate = () => write('sessionStorage', 'fsm-date-' + key, JSON.stringify(date));

  const ctl = {
    key, cfg,
    get sort() { return sort; },
    get page() { return page; },
    get limit() { return limit; },
    get date() { return date; },
    range,
    params(extra = {}) {
      const p = new URLSearchParams(extra);
      if (sort && sort !== 'default') p.set('sort', sort);
      if (cfg.date && date.preset !== 'all') {
        p.set('date_range', date.preset);
        if (date.preset === 'custom') {
          if (date.from) p.set('date_from', date.from);
          if (date.to) p.set('date_to', date.to);
        }
      }
      if (cfg.date?.fields && date.field) p.set('date_field', date.field);
      if (cfg.paged) { p.set('paged', '1'); p.set('limit', String(limit)); p.set('page', String(page)); }
      return p;
    },
    apply(input) {
      let rows = Array.isArray(input) ? [...input] : [];
      const r = range();
      if (cfg.date?.get && r.active) {
        rows = rows.filter(row => {
          const d = phoenixDay(cfg.date.get(row, date.field));
          return !!d && (!r.from || d >= r.from) && (!r.to || d <= r.to);
        });
      }
      const o = options.find(x => x[0] === sort);
      if (o && typeof o[2] === 'function') {
        const dir = o[3] === 'desc' ? -1 : 1;
        rows = rows.map((row, i) => ({ row, i, v: o[2](row) })).sort((a, b) => {
          const ea = empty(a.v), eb = empty(b.v);
          if (ea || eb) return ea === eb ? a.i - b.i : ea ? 1 : -1;
          const c = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : collator.compare(String(a.v), String(b.v));
          if (c) return c * dir;
          if (o[4] === 'job') return compareJobs(a.row, b.row, o[3] === 'desc' ? 'desc' : 'asc', () => '') || a.i - b.i;
          return a.i - b.i;
        }).map(x => x.row);
      }
      return rows;
    },
    html(serverRange) {
      const r = serverRange && (serverRange.from !== undefined) ? serverRange : range();
      let active = '';
      if (cfg.date && (r.from || r.to)) {
        const name = DATE_OPTIONS.find(o => o[0] === date.preset)?.[1] || '';
        const span = r.from && r.to ? (r.from === r.to ? nice(r.from) : nice(r.from) + ' – ' + nice(r.to)) : r.from ? 'From ' + nice(r.from) : 'Through ' + nice(r.to);
        active = '<div class="lc-active" role="status"><span><b>' + esc(dateLabel()) + ':</b> ' + esc(name) + ' · ' + esc(span) + ' (Arizona time)</span><button type="button" class="btn ghost sm" data-lc-clear aria-label="Clear date filter">✕ Clear</button></div>';
      }
      let dates = '';
      if (cfg.date) {
        dates = (cfg.date.fields ? '<label class="lc-field"><span>Filter by</span><select data-lc-datefield>' + cfg.date.fields.map(([v, l]) => '<option value="' + esc(v) + '"' + (v === date.field ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select></label>' : '')
          + '<label class="lc-field"><span>' + esc(cfg.date.fields ? 'Date range' : cfg.date.label) + '</span><select data-lc-date>' + DATE_OPTIONS.map(([v, l]) => '<option value="' + v + '"' + (v === date.preset ? ' selected' : '') + '>' + l + '</option>').join('') + '</select></label>'
          + '<form class="lc-custom" data-lc-custom' + (date.preset === 'custom' ? '' : ' hidden') + '><label class="lc-field"><span>From</span><input type="date" name="from" value="' + esc(date.from || '') + '"></label><label class="lc-field"><span>To</span><input type="date" name="to" value="' + esc(date.to || '') + '"></label><button type="submit" class="btn sm">Apply</button><span class="lc-error small" role="alert"></span></form>';
      }
      const sortHtml = (cfg.hideSort || options.length < 2) ? '' : '<label class="lc-field lc-sort"><span>Sort by</span><select data-lc-sort>' + options.map(([v, l]) => '<option value="' + esc(v) + '"' + (v === sort ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select></label>';
      return '<div class="lc-controls" data-lc="' + esc(key) + '"><button type="button" class="btn ghost lc-toggle" aria-expanded="false">Sort &amp; filters</button><div class="lc-row">' + sortHtml + dates + '</div>' + active + '</div>';
    },
    pager(data, noun = 'results') {
      const total = +data.total || 0, pages = Math.max(1, +data.pages || 1);
      const cur = +data.page || 1, lim = +data.limit || limit;
      const from = total ? (cur - 1) * lim + 1 : 0;
      const to = total ? Math.min(total, from + (data.items || data.rows || []).length - 1) : 0;
      const link = n => esc(changeHash({ [pageParam]: cfg.zeroBased ? n - 1 : (n > 1 ? n : ''), [limitParam]: lim !== 50 ? lim : '' }));
      return '<div class="cust-pager lc-pager" role="navigation" aria-label="' + esc(noun) + ' pages" data-lc-pager="' + esc(key) + '">'
        + '<span class="cust-range">' + (total ? 'Showing ' + fmtN(from) + '–' + fmtN(to) + ' of ' + fmtN(total) + ' ' + esc(noun) : 'No ' + esc(noun)) + '</span><span class="sp"></span>'
        + (cur <= 1 ? '<button type="button" class="btn ghost sm" disabled>‹ Previous</button>' : '<a class="btn ghost sm" href="' + link(cur - 1) + '">‹ Previous</a>')
        + '<label class="inl cust-pagejump">Page <select data-lc-page aria-label="Jump to page">' + Array.from({ length: pages }, (_, i) => '<option value="' + (i + 1) + '"' + (i + 1 === cur ? ' selected' : '') + '>' + (i + 1) + '</option>').join('') + '</select> of ' + fmtN(pages) + '</label>'
        + (cur >= pages ? '<button type="button" class="btn ghost sm" disabled>Next ›</button>' : '<a class="btn ghost sm" href="' + link(cur + 1) + '">Next ›</a>')
        + '<label class="inl cust-pagesize">Per page <select data-lc-size aria-label="Rows per page">' + [50, 100, 200].map(n => '<option value="' + n + '"' + (n === lim ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></label></div>';
    },
    bind(root = document) {
      const refresh = () => {
        const next = changeHash({ [pageParam]: '', ...(cfg.resetParams || {}) });
        if (cfg.paged !== false && cfg.resetPage !== false && next !== location.hash) location.hash = next;
        else if (cfg.reload) cfg.reload();
        else cfg.route();
      };
      root.querySelectorAll('[data-lc]').forEach(el => {
        if (el.dataset.lc !== key) return;
        const toggle = el.querySelector('.lc-toggle');
        if (toggle) toggle.onclick = () => toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
        const sel = el.querySelector('[data-lc-sort]');
        sel.onchange = () => { sort = sel.value; write('localStorage', sortKey, sort); refresh(); };
        if (cfg.urlSort) sel.onchange = () => {
          sort = sel.value; write('localStorage', sortKey, sort);
          const next = changeHash({ sort: '', [pageParam]: '', ...(cfg.resetParams || {}) });
          if (next !== location.hash) location.hash = next;
          else if (cfg.reload) cfg.reload(); else cfg.route();
        };
        const ds = el.querySelector('[data-lc-date]');
        const form = el.querySelector('[data-lc-custom]');
        if (ds) ds.onchange = () => {
          if (ds.value === 'custom') {
            form.hidden = false;
            const r = range();
            if (!form.elements.from.value && r.from) form.elements.from.value = r.from;
            if (!form.elements.to.value && r.to) form.elements.to.value = r.to;
            form.elements.from.focus();
            return;
          }
          date = { ...date, preset: ds.value, from: '', to: '' };
          saveDate(); refresh();
        };
        const df = el.querySelector('[data-lc-datefield]');
        if (df) df.onchange = () => { date = { ...date, field: df.value }; saveDate(); refresh(); };
        if (form) form.onsubmit = e => {
          e.preventDefault();
          const from = form.elements.from.value, to = form.elements.to.value;
          const error = form.querySelector('.lc-error');
          if (!from && !to) { error.textContent = 'Choose a start or end date.'; return; }
          if (from && to && from > to) { error.textContent = 'The start date must be on or before the end date.'; return; }
          date = { ...date, preset: 'custom', from, to };
          saveDate(); refresh();
        };
        const clear = el.querySelector('[data-lc-clear]');
        if (clear) clear.onclick = () => { date = { ...date, preset: 'all', from: '', to: '' }; saveDate(); refresh(); };
      });
      root.querySelectorAll('[data-lc-pager]').forEach(el => {
        if (el.dataset.lcPager !== key) return;
        const go = (n, lim) => {
          location.hash = changeHash({ [pageParam]: cfg.zeroBased ? n - 1 : (n > 1 ? n : ''), [limitParam]: lim !== 50 ? lim : '' });
        };
        el.querySelector('[data-lc-page]').onchange = e => go(+e.target.value || 1, limit);
        el.querySelector('[data-lc-size]').onchange = e => go(1, +e.target.value || 50);
      });
    }
  };
  return ctl;
}

// Job work dates are computed by the server: first active visit, else scheduled start, else created date (Arizona).
export function jobWexNumber(id) {
  if (empty(id)) return null;
  const s = String(id);
  const m = s.match(/^(\d+)/) || (s.indexOf('-') > 0 ? s.slice(s.indexOf('-') + 1).match(/^(\d+)/) : null);
  return m ? parseInt(m[1], 10) : null;
}
export function jobWorkDay(j) {
  if (!empty(j.work_date)) return j.work_date;
  const visits = (j.visits || []).filter(v => !v.deleted_at).map(v => v.sched_date || v.date).filter(Boolean).sort();
  if (visits.length) return String(visits[0]).slice(0, 10);
  return phoenixDay(j.scheduled_start || '') || phoenixDay(j.created_at || '');
}
export function compareJobs(a, b, dir = 'asc', get = jobWorkDay) {
  const sign = dir === 'desc' ? -1 : 1;
  const va = get(a) || '', vb = get(b) || '';
  if (!va || !vb) { if (va !== vb) return va ? -1 : 1; }
  else if (va !== vb) return (va < vb ? -1 : 1) * sign;
  const wa = jobWexNumber(a.wex_id), wb = jobWexNumber(b.wex_id);
  if ((wa === null) !== (wb === null)) return wa === null ? 1 : -1;
  if (wa !== null && wb !== null && wa !== wb) return (wa - wb) * sign;
  return ((+a.id || 0) - (+b.id || 0)) * sign;
}
export function jobSortLabel(storage) {
  try { return localStorage.getItem(storage); } catch { return null; }
}
export function saveJobSort(storage, value) {
  try { localStorage.setItem(storage, value); } catch {}
}
