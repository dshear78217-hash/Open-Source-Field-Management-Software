# Connecting an AI agent to FSM

FSM is built so AI assistants can help the office with **scheduling** and **invoicing**.
Agents get exactly the same rules as people: scoped keys, an audit trail, and (by default) office approval.

| | |
|---|---|
| MCP server (recommended) | `https://<your-fsm-domain>/mcp` (Streamable HTTP, JSON responses) |
| REST API | `https://<your-fsm-domain>/api/v1` |
| OpenAPI 3 spec | `https://<your-fsm-domain>/api/v1/openapi.json` |

(`agents.` is the same app on a second hostname without the Cloudflare Access login screen, so API keys work;
every request there still needs a valid key or service token. People use `app.`, which is behind Access.)

**Agents always need a credential.** `/mcp` accepts only a real `cpk_` key or a *verified* Cloudflare Access token; a made-up
`Cf-Access-Jwt-Assertion` or `X-Gate-Email` header is rejected with 401. The web demo's anonymous/open mode (below) never applies to agents.
| Time zone | All `scheduled_*` values are **Arizona local time** (America/Phoenix, no DST), `YYYY-MM-DDTHH:MM` |

## 1. Get credentials (office admin)
Open **AI agents** in the app → *New agent key* → name it, tick scopes → copy the `cpk_…` key (shown once; stored only as a SHA-256 hash).

Scopes:
- `read` – customers, schedule, availability, jobs, invoices (always included)
- `schedule` – create customers/locations, book, reschedule, assign, cancel jobs
- `invoice` – create estimates/invoices, add and edit lines, Save Progress (drafts only; finalize, present, collect and convert stay with the office)
- `import` – idempotent, add/merge-only WEX/Payzerware import (`import_wex` / `POST /api/v1/import/wex`)
- `chat` – internal chat drafts (still needs a person to approve and send)
- `status` – set a job's tech status (Idle / En Route / At Job / Complete) via `POST /jobs/{id}/status` or MCP `set_tech_status`

Minting keys, webhooks, the audit log, users and settings need an office admin who is signed in (Access or the office password).
That holds even when the site is an "open demo" where strangers can click around (`DEMO_OPEN=1`): they cannot create keys.

Alternative: create a **Cloudflare Access service token** (Zero Trust → Access → Service Auth) and register its Client ID on the same page.
The agent then sends `CF-Access-Client-Id` + `CF-Access-Client-Secret` headers instead of a key.

Service tokens can be used on `app.` (add a *Service Auth* policy to the Access app). API keys are used on `agents.`. See README → Access setup.

## 2. Safety rails
- **Require office approval** (on by default): agent bookings are created with `approval: "pending"` and agent-finalized
  jobs wait for the office on the Dashboard.
- **Assistants are draft-only on money (enforced on the server, not just by the toggle).** An agent can create and edit
  invoice/proposal **drafts** and *Save Progress* (`PATCH /documents/{id}`). It can **not** finalize, present/send, record paid,
  void, approve, or turn on customer notify: those return **403**, and the MCP server doesn't even list `finalize_invoice` /
  `mark_invoice` any more. The office owns present/collect. Agents may delete invoice lines only with `user_requested: true`.
- **Signature**: every note, flag and invoice note an agent writes ends with that agent's signature (default
  `Entered By Work Flow.`; changeable per agent on the AI agents page or `PATCH /agents/{id}`). Dictated invoice notes are
  stored **verbatim** (no rewriting) plus the signature.
- **Chat**: the `chat` scope lets an agent *draft* messages as the integration user (`<name> (assistant)`, never a tech).
  A person must approve the exact wording before the agent can send it (`send_chat_message` with `expected_body`).
- **QuickBooks / webhooks / time clock / users**: office only. Agents get 403.
- **Do Not Service**: creating or scheduling a job for a customer flagged DO NOT SERVICE returns `409` with `data.do_not_service`.
  Agents can never override it (even with `override_do_not_service`); ask the office. Don't retry with another customer record.
- **Audit log**: every agent write is logged with the agent's name, channel (rest/mcp) and the change.
- **Idempotency**: send `Idempotency-Key: <unique>` (REST) or `idempotency_key` (MCP tool arg) on writes. Repeats within 24 h
  return the first result instead of booking twice.
- **Rate limit**: 60 requests/minute per agent by default (adjustable). Over the limit → HTTP 429.
- Agents can't change settings, keys, or GPS automation. Field/tech statuses (Idle / En Route / At Job / Complete) can only be changed by agents whose key has the `status` scope (see section 7); without it agents get 403.

## 3. MCP
Claude Desktop / Cursor / any MCP client that supports remote servers:
```json
{
  "mcpServers": {
    "fsm": {
      "url": "https://<your-fsm-domain>/mcp",
      "headers": { "Authorization": "Bearer cpk_YOUR_KEY" }
    }
  }
}
```
Tools: `lookup_customer`, `create_customer`, `get_schedule`, `list_techs`, `find_available_slots`, `create_job`, `get_job`,
`reschedule_job`, `assign_tech`, `cancel_job`, `create_invoice_draft`, `add_invoice_line`, `get_invoice`, `list_agreements_due`,
`check_duplicate`, `get_work_queue`, `schedule_request`, `add_note`, `add_contact`, `create_flag`, `list_flags`, `complete_flag`,
`create_part_request`, `search_price_book`, `draft_invoice_from_dictation`, `apply_part_markup`, and the customer-profile tools:
`get_customer_profile`, `customer_timeline`, `search_customers`, `add_equipment`, `update_location`, `add_customer_note`,
`update_customer_profile`, the Round 3 read tools (`list_contacts`, `list_notes`, `list_flags`, `list_equipment`, `get_equipment`, `list_files`, `get_file_limits`, `list_checklist_templates`, `get_checklists`; `upload_file` needs `schedule`), plus `log_customer_contact` (schedule), `nearest_techs` (schedule, suggestion only) and
`get_money_report` (read; admin-level reporting, see section 8). And (chat scope) `list_chat_threads`,
`read_chat_thread`, `draft_chat_message`, `send_chat_message`, `retract_chat_draft`. A key only sees the tools its scopes allow.

Raw JSON-RPC:
```bash
curl -s https://<your-fsm-domain>/mcp -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"find_available_slots","arguments":{"date_from":"2026-12-02","skill":"water_heater","customer_id":6,"duration_min":120}}}'
```
A working SDK client test is in `tests/mcp-client/client.mjs`.

## 4. REST examples
```bash
API=https://<your-fsm-domain>/api/v1; AUTH="Authorization: Bearer $KEY"

# Find the customer
curl -s "$API/customers?q=Patel" -H "$AUTH"

# Open slots tomorrow for a water-heater job near that customer, max 30 min drive from the tech's previous job
curl -s "$API/availability?date_from=2026-12-02&skill=water_heater&customer_id=6&duration_min=120&max_drive_min=30" -H "$AUTH"

# Book it (lands as pending approval)
curl -s "$API/jobs" -H "$AUTH" -H 'content-type: application/json' -H 'Idempotency-Key: call-8812-book' \
  -d '{"customer_id":6,"type":"water_heater","summary":"No hot water","scheduled_start":"2026-12-02T09:00","tech_id":5}'

# Reschedule / assign / cancel
curl -s -X PATCH "$API/jobs/12" -H "$AUTH" -H 'content-type: application/json' -d '{"scheduled_start":"2026-12-03T13:00"}'
curl -s "$API/jobs/12/assign" -H "$AUTH" -H 'content-type: application/json' -d '{"tech_id":3}'
curl -s "$API/jobs/12/cancel" -H "$AUTH" -H 'content-type: application/json' -d '{"reason":"Customer fixed it"}'

# Invoice (assistant): draft -> lines -> Save Progress. The OFFICE finalizes / presents / collects.
curl -s "$API/documents" -H "$AUTH" -H 'content-type: application/json' -d '{"kind":"invoice","job_id":12,"tax_rate":0,"lines":[{"description":"Diagnostic","qty":1,"unit_price":89,"taxable":false}]}'
curl -s "$API/documents/7/lines" -H "$AUTH" -H 'content-type: application/json' -d '{"description":"Thermocouple","qty":1,"unit_price":42.5}'
curl -s -X PATCH "$API/documents/7" -H "$AUTH" -H 'content-type: application/json' -d '{"notes":"Progress saved by assistant"}'   # Save Progress
curl -s -X POST "$API/documents/7/finalize" -H "$AUTH"      # -> 403 (office only)
# Price book search is unambiguous: SKU, aliases ("ser" = Service Call/Diagnostic); ambiguous names return 409, never a guess
curl -s "$API/price-book?q=ser" -H "$AUTH"
# Contacts + access code live on the job, not in notes
curl -s "$API/jobs/12/contacts" -H "$AUTH" -H 'content-type: application/json' -d '{"role":"tenant","name":"Dana","phone":"555-555-0188"}'
# Parts: one call makes the Part Order / Awaiting Equipment flag with model, serial, part number
curl -s "$API/jobs/12/part-request" -H "$AUTH" -H 'content-type: application/json' -d '{"type":"Part Order","model":"X","serial":"Y","part_number":"Z"}'
```
Errors are JSON: `{"error":{"message":"...","status":409}}`. 400 validation · 401 bad key · 403 scope · 404 · 409 wrong state · 429 rate limit.

## 5. Good agent behaviour
1. Always `lookup_customer` first; create a customer only when no match.
2. Use `find_available_slots` and offer the customer 2–3 options; book only the one they choose.
3. Quote times in Arizona time. Tell the customer the booking is confirmed **by the office** when approval is on.
4. Never invent prices; use line items the office gives you.

## 6. Webhooks (no more polling)
Office creates a subscription on the Webhooks page (or `POST /api/v1/webhooks`). Events: `job.created`, `job.assigned`,
`job.scheduled`, `job.status_changed`, `message.created`, `invoice.draft_saved`, `flag.added`. Each POST is JSON
`{event, at, data}` with headers `X-FSM-Event`, `X-FSM-Delivery`, `X-FSM-Timestamp` and
`X-FSM-Signature: sha256=<hex HMAC-SHA256(secret, timestamp + "." + rawBody)>`. Verify it, reject old timestamps, and
treat deliveries as at-least-once (failed ones are retried by the cron Worker).

## 7. Status changes and the diff/confirm rule
People changing a tech status get `409 {needs_confirmation, diff}` first (Actual start/end, job time, next job) and must resend
with `confirm: true`; `GET /jobs/{id}/status-preview?status=` applies nothing. Send `expect_status` so a stale screen can't
overwrite someone else's change.
- **Agents with the `status` scope** can set a job's tech status: `POST /api/v1/jobs/{id}/status` with JSON `{ "status": "at_job" }`
  (optional `note`, `user_id`, `expect_status`), or the MCP tool `set_tech_status` `{ job_id, status, note?, user_id?, expect_status? }`.
  `{id}` / `job_id` is the numeric job id, not the `J-…` number. Values: `idle`, `en_route`, `at_job`, `complete`; aliases
  `on_site` → `at_job`, `completed` / `done` → `complete` (case, spaces and dashes ignored). Agents skip the people-only confirm diff.
  Same shop rules apply: En Route starts Actual start, Complete sets Actual end and moves the tech's next job today to En Route,
  one active job per tech (409 otherwise). Moving backward pauses GPS automation for that job. Agents without the `status` scope get 403
  (they can still cancel with the `schedule` scope). Per-visit status (`POST /jobs/{id}/visits/{visit_id}/status`) stays people-only.
  Changes are audit-logged as the agent (`job.status`, via rest/mcp).

## 8. Calls and texts, nearest tech, money report
- **Log a call or text** on a customer's timeline: `log_customer_contact` / `POST /customers/{id}/messages` with `channel` (`call`|`text`|`email`),
  `direction` (`in` = the customer contacted us, `out` = we contacted them), `body` (what was said or decided) and an optional `job_id` of that customer.
  Your entry ends with your agent signature. Log what happened; never invent a call.
