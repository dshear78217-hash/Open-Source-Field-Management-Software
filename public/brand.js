// ============================================================================
// BRAND CONFIG — the one place to set your company name, logo and colors.
//
// Used by:
//   - the web app (loaded by index.html before app.js)
//   - the server functions (invoices, PDFs, emails, API docs) via import
//   - the service worker (offline cache names)
//
// After changing a value here, bump the asset version (?v=...) in index.html
// and sw.js so browsers pick up the change.
// ============================================================================

export const BRAND = {
  // Shown in page titles, invoices, PDFs, emails and the sign-in screen.
  companyName: 'Your Company',
  // Short product name shown next to the logo.
  appName: 'FSM',

  // Optional contact line printed on invoices / PDFs / public invoice pages.
  // Leave blank to hide it. Example: 'Anytown, ST · 555-010-0000'
  contactLine: '',
  // Optional phone used in "call us" messages on public invoice pages. Blank = no phone shown.
  phone: '',
  // Optional footer line on printed invoices. Blank = "Thank you for choosing <companyName>."
  invoiceFooter: '',

  // Logo and icon files (paths relative to the site root). Replace the files to use your own.
  logo: 'logo.svg',
  icon: 'favicon.svg',

  // Colors. Applied to the CSS variables --brand-primary / --brand-accent (see app.css).
  colors: {
    primary: '#2563EB',   // buttons, links, highlights
    accent: '#475569',    // active nav item, emergency markers
    ink: '#0B0D10',       // top bar / dark text
  },
};

// Full title, e.g. "Your Company FSM".
export const BRAND_TITLE = `${BRAND.companyName} ${BRAND.appName}`.trim();

// Browser side: apply colors and titles.
if (typeof document !== 'undefined') {
  const r = document.documentElement.style;
  r.setProperty('--brand-primary', BRAND.colors.primary);
  r.setProperty('--brand-accent', BRAND.colors.accent);
  r.setProperty('--brand-ink', BRAND.colors.ink);
  document.title = BRAND_TITLE;
  for (const el of document.querySelectorAll('[data-brand="company"]')) el.textContent = BRAND.companyName;
  for (const el of document.querySelectorAll('[data-brand="app"]')) el.textContent = BRAND.appName;
  for (const el of document.querySelectorAll('img[data-brand="logo"]')) { el.src = BRAND.logo; el.alt = BRAND.companyName; }
}

// "Pay by phone..." fallback shown on public invoice pages when no card link exists.
export const BRAND_PAY_OFFICE = BRAND.phone
  ? `Pay by phone or at the office. Call ${BRAND.companyName} at ${BRAND.phone}.`
  : `Pay by phone or at the office. Contact ${BRAND.companyName}.`;
export const BRAND_CONTACT_OFFICE = BRAND.phone ? `${BRAND.companyName} at ${BRAND.phone}` : BRAND.companyName;
