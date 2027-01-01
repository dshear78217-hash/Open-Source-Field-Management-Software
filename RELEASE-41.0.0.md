# FSM v41.0.0

This build starts from v40.37.0. The schedule remains the landing page. Job and visit color choices, callback behavior and the existing appointment times are preserved.

## Set the clock

As an office administrator, open **Settings → Company and scheduling → Clock time zone**. Select a named time zone or choose **Use device time zone**. Check the preview and select **Save clock**. The change applies immediately in that tab. Refresh other tabs and devices to load the new value.

The shared clock defaults to America/Phoenix. It observes daylight saving time in zones that use it. The selection also controls activity timestamps, actual work times, time punches and the map refresh time in the staff app. A device choice saves the zone selected at that moment. Traveling with the device will not automatically change the team's clock.

Appointments, dispatch hours, report days, payroll day boundaries and API scheduling values still use Arizona time. A change to the clock never reschedules a visit. The schedule shows an AZ label.

## Office and field workflows

- **Overview** shows today's visits, the service queue, unassigned work, follow-ups, approvals and outstanding invoices. Choose **Customize** to pin pages and hide panels. These preferences are local to the employee and browser.
- **Search** opens from navigation or Ctrl/Cmd+K. Search customers, jobs and invoices or jump to a page. Recent record links store IDs in the tab.
- **Schedule** shows workload by technician. Use **Filters** for a compact board, the job type legend and dispatch hours. Use **Queue** to place work. **My day** shows progress and a shortcut to the next active or upcoming job.
- **Customers** offers **Quick add** with optional details and a separate service address. Profiles show billing and navigation destinations together. **Jobs** can filter by technician, priority, permit or inspection status and service city.
- **Invoices** show draft totals and unsaved settings. Finalizing in the editor reopens outstanding item selections for review. Review previously saved lines before retrying a selection. The card preview uses the configured fee, including zero.
- **Settings** groups controls by purpose. Company defaults cover the app name, service area, city, state, new-customer geofence radius, displayed office hours, tax and invoice terms. Explicit document values take priority. Printed branding remains in `public/brand.js`. Service area and office hours are informational and do not block appointments.
- **Display layout** still offers Classic. Keep private-device draft recovery off on shared computers. Browser drafts can include contact information and free-text notes. Avoid putting sensitive information in notes.

## Upgrade

1. Keep a copy of the current deployment and verify access to D1 recovery, attachments and configuration. The in-app sanitized export omits sensitive and linked records.
2. Preserve your D1 identifier, bindings, secrets, logo and branding. Keep development authentication disabled in production.
3. An installation already migrated through **0063** needs no new migration. For older installations, apply all pending migrations through `0063_payment_customer_idempotency.sql` before deploying. Follow the v40.37.0 upgrade notes for that migration.
4. Deploy the public files and functions together. Refresh open tabs to load the new shell. Confirm the clock, schedule colors and one known appointment before using the updated app.

## Verification

Checks used the local demo database, local service mocks and Chromium at phone, tablet and desktop widths. The automated checks include `npm test` and the integration suites listed in `tests/run-all.sh`. The integration runner was isolated in a temporary working copy with process cleanup limited to that run. Live payment gateways, production data, external accounting services and physical phones were outside this verification.
