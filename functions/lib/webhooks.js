// Outbound webhooks (WebhookSubscription). Every delivery is HMAC-SHA256 signed so a bot never has to scrape or poll.
//   Headers: X-FSM-Event, X-FSM-Delivery, X-FSM-Timestamp,
//            X-FSM-Signature: sha256=hex(HMAC(secret, `${timestamp}.${rawBody}`))
export const EVENTS = ['job.created', 'job.assigned', 'job.scheduled', 'job.status_changed', 'message.created', 'invoice.draft_saved', 'flag.added'];

async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function deliver(env, sub, d) {
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await hmacHex(sub.secret, `${ts}.${d.payload}`);
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 2500);
  let code = null, error = null;
  try {
    const r = await fetch(sub.url, { method: 'POST', signal: ac.signal, body: d.payload, headers: {
      'content-type': 'application/json', 'user-agent': 'FSM-Webhook/1', 'X-FSM-Event': d.event,
      'X-FSM-Delivery': String(d.id), 'X-FSM-Timestamp': ts, 'X-FSM-Signature': `sha256=${sig}` } });
    code = r.status;
    if (!r.ok) error = `HTTP ${r.status}`;
  } catch (e) { error = e.name === 'AbortError' ? 'timeout' : e.message; }
  clearTimeout(timer);
  await env.DB.prepare("UPDATE webhook_deliveries SET status=?, attempts=attempts+1, response_code=?, error=?, last_attempt=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?")
    .bind(error ? 'failed' : 'delivered', code, error, d.id).run();
  return !error;
}

/** Queue + attempt delivery to every active subscription listening for `event`. Never throws into the caller. */
export async function emit(env, event, data) {
  try {
    const subs = (await env.DB.prepare('SELECT * FROM webhook_subscriptions WHERE active=1').all()).results;
    for (const sub of subs) {
      if (sub.events !== '*' && !sub.events.split(',').map(s => s.trim()).includes(event)) continue;
      const payload = JSON.stringify({ event, at: new Date().toISOString(), data });
      const d = await env.DB.prepare('INSERT INTO webhook_deliveries (subscription_id,event,payload) VALUES (?,?,?) RETURNING id,event,payload').bind(sub.id, event, payload).first();
      await deliver(env, sub, d);
    }
  } catch (e) { console.error('webhook emit failed', e); }
}

/** Retry failed deliveries (called by the cron Worker). */
export async function retryFailed(env) {
  const rows = (await env.DB.prepare("SELECT d.id,d.event,d.payload,d.subscription_id FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id=d.subscription_id WHERE s.active=1 AND d.status='failed' AND d.attempts<5 AND d.at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 day') LIMIT 25").all()).results;
  for (const d of rows) {
    const sub = await env.DB.prepare('SELECT * FROM webhook_subscriptions WHERE id=?').bind(d.subscription_id).first();
    await deliver(env, sub, d);
  }
  return rows.length;
}