- **Nearest tech**: `nearest_techs` / `GET /jobs/{id}/nearest-techs` ranks techs by straight-line distance to the job (truck GPS, else their last job) and flags skill
  mismatches. It assigns nothing; offer the result to the office, then use `assign_tech` / `schedule_request`. A job whose address has no map pin returns 409.
- **Money report** (read scope, reporting only, QuickBooks stays the official books): `get_money_report` / `GET /money/summary` with `range=this_month|last_month|ytd`
  or `from` + `to` (Arizona dates). Returns totals invoiced / collected / outstanding, A/R aging buckets with customers and invoices, sales by tech / job type / month,
  payments by method with card fees, sales tax by month. `GET /money/csv?table=` gives a CSV. Don't quote these as filed or booked figures.
- **Addresses** are looked up automatically when a customer or location is created; if the response has `geocode_warning`, the pin is empty (tell the office to set it).

## 9. Numbers
Jobs get a unique number like `J-10001` the first time they are created (including by the WEX import). It is assigned by a server-side counter, never by the client, never changes and is never reused.
Invoices and proposals are labelled from their job: `INV-10001`, then `INV-10001-2`, `INV-10001-3`; proposals `EST-10001`, `EST-10001-2`. Documents imported from WEX keep **both** labels:
our `INV-` / `EST-` label (`number`) and the WEX number (`wex_number`, for example `I-10001-1` or `P-31364-1`). Both are shown on the document and the job.

## 10. WEX import: `POST /api/v1/import/wex` (MCP `import_wex`, scope `import`)
Add/merge only. The import **never deletes** a record, **never blanks** a field (a missing, null or empty value is ignored), never overwrites notes (they are appended and de-duplicated), and is idempotent: send the same payload twice and the second run changes nothing.
Every record is matched on its `wex_id` (users on `wex_id`, else name/nickname). Our `J-` and `INV-`/`EST-` numbers are assigned once, on first insert.
Send batches (about 25 jobs, 100 price book items or 50 customers per call): each call is limited by Cloudflare's per-request database query cap. Addresses without coordinates are looked up once (about 1.1 s each); send `lat`/`lng` to skip that.

**dry_run** (`"dry_run": true`) validates and reports and writes nothing (not even geocode lookups). The response has:
- `counts.<type>`: `created`, `updated` (matched an existing record), `changed` (matched and at least one field differs), `unchanged`. Types: `price_book`, `techs`, `customers`, `contacts`, `locations`, `jobs`, `invoices`, `estimates`, `line_items`; plus `notes` (`created`, `skipped_duplicate`), `job_techs`, `payments`, `attachments`.
- `report.fields.<type>.<field>`: how many records would create or update each field.
- `report.records[]`: every create/update with `fields: [{field, from, to}]` (capped at 400; `report.truncated` says if it was cut). Access and gate codes are shown only as `"(set)"`, never their values.
- `unmatched_staff[]`: staff names or WEX ids that matched no user (`reason` says why, `jobs` lists where they were used). Nobody is created for them unless you opt in (below).
- `warnings[]` (e.g. WEX total differs from the FSM total, status behind the FSM status, techs on a job that were not in the payload and were left alone), `unmapped` (statuses/types/customer types we could not map) and `errors[]` (per record; a live import is all-or-nothing (any validation error returns 400 and writes nothing; send the whole batch again). dry_run still reports every error).

### Service Queue and `queue_hold` (v40.23.0)
Non-emergency maintenance / system-checkup jobs with no active visit and no appointment are left out of the active Service Queue and its counts. They remain available under **Upcoming maintenance** (`GET /work-queue?filter=upcoming`, also returned as `upcoming`). Once a visit exists or an appointment is set, the job is no longer automatically deferred as maintenance.
Each `jobs[]` item may optionally set `queue_hold`: `true` keeps that job out of the Service Queue; `false` releases the hold and uses normal queue behavior even for unscheduled maintenance; omitted or `null` leaves the stored value unchanged. New jobs default to automatic behavior. Requires migration `0040_job_queue_hold.sql`.

### Maintenance plans and pending service requests (v40.23.1)
Send top-level plans[] (alias agreements[], never both): wex_id (optional), customer_wex_id, plan_name, price, start_date (YYYY-MM-DD), summer_window (04–09), winter_window (10–03), active, and optional location_wex_id. Plans upsert by their wex_id; without one, by customer_wex_id + plan_name. A new wex_id creates a separate plan, except that it can attach to a matching previously untagged plan for the same term. One currently active plan per customer; send active: false to end a plan. Omitted or null fields leave existing values unchanged. Nothing is deleted. plans[].wex_id requires migration 0041_agreement_wex_id.sql.
Results are in counts.plans (created, updated, changed, unchanged) and report.records. Unknown plan names are saved as sent and listed in unmapped.plan_names and warnings[].
Link a job with jobs[].plan_wex_id or jobs[].plan (a plan name, or an object with plan_name or wex_id). The plan must belong to the same customer and may be in the same batch. This sets jobs.agreement_id.

    {"plans":[{"wex_id":"PLAN-100","customer_wex_id":"CUST-100","plan_name":"PPP","price":199,"start_date":"2026-12-01","summer_window":"04","winter_window":"10","active":true}],"jobs":[{"wex_id":"JOB-100","customer_wex_id":"CUST-100","type":"system checkup","summary":"Spring System Checkup","plan_wex_id":"PLAN-100"}]}

To put a pending service request on an existing job, send only that job's wex_id plus visits[] with status "requested" (or "pending") and no date, time, or technician. Optional fields: wex_request_id, notes (or note), duration_min, visit_type. Use a stable wex_request_id. Without it, the importer matches by visit_key, else by the note, else one default request per job. Resending updates the same visit and does not reset a visit already scheduled in FSM.

    {"jobs":[{"wex_id":"JOB-10001","visits":[{"status":"requested","wex_request_id":"SR-100","notes":"Customer requested a return visit","duration_min":90}]}]}

A job with a pending unscheduled visit appears in the active Service Queue regardless of job or technician status, unless queue_hold is true. Schedule it with POST /jobs/{id}/place and the queue item's visit_id; the same visit is updated.


### Job work-date sorting and original creation dates (v40.28.0)
- Job lists default to the latest work date first. The work date is the earliest active dated visit (job_visits.sched_date), otherwise jobs.scheduled_start, otherwise jobs.created_at. Dates are Arizona calendar days. Ties use the numeric WEX job number, then the internal id, in the same direction as the dates (higher first by default). This applies to imported and FSM-created jobs.
- GET /jobs?sort=work_desc (default) or work_asc. GET /work-queue (including Upcoming maintenance) uses the same default as of v40.28.1 and also accepts sort=work_asc or sort=priority for emergencies first. Existing sorts remain available: newest and oldest sort by created date. GET /jobs date_field accepts scheduled, work or created.
- Optional POST /api/v1/import/wex jobs[].created_at: ISO datetime or YYYY-MM-DD. Saved on insert and update, stored as UTC whole seconds. Date-only and timezone-free values are Arizona time. Omitted means unchanged. Invalid and future dates are rejected. Dry runs report the old and new values.
- Optional top-level update_only: true, or jobs[].update_only: true, rejects a job that does not already exist instead of creating it. This flag applies to jobs only.

### Job labels and WEX appointment ids (v40.28.0)
- jobs[].type, jobs[].job_type and jobs[].label accept OVERTIME CALL, CALLBACK and MEASURE DUCT (case-insensitive). These are stored as jobs.type = repair and the corresponding jobs.label, matching existing records. If type is repair and one of these three labels is also sent, the explicit label is saved. Send visits[].visit_type to set the visit's own type; changing a job label alone does not change existing visits.
- Optional jobs[].visits[].wex_id: the WEX appointment id, a string or integer, unique within that job. An exact saved id matches first, even if the visit was rescheduled. If no saved id matches, the import adopts an active visit with the same date and start only if that visit has no wex_id. Otherwise it creates a separate visit. Omitted, null or empty wex_id keeps the previous matching by visit_key, else date + start.
- When a previously merged visit is first adopted and the same request creates another appointment in that window, a technician assigned only to the new appointment moves to that new visit, provided the adopted visit also lists its technicians. Job-level technicians are unchanged. Dry runs report this as techs_moved. Send both appointments together.
- Requires add-only migration 0047_job_visit_wex_id.sql. GET /jobs/{id} returns visits[].wex_id. GET /jobs?label=OVERTIME%20CALL filters by job label; the Jobs page offers the same filter.

### WEX-match import cleanup (v40.30.2)
- Note bodies: the WEX import removes import-added wrapper text and keeps only the WEX note text, the same way it already drops "[proposal]" prefixes and "Appt. M/D/YYYY h:mm am - h:mm pm MST:" headers. Removed: a trailing "(WEX: created ..., modified ...)"; a leading "[WEX capture note: ...]"; date/type prefixes such as "12/08 Initial Call:", "12/10 Initial Call (Name 9:09am):", "12/09/2026 11:18 am MST Initial Call (Name):", "12/16/2026 Job note:", "Job, 12/09/2026 10:28 am MST by Name (...):", "12/14 Name (Work Flow) invoice:", "Invoice note 12/18/2026 3:49 PM (Name):", "Invoice note (updated ...):", "Invoice note, 12/22/2026, modified 12/23/2026:", "Job note ...", "Customer note 07/27/2023 (modified ...):"; "Initial Call 12/14/2026:" (and the "Appt. ... MST:" header that follows it); "Job note / Part Order flag (...):"; "Customer note banner:"; "WEX checklist:" / "WEX checklist (...):" at the start of each line; "WEX attachments:". A wrapper is only removed when real text remains. Send the plain WEX text; do not add these wrappers.
- Invoice and proposal document notes (`invoices[].notes`, `estimates[].notes` / proposals): generated header lines "WEX invoice I-...: ..." and "WEX proposal P-...: ..." are removed wherever they start a line, including repeats. If nothing but the header was sent, the document notes are left unchanged.
- Equipment: a unit is matched by `wex_id` first. If that `wex_id` belongs to a merged duplicate (inactive), the kept active unit on the same location is used. Otherwise the import matches an active unit already on the same location by serial, or by model when there is no serial (by label when both serial and model are blank). Send one equipment record per physical unit per location, not one per job; use `job_wex_ids` to link it to each job.
- Job types: `jobs[].type`, `jobs[].job_type` and `jobs[].label` also accept CANCELLED (or CANCELED), NO CHARGE, LOW PRIORITY and PORTABLE PICKUP (case-insensitive). They are stored as `jobs.type = repair` with that `jobs.label`, and appear in the Jobs page job type filter and `GET /jobs?label=`. Existing jobs were not relabeled.

### Schedule card and customer profile contacts (v40.27.0)
- Schedule cards, schedule lists and technician day cards show one phone number, in this order: tenant, maintenance contact, property manager, main contact. The tenant number comes from the job's tenant_phone, saved tenant contacts, or an explicitly labeled tenant number in that job's notes.
- A small suffix identifies the number: -tenant, -maintenance, -manager or -homeowner. The main customer's role can be saved in customers.main_contact_role. Otherwise, customer_type property_manager means manager and residential means homeowner (unless the residential type was only guessed from the name). Commercial and unknown types have no suffix.
- Customer → Edit → Contacts edits the name and phone of the main contact, tenant, maintenance contact and property manager. Tenant and property manager use existing contacts rows. Main contact name and role and maintenance contact use the new customer columns from migration 0046_customer_profile_contacts.sql.
- WEX import: customers[] accepts main_contact {name, phone, role}, tenant {name, phone, location_wex_id?}, maintenance_contact {name, phone} and property_manager {name, phone, location_wex_id?}. jobs[] accepts tenant_name and tenant_phone. Existing customers[].customer_type and customers[].contacts[] are still supported.

