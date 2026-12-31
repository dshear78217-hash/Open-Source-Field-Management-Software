# Changelog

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
