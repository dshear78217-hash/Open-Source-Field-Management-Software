# Changelog

## v41.0.1

- Keep Money page headings, dollar amounts, and invoice numbers readable, and clarify the wording on that page. No changes to financial calculations or the database.

## v41.0.0

- Set the team clock in Settings, preview the selected time zone and save it independently of company defaults. Scheduled times and report days remain in Arizona time.
- Add a customizable office overview based on scheduled visits, grouped navigation, pinned pages, recent links and record search.
- Improve mobile and desktop layouts, schedule controls, technician workload and My day. Preserve configured job and visit colors and callback behavior.
- Add quick customer entry, paired billing and navigation addresses, and technician, priority, permit and city filters for jobs.
- Show draft totals and unsaved invoice settings, check for unfinished item selections and use the configured card rate in the preview.
- Organize settings and add shared office, address and billing defaults. No schema changes after migration 0063.

See [v41.0.0 release notes](RELEASE-41.0.0.md) for upgrade instructions.

## v40.37.0

- Record a manual payment once. Retries with the same key, including from another tab, return the first payment. The balance check, payment insert, invoice status, and audit row share one D1 batch.
- Expire drafts after 24 hours in memory and in storage, including other employees' leftover drafts. Sign-out, Clear drafts, and a Draft-recovery preference change clear drafts in every open tab.
- Keep access codes, gate codes, access notes, and internal costs out of saved drafts. Customer notes no longer prompt for a gate code.
- Navigate to the open job's service address first, then another service location, then billing.
- Clear permit number, jurisdiction, status, and inspection date and save them empty.
- Historical Money reports keep days overdue as of the report date and apply refunds on the refund date.
- Retrying customer creation with the same key returns the first customer. The customer row and its create audit share one D1 batch. A new invoice copies the job PO in the insert.
- Remove the one-option Payment activity sort and unused schedule helpers and CSS.
- Apply migration 0063. See RELEASE-40.37.0.md.

## v40.36.0

- Save customers and locations together. Block incomplete address selection.
- Recover request, customer, note and document drafts. Improve save feedback and retry handling.
- See RELEASE-40.36.0.md for deployment and storage guidance.

## v40.35.2 - Local review build

- Customer draft recovery during navigation and service address retry.
- Mobile list controls, schedule privacy, settings search and invoice shortcuts. See AUDIT.md.

## v40.35.1 - 2026-12-31

- Enrolling a maintenance plan now saves the next visit date, so the plan appears in the office upcoming list and its alert.
- Integration checks follow current behavior: team job reads, the service queue, work-date order, office-only customer records, and the read-only agent proposal preview. Agents still cannot present a proposal.
- The backup manifest check reads the current app version.

## v40.35.0 - 2026-12-31

- Invoice list: filter by days past due (1–30, 31–60, 61–90, 90+) and sort most overdue first.
- Money A/R aging uses each invoice’s due date. Aging buckets open the invoices in that bucket and show days overdue.
- Invoice name and customer PO appear on the invoice PDF, print view, public invoice page, and customer email.
- Jobs and invoices store a customer PO. A new invoice copies the PO from its job.
- Installation jobs can record permit number, jurisdiction, status, and inspection date.
- The customer invoice list shows date, amount, balance, and due date.
- Customer Navigate prefers a service location or open job address over the billing address.
- Removed unused sort and filter controls, the duplicate OCR binary, and unused JavaScript and CSS. Migration 0062 adds the PO and permit columns.

## v40.34.0 - 2026-12-31

- Add migration 0061 without rewriting existing stock, invoices, payments, or customer records. Freeze historical invoice quantities and hold historical shortages for office review.
- Correct inventory disable, repeat invoice edits, physical vs invoice-derived usage, receipt transaction and retry, conflict-aware price undo, partial truck replenishment, and stable usage attribution.
- Fix structured tenant contact visibility, scan previous same-location notes and allow explicitly enabled unverified suggestions. Preserve team job reads.
- Sync pending job/visit status taps after reconnect/startup/focus; surface conflicts for review and validate queued time.
- Collapse the service queue on compact desktop widths, retain responsive layout.
- Load Jobs with compact paginated records and calculate full filter counts only when requested; add indexes.
- On phones, the Jobs filter tabs wrap onto more than one line so every tab is fully visible, in both Classic and New layouts.
- Use npm test to run shipped tests and new populated-upgrade, regression and performance suites.

## v40.33.1 - 2026-12-30

- Made the receipt review pop-up wider on desktop for Inventory and job receipt uploads. Long part names now wrap so the full name is visible. On phones, the pop-up uses the full screen width.
- Inventory action buttons now wrap into a grid on phones, two per row on narrow screens, in both Classic and New layouts.
- No database changes are needed when upgrading from v40.33.0.

## v40.33.0 - 2026-12-30

- Rebuilt Inventory around a Stock room, with Quick start and clear buttons for receiving, scanning, using and correcting parts.
- Receipt scanning updates the price book and adds stock. Changes from receipts can be undone.
- Invoices subtract parts from stock, and every truck or technician has a Used list with a Mark restocked button.
- Added an optional setting to track stock on trucks, off by default.
