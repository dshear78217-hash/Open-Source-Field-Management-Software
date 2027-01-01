# FSM 40.37.0 | Audit fixes

This update follows 40.36.0. Callback and warranty job linking is unchanged.

## Upgrade

Keep a copy of the running release. Before upgrading a live installation, record a Cloudflare D1 Time Travel bookmark, verify recovery access, and separately back up attachment storage and deployment settings. Apply migration `0063_payment_customer_idempotency.sql`. It adds payment idempotency keys, a refund-date table, and customer-create keys. Existing payments, refunds, customers, and invoices stay in place. Refunds already stored on a payment are copied into the refund-date table so later Money reports can keep earlier snapshots. Preserve local branding, bindings, secrets, and database identifiers. Deploy functions and public files together, then refresh older tabs.

## What changed

Manual payments accept `idempotency_key` or the `Idempotency-Key` header. A retry with the same key returns the first payment. The remaining-balance check and the payment insert run in one D1 batch with the invoice status and audit row.

Draft recovery checks the 24-hour expiry on memory reads and purges every employee's expired drafts, including on the sign-in page. Sign out, Clear drafts, and a Draft-recovery preference change notify other tabs. Clear drafts is available for every sign-in type. Saved drafts omit access codes, gate codes, access notes, and internal costs.

Customer Navigate uses the open job's service address, then another service location, then billing. Permit fields can be cleared. Historical Money aging uses days overdue as of the report date. Refunds affect collected totals and balances on the refund date.

Customer creation accepts the same idempotency key. A new invoice copies the job PO in the insert.

## Checks

`npm test` and `bash tests/run-all.sh` are the release checks. New coverage is in `tests/v4037-audit.test.mjs`.