### Service windows, contract details and cancellation (v40.26.0)
These fields require migration 0045_plan_service_windows.sql. Until it is applied, existing plans work as before and imports sending the new fields are rejected.
- windows[]: 1–4 objects with start_month and end_month as whole numbers 1–12, inclusive. The end can wrap into the next year, for example {"start_month":11,"end_month":1}. Windows must start in different months. Optional job_name helps match linked jobs. service_windows[] is accepted as an alias. Sending windows replaces the whole list.
- summer_window and winter_window are derived from the first window starting in Apr–Sep and Oct–Mar, respectively; a season with no window is null. Legacy plans without windows keep their previous behavior.
- visits_per_year becomes the number of windows when windows are sent, unless the import also sends visits_per_year.
- next_visit_due is the start of the next window after the last completed visit. A current window remains due until its end if no visit has completed it. Alerts use alert_days before that date. Linked jobs show the window, such as Mar–Apr.
- annual_price is the full yearly price; contract_total is the actual, possibly prorated, contract amount. Neither changes price on an existing plan. Pricing tiers are unchanged.
- billing_terms: annual, one_time, monthly, quarterly, semiannual, per_visit, or other free text. WEX text such as "Agreements are 1 year periods, and are paid annually." maps to annual. If billing_terms is absent, plan_template_payment_schedule_options (for example ["One Time"]) is used for a plan that has no billing terms.
- status: active, upcoming, expired or cancelled (WEX Current, Future, Expired and Cancelled are also accepted). cancelled makes the plan inactive. cancelled_at (alias date_canceled) is a date; if omitted, today's date is used. Send status: active to reactivate a cancelled plan.

    {"plans":[{"wex_id":"PLAN-100","customer_wex_id":"CUST-100","plan_name":"PPP","start_date":"2026-12-01","windows":[{"start_month":3,"end_month":4},{"start_month":11,"end_month":1}],"annual_price":298,"contract_total":149,"billing_terms":"annual"}]}

    {"plans":[{"wex_id":"PLAN-100","customer_wex_id":"CUST-100","plan_name":"PPP","status":"cancelled","cancelled_at":"2026-12-20"}]}

### Maintenance plan details from WEX (v40.31.0)
Requires migration 0050_wex_checklist_plan_gaps.sql. These optional fields are accepted on each `plans[]` (or `agreements[]`) entry of `POST /api/v1/import/wex`. Omitted or empty values leave the stored value unchanged; the import never blanks them.
- `plan_notes` (aliases `notes`, `description`): the WEX plan description or notes, text up to 8000 characters. HTML tags are removed.
- `contract_terms`: WEX contract terms text, up to 20000 characters. HTML tags are removed.
- `visit_count` (alias `visits_included`): visits included in the plan, whole number 0-1000.
- `visits_remaining` (alias `remaining_visits`): visits still left, whole number 0-1000.
- `payments_applied`: amount paid toward the plan, non-negative number.
- `remaining_balance` (alias `contract_balance`): WEX contract balance, non-negative number.
- `billing_terms` / `billing_frequency` already existed (v40.26.0) and are unchanged.
These do not change `visits_per_year`, prices, scheduling or plan status. Plan reads (`GET /agreements`, customer profile agreements) return the new columns. The office can edit them, plus billing terms, with `POST /plans/{id}` and body `{ "wex_details": { "billing_terms": "annual", "plan_notes": "...", "contract_terms": "...", "visit_count": 2, "visits_remaining": 1, "payments_applied": 199, "remaining_balance": 0 } }`; an empty string clears that field. The plan cards on the customer page and the Maintenance plans page show the fields and an **Edit plan details** form for the office.

```json
{ "dry_run": true, "plans": [{ "wex_id": "PLAN-100", "customer_wex_id": "CUST-100", "plan_name": "PPP",
  "billing_terms": "one_time", "plan_notes": "Two system inspections per year.", "contract_terms": "Agreements are 1 year periods.",
  "visit_count": 2, "visits_remaining": 1, "payments_applied": 199, "remaining_balance": 0 }] }
```

### Plan history, future plans and expiration (v40.24.0)
Give every WEX plan, including renewals, its own wex_id. Different wex_id values create separate plans even when the customer and plan name are the same. A customer can have only one currently active plan, and any number of expired or upcoming plans.
- start_date: optional YYYY-MM-DD. Omitted, null or empty stores null on a new plan and leaves an existing plan unchanged.
- end_date: optional YYYY-MM-DD expiration date, inclusive. Requires migration 0042_agreement_end_date.sql.
- visits_per_year: optional whole number from 1 to 365. New plans default to 2; omitted on an update leaves the value unchanged.
- active remains the enabled/disabled flag. The effective status is computed from the Arizona date: upcoming before start_date; expired when end_date is before today or active is false; otherwise active. Only currently active plans give plan pricing.
GET /agreements?include_all=1 returns active, upcoming and expired plans. Each plan has plan_status and is_current.

### Update references on existing payments (v40.24.1)
Send top-level payments[] to POST /api/v1/import/wex. This array only updates existing payments and never creates a payment or changes an invoice.
- wex_id: optional WEX payment identifier, stored in payments.wex_id and matched first.
- invoice_wex_id: WEX identifier of the invoice.
- invoice_number: WEX invoice number (for example I-10001-1) or FSM invoice number (INV-...).
- paid_at (or date): payment date, YYYY-MM-DD; amount: payment amount in dollars.
- reference: Payzer transaction reference; network: payment network, for example Visa, Mastercard, Amex or ACH.
- update_only: true. Required for update-only payments nested under invoices[].payments[], which inherit the parent invoice identifiers. Optional on top-level payments[], which are always update-only.
- overwrite: optional boolean on each payment, default false. Only null, empty or whitespace fields are filled unless overwrite is true.
If no payment matches wex_id, fallback uses invoice + payment date + amount, and exactly one match is required. Ambiguous or unmatched payments are skipped with a warning; no payment is created. A WEX payment split across invoices may use the same payment wex_id on each separate invoice.
An invoice in invoices[] containing only its identifiers and update-only payments is left unchanged. Other invoice fields on that invoice are processed normally, but its update-only payments still never create rows.

```json
{
  "dry_run": true,
  "payments": [
    {
      "update_only": true,
      "wex_id": "WEX-PAY-1001",
      "invoice_wex_id": "I-10001-1",
      "paid_at": "2026-10-01",
      "amount": 105,
      "reference": "PAYZER-TXN-1001",
      "network": "Visa",
      "overwrite": false
    },
    {
      "update_only": true,
      "invoice_number": "INV-10001",
      "paid_at": "2026-10-02",
      "amount": 80,
      "reference": "PAYZER-TXN-1002",
      "network": "ACH",
      "overwrite": true
    }
  ]
}
```

Results: counts.payment_updates = { updated, unchanged, unmatched, ambiguous }. payment_updates[] lists the result for each entry. updated includes saving a previously empty wex_id; a preserved non-empty reference or network produces an existing_value_preserved warning. Previous values are recorded in the audit log.
Requires migration 0043_payment_wex_reference.sql. Before that migration, only reference can be updated, using invoice + date + amount fallback.

### Multiple checklist instances (v40.25.0)
A job can have several instances of the same checklist template. Send a distinct checklists[].wex_id for each WEX checklist instance.
- With wex_id, FSM updates the checklist with that identifier. Numeric WEX ids and their CK- prefixed form are aliases (for example 1000001 and CK-1000001); the stored identifier is preserved. An existing identifier cannot be moved to a different job or template.
- A new wex_id attaches to an existing checklist only when it is the sole instance of that template on the job and has no wex_id. Otherwise FSM creates another instance.
- Without wex_id, FSM retains the previous job + template behavior.
- Existing checklists may have a legacy identifier such as CK-10002-... Keep sending that existing identifier for the original instance. Sending a different identifier creates another instance and returns a legacy_checklist_exists warning.
- Creating additional instances requires migration 0044_checklist_instances.sql. Before that migration, existing checklists can still be updated, and a request that would create an additional instance returns a validation error and writes nothing.


### Checklist copies and imported completion (v40.31.0)
Requires migration 0050_wex_checklist_plan_gaps.sql (adds job_checklists.imported_status).
- Copies: a job can hold more than one copy of the same checklist template. In the app, each checklist on a job has an **Add another copy** button, and the template picker offers **Add another copy** for a template already on the job (`POST /jobs/{id}/checklists` with `checklist_id` and `another_copy: true`). Copies are labeled #1, #2, ... in the order they were added. A copy added in the app gets its own identifier `FSM-COPY-<uuid>` in `wex_id`.
- Import: unchanged keying. Each copy is its own `checklists[]` entry with its own `wex_id`; a new `wex_id` on a job that already has that template creates another copy.
- Imported completion: `checklists[].status` (alias `wex_status`) is now saved on the instance as `imported_status`. `complete`, `completed` and `done` save `complete`; `incomplete`, `open`, `not complete` and `in progress` save `incomplete`. Other or missing values leave it unchanged.
- An instance whose `imported_status` is `complete` shows **Complete**, even when the FSM template has extra items that WEX never answered (for example Proposal Checklists). An instance marked `incomplete` in WEX, and every checklist filled out in the app, still uses the item rule: complete only when every required item (or every item, if none is required) is answered or skipped. Reading checklists returns `imported_status`.

```json
{ "dry_run": true, "checklists": [
  { "wex_id": "CK-1000003", "job_wex_id": "JOB-10003", "template_name": "Proposal Checklist", "status": "complete" },
  { "wex_id": "CK-10003-PROPOSAL-CHECKLIST", "job_wex_id": "JOB-10003", "template_name": "Proposal Checklist", "status": "complete" }
] }
```

Answers can use the existing checklists[].items[], nested checklists[].checklist_results[], top-level checklist_results[] with checklist_wex_id on each answer, or a top-level checklist_results object keyed by checklist wex_id. Each answer identifies the template item with item (label), item_id (FSM checklist item id), template_item_wex_id, or position.

```json
{
  "dry_run": true,
  "checklists": [
    {
      "wex_id": "CK-1000001",
      "job_wex_id": "JOB-10002",
      "template_name": "Fall Gas Split System Inspection Checklist",
      "status": "complete",
      "checklist_results": [
        { "item": "Inspect gas piping to unit for signs of leaks", "checked": true }
      ]
    }
  ],
  "checklist_results": [
    { "checklist_wex_id": "CK-1000002", "item": "Inspect gas piping to unit for signs of leaks", "checked": true }
  ]
}
```

Reading a job's checklists returns display_name (for example "Condensing Unit (2 of 3)"), instance_number and instance_count. To edit one instance with POST /jobs/{id}/checklists/{cid}/items or PATCH /jobs/{id}/checklists/{cid}, send job_checklist_id equal to that checklist's id. If several instances exist and job_checklist_id is omitted, FSM returns 409. GET /api/print/checklists/{jobId} is the authenticated printable internal checklist report.

### Correct the date and method of existing payments (v40.25.0)
In update-only payments[], set overwrite: true to also correct paid_at, method and network. amount identifies the payment and is never changed; neither the invoice nor the number of payment rows changes.
- FSM matches payment wex_id first. Otherwise, with overwrite: true, it matches invoice_number (or invoice_wex_id) and amount, and requires exactly one payment on that invoice with that amount. paid_at can therefore be the corrected date. If several payments match, the entry is skipped as ambiguous.
- method accepts check, cash, card, plan or other. Amex, Visa, Mastercard and Discover are saved as method card with the corresponding network. Other unknown methods reject the import.
- Without overwrite: true, date and method remain unchanged and fallback matching still uses invoice + date + amount.
- Each payment_updates[].fields[] entry contains field, from (old value) and to (new value). Fields that already have the requested value are omitted.

