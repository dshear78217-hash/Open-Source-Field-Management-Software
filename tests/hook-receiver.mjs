// Tiny webhook receiver for tests: verifies the HMAC signature and appends {event, ok} lines to /tmp/hooks.jsonl
import http from 'node:http'; import crypto from 'node:crypto'; import fs from 'node:fs';
const secret = () => { try { return fs.readFileSync('/tmp/hook-secret.txt', 'utf8').trim(); } catch { return ''; } };
fs.writeFileSync('/tmp/hooks.jsonl', '');
http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const ts = req.headers['x-fsm-timestamp'], sig = req.headers['x-fsm-signature'];
    const want = 'sha256=' + crypto.createHmac('sha256', secret()).update(`${ts}.${b}`).digest('hex');
    fs.appendFileSync('/tmp/hooks.jsonl', JSON.stringify({ event: req.headers['x-fsm-event'], ok: sig === want, data: JSON.parse(b).data }) + '\n');
    res.end('ok');
  });
}).listen(8795, '127.0.0.1');
