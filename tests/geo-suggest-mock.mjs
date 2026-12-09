// Local Photon stand-in so automated tests never hit photon.komoot.io.
// Returns Tucson features for Speedway / Van Buren, empty otherwise.
import http from 'node:http';

function featsFor(q) {
  const s = (q || '').toLowerCase();
  if (/speedway/.test(s)) {
    return [
      { geometry: { type: 'Point', coordinates: [-110.97042, 32.23591] }, properties: { type: 'street', osm_key: 'highway', name: 'East Speedway Boulevard', city: 'Tucson', state: 'Arizona', postcode: '85703', countrycode: 'US' } },
      { geometry: { type: 'Point', coordinates: [-110.90330, 32.23611] }, properties: { type: 'street', osm_key: 'highway', name: 'East Speedway Boulevard', city: 'Tucson', state: 'Arizona', postcode: '85712', countrycode: 'US' } },
    ];
  }
  if (/van\s*buren/.test(s)) {
    return [
      { geometry: { type: 'Point', coordinates: [-110.87201, 32.21026] }, properties: { type: 'street', osm_key: 'highway', name: 'South Van Buren Avenue', city: 'Tucson', county: 'Pima', state: 'Arizona', postcode: '85784', countrycode: 'US' } },
      { geometry: { type: 'Point', coordinates: [-110.87106, 32.24545] }, properties: { type: 'street', osm_key: 'highway', name: 'North Van Buren Avenue', city: 'Tucson', state: 'Arizona', postcode: '85712', countrycode: 'US' } },
    ];
  }
  return [];
}

const port = +(process.env.GEO_SUGGEST_PORT || 8794);
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const q = u.searchParams.get('q') || '';
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ features: featsFor(q) }));
}).listen(port, '127.0.0.1');