```json
{
  "dry_run": true,
  "payments": [
    {
      "update_only": true,
      "overwrite": true,
      "invoice_number": "I-10002-2",
      "amount": 250.00,
      "paid_at": "2026-08-03",
      "method": "Amex"
    }
  ]
}
```

### Payload schema (every key is optional except `wex_id`)
```
{
  "dry_run": false,
  "create_missing_techs": false,         // true: create a tech user for staff that match nobody (otherwise they are only reported)
  "price_book": [{ "wex_id", "name", "sku" | "code", "description", "category", "unit_price" | "price", "cost", "taxable", "unit", "active",
                   "kind": "service|part|checklist", "lower_price", "aliases", "note" }],
  "techs": [{ "wex_id", "name", "nickname", "email", "phone" }],
  "customers": [{
    "wex_id", "name", "phone", "email",
    "customer_type": "residential|commercial|property_manager",   // sent => corrects an existing record; missing => never overwrites; new + missing => guessed from the name and flagged "guessed"
    "tags": ["VIP", "Net30"],                                      // merged (union), never replaced
    "billing_address": { "address", "city", "state", "zip" },
    "extra_phones": [{ "label": "cell", "number": "5555550100" }],   // merged by digits
    "alert_note": "text",                                          // appended, shown as the red banner
    "notes": "text" | [{ "wex_id", "type": "customer|call|initial_call|job|invoice", "body", "created_at", "created_by", "flagged" }],
    "contacts": [{ "wex_id", "name", "role": "any WEX role text", "phones": ["…","…"], "email", "notes", "location_wex_id" }],
    "locations": [{ "wex_id", "label", "address", "city", "state", "zip", "lat", "lng",
                    "access_code", "gate_code", "access_notes", "property_type", "notes": "text" | [ note objects ] }]
  }],
  "jobs": [{ "wex_id", "customer_wex_id", "location_wex_id", "status", "type", "summary",
             "scheduled_start", "scheduled_end",          // Arizona local YYYY-MM-DDTHH:MM
             "duration_min" | "duration_minutes" | "duration",  // planned length: integer minutes, or WEX H:MM ('1:30', '4:00')
             "actual_start", "actual_end",                // ISO with Z/offset, or Arizona local (stored as UTC)
             "tech_wex_id" | "techs": [{ "wex_id", "name", "nickname", "primary": true }],   // first is primary unless one is flagged
             "tech_wex_ids": [], "tech_names": [],
             "access_code", "access_notes", "notes": "text" | [ note objects ],
             "visits": [{ "visit_key",                    // your stable key (e.g. WEX visit id); else matched by date+start
                          "date" | "sched_date", "start" | "start_time", "end" | "end_time",   // Arizona local; '9:30', '09:30', '9:30 AM'
                          "scheduled_start", "scheduled_end",   // also accepted: Arizona local YYYY-MM-DDTHH:MM
                          "duration_min" | "duration_minutes" | "duration",  // same aliases as jobs; end = start + duration when end is missing
                          "status",                       // Idle | En Route | At Job | Complete (any case; en_route etc. also ok)
                          "status_at", "en_route_at", "actual_start", "actual_end",  // ISO with Z/offset, or Arizona local (stored UTC)
                          "notes",
                          "techs" | "tech_names" | "tech_wex_ids" | "tech_wex_id" }] }],   // same staff matching as jobs; added, never removed
  "invoices":  [{ "wex_id", "wex_number": "I-10001-1", "job_wex_id", "customer_wex_id", "status", "pay_method", "tax_rate",
                  "subtotal", "tax", "total", "balance", "discount_type", "discount_value", "notes",
                  "line_items": [{ "wex_id", "name", "description", "qty", "unit_price", "total", "taxable",
                                    "sku" | "price_book_wex_id" }],
                  "payments": [{ "amount", "method", "paid_at", "reference" }] }],
  "estimates": [ same shape as invoices, wex_number like "P-31364-1" ],
  "attachments": [{ "wex_id", "job_wex_id", "filename", "url", "content_type", "note" }]   // metadata only, files are not fetched
}
```

### How each part behaves
- **Customers.** `customer_type` is set from WEX whenever it is sent (a re-import corrects old records that were forced to residential). Tags, extra phones and contacts merge. Contacts match on their `wex_id`, else customer + name (+ phone). WEX roles map to `customer|spouse|tenant|property_manager|on_site|billing|other`; the original text is kept as `role_label`. The profile shows type, tags, billing address, other phones, contacts and the alert banner.
- **Locations.** `access_code`, `gate_code`, `access_notes`, `property_type` (`house|apartment|office|retail|other`, WEX wording is mapped). They show on the job and the location. Codes are returned only to signed-in staff and agent keys, and are never written into the activity log or into dry-run reports. Addresses without coordinates are geocoded on a real run.
- **Jobs.** Planned length is `duration_min` (nullable integer minutes). Import also accepts `duration_minutes` and WEX `duration` as `'H:MM'` (`'1:30'` → 90, `'4:00'` → 240). If only a start plus a duration is sent, `scheduled_end` is start + duration. A scheduled job's board block is sized from its start/end window; an unscheduled job shows its duration and uses it (instead of the 90-minute default) when it is scheduled. The 90-minute default applies only when no duration is on the job. Duration is returned on job GET routes as `duration_min` (stored) and `duration` (effective minutes). Office/admin can edit it on the job page. `actual_start`/`actual_end` are stored. Several techs are stored in `job_techs`; `jobs.tech_id` stays the primary tech. The schedule shows the job in each tech's column (helpers get a dashed "helper" block) and the job page lists everyone. Status, type and times are only changed when sent. A tech already on a job but missing from a later payload is left in place (the import never removes anyone).
- **Staff matching.** Order: `wex_id` on the user, then name, nickname, email, then forms like "Sam T." (all case-insensitive). The WEX id is saved on the matched user when it has none. Two possible matches, or a name that belongs to a user with a different `wex_id`, are reported in `unmatched_staff` and never guessed. No duplicate users are created. An admin can also set a user's WEX id on **Users & techs** or with `PATCH /users/{id} {"wex_id": "…"}`.
- **Notes.** A note is skipped when its `wex_id` already exists, or (without an id) when the same text and timestamp already exist for that customer/job. Text notes (`"notes": "…"` on a customer, location or job) are appended to the existing text unless it is already contained. Since v40.29.1, customer-type notes are also skipped when the same customer already has a live customer note with the same text after trimming and collapsing whitespace (letter case still matters). Job and location do not affect this match. The existing note and its wex_id are kept; a different incoming wex_id is saved as an alias. New customer notes sent with a job are saved at customer level.
- **Invoices and estimates.** The FSM label (`INV-…`/`EST-…`) is assigned once; `wex_number` is stored beside it; `job_wex_id` links the document to the job. `subtotal/tax/total/balance` are stored as the WEX figures and shown next to the FSM totals (a warning appears if they differ). Lines match on `wex_id` (so price or quantity edits in WEX update the line), else on name+qty+price; lines are never removed. A line links to the price book by `price_book_wex_id`, else `sku`, else exact name. If `tax_rate` is not sent it is derived from `tax` over the taxable lines. If WEX says part or all of an invoice is paid (`balance` below `total`) and no `payments` are sent, one payment for the difference is recorded once (reference "WEX import…", date unknown). Statuses only move forward (a paid invoice is never reopened). Document status words are mapped (`open`, `unpaid`, `final`, `sent`, `partial`, `paid`, `void`, `accepted`, `declined` …).
- **Price book.** Items match on `wex_id`, then SKU, then exact name (an existing item is adopted and gets the `wex_id`). WEX is the price authority: `unit_price` updates the regular price; the plan/cash price follows at 95% unless `lower_price` is sent or someone set it by hand.

### Fake examples
Dry run, one of everything:
```json
{
  "dry_run": true,
  "price_book": [{ "wex_id": "PB-DEMO-1", "name": "Demo Capacitor", "sku": "DEMO-CAP", "description": "Dual-run capacitor (fake)", "category": "Parts", "unit_price": 45, "cost": 12, "taxable": true, "unit": "ea" }],
  "techs": [{ "wex_id": "T-DEMO-1", "name": "Demo Tech", "nickname": "Demo" }],
  "customers": [{
    "wex_id": "C-DEMO-1", "name": "Example Apartments LLC", "phone": "5555550100", "customer_type": "commercial", "tags": ["VIP"],
    "billing_address": { "address": "1 Example Way", "city": "Tucson", "state": "AZ", "zip": "85701" },
    "extra_phones": [{ "label": "office", "number": "5555550101" }], "alert_note": "Call before arriving (fake)",
    "contacts": [{ "wex_id": "CT-DEMO-1", "name": "Pat Example", "role": "Property Manager", "phones": ["5555550102"], "email": "pat@example.invalid" }],
    "locations": [{ "wex_id": "L-DEMO-1", "label": "Building A", "address": "123 Example St", "city": "Tucson", "zip": "85701",
                    "access_code": "0000", "gate_code": "1111", "access_notes": "Gate on the east side (fake)", "property_type": "apartment" }]
  }],
  "jobs": [{
    "wex_id": "WEX-JOB-100", "customer_wex_id": "C-DEMO-1", "location_wex_id": "L-DEMO-1", "status": "complete", "type": "service call", "summary": "No cooling (fake)",
    "scheduled_start": "2026-12-02T09:00", "scheduled_end": "2026-12-02T11:00", "actual_start": "2026-12-02T09:10", "actual_end": "2026-12-02T10:40",
    "techs": [{ "wex_id": "T-DEMO-1", "primary": true }, { "name": "Another Tech" }],
    "notes": [{ "wex_id": "N-DEMO-1", "body": "Replaced capacitor (fake)", "created_at": "2026-12-02T10:30:00Z" }]
  }],
  "invoices": [{
    "wex_id": "I-DEMO-1", "wex_number": "I-10001-1", "job_wex_id": "WEX-JOB-100", "status": "partial", "subtotal": 135, "tax": 3.6, "total": 138.6, "balance": 38.6,
    "line_items": [{ "wex_id": "LN-1", "name": "Demo Capacitor", "sku": "DEMO-CAP", "qty": 1, "unit_price": 45, "total": 45, "taxable": true },
                   { "wex_id": "LN-2", "name": "Diagnostic (fake)", "qty": 1, "unit_price": 90, "total": 90, "taxable": false }]
  }],
  "estimates": [{ "wex_id": "P-DEMO-1", "wex_number": "P-31364-1", "job_wex_id": "WEX-JOB-100", "status": "open", "line_items": [{ "name": "New condenser (fake)", "qty": 1, "unit_price": 4200 }] }]
}
```
Re-run to correct and extend (only what changed is reported and written):
```json
{ "customers": [{ "wex_id": "C-DEMO-1", "customer_type": "property_manager", "tags": ["VIP", "Net30"], "notes": "Prefers mornings (fake)" }],
  "jobs": [{ "wex_id": "WEX-JOB-100", "actual_end": "2026-12-02T11:00" }] }
```
A real run answers with `counts`, `unmatched_staff`, `warnings` and `errors` (and the same `report`), for example `{"counts":{"customers":{"created":0,"updated":1,"changed":1,"unchanged":0}, …}, "unmatched_staff":[{"wex_id":null,"name":"Another Tech","reason":"no user with that wex_id, name or nickname","jobs":["WEX-JOB-100"]}]}`.

