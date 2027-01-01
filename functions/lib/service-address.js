/** v34: the customer's main address is the billing address on the profile.
 *  Service locations are separate sub-addresses. Jobs store and display the chosen service location. */

const norm = s => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export function billingFields(c = {}) {
  return {
    address: String(c.billing_address ?? '').trim() || null,
    unit: String(c.billing_unit ?? '').trim() || null,
    city: String(c.billing_city ?? '').trim() || null,
    state: String(c.billing_state ?? '').trim() || 'AZ',
    zip: String(c.billing_zip ?? '').trim() || null,
  };
}

export function addrKey(row = {}) {
  return [norm(row.address || row.billing_address), norm(row.unit || row.billing_unit), norm(row.city || row.billing_city), norm(row.zip || row.billing_zip)].join('|');
}

export function hasBillingAddress(c) {
  return !!String(c?.billing_address ?? '').trim();
}

/** Pick the main location without writing to the database.
 *  Prefer is_main=1, then a location that matches the billing address, then the only location,
 *  then the first location when billing is empty. */
export function pickMainLocation(customer, locations) {
  const locs = Array.isArray(locations) ? locations : [];
  const marked = locs.find(l => Number(l.is_main) === 1);
  if (marked) return marked;
  const bill = billingFields(customer);
  if (bill.address) {
    const key = addrKey({ address: bill.address, unit: bill.unit, city: bill.city, zip: bill.zip });
    const match = locs.find(l => addrKey(l) === key);
    if (match) return match;
  }
  if (locs.length === 1) return locs[0];
  if (!bill.address && locs.length) return locs[0];
  return null;
}

export function decorateServiceLocations(customer, locations) {
  const locs = Array.isArray(locations) ? locations : [];
  const main = pickMainLocation(customer, locs);
  return locs.map(l => {
    const isMain = !!(main && l.id === main.id);
    return { ...l, is_main: isMain ? 1 : 0, role: isMain ? 'main' : 'service' };
  });
}

export function serviceLocationsOnly(customer, locations) {
  return decorateServiceLocations(customer, locations).filter(l => l.role === 'service');
}

/** Snapshot used to keep the main location and billing address in lockstep. */
export function billingFromLocation(l = {}) {
  return {
    billing_address: String(l.address ?? '').trim() || null,
    billing_unit: String(l.unit ?? '').trim() || null,
    billing_city: String(l.city ?? '').trim() || null,
    billing_state: String(l.state ?? '').trim() || 'AZ',
    billing_zip: String(l.zip ?? '').trim() || null,
  };
}

export function locationFromBilling(c) {
  const b = billingFields(c);
  return { address: b.address, unit: b.unit, city: b.city || 'Tucson', state: b.state || 'AZ', zip: b.zip, label: 'Main', is_main: 1 };
}

