// Shared payments helpers: cents, redaction, constant-time compare, HMAC, shop URLs. No provider logic here.
export const cents = amt => Math.round((+amt || 0) * 100 + 1e-7);
export const dollars = c => Math.round(+c || 0) / 100;
export const fixed2 = amt => (cents(amt) / 100).toFixed(2);
export function perr(message, status = 400, data) { return Object.assign(new Error(message), { status, data }); }

export function safeEqual(a, b) {
  a = String(a ?? ''); b = String(b ?? '');
  if (!a || !b || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const enc = new TextEncoder();
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const toB64 = buf => { let s = ''; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s); };
export function b64ToBytes(s) { const bin = atob(String(s).replace(/\s+/g, '')); return Uint8Array.from(bin, c => c.charCodeAt(0)); }
export async function hmac(algo, key, msg, out = 'hex') {
  const raw = typeof key === 'string' ? enc.encode(key) : key;
  const k = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: algo }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(msg));
  return out === 'base64' ? toB64(sig) : toHex(sig);
}
/** High-entropy public token for /pay/{token} (never an invoice id). */
export function newToken() { const b = new Uint8Array(24); crypto.getRandomValues(b); return toHex(b); }

/** Remove anything that looks like a card number (13-19 digits, spaces/dashes allowed) and cap length. Used on every stored detail. */
export function redact(s, max = 300) {
  if (s == null) return null;
  let t = typeof s === 'string' ? s : JSON.stringify(s);
  t = t.replace(/(?:\d[ -]?){12,18}\d/g, m => (m.replace(/\D/g, '').length >= 13 ? '[redacted]' : m));
  t = t.replace(/\b(cvv|cvc|cvv2|track\d?|pan)\b["']?\s*[:=]\s*["']?[^"',}\s]+/gi, '$1:[redacted]');
  return t.slice(0, max);
}
export async function readJson(res) {
  const txt = (await res.text()).replace(/^\uFEFF/, '');   // Authorize.net JSON starts with a BOM
  try { return txt ? JSON.parse(txt) : {}; } catch { return { _unparsed: true }; }
}
export async function call(provider, url, init) {
  const res = await fetch(url, init);
  const body = await readJson(res);
  if (!res.ok) throw perr(`${provider} returned ${res.status}${body?.message || body?.error?.message ? ': ' + redact(body.message || body.error.message, 160) : ''}`, 502);
  return body;
}
export const has = (env, name) => !!(env && typeof env[name] === 'string' && env[name].length);
export const shopOrigin = (env, origin) => (env.PUBLIC_ORIGIN || origin || '').replace(/\/$/, '');