## 11. Invoicing, price book and payments
- **Price book** (`GET /price-book?q=`, office: `POST /price-book`, `PATCH /price-book/{id}`): name, SKU, description, category, unit, cost, regular and plan/cash price, taxable, active. Search matches name, SKU and aliases. `PATCH` changes only the fields you send.
- **Lines**: `POST /documents/{id}/lines` with `price_book_id` or `item` (name or SKU) fills the name, description and price (regular price; the lower price only for plan customers and cash), and inherits the item's taxable flag. `PATCH /documents/{id}/lines/{line_id}` edits qty, price, description, taxable or re-points at another price book item. Drafts only. Every add, edit and delete is audit-logged with before/after totals.
- **Math** (always computed on the server, never trusted from the client): line total = qty × unit price to the cent; subtotal = sum of lines; **discount** (`PATCH /documents/{id}` with `discount_type` `percent|amount|none` and `discount_value`) comes off the subtotal and is spread over the lines pro rata; **tax** = `tax_rate` % of the taxable lines after the discount; a card payment method adds the card surcharge on (subtotal − discount + tax); total = subtotal − discount + tax + surcharge; balance = total − payments.
- **Status flow**: draft → (office) finalize → sent → partially paid → paid, or void (not once payments exist). `POST /documents/{id}/payments` (office only) records a payment (`amount`, `method`, `reference`, `paid_at`); it refuses zero, negative or more than the balance; the invoice becomes `partial`, then `paid` when the balance reaches 0. `POST /documents/{id}/mark {"status":"paid"}` pays the remaining balance.
- **Estimate → invoice**: `POST /documents/{id}/convert` (office only) copies the lines (with price book links), tax, discount and pay method into a new draft invoice linked back to the estimate and marks the estimate accepted. A second conversion is refused with the existing number.
- Agents can create and edit drafts and Save Progress only. Finalize, present, collect, convert and void are office only (403 for agents). The printable view is the document page → Print / PDF.

## 12. Attachments, history, geocoding
- List/add job files: `GET/POST /api/v1/jobs/{id}/attachments` (JSON + `data_base64`) or multipart `POST /api/photos/{jobId}`. MCP: `list_job_attachments`, `add_job_attachment`. All files for a customer: `GET /api/v1/customers/{id}/attachments`.
- Activity log (admin, read only, append only): `GET /api/v1/audit` / `list_activity`. Per-record history: `list_job_history`, `list_customer_history`, `list_invoice_history`.
- `POST /api/v1/geocode` (MCP `geocode_address`) looks up an address with OpenStreetMap Nominatim, then the US Census geocoder, and caches results in D1. `POST /locations/{id}/geocode` / `geocode_location` saves the pin.

## 13. Round 3 import additions (equipment, notes, flags, files, checklists, staff, dates)
All of these ride in the same `POST /api/v1/import/wex` payload as section 10 and follow the same rules: add/merge only, idempotent on `wex_id`, never deletes, never blanks, `dry_run` writes nothing. Import in this order inside one payload (or across calls): `techs`/`staff_map`, `customers` (with locations), `jobs`, `equipment`, `invoices`/`estimates`, then `notes`, `flags`, `checklist_templates`, `checklists`, `files`. Every example below is fake.

```json
{
  "dry_run": true,
  "staff_map": { "WEX-STAFF-7": "demo.tech@example.com" },
  "techs": [{ "wex_id": "WEX-STAFF-8", "name": "Demo Tech" }],
  "equipment": [{ "wex_id": "EQ-DEMO-1", "location_wex_id": "L-DEMO-1", "type_or_name": "Heat pump", "make": "ExampleCo", "model": "EX-36", "serial": "SN-0001",
                  "install_date": "2024-05-01", "tonnage_btu": "3 ton", "status": "Active", "confined_space": false, "location_in_building": "Roof",
                  "warranty": "10 yr parts (fake)", "notes_description": "Data tag unreadable (fake)", "job_wex_ids": ["WEX-JOB-100"] }],
  "notes": [{ "wex_id": "N-DEMO-2", "job_wex_id": "WEX-JOB-100", "type": "Job Note", "body": "Tech note (fake)", "created": "12/02/2026 10:30 am MST", "created_by": "Demo Tech" }],
  "flags": [{ "wex_id": "F-DEMO-1", "job_wex_id": "WEX-JOB-100", "type": "Part Order", "text": "Need capacitor (fake)", "due_date": "12/05/2026", "assignee": "Demo Tech", "complete": false }],
  "checklist_templates": [{ "wex_id": "CT-DEMO-1", "name": "Demo Seasonal Checkup", "associated_job_types": ["Maintenance"], "picker_item_count": 3,
                            "items": [{ "label": "Filter checked" }, { "label": "Static pressure", "type": "number", "unit": "in" },
                                      { "label": "Filter condition", "type": "dropdown", "options": ["Clean", "Dirty"] }] }],
  "checklists": [{ "wex_id": "CK-DEMO-1", "job_number": "100", "template_name": "Demo Seasonal Checkup", "completed_by": "Demo Tech (selected in Completed By)", "comment": "Fake",
                   "invoice_wex_ids": ["I-DEMO-1"], "items": [{ "item": "Filter checked", "checked": true, "text": "MERV 8" }, { "item": "Filter condition", "value": "Dirty" }, { "item": "Static pressure", "skipped": true }] }],
  "files": [{ "wex_id": "FILE-DEMO-1", "job_wex_id": "WEX-JOB-100", "filename": "nameplate.jpg", "content_type": "image/jpeg", "caption": "Nameplate (fake)", "uploader": "Demo Tech",
              "uploaded": "12/02/2026 10:35 am MST", "data_base64": "<base64 bytes>" }],
  "invoices": [{ "wex_id": "I-DEMO-1", "job_wex_id": "WEX-JOB-100", "issue_date": "12/02/2026", "payment_terms": "Net 30", "due_date": "01/01/2027", "line_items": [{ "name": "Diagnostic (fake)", "qty": 1, "unit_price": 90 }] }]
}
```
- **Staff mapping.** `staff_map` (`{ "<wex staff id>": "<username, email or name>" }`) or a `techs`/`users` list with `wex_id` saves the WEX id on the matching user; an admin can also type it on **Users & techs**. Unmatched staff are only reported (`unmatched_staff`).
- **Equipment** needs `wex_id` plus `location_wex_id` (or a `customer_wex_id` with exactly one location). Accepted: `type_or_name` (type + label), `make`/`brand`, `model`, `serial`, `install_date`, `tonnage_btu` ("3 ton" becomes tonnage, "36000 BTU" a data-tag note), `status` (Active/other), `confined_space`, `location_in_building` ("(blank)" ignored), `warranty` (kept as text), `notes_description`, `data_tag_text`, `job_wex_ids`. Jobs can also carry `equipment_wex_ids`. Equipment shows on the customer page (Locations & equipment), on the job, and in `GET /equipment`, `/customers/{id}/equipment`, `/locations/{id}/equipment`, `/jobs/{id}/equipment`.
- **Notes** (`payload.notes`) attach to a `job_wex_id`, `location_wex_id` or `customer_wex_id`. `type` is normalized (Job Note, Customer Note, Initial Call, Call, Invoice Note; job notes sent as Proposal or Appointment are stored with that type; the body is stored without a type prefix). `created`/`created_at` accept `MM/DD/YYYY [h:mm am/pm MST]` (read as Arizona time). Existing `wex_id` or the same text+time are skipped. Since v40.29.1, customer-type notes are also skipped when the same customer already has a live customer note with the same text after trimming and collapsing whitespace (letter case still matters). Job and location do not affect this match. The existing note and its wex_id are kept; a different incoming wex_id is saved as an alias. New customer notes sent with a job are saved at customer level.
- **Flags** (`payload.flags`) belong to a job: `type`, `text`/`note`, `due_date`, `assignee`, `complete`, `created`.
- **Import batches are atomic.** A live `POST /import/wex` first validates the whole payload (the same work as `dry_run`). If there is any per-record error, the response is **400**, `applied: false`, the usual `errors[]` / `counts` / `report`, and **nothing is written**. Writes then run in one D1 `batch()` transaction (D1 does not allow BEGIN/COMMIT). A unique-constraint or other write failure also rolls the batch back and returns 4xx, never a half-applied 500.
- **Checklists** are separate from notes and flags. A **template** (`checklist_templates`) may have two items with the same label (WEX allows it); items are keyed by `wex_id`, then id, then position, then the first unused matching label. It can be name-only (`picker_item_count` stored as `expected_item_count`, items `pending`) and gets full items later; item types are `checkbox` (the WEX default; an optional free-text "Data Input" is stored from `text` and/or `value` even when the box is unchecked; a checkbox counts as done only when `checked` is true), `dropdown` (with `options`), `text`, `number` (+unit) and `pass_fail`; every item can be skipped. An **instance** (`checklists`) belongs to the job (`job_wex_id` or `job_number` -> `JOB-<n>`), records `completed_by` (staff name, no completion date needed), `comment`, per-item answers and `invoice_wex_ids` (the invoices/proposals it prints with; an id that matches no document is a warning). Existing instances import as they are; **nothing is ever auto-added to a job by the importer.**
- **Dates on invoices/estimates.** `issue_date`, `payment_terms` (e.g. Net 30, Upon Receipt) and `due_date` are real columns, shown on the invoice and on the print view. If only issue date and terms are sent, the due date is calculated. Dates take `YYYY-MM-DD` or `MM/DD/YYYY`.
- **Per-tech times.** `jobs[].techs[]` entries may carry `actual_start`/`actual_end` per tech; the job's overall actual times are derived when not sent.

