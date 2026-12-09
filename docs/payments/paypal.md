# PayPal setup (FSM v32)

The app never sees or stores card numbers. The customer pays on PayPal's own hosted page and PayPal tells the app (webhook) when the payment is done.

- **How it works:** Orders API with PayPal-hosted approval. Wallets: PayPal wallet and cards. (Venmo is not switched on in this build.)
- **Secrets (Cloudflare Pages secrets only, never in the repo or the browser):** PAYPAL_CLIENT_SECRET
- **Public ids you type in Settings > Payments:** Client ID, Webhook ID (both required)
- **Refunds:** Yes, through the API
- **Webhook URL:** shown in Settings > Payments once this provider is picked (`/api/payments/webhook/paypal`). Paste it into the PayPal dashboard.

## Turn it on (needs the shop's own PayPal account; nothing is created for you)
1. Create the PayPal account and get **test** keys.
2. `npx wrangler pages secret put <NAME> --project-name code-plus-fsm` for each secret above.
3. Settings > Payments: pick PayPal, enter the public ids, tick the wallets you want, press Test connection.
4. Open an invoice, make a payment link in test mode, pay with a test card, confirm it shows a Test chip and does not change Money.
5. Only then switch to Live (confirm prompt) with the live keys.

Default is Off. No surcharge or extra fee is added at the processor; the amount is the invoice balance.
