# FSM office usability review

## What changed in the input

The two supplied archives differ in 13 files. Version 40.35.1 saves the next visit date at plan enrollment, updates version references and revises six shell test scripts. The app.js changes only update asset references. No schema or layout changes were present.

## Findings and changes in 40.35.2

- High priority — Leaving a new customer and returning erased input. One draft survives in-app navigation and shows a discard action. Reloading or closing the page clears it. A browser warning is requested when leaving with a draft.
- High priority — A failed second address save navigated away. The form now retains the address, locks the saved customer fields and offers an address-only retry with a persistent error. Duplicate save clicks are blocked. Closing a duplicate warning releases the form.
- Schedule — The board exposed access codes. They are hidden by default on grid cards with an opt-in in Settings for this tab. This is a presentation preference, not access control. The job detail remains available.
- Mobile — Advanced list controls pushed records down. Expand Sort & filters for dates, sorting and single-page size controls. Redundant pagination buttons are hidden on one-page lists. Plan reminders stay in the banner without a second popup. Toasts sit above phone navigation.
- Office — Settings search filters cards, export moves to the end, and New invoice offers three job paths. Changing pages resets scroll. Sign-out contrast, default logo duplication and follow-up plurals were addressed.

## Verification and next steps

Tested locally with fake demo records and Chromium at 390 and 1366 pixels wide. Repeat the customer test by typing a name and a different service address, visiting Jobs, then going Back. Simulate a failed location request after a successful customer response and verify Retry sends only a location request. Check duplicate-dialog dismissal, mobile filter expansion, Payments search and the completed-uninvoiced shortcut.

The save tests used simulated API responses. A lost response after a server commit can still create uncertainty. Check existing locations before retrying in that case. Prioritize server-side idempotency and atomic customer/location creation next. No schema changes are required for this build.

Remaining work includes draft protection for jobs and billing, persistent errors across other workflows, company geography and time-zone configuration, technician testing on real devices, and the larger navigation and dashboard redesign. Payment providers, production integrations, service-worker upgrades and the full shell integration suite were not verified.