### Files (photos and PDFs)
- Storage is behind one interface. **Today files live in the database (D1, chunked)** because R2 is not enabled for the account; when an R2 bucket is bound as `PHOTOS` the same code writes there with no API change. `GET /api/v1/files/limits` (MCP `get_file_limits`) reports where files are stored and the limits: photo up to 1,000,000 bytes (browsers shrink to about 300 KB first), PDF up to 2,000,000 bytes, about 4,000,000 bytes of decoded files per import call (so send one folder's files in several calls when they add up to more), 300 MB of files in total (a guard that keeps the 500 MB database safe).
- Import: `files[]` (or `attachments[]`) with `data_base64` (or `content_base64`), `filename`/`saved_filename`, `content_type`, `caption`->note, `uploader`, `uploaded`/`uploaded_at` (kept as the time), and one or more of `job_wex_id`, `customer_wex_id`, `location_wex_id`, `equipment_wex_id`, `invoice_wex_id`. Without `data_base64` only a metadata row is stored. A repeat of the same `wex_id` or the same bytes is a no-op. A file over the limit is reported as an error naming the limit and does not stop the rest.
- Upload from a client: multipart `POST /api/files` (field `file` + `job_id` | `customer_id` | `location_id` | `equipment_id` | `document_id`, optional `kind`, `note`); download `GET /api/files/{id}`. List with `GET /api/v1/files?job_id=`, `customer_id=`, `location_id=`, `equipment_id=` (older job photos are included). The customer page shows every file for the customer.

### Checklists: suggest, never silent
- A template is **suggested** on a job when the job's type (or the WEX type label such as "SYSTEM CHECKUP") matches one of the template's `applies_to_types` and `auto_add` (shown as "Suggest") is on. Matching ignores case and punctuation. With no confident match nothing is shown; add by hand from the searchable template picker.
- `GET /jobs/{id}/checklists/suggestions`; `POST /jobs/{id}/checklists/suggestions/accept` (`{"checklist_ids":[1]}` or `{"all":true}`; 409 if not suggested); `POST /jobs/{id}/checklists/suggestions/dismiss`; `POST /jobs/{id}/checklists` (`checklist_id` or `name`) adds one by hand; `POST /jobs/{id}/checklists/{cid}/items` answers an item (`item_id` + `done`/`value`/`value_number`/`result`/`skipped`); `PATCH /jobs/{id}/checklists/{cid}` (`comment`, `completed_by`, `document_ids`). Office edits the rules in **Settings -> Checklists** or with `POST/PATCH /checklists` (`applies_to_types`, `auto_add`, `expected_item_count`, items with `options`).
- Reads (agents): `GET /checklists`, `/checklists/{id}`, `/jobs/{id}/checklists`, `/documents/{id}/checklists`, `/customers/{id}/checklists`; MCP `list_checklist_templates`, `get_checklists`.

### Schedule board (office app)
- A scheduled job's block is sized from its start/end window. If only a start plus `duration_min` is set, the end is start + duration. Unscheduled work-queue jobs show their duration; dragging or scheduling them uses that length (90 minutes only when no duration is stored).
- Overlapping jobs in the same tech column are laid out side by side (Google Calendar style): a connected overlap cluster splits the column width evenly. Text ellipsizes so cards stay readable at 412px; the address is hidden when three or more jobs share a column.
- Completed jobs use a muted gray background and text and stay tappable.
- **My schedule** cards drop the job number and show the primary contact name (when it is not the same as the customer) and a tap-to-call phone, plus the customer name and address. Commercial (and property-manager) jobs also show the tenant (the location or tenant name). **Full day** still shows the job number.
- Pickers, dialogs, the nav drawer, the checklist template picker and the schedule filter pop all dismiss with a tap outside, Escape, an X/Cancel control when present, and the phone back button, without applying a change. Native `confirm()` and `<select>` already work that way.

### Read endpoints and MCP tools for the new records
`GET /customers/{id}/contacts`, `/contacts`, `/customers/{id}/notes`, `/jobs/{id}/notes`, `/locations/{id}/notes`, `/jobs/{id}/flags`, `/customers/{id}/flags`, `/equipment`, `/equipment/{id}`, `/equipment/{id}/attachments`, `/locations/{id}/attachments`, `/files`, `/files/limits`. MCP (read scope): `list_contacts`, `list_notes`, `list_flags`, `list_equipment`, `get_equipment`, `list_files`, `get_file_limits`, `list_checklist_templates`, `get_checklists`; `upload_file` needs `schedule`.

## 14. Price book management, costs, supplier catalogs, markup and duplicates (office/admin)
- **By hand** (Settings -> Price book, or REST): `POST /price-book`, `PATCH /price-book/{id}` (only the fields you send), `POST /price-book/{id}/duplicate` (the copy is "X (copy)"), deactivate with `{"active":false}` (items are never deleted). `GET /price-book?q=&category=&kind=&status=active|inactive|all&vendor=&paged=1&limit=&offset=` searches name, SKU, aliases and description; `GET /price-book/facets`. Every change is in the activity log. Names must be non-empty, prices and costs >= 0.
- **Internal cost fields are staff-only**: `cost`, `vendor`, `cost_category`, `internal_note`, `supplier_sku`, `cost_updated_at`, `cost_source`, `markup_pct`, `price_locked`. They never appear on invoices, estimates, the print view (`/api/print/document/{id}`), customer pages or emails, and the API removes them for techs and for keys without the admin/billing scope. A cost is copied onto an invoice line when the line is added (so later cost changes do not rewrite history). Job cost and margin are admin-only: `GET /documents/{id}/costs`, `GET /jobs/{id}/costs` (MCP does not expose them).
- **Supplier catalog** (CSV or XLSX; PDFs must be converted first with `python3 tools/catalog-pdf-to-csv.py file.pdf out.csv`): `POST /price-book/catalog/preview` with `supplier`, `data_base64` + `filename` (or `csv_text`), optional `mapping` (column indexes: `sku` supplier part number, `item_code`, `description`, `name`, `cost`, `unit`, `category`, `vendor`), `header_row`, `rules` (`{mode: none|global_pct|matrix, global_pct}`) and `options` (`add_new`, `deactivate_missing`, `cost_policy: latest|lowest`). The column mapping is saved per supplier. Items match on supplier SKU, then item code. The preview writes nothing and returns new items, cost changes (old -> new), unchanged, missing, invalid, possible duplicates (held for a decision), and a `hash`. `POST /price-book/catalog/apply` with the same body plus `confirm:true` and `expected_hash` applies it; nothing is ever deleted, and every change is audit-logged with the supplier name and cost date. A workbook with several sheets is read sheet by sheet (system sheets become kits whose cost is the sum of their parts). Limits: 3 MB / 6,000 rows per file. If a file cannot be mapped, `GET /api/print/catalog-template.csv` is the standard template to paste rows into.
- **Markup matrix** (`GET/PUT /price-book/markup`, `POST /price-book/markup/preview`): cost bands -> markup %, minimum sell and rounding (none, up_99, up_dollar, nearest_dollar, up_5, up_10), a global matrix plus per-category, per-supplier and supplier+category overrides (most specific wins). The shipped tiers are **examples** (flagged `is_example`) until an admin saves them. A band applies from its lower bound inclusive. Items with `price_locked` are never changed by catalog imports or the matrix.
- **Duplicates** never merge silently. `POST /price-book` (and the catalog and WEX imports) compare normalized SKU/model, supplier SKU, name words and numbers; a likely duplicate answers 409 with `duplicates` and you choose `merge_into: <id>`, `on_duplicate: "keep_both"` or skip. `GET /price-book/duplicates` lists groups across the whole price book; `POST /price-book/merge {keep_id, remove_ids}` re-points invoice lines and leaves the merged items inactive; `POST /duplicates/dismiss {a_id,b_id,kind}` marks "not a duplicate". Customers: `POST /customers` answers 409 for the same phone, email or name+address unless `force_duplicate:true`; `GET /duplicates/customers` is a review list (customer merging is manual for now).

## 15. Multi-visit jobs (`job_visits`, migration 0023)

One job = one request and one job number for life. A job can now have several **visits** (trip 1 diagnose, trip 2 install, …). Each visit has its own date and window, techs, planned duration, tech status and actual times.

**Visit fields** (`GET /jobs/{id}` → `visits[]`, also on `GET /jobs` rows and `GET /jobs/{id}/visits`):
`id`, `job_id`, `visit_key` (unique per job), `seq` / `visit_no` (1, 2, 3 … in creation order), `date`, `start`, `end` (Arizona local HH:MM), `scheduled_start` / `scheduled_end` (YYYY-MM-DDTHH:MM), `duration_min` (stored, nullable), `duration` (effective: stored, else the window, else 90), `status` (`idle` | `en_route` | `at_job` | `complete`) + `status_label`, `status_at`, `en_route_at`, `actual_start`, `actual_end` (UTC ISO), `actual_min`, `running_min`, `notes`, `techs[]`, `tech_ids[]`, `visit_type` / `visit_type_label` (first visit inherits the job type; later default is Callback), `deleted_at` (soft remove), `created_at`, `updated_at`. On `GET /jobs/{id}` each visit also has `invoices[]` (document ids) and `charges_total`.

**Roll-up on every job GET**: `visit_count` (active visits), `callback_count` (active visits typed Callback), `total_actual_min` = sum of (actual_end − actual_start) over **finished visits only**, `in_progress_min` = running minutes of visits that are En Route / At Job right now (reported separately, never added into the total), `visits_complete`. `GET /jobs/{id}` also returns `visit_rollup` { visit_count, visits_complete, callback_count, total_actual_min, in_progress_min, job_level_charges, visit_charges, charges_total } — customer-facing invoice totals only; cost and markup stay internal (see section 14).

**Rules**
- Migration 0023 made every existing scheduled (non-canceled) job **visit #1**, carrying its window, duration, status, actual times and techs (primary + helpers). `visit_key` for migrated visits is `YYYY-MM-DDTHH:MM` of the original start.
- Job-level `scheduled_start` / `scheduled_end` stay readable for back-compat and mirror the **earliest active visit**. Rescheduling the job (`PATCH /jobs/{id}`, `POST /jobs/{id}/schedule`) moves that earliest visit (or creates visit #1). Returning a job to the Service Queue (`PATCH /jobs/{id}` with `scheduled_start: null` and `confirm_unschedule: true`) is allowed for office and for a tech assigned to the job, in any tech status (En Route, At Job, Complete, Idle). The job is reset to idle, the tech assignment is cleared, any running job/visit time is ended (time-clock punches are left alone), and every active visit is soft-removed so the job sits in the Service Queue cleanly. A canceled job cannot be returned. Once any non-void, non-draft invoice exists (including a $0 invoice), the action is refused.
- **Job status semantics are unchanged.** A visit's status never changes `jobs.status` and never sets `invoice_prompt`; finishing a visit never completes the job and never creates an invoice. Only the job-level status does what it always did.
- A job with exactly **one** active visit behaves exactly as before: its job status buttons drive the job, and the job status (and actual times) is mirrored onto that visit. With **two or more** visits, each visit's buttons move only that visit; the office closes the job with the job-level status.
- Visits are soft-removed (`deleted_at`), never hard-deleted. An En Route / At Job visit must go back to Idle or Complete before it can be removed.

**REST** (MCP `get_job` returns the same fields):
- `GET /jobs/{id}/visits[?include_removed=1]`
- `POST /jobs/{id}/visits` { date, start, end | duration_min | duration ('H:MM'), tech_ids[], notes, visit_key, visit_type, unscheduled } — scope `schedule`. Without end/duration: the job's duration, else 90. First visit defaults to the job type; later visits default to Follow-up / recheck if `visit_type` is omitted.
- `PATCH /jobs/{id}/visits/{visit_id}` (fields sent only; moving only the start keeps the length; omitted or blank `visit_type` leaves the current type)
- `DELETE /jobs/{id}/visits/{visit_id}` (soft remove)
- `POST /jobs/{id}/visits/{visit_id}/status` { status: idle | en_route | at_job | complete } — techs on the visit or office admins; agents cannot set tech statuses. En Route sets `en_route_at` + `actual_start`; Complete sets `actual_end`.

**Per-visit invoices (optional).** `documents.visit_id` and `line_items.visit_id` are nullable. `POST /documents` accepts `visit_id` (must be a visit on `job_id`); its lines inherit it. Everything existing stays job-level (`visit_id` null). Nothing is ever invoiced automatically when a visit completes. The job page shows the job-level invoices plus each visit's, with totals for visits, time and charges.

**Import (`jobs[].visits[]`, see the schema in section 10).** Match by `visit_key`, else by `date`+`start`. Matched visits are updated with the fields you send (never blanked); new ones are added; visits missing from the payload are never touched or removed; a visit removed in the app stays removed (warning). Techs on a visit are added, never removed. Batches stay all-or-nothing: one bad visit (bad time, unknown status, new visit without date+start) rejects the whole call with 400 and writes nothing. **Legacy single-schedule payloads** (job `scheduled_start`, no `visits[]`) update the visit at that date+start, else visit #1, else create visit #1; a job-level `status`/`actual_*` flows onto the visit only when the job has exactly one visit. **Per-visit charges are not imported** (skipped on purpose): send invoices at job level as before; per-visit invoices are created in the app or with `POST /documents { visit_id }`. `counts.visits` reports { created, updated, changed, unchanged, skipped_removed }.

**Schedule board.** Every active visit is its own block on its own day in Full day, My schedule, the list view and the tech's My day; blocks show `V2/3`, shrink side by side when they overlap, and turn gray when that visit is complete. `GET /schedule` returns one row per visit with `visit_id`, `visit_seq`, `visit_status`, and the visit's window and techs laid over the job row (`job_tech_status` keeps the job's own status).

## 16. Schedule page: Service Queue panel, drag and drop, Vertical/Horizontal layout (asset v26, no migration)

**The Service Queue now lives on the Schedule page** (`#/schedule`): a sidebar on desktop, a pull-up tray behind a red **Queue (n)** button on phones (closes with Escape, tap outside, Back, or the x; it uses `attachDismiss`). `#/queue` still works: it redirects to `#/schedule?queue=1` (the tray opens on phones). The "Service Queue" nav item and tab are gone.

**Queue contents** (`GET /work-queue`): idle service requests, appointments with no tech (`queue_kind` `service_request` / `unassigned_appointment`), plus **unscheduled visits** (`queue_kind: 'unscheduled_visit'`): an active idle visit with no date/time, or a time but no tech, on an open job whose own row is not already listed. Every item carries `visit_id` (the waiting visit, if any), `visit_seq`, `duration`. Counts add `unscheduled_visits`; `filter=visits` returns only those. Create an unscheduled visit with `POST /jobs/{id}/visits {unscheduled: true, duration_min?, notes?, visit_type?}` (job page: Add visit -> "Add to queue (no time yet)"). It has no date/start/techs until placed. Visit type is picked in the same dialog.

**Place a block: `POST /jobs/{id}/place`** (scope `schedule`; the board's drop and the tap dialog both call it).
Body: `{date, start, tech_id (null = Due Today, no tech), visit_id?, from_tech_id?, duration_min?, override_do_not_service?, visit_type?}`.
- Always the visits model. Job with 0 or 1 active visit: the job-level reschedule runs (`updateJob`, which creates/moves visit #1 and keeps `jobs.scheduled_*`/`tech_id` mirrored; a waiting unscheduled visit is reused, never duplicated). Job with 2+ visits: `visit_id` is required (400 otherwise) and only that visit moves; if the job had no tech it takes this one.
- End = start + `duration_min` if sent, else the item's own length (stored `duration_min`, else its window), else 90 min. A moved block keeps its length.
- `from_tech_id`: moving a crew visit: that tech is swapped for `tech_id`, helpers stay. Without it the visit's techs become `[tech_id]`.
- Rules kept: complete/canceled jobs and started (En Route/At Job) jobs or visits are refused (409); Do-Not-Service customers return the usual 409 with `can_override` (admin may resend with `override_do_not_service`); bad time 400; unknown/inactive tech 404; techs get 403. No new overlap rule (overlaps shrink side by side on the board). Due Today is not a user, so it is sent as `tech_id: null`.
- Response: `{ok, job_id, visit_id, visit_seq, date, start, end, tech_id, duration, undo}`. **`POST /jobs/{id}/place/undo {undo}`** puts the visit (and job mirror) back exactly; a brand-new placement goes back to the queue as an unscheduled visit (kept, never hard-deleted). Refused (409) if it started or was removed meanwhile.
- Audit `schedule.place` / `schedule.undo`; job history gets a line for each.

**Drag and drop (browser).** Drag a queue card (or an idle scheduled block) onto a tech's lane. Snaps to 15 minutes, 7am-6pm grid, shows a dashed preview and the time while dragging; the drop calls `place`, shows an **Undo** snackbar (10 s), redraws keeping scroll. Mouse: drag past ~7px. Touch (Android): press and hold ~0.4 s, or grab the grip, then drag (the tray hides while dragging; the grid auto-scrolls only after hovering at its edge). Esc cancels. Helper blocks, started blocks and gray (complete) blocks are not draggable. **Tap fallback:** tap a queue card (or its Schedule... button) -> dialog with tech (incl. Due Today), date, 15-minute start list and duration, plus "Assign nearest tech"; same `place` call.

**Layout toggle** (top of the schedule, next to Full day / My schedule): Vertical (time down, techs across; the old layout) or Horizontal (techs are rows, time across, 2 px/min with sticky tech names and hour header; overlapping blocks share the row height). Saved per signed-in user in `localStorage['cp.schedLayout.<userId>']`. Both layouts have the same blocks, V2/3 tags, overlap packing, grayed complete blocks and drag and drop. Picking a layout turns the list view off.

Tests: `tests/schedule-place.py` (32 API checks, in `wex-and-invoicing.sh`) and `tests/ui-schedule-dnd-smoke.mjs <width>` (real mouse at 1366, real touch press-and-hold at 412; both layouts; toggle persistence; tap dialog; undo; unscheduled visit).

## 17. Visit types and type colors (asset v27, migration 0025)

Jobs and visits share **one unified type list** (Service call, Emergency call, Overtime call, System checkup, System switchover, Install, Maintenance, Estimate / proposal, Warranty, Follow-up / recheck, Swamp cooler, Water heater, Return with part, and Callback). **v30: On call is no longer a job or visit type** — it is a schedule indicator (section 18). `EMERGENCY SERVICE CALL` is still accepted as an alias of Emergency call. **Callback is not offered as a job's initial type** (hidden on new/edit job pickers; `POST /jobs` and `create_job` reject `label: CALLBACK`). Existing jobs already labeled Callback still display. Callback **is** offered when creating or editing a visit. Return with part is on the unified list for both jobs and visits. On call stays in both lists for now (see HANDOFF-ONCALL.md for the later on-call redesign).

**Inheritance.** The first visit on a job inherits the job's type and color (an Install job's first visit is Install). **v31: every visit after the first with no type picked is Callback** (changeable to anything else; this applies to the Add visit dialog, Add to queue, `POST /jobs/{id}/visits`, MCP `create_visit` and new visits from import). Callback is still never a job's initial type. Completing a Callback (or any visit when the job already has two or more visits) does **not** complete the job and does **not** set `invoice_prompt`; per-visit invoices still work the same way.

**Colors.** On the schedule (both layouts) and in the Service Queue, the **visit type color overrides the job color**. Type tags (`.vtag`) sit on the job visit list, schedule blocks, and queue cards. Callback stands out (default black with white text and a light outline). Defaults (background / automatic text):

- Service call — `#22C55E` bright green / `#111827`
- Emergency call — `#B42318` red / white (same as the existing emergency styling)
- Overtime call — `#EA580C` orange / `#111827`
- Callback — `#111111` black / white
- Other types keep distinct defaults (Install `#5B21B6`, System checkup `#1E3A8A`, System switchover `#4338CA`, Maintenance `#0B6B46`, Estimate / proposal `#9A3412`, Warranty `#0E7490`, Follow-up / recheck `#0F766E`, Swamp cooler `#115E59`, Water heater `#0C4A6E`, Return with part `#6D28D9`; the On call *indicator* band defaults to `#9F1239`)

Text contrast is automatic (white vs `#111827`, whichever contrasts more). **All colors are customizable** by an office admin under Settings → Type colors (`#/colors`): one combined list (no separate job vs visit sections), picker + hex, preview, per-type reset, and Reset all to defaults. Each type has **one** color used for jobs and visits. Stored in D1 `type_colors` (empty table = built-in defaults; reset = delete the row). Everyone sees the same map (`GET /me` includes `types`, `job_types` (no Callback, no On call), `visit_types` (includes Callback, not On call), and `type_colors`; the app applies CSS variables `--jt-*` and `--vt-*`). `.vt-{key}` also overrides `--jt` so existing job-color styles pick up the visit color.

**API (and MCP).**
- `visit_type` / `visit_type_label` on each visit (`GET /jobs/{id}`, list, create, update, place, work-queue items). Job roll-up adds `callback_count`.
- `POST/PATCH /jobs/{id}/visits` and `POST /jobs/{id}/place` accept optional `visit_type`. Omitted or blank on PATCH/place/import leaves the current type.
- `GET /type-colors` (read), `PUT /type-colors` {kind, key, color} or {items:[…]} (admin), `POST /type-colors/reset` {kind?, key?} (admin).
- `GET /reports/callbacks?from&to` — Callback visits per tech over an Arizona date range (office). Also Settings → Callback report (`#/callbacks`).
- MCP: `create_visit`, `update_visit`, `get_type_colors`, `set_type_colors`, `reset_type_colors`, `callback_report`. `import_wex` `jobs[].visits[]` accepts optional `visit_type`.

**Import.** `visits[]` may include `visit_type`. Blank or omitted never overwrites an existing type. New visits without a type get the first-visit job type or Callback for later visits.

**UI.** Add/edit visit (including finished or invoiced-but-open jobs, and Add to queue) has a visit type picker. New job label list includes Emergency call and Overtime call. Job visits show a colored type tag; schedule blocks and queue cards do too.

Tests: `tests/visit-types.py` (in `wex-and-invoicing.sh`) and `tests/ui-visit-types-smoke.mjs <width>`.

## 18. Due Today lane and schedule tech order (asset v29, migration 0026)

**Due Today.** The built-in schedule column (vertical) / row (horizontal) for jobs that have a date and time but no tech is labeled **Due Today**. The same label is used on the list-mode card, the Undo bar (`Scheduled … · Due Today`), the tap-to-schedule picker (`Due Today (no tech yet)`), and lane `data-tname` fallbacks. Place still uses `tech_id: null` — Due Today is not a user. Do not confuse this with the WEX-imported staff user named Office Follow-up (`users.id` 109); that record is unchanged.

**Schedule tech order.** An office admin can set the order of techs on the board under Settings → Schedule tech order (`#/tech-order`). The order is stored on `users.schedule_order` (NULL = default A-Z) and is shared for every user. It applies to both schedule layouts, My schedule, and the Schedule… tech picker. Due Today always stays last and is not in the list. The page has drag handles (press and hold on a phone), up/down arrows, Save, and Reset to A-Z.

**API / MCP.** `GET /schedule/tech-order` (read), `PUT /schedule/tech-order` `{tech_ids:[…]}` (admin), `POST /schedule/tech-order/reset` (admin). MCP: `get_schedule_tech_order`, `set_schedule_tech_order`, `reset_schedule_tech_order`. `GET /techs` and `GET /schedule` already return techs in this order.

Tests: `tests/schedule-tech-order.py` (in `wex-and-invoicing.sh`), Due Today assertions in `tests/ui-schedule-dnd-smoke.mjs`, Type colors layout in `tests/ui-visit-types-smoke.mjs`.

## 18. On-call schedule (asset v30, migration 0027)

**On call is a schedule indicator, not a job or visit type.** Never create a job or a visit to say someone is on call.

- **New jobs** reject `label: ON CALL` / `type: oncall` (400 "On call is a schedule indicator, not a job type") and `label: CALLBACK` / `type: callback` (400 "Callback is a visit type, not a job type"), on `POST /jobs`, `PATCH /jobs/{id}` (changing to it) and MCP `create_job`. **New/edited visits** reject `visit_type: oncall` (400). Callback is still a visit type.
- **Existing** jobs labeled `ON CALL` or `CALLBACK` (including WEX history) still display with their label and color, can be edited without changing the label, and can be changed *to* a creatable type. The pickers show their current value as "(current — not offered for new jobs)".
- **WEX import**: an incoming job typed Callback or On call is **not created** (it is listed in `errors` and `unmapped.types`). A job that already has that label keeps it on re-import; a job that did not have it is never newly given it (its other fields still update).
- **Type colors** keeps one entry with `key: oncall`, `kind: 'indicator'`, description "Schedule indicator · not a job or visit type". It colors the band. `GET /type-colors` also returns `indicators.oncall`. Reset restores `#9F1239`.

**Who is on call** lives in D1 `on_call_assignments` (America/Phoenix dates, inclusive). Kinds:
- `range` — one tech every day from `start_date` to `end_date` (one day = same start and end).
- `rotation` — weekly roster: `rotation: {roster: [tech ids in order], days: [0-6, 0 = Sun], weeks_per_tech: 1, anchor: "YYYY-MM-DD"}`. Weeks start Monday. `end_date` omitted = open-ended (`9999-12-31`).
- `swap` — one-off replacement for a day or a short range (max 31 days). Deleting it falls back to what was underneath.

**Precedence for a date: swap > range > rotation.** Two assignments of the same kind may not overlap (409 with `data.conflict_id`); if old data ever has two at one level, the earliest created (lowest id) wins. One primary on-call tech per day.

**API** (read = any signed-in user or a `read` key; writes = office admin / `admin` scope; every write is in the audit log as `on_call.create|update|delete`):
- `GET /on-call?from=&to=` — assignments touching the window plus `days: [{date, tech_id, tech, nickname, short, kind, assignment_id, note}]` (default today + 13 days, max 120).
- `GET /on-call/today[?date=]` — `{date, on_call}` (null when nobody).
- `PUT /on-call` — create (no `id`) or update (`id`). Body: `kind`, `tech_id` (not for rotation), `date` or `start_date`/`end_date`, `rotation`, `note`.
- `DELETE /on-call/{id}`.
- `GET /schedule?date=` now includes `on_call` (or null), `on_call_tech_ids`, and `techs[].on_call`. Due Today is never on call.
- MCP: `list_on_call`, `get_on_call_today`, `set_on_call` (admin, idempotency key), `delete_on_call` (admin, idempotency key).

**UI.** On the schedule (both layouts and My schedule) the on-call tech's column/row gets a translucent band in the indicator color from the very start of the day (top edge in vertical, left edge in horizontal) with a small "On call" tag; it has `pointer-events: none`, so jobs on top stay clickable and draggable. The tech header shows an "On call" chip, list mode badges the tech card, and the day bar shows **On call: <tech>** (links to the On-call schedule). Settings → **On-call schedule** (`#/on-call`) shows who is on call for a week, lets an admin add One day / Date range / Swap / Weekly rotation, and lists, edits and deletes entries; it works at 412px.

Tests: `tests/on-call.py` (API, in `wex-and-invoicing.sh`; uses the local D1 to fake legacy rows) and `PORT=8811 node tests/ui-oncall-smoke.mjs <width>` (1366 and 412; screenshots to `screens/v30-oncall-*`).

## 19. Later visits default to Callback; Job at a glance; Jobs "not invoiced" filter (asset v31, no migration)

- **Visit type default (reverses the old Follow-up / recheck default).** The first visit on a job inherits the job's type. **Every visit added after the first with no type picked is Callback**, and the type can still be changed. This applies to the Add visit dialog (preselected), Add to queue (an unscheduled visit), `POST /jobs/{id}/visits`, MCP `create_visit`, and new visits created by import when the payload has no type. Existing visits are not rewritten. Callback is still never a job's initial type (`POST /jobs` / `create_job` still return 400).
- **Job at a glance card** (job page): the Duration dropdown + Save button and the "Actual … job time" line are gone (visit length stays editable in the visit edit screen; the job-level `duration_min` API is unchanged). New rows: **Tenant** (the job's contact with role `tenant`: bold name, tap-to-call `tel:` phone, `mailto:` email; falls back to the job's `tenant_name` / `tenant_phone`; hidden when there is no tenant) and **Last note** (the newest job note, not customer or invoice notes, with who wrote it and when, Arizona time). The map link is now a **Start route** button that opens `https://www.google.com/maps/dir/?api=1&destination=<address, city>` (lat/lng if there is no address). `GET /jobs/{id}` `tenant_contact` now also carries `email`.
- **Jobs list filter "Completed, not invoiced"** (office only; `#/jobs?f=unbilled`): `GET /jobs?uninvoiced=1` returns jobs whose status is `complete` and that have no invoice, or only invoices totalling $0. Void invoices are ignored; any non-void invoice with a total above $0 (drafts included) counts as invoiced; estimates/proposals are ignored. Rows carry `invoice_count`, `invoice_total` (0) and `unbilled_reason` (`no_invoice` | `zero_invoice`). Combines with `q` and `limit`; techs get 403.

Tests: `tests/glance-unbilled.py` (API, in `wex-and-invoicing.sh`); `PORT=8811 node tests/ui-glance-smoke.mjs <width>` (screenshots to `screens/v31-*`, seeds idempotently).

## 20. Schedule card access + gate codes (asset v40.6.1, no migration)

Schedule cards (vertical and horizontal) show the access / key code as `🔑 1234`. If a separate location gate code also exists and differs from that code, it appears on the next line in the same chip style: `gate 5678`. Equal codes are not duplicated. If only a gate code exists, it still shows as the 🔑 code. A 1-hour card still fits name, key, gate, and phone. The job page already showed both codes; this only updates the schedule card.

## 21. Customer list open counts and lifetime totals (asset v40.7, no migration)

Customers list (`#/customers`): the old **Open** and **Pays by** columns are gone from the list only (Pays by remains on the new-customer form and the customer profile).

Each row shows **Jobs** (open jobs, same rule as before: `job_status='opened'` and status not complete/canceled), **Proposals** (kind `estimate`, not `accepted` / `declined` / `void`, and not converted to a non-void invoice), **Invoices** (unpaid: `final`/`sent`/`partial`, plus `draft`/`pending_approval` only when the remaining balance is > $0; paid and void excluded), and **Balance** (sum of those remaining balances: total − live payments, including tax/discount/card surcharge; muted dash when none).

Under that on the phone card (separate columns on desktop): **Total jobs** (all jobs except canceled), **Total invoices** (all invoices except voided, drafts included), **Total billed** (sum of those invoice totals; muted dash when none).

`GET /customers` adds `open_proposals`, `unpaid_invoices`, `unpaid_balance`, `total_jobs`, `total_invoices`, `total_billed` via correlated subqueries in the same SELECT. Techs still get 403 on this list; money fields are shown to whoever can already open it. No migration. On phone (≤900px), the **Customer info, address, tags & alert (edit)** fold stacks each field as a full-width row with a small label above the value; Address+Unit share a row, and City/State/ZIP share the next row with labels. Desktop is unchanged.


## 22. Add-items sheet on invoices and proposals (asset v40.8, no migration)

Draft invoices and proposals/estimates (`#/documents/:id`) add lines through a red **+** (round button beside "Line items" and a full-width "+ Add items" button) that opens a multi-select sheet. It replaces the old inline `#pbq` price-book picker and `#lf` custom-line form (removed).

- Search uses the same `GET /price-book?paged=1&limit=30&q=` (cost is stripped server-side for techs). Tap rows to toggle, quantity stepper per selected item, selections persist across searches, "Selected (N)" tray to review/remove.
- Custom item: description + qty + price (office) or "What you paid" with `use_markup: 1` (techs). Cost and markup remain internal.
- "Add N items" calls `POST /documents/:id/lines` sequentially (price book picks send `{price_book_id, qty}`; custom lines `{description, qty, unit_price}` or `{description, qty, use_markup: 1, receipt_cost}`), so the server remains the only place totals/tax/markup are computed. Partial failure keeps the earlier lines and leaves the failed pick selected.
- The sheet is `.dlg-back.pbm-back` / `.pbm` in `public/app.js` (`openAddSheet` inside the document editor) and `app.css` (v40.8 block). Discard confirmation is inline in the footer because a nested `sureDialog` would trip the sheet's own back-button (`popstate`) handler.
- No API, migration or server change. See `UI-CHANGES-v40.8.md`.
- After a line is added, draft qty and unit price stay editable on the line itself (phone: stacked typable Qty / $ price / Amount). Saves with `PATCH /documents/:id/lines/:line_id` on change, blur, or Enter. Techs still cannot change the customer price on price-book items or on a custom line with Use markup on; those prices show a short reason instead of a typable box. Cost stays hidden.


## 23. Compact phone line rows (asset v40.8.1, no migration)

Draft invoice and proposal lines on phones (`max-width: 700px`): the item name, Qty, Price, and Amount share **one row** (name left, three ~36px boxes right). Description and price-book meta wrap under that row. Qty is a narrow typable box (no +/- on phone). Locked tech prices are a small dashed box; tap shows the reason in a toast (`data-lockwhy`). Desktop layout is unchanged (`.lc-main{display:contents}` keeps the existing grid). Asset `?v=40.8.1`, cache `fsm-shell-v40.8.1`. See `UI-CHANGES-v40.8.1.md`.

## 24. Visit and invoice counts (asset v40.9, no migration)

Customer page job lists (open requests and the Jobs accordion) and the job page show live per-job totals: `Visits: N · Invoices: M`. Counts come from the API (`visit_count` / `invoice_count`): non-deleted visits, non-void invoices (drafts included, estimates and void excluded). On the job Visits screen, each visit gets an Invoice # chip or “No invoice”. No new money is exposed to techs. Asset `?v=40.9.1`, cache `fsm-shell-v40.9.1`. The Visits summary no longer has En Route / At Job / Complete buttons (status still shows as a pill; change status from the job page or My day). See `UI-CHANGES-v40.9.md`.

## 25. Job header lifecycle chip removed (asset v40.9.2, no migration)

The job page header no longer shows the derived lifecycle chip (`LIFE[j.lifecycle]`) next to Tech status. Job / Appointment / Tech chips stay. `statusChips` is only used on that header; Job at a glance is unchanged. Asset `?v=40.9.2`, cache `fsm-shell-v40.9.2`. See `UI-CHANGES-v40.9.2.md`.

## Invoice attachments: include photos / receipts with the customer invoice (opt-in)
Files are **staff-only by default** (`customer_visible` = false). A file shows up for the customer only when it is
**linked to the invoice/proposal** (`document_id`) **and** marked `customer_visible: true`.

- **Upload already opted in:** `POST /api/v1/files` (or MCP `upload_file`) with `document_id` and optional
  `"customer_visible": true` (alias `"include_with_invoice": true`). Default false. Multipart `POST /api/files` accepts the same form field.
- **Toggle an existing file:** `PATCH /api/v1/files/{id}` with `{ "customer_visible": true }` or `{ "customer_visible": false }`
  (alias `include_with_invoice`). MCP: `set_file_customer_visible` `{ file_id, customer_visible }`.
  Allowed for office admins and agent keys with the `invoice` or `schedule` scope. Every change is audit-logged (`attachment.customer_visible`).
- **Read:** `GET /api/v1/files?document_id=…` / MCP `list_files` return `customer_visible` (true/false) on each file.
- **Customer sees:** an "Attached photos & receipts" section on the public invoice page (`/invoice/{token}`): image thumbnails that open
  full size, and download links for PDFs. The invoice email gets the same block with links (and image previews).
- **Public file URL:** `GET /invoice/{token}/files/{file_id}` (under the app's mount path, if any). It serves bytes only when the token is a
  valid public view link, the file is linked to that token's document, and `customer_visible` is true; otherwise **404**.
  Turning the flag off makes the public link stop working immediately.
- Staff UI: the invoice/proposal page has a "Files & receipts" card with an "Include with customer invoice" checkbox per file.

## Read-only invoice PDF and email preview for agents
- `GET /api/v1/documents/{id}/invoice-pdf` and `GET /api/v1/documents/{id}/email-preview` are **read-only** and allowed for agent keys with the
  `read` or `invoice` scope. Agents can read them for drafts too. Nothing is created or changed: no public view link is minted and the status stays the same.
- `email-preview` returns `to`, `subject`, `text` (same as `body`), `html`, and `link: null` with a `link_note`, because the real customer link
  is only created by the office when it presents or sends.
- Sending, presenting, paying, recording payments, finalizing and voiding stay **office only**: agents get 403 on `email-send`, `mark`, `payments`,
  `finalize` and `void`.

### Evaporative Cooler Installation Checklist items (v40.31.0, migration 0051)

Template 12, `Evaporative Cooler Installation Checklist` (`CT-EVAPORATIVE-COOLER-INSTALLATION-CHECKLIST`), now has the 15 items WEX has. Migration 0051 added the two that were missing, at the end in WEX order:

- item id `530`, position 13, `Equipment Information`, checkbox
- item id `531`, position 14, `Before and After Pictures`, dropdown, options `["Entered in Attachments"]`

Neither item has a `wex_id`, so an import targets them by `item_id` (or `id`) or by the exact `item` label. Existing items 436-448, their answers, and checklist statuses were not changed. Example for job #10004 (`job_checklist` 25):

```json
{
  "dry_run": true,
  "update_only": true,
  "checklists": [
    {
      "wex_id": "CK-10004-EVAPORATIVE-COOLER-INSTALLATION",
      "job_wex_id": "JOB-10004",
      "template_name": "Evaporative Cooler Installation Checklist",
      "status": "complete",
      "items": [
        {"item_id": 530, "item": "Equipment Information", "checked": true},
        {"item_id": 531, "item": "Before and After Pictures", "checked": true, "value": "Entered in Attachments"}
      ]
    }
  ]
}
```
