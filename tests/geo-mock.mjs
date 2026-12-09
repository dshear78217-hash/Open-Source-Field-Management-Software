// Tiny stand-in for the US Census geocoder so tests never touch the internet.
// An address containing FOUND geocodes; anything else returns no match.
import http from 'node:http';
http.createServer((req, res) => {
  const q = new URL(req.url, 'http://x').searchParams.get('address') || '';
  const match = /FOUND/i.test(q) ? [{ coordinates: { x: -110.9747, y: 32.2217 }, matchedAddress: q }] : [];
  res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ result: { addressMatches: match } }));
}).listen(8793, '127.0.0.1');
