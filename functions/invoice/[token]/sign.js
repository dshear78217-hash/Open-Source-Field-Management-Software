// Public: POST /invoice/{token}/sign  (no session). Token is the 48-hex proposal view token; it can sign ONLY its own proposal.
import { signByToken } from '../../lib/proposal-sign.js';

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

export async function onRequestPost({ params, env, request }) {
  try {
    const len = Number(request.headers.get('content-length') || 0);
    if (len > 400 * 1024) return json({ error: { message: 'Request too large' } }, 413);
    const raw = await request.text();
    if (raw.length > 400 * 1024) return json({ error: { message: 'Request too large' } }, 413);
    let body; try { body = JSON.parse(raw); } catch { return json({ error: { message: 'Invalid request' } }, 400); }
    // Same-origin only: a cross-site page cannot sign for someone.
    const origin = request.headers.get('origin');
    const origin_ok = !origin || origin === new URL(request.url).origin;
    const r = await signByToken(env, String(params.token || ''), body || {}, {
      ip: request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || null,
      user_agent: request.headers.get('user-agent'), origin_ok
    });
    return json(r);
  } catch (e) {
    const status = e?.status || 500;
    if (status >= 500) console.error('proposal sign', String(e?.message || e).slice(0, 160));
    return json({ error: { message: status >= 500 ? 'Something went wrong' : e.message } }, status);
  }
}
