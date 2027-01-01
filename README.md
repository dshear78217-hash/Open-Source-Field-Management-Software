# FSM v41.0.0 (unbranded)

See [v41 release notes](RELEASE-41.0.0.md) for upgrade instructions, draft privacy and verification.

Set the shared clock under **Settings → Company and scheduling → Clock time zone** and choose **Save clock**. Choosing a different zone changes the clock and staff activity timestamps. Appointment and reporting dates remain on Arizona time.

<sub>[All releases](https://github.com/dshear78217-hash/Open-Source-Field-Management-Software/releases)</sub>

A field service management (FSM) web app for scheduling, dispatch, a tech phone view, customers and service locations, estimates/proposals, invoices, maintenance plans, a fleet map, and an AI-agent API (REST + MCP).

This is an **unbranded** copy: company name, logo and colors are neutral placeholders. There are no customer records, staff records, secrets or database ids in this repo.

## Branding

Edit **`public/brand.js`**. It is the one place to set:

- `companyName` (default `Your Company`) and `appName` (default `FSM`)
- `contactLine`, `phone`, `invoiceFooter` (printed on invoices, PDFs and public invoice pages; blank = hidden)
- `logo` / `icon` file names. Replace `public/logo.svg` and `public/favicon.svg` with your own files.
- `colors.primary`, `colors.accent`, `colors.ink`

The web app, invoices, PDFs, emails and API/MCP titles all read from it. If you change it, bump the `?v=` asset version in `public/index.html` and `public/sw.js`.

## Stack

- Cloudflare Pages (static front end in `public/`, plain JavaScript, no framework)
- Pages Functions (API in `functions/`)
- Cloudflare D1 (SQLite), schema in `migrations/`
- Optional cron Worker in `worker-poller/` (GPS polling fallback)
- Leaflet (vendored in `public/vendor/leaflet/`) for the map

## Local setup

```bash
npm install
npx wrangler d1 migrations apply DB --local     # create the local schema
npx wrangler d1 execute DB --local --file seed/demo.sql   # optional: fake demo data only
npx wrangler pages dev
```

Open the local URL wrangler prints. For local sign-in, pass test bindings, e.g.
`npx wrangler pages dev --binding SESSION_SECRET=local-test-secret-change-me --binding APP_PASSWORD=local-test-pw`.
Or put them in `.dev.vars` (git-ignored).

Tests: `bash tests/run-all.sh` (starts local dev servers and mock services).

## D1 and migrations

1. Create a database: `npx wrangler d1 create fsm`
2. Put the returned id in `wrangler.toml` (and `worker-poller/wrangler.toml`) in place of `<YOUR_D1_DATABASE_ID>`.
3. Apply migrations:
   - local: `npx wrangler d1 migrations apply DB --local`
   - remote: `npx wrangler d1 migrations apply DB --remote`
4. Back up before any remote change: `npx wrangler d1 export fsm --remote --output backup.sql`
5. Create the first admin and set a password: add the user on the Users page, or `node scripts/set-password.mjs <username>`.

Note: migrations `0016` and `0017` in this copy are schema-only / no-op. The original shop staff seed was removed.

## Secrets and settings (names only)

Plain settings in `wrangler.toml` `[vars]`:

- `DEV_AUTH` = `"0"` (keep off in production)
- `DEMO_OPEN` = `"0"`
- `TRUCK_PROVIDER` = `"sample"` or `"reveal"`
- `PAYMENTS_PROVIDER` = `"off"`
- `GEO_PROVIDER` = `"photon"` (default) or `"google"`

Secrets (`npx wrangler pages secret put NAME`):

- `SESSION_SECRET`: signs login sessions (required for sign-in)
- `APP_PASSWORD`: optional break-glass office password
- `GOOGLE_PLACES_API_KEY`: only if `GEO_PROVIDER = "google"`
- `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`: optional Cloudflare Access
- `REVEAL_CLIENT_ID`, `REVEAL_CLIENT_SECRET`, `REVEAL_WEBHOOK_SECRET`: optional GPS integration
- QuickBooks (not connected): `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_REDIRECT_URI`
- Payments (off): `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SQUARE_ACCESS_TOKEN`, `SQUARE_WEBHOOK_SIGNATURE_KEY`, `PAYPAL_CLIENT_SECRET`, `AUTHORIZE_NET_TRANSACTION_KEY`, `AUTHORIZE_NET_SIGNATURE_KEY`, `CLOVER_PRIVATE_KEY`, `CLOVER_WEBHOOK_SECRET`, `HELCIM_API_TOKEN`, `HELCIM_WEBHOOK_VERIFIER_TOKEN`

Never put secret values in `wrangler.toml` or commit `.dev.vars` / `.env`.

## Deploy

```bash
npx wrangler d1 export fsm --remote --output backup.sql          # back up first
npx wrangler d1 migrations apply DB --remote                     # if there are new migrations
npx wrangler pages deploy public --project-name fsm --branch main
```

## Layout

| Path | What |
|---|---|
| `public/` | Front end (`index.html`, `app.js`, `app.css`, `sw.js`, `brand.js`, logos) |
| `functions/` | Pages Functions: REST API `/api/v1`, MCP `/mcp`, public invoice/pay pages |
| `migrations/` | D1 schema migrations |
| `seed/demo.sql` | Fake demo data (all names, phones, addresses are made up) |
| `scripts/` | Password setter, address-unit backfill (dry run) |
| `tests/` | Test scripts |
| `docs/payments/` | Payment provider setup notes |
| `AGENTS.md` | Guide for connecting an AI agent |

## License

MIT. See [LICENSE](LICENSE).
