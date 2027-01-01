// Keep drafts in the tab unless the employee explicitly trusts this device.
const DAY = 86400000;
const PREFIX = 'fsm-recovery:';
const SENSITIVE = /^(access_code|gate_code|access_notes|cost|receipt_cost|unit_cost|internal_note|vendor|markup_pct|cost_category|supplier_sku|price_locked)$/i;

function stores() {
  return ['localStorage', 'sessionStorage'].map(name => {
    try { return window[name]; } catch { return null; }
  }).filter(Boolean);
}

function parseEntry(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}

function expired(entry) {
  return !(entry && entry.expires > Date.now());
}

function stripSensitive(value) {
  if (Array.isArray(value)) return value.map(stripSensitive);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE.test(k)) continue;
    out[k] = stripSensitive(v);
  }
  return out;
}

/** Remove expired drafts for every employee. Safe to call on the sign-in page. */
export function purgeExpiredDrafts(base = '') {
  const root = PREFIX + (base || '');
  for (const store of stores()) {
    try {
      for (const key of Object.keys(store)) {
        if (!key.startsWith(PREFIX)) continue;
        if (base && !key.startsWith(root)) continue;
        if (key.endsWith(':trusted')) continue;
        const entry = parseEntry(store.getItem(key));
        if (!entry || expired(entry)) store.removeItem(key);
      }
    } catch {}
  }
}

function channelName(base) {
  return 'fsm-recovery:' + (base || '');
}

export function recovery(base, employee) {
  const prefix = PREFIX + base + ':' + employee + ':';
  const pref = prefix + 'trusted';
  const memory = new Map();
  purgeExpiredDrafts(base);
  for (const store of stores()) {
    try {
      for (const key of Object.keys(store)) {
        if (!key.startsWith(prefix) || key === pref) continue;
        const entry = parseEntry(store.getItem(key));
        if (!entry || expired(entry)) store.removeItem(key);
      }
    } catch {}
  }
  const trusted = () => { try { return localStorage.getItem(pref) === 'yes'; } catch { return false; } };
  const storage = () => trusted() ? localStorage : sessionStorage;
  let channel = null;
  try { if (typeof BroadcastChannel === 'function') { channel = new BroadcastChannel(channelName(base)); channel.unref?.(); } } catch {}
  const dropLocal = () => {
    memory.clear();
    for (const store of stores()) {
      try {
        for (const k of Object.keys(store)) if (k.startsWith(prefix)) store.removeItem(k);
      } catch {}
    }
  };
  const api = {
    onClear: null,
    trusted, draft, clear, trust(on) {
      if (on) localStorage.setItem(pref, 'yes');
      else clear();
    }
  };
  function notify(kind) {
    try { channel?.postMessage({ kind, prefix, employee: String(employee), at: Date.now() }); } catch {}
    try { localStorage.setItem(prefix + 'ping', String(Date.now())); localStorage.removeItem(prefix + 'ping'); } catch {}
  }
  function onRemote(msg) {
    if (!msg || msg.prefix !== prefix) return;
    if (msg.kind === 'clear') {
      dropLocal();
      try { api.onClear?.(); } catch {}
    }
  }
  if (channel) channel.onmessage = ev => onRemote(ev.data);
  try {
    window.addEventListener?.('storage', ev => {
      if (!ev.key || !ev.key.startsWith(prefix)) return;
      if (ev.key === prefix + 'ping' || ev.newValue == null) {
        memory.clear();
        if (ev.key === pref || ev.newValue == null) {
          try { api.onClear?.(); } catch {}
        }
      }
    });
  } catch {}
  function clear() {
    dropLocal();
    notify('clear');
  }
  function draft(key) {
    const id = prefix + key;
    function readStored() {
      try {
        const entry = parseEntry(storage().getItem(id));
        if (entry && !expired(entry)) {
          memory.set(id, entry);
          return entry.value;
        }
        storage().removeItem(id);
      } catch {}
      memory.delete(id);
    }
    function read() {
      if (memory.has(id)) {
        const cached = memory.get(id);
        if (cached && !expired(cached)) return cached.value;
        memory.delete(id);
        try { storage().removeItem(id); } catch {}
        return undefined;
      }
      return readStored();
    }
    function write(value) {
      const clean = value == null ? null : stripSensitive(value);
      const prev = memory.get(id) || parseEntry((() => { try { return storage().getItem(id); } catch { return null; } })());
      const same = prev && JSON.stringify(prev.value) === JSON.stringify(clean);
      const expires = same && prev.expires > Date.now() ? prev.expires : Date.now() + DAY;
      if (clean == null) memory.delete(id);
      else memory.set(id, { value: clean, expires });
      try {
        if (clean == null) storage().removeItem(id);
        else storage().setItem(id, JSON.stringify({ value: clean, expires }));
      } catch {
        if (!document.getElementById('storage-warning')) {
          const msg = document.createElement('p');
          msg.id = 'storage-warning';
          msg.role = 'alert';
          msg.textContent = 'Browser storage unavailable. Save before leaving this page.';
          document.body.prepend(msg);
        }
      }
    }
    return { read, write, remove: () => write(null) };
  }
  return api;
}
