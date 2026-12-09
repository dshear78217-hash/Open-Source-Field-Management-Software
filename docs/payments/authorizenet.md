# Authorize.net setup (FSM v32)

The app never sees or stores card numbers. The customer pays on Authorize.net's own hosted page and Authorize.net tells the app (webhook) when the payment is done.

- **How it works:** Accept Hosted page. Wallets: Cards only.
- **Secrets (Cloudflare Pages secrets only, never in the repo or the browser):** AUTHORIZE_NET_TRANSACTION_KEY, AUTHORIZE_NET_SIGNATURE_KEY
- **Public ids you type in Settings > Payments:** API Login ID (required)
- **Refunds:** Refund in the Authorize.net dashboard; the app records it from the webhook
- **Webhook URL:** shown in Settings > Payments once this provider is picked (`/api/payments/webhook/authorizenet`). Paste it into the Authorize.net dashboard.

## Turn it on (needs the shop's own Authorize.net account; nothing is created for you)
1. Create the Authorize.net account and get **test** keys.
2. `npx wrangler pages secret put <NAME> --project-name code-plus-fsm` for each secret above.
3. Settings > Payments: pick Authorize.net, enter the public ids, tick the wallets you want, press Test connection.
4. Open an invoice, make a payment link in test mode, pay with a test card, confirm it shows a Test chip and does not change Money.
5. Only then switch to Live (confirm prompt) with the live keys.

Default is Off. No surcharge or extra fee is added at the processor; the amount is the invoice balance.
