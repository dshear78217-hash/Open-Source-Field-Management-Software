// Verizon Connect Reveal webhook receiver (GPS webhook + Alert webhook for geofence enter/exit).
// Configure in Reveal Marketplace with URL https://<your-fsm-domain>/api/reveal/webhook?secret=<REVEAL_WEBHOOK_SECRET>
// (or send header X-Webhook-Secret). Use the agents. hostname, which has no Access login screen.
import { parseRevealEvents, ingest, markIntegration } from '../../lib/engine.js';
import { json } from '../../lib/gateway.js';

function safeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
export async function onRequestPost({ request, env }) {
  const url = new URL(request.url);
  const given = request.headers.get('X-Webhook-Secret') || url.searchParams.get('secret');
  const viaQuery = !request.headers.get('X-Webhook-Secret') && !!url.searchParams.get('secret');   // DEPRECATED: query secrets end up in logs; prefer the X-Webhook-Secret header
  if (viaQuery) console.warn('Reveal webhook used ?secret= (deprecated). Send X-Webhook-Secret instead.');
  if (!env.REVEAL_WEBHOOK_SECRET || !safeEqual(given || '', env.REVEAL_WEBHOOK_SECRET)) return json({ error: 'unauthorized' }, 401);
  const body = await request.json().catch(() => null);
  if (!body) return json({ error: 'expected JSON' }, 400);
  const events = parseRevealEvents(body);
  const results = await ingest(env, events, 'verizon');
  await markIntegration(env, 'last_webhook', `ok: ${events.length} events`);
  return json({ received: events.length, results });
}
