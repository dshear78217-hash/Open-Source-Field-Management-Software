// Tiny customer pay page for /pay/{token}. Shows business, invoice number and amount, then hands off to the processor's own hosted page.
// No card fields on this origin, ever: a redirect link, an auto-submitted token form (Authorize.net Accept Hosted), or Helcim's hosted iframe.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '$' + (+n || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export function page(r, token) {
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Pay invoice</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f5f7;margin:0;color:#1d2433}.box{max-width:440px;margin:40px auto;background:#fff;border-radius:12px;padding:28px;box-shadow:0 2px 12px #0001}
h1{font-size:20px;margin:0 0 4px}.amt{font-size:34px;font-weight:700;margin:18px 0}.btn{display:block;width:100%;box-sizing:border-box;text-align:center;background:#2563EB;color:#fff;border:0;border-radius:8px;padding:14px;font-size:17px;font-weight:600;text-decoration:none;cursor:pointer}
.muted{color:#667;font-size:13px}.test{background:#fff3cd;color:#7a5b00;border-radius:6px;padding:6px 10px;font-size:13px;margin-bottom:12px;display:inline-block}</style></head><body><div class="box">`;
  const top = `${r.mode === 'test' ? '<div class="test">Test mode: no real money moves</div>' : ''}<h1>${esc(r.business || 'Pay invoice')}</h1><div class="muted">Invoice ${esc(r.number || '')}</div>`;
  const foot = `<p class="muted" style="margin-top:18px">You will enter your card on the payment company's secure page. This site never sees your card number.</p></div></body></html>`;
  let mid;
  if (r.state === 'paid') mid = `<div class="amt">${money(r.amount)}</div><p><b>Paid. Thank you!</b></p>`;
  else if (r.state === 'pending') mid = `<p><b>Thank you.</b> Your payment is being confirmed. The invoice updates as soon as the payment company tells us.</p>`;
  else if (r.state === 'changed') mid = `<p>This invoice changed since the link was made. Please contact us for a new payment link.</p>`;
  else if (r.state !== 'open') mid = `<p>This payment link is no longer active. Please contact us for a new one.</p>`;
  else if (r.post) mid = `<div class="amt">${money(r.amount)}</div><form method="post" action="${esc(r.post.action)}">${Object.entries(r.post.fields).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')}<button class="btn">Pay ${money(r.amount)}</button></form>`;
  else if (r.iframe) mid = `<div class="amt">${money(r.amount)}</div><button class="btn" id="hp">Pay ${money(r.amount)}</button><div id="msg" class="muted"></div>
<script src="${esc(r.iframe.script)}"></script><script>
const ct=${JSON.stringify(String(r.iframe.checkoutToken || ''))};
document.getElementById('hp').onclick=()=>appendHelcimPayIframe(ct);
window.addEventListener('message',async e=>{const d=e.data||{};if(d.eventName!=='helcim-pay-js-'+ct)return;
if(d.eventStatus==='ABORTED'){document.getElementById('msg').textContent='Payment was not completed.';return;}
if(d.eventStatus!=='SUCCESS')return;let m={};try{m=typeof d.eventMessage==='string'?JSON.parse(d.eventMessage):d.eventMessage;}catch{}
const tx=(m&&m.data&&(m.data.data?m.data.data.transactionId:m.data.transactionId))||'';
const f=document.createElement('form');f.method='post';f.action=location.pathname.replace(/\\/$/,'')+'/return';const i=document.createElement('input');i.type='hidden';i.name='transaction_id';i.value=tx;f.appendChild(i);document.body.appendChild(f);f.submit();});
</script>`;
  else mid = `<div class="amt">${money(r.amount)}</div><a class="btn" href="${esc(r.url)}" rel="noopener">Pay ${money(r.amount)}</a>`;
  return new Response(head + top + mid + foot, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' } });
}
