// Cron Worker: polling fallback for Verizon Connect Reveal (used when the GPS webhook isn't set up
// or misses events). Shares the D1 database and the same rules engine as the Pages app.
import { retryFailed } from '../functions/lib/webhooks.js';
import { pollReveal } from '../functions/lib/automation-api.js';

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(retryFailed(env).catch(e => console.error('webhook retry failed', e)));
    ctx.waitUntil(pollReveal(env).catch(e => console.error('Reveal poll failed', e)));
  },
  async fetch() { return new Response('fsm-poller: cron only', { status: 404 }); },
};
