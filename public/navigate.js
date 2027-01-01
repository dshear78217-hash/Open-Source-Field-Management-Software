// Customer Navigate: open job service address, then another service location, then billing.
const lineOf = (row = {}) => [row.address, row.unit, row.city, row.state, row.zip].filter(Boolean).join(', ');
const mapsUrl = dest => dest ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}` : '';

export function customerNavigateChoice(c = {}) {
  const locs = Array.isArray(c.locations) ? c.locations : [];
  const byId = id => locs.find(l => +l.id === +id);
  const open = (c.open_requests || []).find(j => j.location_id && String(byId(j.location_id)?.address || '').trim());
  const jobLoc = open ? byId(open.location_id) : null;
  const service = locs.find(l => (l.role === 'service' || Number(l.is_main) !== 1) && String(l.address || '').trim());
  const main = locs.find(l => l.role === 'main' || Number(l.is_main) === 1) || locs[0] || null;
  const pick = (jobLoc && String(jobLoc.address || '').trim() ? jobLoc : null)
    || service
    || (main && String(main.address || '').trim() ? main : null);
  if (pick) {
    const dest = lineOf(pick) || (pick.lat != null ? `${pick.lat},${pick.lng}` : '');
    return { address: pick.address, city: pick.city, source: pick === jobLoc ? 'job' : pick === service ? 'service' : 'main', maps: mapsUrl(dest) };
  }
  const bill = [c.billing_address, c.billing_unit, c.billing_city, c.billing_state, c.billing_zip].filter(Boolean).join(', ');
  return { address: c.billing_address || null, city: c.billing_city || null, source: bill ? 'billing' : null, maps: mapsUrl(bill) };
}
