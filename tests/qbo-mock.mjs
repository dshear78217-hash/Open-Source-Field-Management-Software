// Minimal QuickBooks Online API mock: token endpoint, query, customer/item/invoice/payment create with requestid de-duplication.
import http from 'node:http'; import fs from 'node:fs';
const db = { Customer: [], Item: [], Invoice: [], Payment: [], seen: {} }; let n = 100; const log = [];
const send = (res, o, c = 200) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const u = new URL(req.url, 'http://x');
    log.push(`${req.method} ${u.pathname}`); fs.writeFileSync('/tmp/qbo-calls.txt', log.join('\n'));
    if (u.pathname === '/token') return send(res, { access_token: 'at', refresh_token: 'rt', expires_in: 3600 });
    if (u.pathname === '/reset') { log.length = 0; return send(res, {}); }
    if (req.headers.authorization !== 'Bearer at') return send(res, { Fault: { Error: [{ Detail: 'bad token' }] } }, 401);
    const m = u.pathname.match(/\/v3\/company\/[^/]+\/(\w+)$/); if (!m) return send(res, {}, 404);
    const ent = m[1];
    if (ent === 'query') {
      const q = u.searchParams.get('query'); const t = q.match(/from (\w+)/)[1]; const nm = (q.match(/= '(.*)'/) || [])[1];
      const rows = t === 'Account' ? [{ Id: '1', Name: nm }] : db[t].filter(r => (r.DisplayName || r.Name) === nm);
      return send(res, { QueryResponse: { [t]: rows } });
    }
    const T = { customer: 'Customer', item: 'Item', invoice: 'Invoice', payment: 'Payment' }[ent];
    const rid = u.searchParams.get('requestid');
    if (rid && db.seen[rid]) return send(res, { [T]: db.seen[rid] });
    const body = JSON.parse(b || '{}'); const rec = { ...body, Id: String(++n) };
    db[T].push(rec); if (rid) db.seen[rid] = rec;
    send(res, { [T]: rec });
  });
}).listen(8792, '127.0.0.1');
