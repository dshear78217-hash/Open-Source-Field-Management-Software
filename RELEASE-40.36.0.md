# FSM 40.36.0 | Reliability release

This update follows 40.35.2. AUDIT.md describes the previous build. Schedule colors, the Type colors editor and the stylesheet are unchanged.

## Upgrade

Keep a copy of the running release. Before upgrading a live installation, record a Cloudflare D1 Time Travel bookmark for your database, verify recovery access and separately back up attachment storage and deployment settings. The sanitized data export cannot restore a database. Test a restore in isolation before relying on it. This build has no new migration. Preserve your local branding, bindings, secrets and database identifiers. Deploy the functions and public files together following README.md, then refresh older tabs. Finish open forms before upgrading. For code rollback redeploy the previous package. Do not roll back live data for a code-only change.

## Draft recovery

New customers, new service requests, customer and job notes, and draft invoice and proposal edits can survive refresh. Return to the same record or request URL. Reopen Add items for selections. Add custom entries to the selection before leaving. Review restored values against the current document. Use Save recovered edit on a line or Save Progress for terms. Access codes and access notes on new requests must be re-entered.

Drafts use browser storage scoped by employee and installation. By default they stay in the tab. Under Settings, enable Draft recovery only on a private device to reopen within 24 hours. Browser storage can contain readable contact, address, note and pricing data. Avoid entering secrets. Changing this preference or explicitly signing out clears stored drafts for that employee. Expired entries are removed when recovery initializes or reads them. Storage restrictions, clearing site data or changing browsers can prevent recovery. Drafts are not synced between devices.

## Save safety

Customer creation and both location records share a D1 batch. The app waits for service addresses before accepting a request. Save guards cover customer, job, note and manual payment forms. A failed manual payment needs a review of payment history before another attempt. No automatic financial replay was added. A lost response can follow a successful write. Check records before retrying. Audit events and response reads follow the transaction. Concurrent tabs and repeated submissions across devices are not globally deduplicated.

## Checks and limitations

All 19 npm test entries passed. Local demo checks covered creating both locations, rejection of an invalid location, customer and request recovery, job notes, invoice selections and terms, a failed line save, address picker retry, browser storage recovery and schedule colors. A local SQLite backup was restored and checked for integrity and matching contents. Existing confirmation prompts were reviewed for line, draft, photo and on-call deletion. Live D1 recovery, payment providers, every deletion path, full shell integration tests and physical-device offline behavior were not tested. No production data or deployment was used.
