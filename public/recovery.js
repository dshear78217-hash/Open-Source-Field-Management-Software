// Keep drafts in the tab unless the employee explicitly trusts this device.
export function recovery(base, employee) {
  const prefix = 'fsm-recovery:' + base + ':' + employee + ':';
  const pref = prefix + 'trusted';
  const memory = new Map();
  // Purge expired entries even when their individual forms are never reopened.
  for (const name of ['localStorage', 'sessionStorage']) {
    try {
      const store = window[name];
      for (const key of Object.keys(store)) {
        if (!key.startsWith(prefix) || key === pref) continue;
        try {
          if (!(JSON.parse(store.getItem(key))?.expires > Date.now())) store.removeItem(key);
        } catch { store.removeItem(key); }
      }
    } catch {}
  }
  const trusted = () => { try { return localStorage.getItem(pref) === 'yes'; } catch { return false; } };
  const storage = () => trusted() ? localStorage : sessionStorage;
  const clear = () => {
    memory.clear();
    for (const name of ['localStorage','sessionStorage']) {
      try {
        const store = window[name];
        for (const k of Object.keys(store)) if (k.startsWith(prefix)) store.removeItem(k);
      } catch {}
    }
  };
  function draft(key) {
    const id = prefix + key;
    function read() {
      if (memory.has(id)) return memory.get(id);
      try {
        const entry = JSON.parse(storage().getItem(id));
        if (entry?.expires > Date.now()) { memory.set(id, entry.value); return entry.value; }
        storage().removeItem(id);
      } catch {}
    }
    function write(value) {
      if (value == null) memory.delete(id);
      else memory.set(id,value);
      try {
        if (value == null) storage().removeItem(id);
        else storage().setItem(id, JSON.stringify({value,expires:Date.now()+86400000}));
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
    return {read, write, remove:()=>write(null)};
  }
  return {draft, trusted, clear, trust(on) {
    if (on) localStorage.setItem(pref,'yes');
    else clear();
  }};
}
