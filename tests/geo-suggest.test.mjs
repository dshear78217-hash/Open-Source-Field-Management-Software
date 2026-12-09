// Unit tests for address suggestion parsing, ranking, and the provider switch.
// No network. Run: node tests/geo-suggest.test.mjs
import {
  parsePhotonFeature, rankSuggestions, typedHouse, stateAbbr, streetOf,
  suggestAddresses, providerName, _cacheClearForTests, SERVICE_BBOX, TUCSON,
} from '../functions/lib/geo-suggest.js';

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = Object.is(got, want) || JSON.stringify(got) === JSON.stringify(want);
  if (ok) { console.log('PASS', name); pass++; }
  else { console.log('FAIL', name, '\n  got ', got, '\n  want', want); fail++; }
}

check('typedHouse extracts leading number', typedHouse('1200 E Speedway'), '1200');
check('typedHouse ignores a name', typedHouse('Van Buren'), '');
check('stateAbbr Arizona', stateAbbr('Arizona'), 'AZ');
check('stateAbbr AZ', stateAbbr('az'), 'AZ');

const speedwayFeat = {
  geometry: { coordinates: [-110.97042, 32.23591] },
  properties: {
    type: 'street', osm_key: 'highway', name: 'East Speedway Boulevard',
    city: 'Tucson', state: 'Arizona', postcode: '85703', countrycode: 'US',
  },
};
const parsed = parsePhotonFeature(speedwayFeat, '1200 E Speedway');
check('attaches typed house to a Tucson street', parsed.street, '1200 East Speedway Boulevard');
check('city is Tucson', parsed.city, 'Tucson');
check('state is AZ', parsed.state, 'AZ');
check('zip kept', parsed.zip, '85703');
check('lat from geometry', Math.round(parsed.lat * 1000) / 1000, 32.236);

const florida = parsePhotonFeature({
  geometry: { coordinates: [-81.05, 29.20] },
  properties: {
    type: 'house', housenumber: '1200', street: 'West International Speedway Blvd.',
    city: 'Daytona Beach', state: 'Florida', postcode: '32114',
  },
}, '1200 E Speedway');
const ranked = rankSuggestions([florida, parsed], '1200 E Speedway');
check('Tucson ranks ahead of Daytona', ranked[0].city, 'Tucson');
check('Daytona still present after local hits', ranked.some(s => s.city === 'Daytona Beach'), true);

const van = parsePhotonFeature({
  geometry: { coordinates: [-110.872, 32.210] },
  properties: {
    type: 'street', osm_key: 'highway', name: 'South Van Buren Avenue',
    city: 'Tucson', county: 'Pima', state: 'Arizona', postcode: '85784',
  },
}, 'Van Buren');
check('Van Buren stays a Tucson street', van.city, 'Tucson');
check('Van Buren has no fake house number', van.street, 'South Van Buren Avenue');

check('default provider is photon', providerName({}), 'photon');
check('GEO_PROVIDER=google selects google', providerName({ GEO_PROVIDER: 'google' }), 'google');
check('unknown provider falls back to photon', providerName({ GEO_PROVIDER: 'nominatim' }), 'photon');

_cacheClearForTests();
const emptyGoogle = await suggestAddresses({ GEO_PROVIDER: 'google' }, '1200 E Speedway');
check('google with no key returns no suggestions', emptyGoogle.suggestions.length, 0);
check('google with no key explains why', /GOOGLE_PLACES_API_KEY/.test(emptyGoogle.error || ''), true);
check('google stub names its provider', emptyGoogle.provider, 'google');

check('short query is skipped', (await suggestAddresses({}, '12')).suggestions.length, 0);
check('bbox is a Tucson-area box', SERVICE_BBOX.startsWith('-111.'), true);
check('Tucson bias is downtown-ish', TUCSON.lat > 32 && TUCSON.lat < 33, true);

// Dedup identical street+city+zip
const a = parsePhotonFeature(speedwayFeat, '1200 E Speedway');
const b = parsePhotonFeature(speedwayFeat, '1200 E Speedway');
check('duplicate segments collapse', rankSuggestions([a, b]).length, 1);

console.log(`PASS ${pass}  FAIL ${fail}`);
if (fail) process.exit(1);
