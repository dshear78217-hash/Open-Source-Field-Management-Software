# Helcim setup (FSM v32)

The app never sees or stores card numbers. The customer pays on Helcim's own hosted page and Helcim tells the app (webhook) when the payment is done.

- **How it works:** HelcimPay.js hosted page. Wallets: Cards and Google Pay.
- **Secrets (Cloudflare Pages secrets only, never in the repo or the browser):** HELCIM_API_TOKEN, HELCIM_WEBHOOK_VERIFIER_TOKEN
- **Public ids you type in Settings > Payments:** None
- **Refunds:** Yes, through the API
- **Webhook URL:** shown in Settings > Payments once this provider is picked (`/api/payments/webhook/helcim`). Paste it into the Helcim dashboard.

## Turn it on (needs the shop's own Helcim account; nothing is created for you)
1. Create the Helcim account and get **test** keys.
2. `npx wrangler pages secret put <NAME> --project-name code-plus-fsm` for each secret above.
3. Settings > Payments: pick Helcim, enter the public ids, tick the wallets you want, press Test connection.
4. Open an invoice, make a payment link in test mode, pay with a test card, confirm it shows a Test chip and does not change Money.
5. Only then switch to Live (confirm prompt) with the live keys.

Default is Off. No surcharge or extra fee is added at the processor; the amount is the invoice balance.
