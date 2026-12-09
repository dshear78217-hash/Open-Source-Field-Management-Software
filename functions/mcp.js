import { BRAND, BRAND_TITLE } from '../public/brand.js';
// Remote MCP server (Streamable HTTP, stateless JSON responses) at /mcp.
// Auth: Authorization: Bearer cpk_... (agent API key) or Cloudflare Access service token.
import * as C from './lib/core.js';
import * as OC from './lib/on-call.js';
import * as W from './lib/wex.js';
import * as O from './lib/ops.js';
import * as P from './lib/profile.js';
import * as PE from './lib/people.js';
import * as M from './lib/money.js';
import * as ATT from './lib/attachments.js';
import * as RD from './lib/reads.js';
import * as EQ from './lib/equipment.js';
import * as F from './lib/files.js';
import * as CL from './lib/checklists.js';
const canUse = (a, t) => C.can(a, t.scope) || (t.alt && C.can(a, t.alt));
import { importWex } from './lib/import-wex.js';
import * as V from './lib/visits.js';
import * as TY from './lib/types.js';
import { json, authenticate, idempotent } from './lib/gateway.js';

const T = (type, description, extra = {}) => ({ type, description, ...extra });
const time = T('string', 'Arizona local time YYYY-MM-DDTHH:MM (America/Phoenix)');
const idem = { idempotency_key: T('string', 'Optional. Re-sending the same key within 24h returns the first result instead of acting twice.') };
const TOOLS = [
  { name: 'lookup_customer', scope: 'read', description: 'Search customers by name, phone, email or address. Returns matches; pass customer_id to get one customer with locations, equipment, jobs and agreements.',
    input: { query: T('string', 'Search text'), customer_id: T('integer', 'Exact customer id') }, run: (e, a, x) => x.customer_id ? C.getCustomer(e, a, { id: x.customer_id }) : C.listCustomers(e, a, { q: x.query }) },
  { name: 'create_customer', scope: 'schedule', write: true, description: 'Create a new customer with an optional first service address. Runs the duplicate check (name + address + phone) first and refuses a customer that already exists; call check_duplicate / lookup_customer before this.',
    input: { name: T('string', 'Customer or business name'), phone: T('string', ''), email: T('string', ''), address: T('string', 'Street address'), city: T('string', 'Default Tucson'), zip: T('string', ''), lat: T('number', ''), lng: T('number', ''), notes: T('string', ''), ...idem }, required: ['name'],
    run: (e, a, x, c) => C.createCustomer(e, a, x, c) },
  { name: 'check_duplicate', scope: 'read', description: 'Duplicate check by customer name + address + phone. ALWAYS run before creating a customer or job; returns matching customers and their open jobs.',
    input: { name: T('string', ''), address: T('string', ''), phone: T('string', '') }, run: (e, a, x) => C.findDuplicates(e, a, x) },
  { name: 'get_work_queue', scope: 'read', description: 'Work queue: service requests (no date/tech) and unassigned appointments, with job-type labels (SERVICE CALL, INSTALL, PROPOSAL ...).',
    input: { filter: T('string', 'all | requests | unassigned') }, run: (e, a, x) => W.getWorkQueue(e, a, x) },
  { name: 'schedule_request', scope: 'schedule', write: true, description: 'Schedule a work-queue item: converts that same request into the appointment (never creates a second record). Customer notification is OFF. start_now=true only when assigning on the spot: the job goes En Route only if the tech is not mid-job.',
    input: { job_id: T('integer', ''), tech_id: T('integer', ''), date: T('string', 'YYYY-MM-DD'), start: T('string', 'HH:MM Arizona time'), duration_min: T('integer', 'Default: the job\'s duration_min, else 90'), start_now: T('boolean', ''), ...idem }, required: ['job_id', 'tech_id', 'date', 'start'],
    run: (e, a, x, c) => W.scheduleJob(e, a, { ...x, id: x.job_id }, c) },
  { name: 'add_note', scope: 'schedule', write: true, description: 'Add a note. Types: initial_call, call, job (flaggable; only when the user says "job note"), customer (gate/lockbox/access codes, shown as a banner), invoice. Text automatically ends with "Entered by AI."',
    input: { job_id: T('integer', ''), type: T('string', '', { enum: W.NOTE_TYPES }), body: T('string', ''), flagged: T('boolean', 'Job notes only'), ...idem }, required: ['job_id', 'body'],
    run: (e, a, x, c) => W.addNote(e, a, { ...x, type: x.type || 'job' }, c) },
  { name: 'create_flag', scope: 'schedule', write: true, description: 'Create a follow-up flag on a job. type is required (Additional Services Needed, Awaiting Duct Measurements, Awaiting Electrical Upgrade, Awaiting Equipment, Awaiting for a Response, General, Part Order, Payment Collection, Portable Pick Up, Proposal, Reschedule; no "Other", use General). Assignee defaults to the job\'s tech, due date to today. For parts use Part Order / Awaiting Equipment with model, serial and part number in the note. Note gets "Entered by AI."',
    input: { job_id: T('integer', ''), type: T('string', '', { enum: W.FLAG_TYPES }), assignee_id: T('integer', 'Default: the job\'s tech'), due_date: T('string', 'YYYY-MM-DD, default today'), note: T('string', ''), ...idem }, required: ['job_id', 'type'],
    run: (e, a, x, c) => W.createFlag(e, a, x, c) },
  { name: 'list_flags', scope: 'read', description: 'List follow-up flags (filter by job, assignee, open only).', input: { job_id: T('integer', ''), customer_id: T('integer', ''), assignee_id: T('integer', ''), status: T('string', 'open | done | canceled'), open: T('boolean', 'Only incomplete flags') }, run: (e, a, x) => W.listFlags(e, a, { ...x, open: x.open ? 1 : 0 }) },
  { name: 'list_contacts', scope: 'read', description: 'Contacts (name, role, phones, email). Filter by customer_id, location_id, job_id, role, or search q (name, phone, email).', input: { q: T('string', ''), customer_id: T('integer', ''), location_id: T('integer', ''), job_id: T('integer', ''), role: T('string', '') }, run: (e, a, x) => RD.listContacts(e, a, x) },
  { name: 'list_notes', scope: 'read', description: 'Notes with author and time, newest first. Filter by customer_id (customer notes plus their job notes), job_id, location_id, type (initial_call | call | job | customer | invoice), flagged.', input: { customer_id: T('integer', ''), job_id: T('integer', ''), location_id: T('integer', ''), type: T('string', ''), flagged: T('boolean', ''), limit: T('integer', 'default 100') }, run: (e, a, x) => RD.listNotes(e, a, x) },
  { name: 'list_equipment', scope: 'read', description: 'Equipment units (make, model, serial, type ac|furnace|heat_pump|mini_split|package|other, install date, tonnage, filter size, data-tag notes, linked jobs). Filter by customer_id, location_id, job_id, type, q; files=1 adds photos.', input: { customer_id: T('integer', ''), location_id: T('integer', ''), job_id: T('integer', ''), type: T('string', ''), q: T('string', ''), include_inactive: T('boolean', ''), files: T('boolean', '') }, run: (e, a, x) => EQ.listEquipment(e, a, { ...x, files: x.files ? '1' : undefined, include_inactive: x.include_inactive ? '1' : undefined }) },
  { name: 'get_equipment', scope: 'read', description: 'One equipment unit with linked jobs and files.', input: { equipment_id: T('integer', '') }, required: ['equipment_id'], run: (e, a, x) => EQ.getEquipment(e, a, { id: x.equipment_id }) },
  { name: 'list_files', scope: 'read', description: 'Photos and PDFs linked to a customer, location, job, equipment unit or invoice (each has filename, type, size, kind, uploader, time, job number and a url: GET /api/files/{id} returns the bytes).', input: { customer_id: T('integer', ''), location_id: T('integer', ''), job_id: T('integer', ''), equipment_id: T('integer', ''), document_id: T('integer', '') }, run: (e, a, x) => F.listFiles(e, a, x) },
  { name: 'get_file_limits', scope: 'read', description: 'Where files are stored (database today, R2 later), per-file size limits, bytes used. Photos must be shrunk to about 300 KB before upload; PDFs up to 2 MB.', input: {}, run: (e) => F.storageInfo(e) },
  { name: 'upload_file', scope: 'schedule', alt: 'import', write: true, description: 'Upload a photo (JPEG/PNG/WebP/HEIC/GIF, about 300 KB, 1 MB max) or PDF (2 MB max) as base64 and link it to a customer, location, job, equipment unit or invoice, by id or wex_id. Idempotent on wex_id, else filename + content hash + links. Stamped with time, job number and uploader.', input: { filename: T('string', ''), content_type: T('string', ''), data_base64: T('string', ''), customer_id: T('integer', ''), customer_wex_id: T('string', ''), location_id: T('integer', ''), location_wex_id: T('string', ''), job_id: T('integer', ''), job_wex_id: T('string', ''), equipment_id: T('integer', ''), equipment_wex_id: T('string', ''), document_id: T('integer', ''), kind: T('string', 'photo | nameplate | part | attachment | pdf'), note: T('string', ''), wex_id: T('string', '') }, required: ['filename', 'data_base64'], run: (e, a, x, c) => F.addFileFromJson(e, a, x, c) },
  { name: 'list_checklist_templates', scope: 'read', description: 'Checklist templates (e.g. Fall Gas Split System Inspection) with typed items (checkbox | pass_fail | text | number + unit) and the job types they auto-attach to.', input: {}, run: (e, a, x) => CL.listTemplates(e, a, x) },
  { name: 'get_checklists', scope: 'read', description: 'Checklists with each item\'s answer, who completed it and when. Pass one of job_id, document_id (invoice) or customer_id.', input: { job_id: T('integer', ''), document_id: T('integer', ''), customer_id: T('integer', '') }, run: (e, a, x) => x.job_id ? CL.listJobChecklists(e, a, { job_id: x.job_id }) : x.document_id ? CL.listDocumentChecklists(e, a, { id: x.document_id }) : x.customer_id ? CL.listCustomerChecklists(e, a, { customer_id: x.customer_id }) : Promise.reject(C.err('Pass job_id, document_id or customer_id', 400)) },
  { name: 'complete_flag', scope: 'schedule', write: true, description: 'Mark a follow-up flag complete (or reopen it).', input: { flag_id: T('integer', ''), complete: T('boolean', 'Default true'), note: T('string', ''), ...idem }, required: ['flag_id'],
    run: (e, a, x, c) => W.updateFlag(e, a, { id: x.flag_id, complete: x.complete !== false, note: x.note }, c) },
  { name: 'search_price_book', scope: 'read', description: 'Price book items with regular price and ~5% lower price (maintenance-plan customers and cash payers only; checks pay regular; cards add 5%). $0 part items take the receipt-based price.',
    input: { query: T('string', '') }, run: (e, a, x) => W.listPriceBook(e, a, { q: x.query }) },
  { name: 'draft_invoice_from_dictation', scope: 'invoice', write: true, description: 'After the tech dictates what happened: drafts invoice lines (price book items, parts priced from receipts) and a polished, consistent invoice note. This only PROPOSES a draft; the tech must approve it in the app before the invoice is filled in (agents cannot approve). Nothing is ever sent, finalized or paid. Pass transcript; optionally pass your own interpretation as lines [{item, qty, receipt_cost, unit_price}] and note.',
    input: { job_id: T('integer', ''), transcript: T('string', 'What the tech said'), lines: T('array', 'Optional: your own lines', { items: { type: 'object', properties: { item: { type: 'string' }, price_book_id: { type: 'integer' }, qty: { type: 'number' }, receipt_cost: { type: 'number' }, unit_price: { type: 'number' } } } }), note: T('string', 'Optional: your own polished note'), ...idem }, required: ['job_id', 'transcript'],
    run: (e, a, x, c) => W.draftInvoiceFromDictation(e, a, x, c) },
  { name: 'apply_part_markup', scope: 'invoice', write: true, description: 'Part markup helper: receipt cost +25% for $1-$500, +20% outside that range; keeps the book price if it is already more than 20% over the receipt. With document_id + line_id it sets that draft line\'s unit price; otherwise it only calculates.',
    input: { receipt_cost: T('number', ''), book_price: T('number', 'Optional current book price'), document_id: T('integer', ''), line_id: T('integer', ''), ...idem }, required: ['receipt_cost'],
    run: (e, a, x, c) => C.applyPartMarkup(e, a, x, c) },
  { name: 'get_schedule', scope: 'read', description: 'Dispatch board for one day: each tech with their jobs (in the shared schedule tech order), plus unassigned Due Today jobs (always last).',
    input: { date: T('string', 'YYYY-MM-DD, default today (Arizona)') }, run: (e, a, x) => C.getSchedule(e, a, x) },
  { name: 'list_techs', scope: 'read', description: 'Technicians with skills and assigned trucks, in the shared schedule tech order (Settings → Schedule tech order; default A-Z). Due Today is not a user and is not listed.', input: {}, run: (e, a) => C.listTechs(e, a) },
  { name: 'list_on_call', scope: 'read', description: 'On-call schedule: assignments plus the effective on-call tech per day in a window (Arizona dates; default today + 13 days). Precedence: swap > range > rotation. On call is a schedule indicator, not a job.',
    input: { from: T('string', 'YYYY-MM-DD'), to: T('string', 'YYYY-MM-DD') }, run: (e, a, x) => OC.listOnCall(e, a, x) },
  { name: 'get_on_call_today', scope: 'read', description: 'Who is on call today (America/Phoenix), or on a given date. on_call is null when nobody is assigned.',
    input: { date: T('string', 'Optional YYYY-MM-DD') }, run: (e, a, x) => OC.onCallToday(e, a, x) },
  { name: 'set_on_call', scope: 'admin', write: true, description: 'Create (no id) or update (id) an on-call assignment (admin). kind range = one day or inclusive date range; rotation = weekly roster {roster:[tech ids], days:[0-6], weeks_per_tech, anchor}, end_date optional (open-ended); swap = one-off replacement for a day or short range that beats range/rotation. Same-kind overlaps are refused (409).',
    input: { id: T('integer', 'Omit to create'), tech_id: T('integer', 'Not needed for a rotation'), kind: T('string', 'range|rotation|swap', { enum: OC.ON_CALL_KINDS }), date: T('string', 'Single day YYYY-MM-DD'), start_date: T('string', 'YYYY-MM-DD'), end_date: T('string', 'YYYY-MM-DD inclusive'), rotation: T('object', '{roster:[tech ids], days:[0-6], weeks_per_tech:1, anchor:"YYYY-MM-DD"}'), note: T('string', ''), ...idem },
    run: (e, a, x, c) => OC.setOnCall(e, a, x, c) },
  { name: 'delete_on_call', scope: 'admin', write: true, description: 'Delete an on-call assignment (admin). Deleting a swap falls back to the range/rotation underneath.',
    input: { id: T('integer', ''), ...idem }, required: ['id'], run: (e, a, x, c) => OC.deleteOnCall(e, a, x, c) },
  { name: 'get_schedule_tech_order', scope: 'read', description: 'The shared order of techs on the schedule (both layouts), in My schedule, and in the Schedule… tech picker. Due Today (jobs with a date and time but no tech) always stays last and is not in this list.',
    input: {}, run: (e, a) => C.getScheduleTechOrder(e, a) },
  { name: 'set_schedule_tech_order', scope: 'admin', write: true, description: 'Set the shared schedule tech order (admin). Pass tech_ids in the desired order. Applies for every user. Due Today always stays last.',
    input: { tech_ids: T('array', 'User ids in display order', { items: { type: 'integer' } }), ...idem }, required: ['tech_ids'],
    run: (e, a, x, c) => C.setScheduleTechOrder(e, a, x, c) },
  { name: 'reset_schedule_tech_order', scope: 'admin', write: true, description: 'Reset the shared schedule tech order to A-Z (admin).',
    input: { ...idem }, run: (e, a, x, c) => C.resetScheduleTechOrder(e, a, x || {}, c) },
  { name: 'find_available_slots', scope: 'read', description: 'Find open appointment slots. Filters: date range, duration, tech, skill, time window, and drive area (customer/location/lat-lng with max drive minutes from the tech\'s previous job).',
    input: { date_from: T('string', 'YYYY-MM-DD'), date_to: T('string', 'YYYY-MM-DD'), duration_min: T('integer', 'Default 120'), tech_id: T('integer', ''), skill: T('string', 'repair|maintenance|install|swamp_cooler|water_heater|emergency|commercial'),
      window_start: T('string', 'HH:MM'), window_end: T('string', 'HH:MM'), customer_id: T('integer', ''), location_id: T('integer', ''), lat: T('number', ''), lng: T('number', ''), max_drive_min: T('integer', ''), limit: T('integer', 'Default 20') },
    run: (e, a, x) => C.findAvailableSlots(e, a, x) },
  { name: 'create_job', scope: 'schedule', write: true, description: 'Create a service request (omit scheduled_start: it goes to the work queue) or an appointment. Callback is a visit type, not a job type — do not pass label CALLBACK on a new job (use it on a visit). On call is a schedule indicator, not a job type — label ON CALL is rejected; use set_on_call instead. If the customer already has open jobs it returns a warning listing them (call check_duplicate / get_job first; reuse an existing job when it is the same request). Pass create_anyway=true only when this is a genuinely different request. If the office requires approval for agent bookings it is created pending approval. Put what the customer called about in initial_call (saved as an Initial Call note ending "Entered by AI.").',
    input: { customer_id: T('integer', ''), location_id: T('integer', 'Service address we are going to. Required when the customer has several service locations. Omit (or pass use_main) for the main/billing address when they have only one.'), use_main: T('boolean', 'Use the customer main/billing address as the job service address. The profile address is not changed.'), new_location: T('object', 'Add a sub-location under this customer (address, unit, city, zip) and use it as the service address. Never changes the main/billing address.'), type: T('string', 'repair|maintenance|install|swamp_cooler|water_heater|emergency', { enum: C.JOB_TYPES }), priority: T('string', 'low|normal|high|emergency', { enum: C.PRIORITIES }),
      summary: T('string', 'What the customer needs'), initial_call: T('string', 'Why they called + appointment window'), label: T('string', 'Job type label (not CALLBACK — a visit type; not ON CALL — a schedule indicator). RETURN WITH PART is allowed. Existing CALLBACK / ON CALL jobs still display.', { enum: C.CREATE_LABELS }), create_anyway: T('boolean', 'Create even though the customer has other open jobs (different request)'), requested_window: T('string', 'e.g. Today 9-11'), tenant_name: T('string', 'Tenant/resident on property-managed jobs'), tenant_phone: T('string', ''), scheduled_start: time, scheduled_end: time, duration_min: T('integer', 'Planned length in minutes; used when scheduled_end is omitted. Default 90.'), duration_minutes: T('integer', 'Alias of duration_min'), duration: T('string', 'Minutes or WEX H:MM such as 1:30 or 4:00'), tech_id: T('integer', ''), ...idem }, required: ['customer_id', 'summary'],
    run: (e, a, x, c) => C.createJob(e, a, x, c) },
  { name: 'get_job', scope: 'read', description: 'One job with visits (each has visit_type / visit_type_label), callback_count, status history, equipment and documents.', input: { job_id: T('integer', '') }, required: ['job_id'], run: (e, a, x) => C.getJob(e, a, { id: x.job_id }) },
  { name: 'create_visit', scope: 'schedule', write: true, description: 'Add a visit to a job. visit_type includes every job type (Service call, Emergency call, Overtime call, Install, …) plus Return with part. First visit defaults to the job type; later visits default to Callback. unscheduled=true adds it to the Schedule queue with no time yet. Completing a Callback (or any visit when the job has 2+ visits) does not complete the job or prompt an invoice.',
    input: { job_id: T('integer', ''), date: T('string', 'YYYY-MM-DD'), start: T('string', 'HH:MM Arizona'), end: T('string', 'HH:MM'), duration_min: T('integer', ''), duration: T('string', "H:MM, e.g. '1:30'"), tech_ids: T('array', 'User ids', { items: { type: 'integer' } }), notes: T('string', ''), visit_type: T('string', 'Service call, Emergency call, Overtime call, Callback, Return with part, Follow-up / recheck, …'), visit_key: T('string', ''), unscheduled: T('boolean', ''), ...idem }, required: ['job_id'],
    run: (e, a, x, c) => V.createVisit(e, a, x, c) },
  { name: 'update_visit', scope: 'schedule', write: true, description: 'Edit a visit window, techs, notes or visit_type. Omitted or blank visit_type leaves the current type.',
    input: { job_id: T('integer', ''), visit_id: T('integer', ''), date: T('string', 'YYYY-MM-DD'), start: T('string', 'HH:MM Arizona'), end: T('string', 'HH:MM'), duration_min: T('integer', ''), duration: T('string', ''), tech_ids: T('array', 'User ids', { items: { type: 'integer' } }), notes: T('string', ''), visit_type: T('string', ''), ...idem }, required: ['job_id', 'visit_id'],
    run: (e, a, x, c) => V.updateVisit(e, a, x, c) },
  { name: 'get_type_colors', scope: 'read', description: 'Unified type colors (one color per type for jobs and visits). Service call defaults to bright green, Callback to black, Emergency call to red, Overtime call to orange. Text contrast is automatic.',
    input: {}, run: (e, a) => TY.getTypeColors(e, a) },
  { name: 'set_type_colors', scope: 'admin', write: true, description: 'Set one or more type colors (admin). Each type has one color for jobs and visits. Body: key + color, or items: [{key, color}]. kind is optional.',
    input: { kind: T('string', 'job or visit'), key: T('string', 'e.g. service, install, callback, overtime'), color: T('string', 'Hex, e.g. #22C55E'), items: T('array', 'Alternative: [{kind, key, color}]'), ...idem },
    run: (e, a, x, c) => TY.setTypeColors(e, a, x, c) },
  { name: 'reset_type_colors', scope: 'admin', write: true, description: 'Reset type colors to the built-in defaults (admin). Optional kind and/or key; omit both to reset everything. Shared keys reset both sides.',
    input: { kind: T('string', 'job or visit'), key: T('string', ''), ...idem },
    run: (e, a, x, c) => TY.resetTypeColors(e, a, x || {}, c) },
  { name: 'callback_report', scope: 'read', description: 'Callback visits per tech over a date range (Arizona visit date). Office only. Returns total, unassigned, and by_tech counts.',
    input: { from: T('string', 'YYYY-MM-DD'), to: T('string', 'YYYY-MM-DD') },
    run: (e, a, x) => TY.callbackReport(e, a, x) },
  { name: 'reschedule_job', scope: 'schedule', write: true, description: 'Move a job to a new start (and optional end/tech). Keeps the same duration if end is omitted.',
    input: { job_id: T('integer', ''), scheduled_start: time, scheduled_end: time, tech_id: T('integer', ''), ...idem }, required: ['job_id', 'scheduled_start'],
    run: (e, a, x, c) => C.updateJob(e, a, { id: x.job_id, scheduled_start: x.scheduled_start, scheduled_end: x.scheduled_end, tech_id: x.tech_id }, c) },
  { name: 'assign_tech', scope: 'schedule', write: true, description: 'Assign a technician to a job (their truck follows).', input: { job_id: T('integer', ''), tech_id: T('integer', ''), ...idem }, required: ['job_id', 'tech_id'],
    run: (e, a, x, c) => C.assignTech(e, a, { id: x.job_id, tech_id: x.tech_id }, c) },
  { name: 'cancel_job', scope: 'schedule', write: true, description: 'Cancel a job with a reason.', input: { job_id: T('integer', ''), reason: T('string', ''), ...idem }, required: ['job_id'],
    run: (e, a, x, c) => C.cancelJob(e, a, { id: x.job_id, reason: x.reason }, c) },
  { name: 'create_invoice_draft', scope: 'invoice', write: true, description: 'Drafts only: assistants can create and edit drafts and Save Progress; they can NOT finalize, present, send, mark paid or turn on customer notify (office only). Create a draft invoice (shown as Open-Draft Unpaid, numbered I-<job#>-n) or proposal (kind estimate) for a job, optionally with line items. Never send/present/pay from here.',
    input: { job_id: T('integer', ''), customer_id: T('integer', ''), kind: T('string', 'invoice (default) or estimate', { enum: ['invoice', 'estimate'] }), tax_rate: T('number', 'Percent, e.g. 8.7'), notes: T('string', ''),
      lines: T('array', 'Line items', { items: { type: 'object', properties: { description: { type: 'string' }, qty: { type: 'number' }, unit_price: { type: 'number' }, taxable: { type: 'boolean' } }, required: ['description'] } }), ...idem },
    run: (e, a, x, c) => C.createDocument(e, a, { ...x, kind: x.kind || 'invoice' }, c) },
  { name: 'add_invoice_line', scope: 'invoice', write: true, description: 'Add a line item to a draft invoice/proposal, preferably from the price book.',
    input: { document_id: T('integer', ''), item: T('string', 'Price book item name, e.g. "Service Call/Diagnostic" (regular price by default)'), price_book_id: T('integer', ''), description: T('string', 'Custom line (keep custom lines to a minimum)'), qty: T('number', ''), unit_price: T('number', 'For $0 part items: the price; or pass receipt_cost'), receipt_cost: T('number', 'Part receipt: price = receipt + 25%/20%'), taxable: T('boolean', 'Default true'), ...idem }, required: ['document_id'],
    run: (e, a, x, c) => C.addLine(e, a, x, c) },
  { name: 'add_contact', scope: 'schedule', write: true, description: 'Pass customer_id for a standing contact on the customer profile (optionally location_id, preferred_contact), or job_id for a person on one job. Add a person with a role and phone (customer, spouse, tenant, property_manager, on_site, billing, other). Contacts show on the schedule card and the tech\'s phone. Set standing=true to keep them on the customer for future jobs. Put gate/lockbox codes in update via access_code, not in notes.',
    input: { job_id: T('integer', ''), customer_id: T('integer', 'Standing contact on the customer'), location_id: T('integer', ''), role: T('string', '', { enum: C.CONTACT_ROLES }), name: T('string', ''), phone: T('string', ''), email: T('string', ''), preferred_contact: T('string', '', { enum: P.PREF_CONTACT }), notes: T('string', ''), standing: T('boolean', ''), ...idem }, required: ['role', 'name'],
    run: (e, a, x, c) => x.job_id ? C.addContact(e, a, x, c) : P.addCustomerContact(e, a, x, c) },
  { name: 'get_customer_profile', scope: 'read', description: 'The full picture of a customer in one call: type, tags, balance owed, lifetime value, plan badge, preferred payment, alerts (do-not-service), locations with access codes, contacts and equipment (health hint, warranty, service history), open requests, agreements, property-manager relationships. Money fields are omitted for techs. Read this before booking or creating anything for a customer.', input: { customer_id: T('integer', '') }, required: ['customer_id'], run: (e, a, x) => P.getProfile(e, a, { id: x.customer_id }) },
  { name: 'customer_timeline', scope: 'read', description: 'Newest-first timeline of a customer: jobs, calls, notes, invoices, payments, flags, messages, photos. Filter with types (comma list) and q.', input: { customer_id: T('integer', ''), types: T('string', 'e.g. note,call,flag'), q: T('string', ''), limit: T('integer', '') }, required: ['customer_id'], run: (e, a, x) => P.timeline(e, a, { id: x.customer_id, types: x.types, q: x.q, limit: x.limit }) },
  { name: 'log_customer_contact', scope: 'schedule', write: true, description: 'Log a phone call or text with a customer on their timeline: channel (call|text|email), direction (in = customer contacted us, out = we contacted them), body (what was said or decided), optional job_id. Your entry ends with your agent signature.', input: { customer_id: T('integer', ''), channel: T('string', 'call | text | email'), direction: T('string', 'in | out'), body: T('string', ''), job_id: T('integer', 'Optional job of this customer'), ...idem }, required: ['customer_id', 'body'], run: (e, a, x, c) => PE.logContact(e, a, x, c) },
  { name: 'nearest_techs', scope: 'schedule', description: 'Rank techs by straight-line distance to a job (truck GPS, else the last job address), with skill match. A suggestion only: it does not assign anyone. Use assign_tech / schedule_request after the office agrees.', input: { job_id: T('integer', '') }, required: ['job_id'], run: (e, a, x) => PE.nearestTechs(e, a, x) },
  { name: 'get_money_report', scope: 'read', description: 'Office money report (read-only; QuickBooks stays the official books): totals invoiced / collected / outstanding, A/R aging buckets with customers and invoices, sales by tech / job type / month, payments by method with card fees, sales tax by month. range = this_month | last_month | ytd (America/Phoenix) or from + to (YYYY-MM-DD). Pass section (summary|aging|sales|payments|tax) to get one part.', input: { range: T('string', 'this_month | last_month | ytd'), from: T('string', 'YYYY-MM-DD'), to: T('string', 'YYYY-MM-DD'), section: T('string', 'summary | aging | sales | payments | tax'), terms_days: T('integer', 'days before past due (default 0)') }, run: async (e, a, x) => { const r = await M.report(e, a, x); const k = { aging: 'aging', sales: 'sales', payments: 'payments', tax: 'sales_tax' }[x.section]; return k ? { range: r.range, [k]: r[k] } : r; } },
  { name: 'search_customers', scope: 'read', description: 'Search customers by name, phone, email, address, equipment serial/model, contact or tag.', input: { q: T('string', '') }, required: ['q'], run: (e, a, x) => P.searchCustomers(e, a, { q: x.q }) },
  { name: 'add_equipment', scope: 'schedule', write: true, description: 'Add a unit to a service location (type, brand, model, serial, install date, warranty end, filter size, refrigerant). Use the nameplate photo on the job when you have one; do not guess serial numbers.', input: { location_id: T('integer', ''), unit_type: T('string', 'e.g. Heat pump, Split A/C, Gas furnace, Mini-split'), brand: T('string', ''), model: T('string', ''), serial: T('string', ''), install_date: T('string', 'YYYY-MM-DD'), warranty_end: T('string', 'YYYY-MM-DD'), filter_size: T('string', ''), refrigerant: T('string', ''), tonnage: T('number', ''), notes: T('string', ''), ...idem }, required: ['location_id', 'unit_type'], run: (e, a, x, c) => C.addEquipment(e, a, x, c) },
  { name: 'update_location', scope: 'schedule', write: true, description: 'Edit a service location: label, address, access_code (gate/door/lockbox), access_notes, notes.', input: { location_id: T('integer', ''), label: T('string', ''), address: T('string', ''), lat: T('number', 'Pin latitude'), lng: T('number', 'Pin longitude'), access_code: T('string', ''), access_notes: T('string', ''), notes: T('string', ''), ...idem }, required: ['location_id'], run: (e, a, x, c) => P.updateLocation(e, a, { ...x, id: x.location_id }, c) },
  { name: 'add_customer_note', scope: 'schedule', write: true, description: 'Add a customer-level note (not tied to one job): type customer (default) or call. Text ends with the agent signature. Gate/lockbox codes belong in the location access code (update_location), not here.', input: { customer_id: T('integer', ''), body: T('string', ''), type: T('string', '', { enum: ['customer', 'call'] }), location_id: T('integer', ''), ...idem }, required: ['customer_id', 'body'], run: (e, a, x, c) => P.addCustomerNote(e, a, x, c) },
  { name: 'update_customer_profile', scope: 'schedule', write: true, description: 'Edit customer fields in place: name, phone, email, customer_type, tags, preferred_payment, preferred_contact, alert_note, managed_by, bill_to_managed, custom_fields. Agents cannot change do_not_service.', input: { customer_id: T('integer', ''), name: T('string', ''), phone: T('string', ''), email: T('string', ''), customer_type: T('string', '', { enum: P.CUSTOMER_TYPES }), tags: T('string', 'comma separated'), preferred_payment: T('string', '', { enum: P.PAYMENTS }), preferred_contact: T('string', '', { enum: P.PREF_CONTACT }), alert_note: T('string', ''), managed_by: T('integer', ''), bill_to_managed: T('boolean', ''), custom_fields: T('object', 'merged into existing; null removes a key'), ...idem }, required: ['customer_id'], run: (e, a, x, c) => P.updateProfile(e, a, { ...x, id: x.customer_id }, c) },
  { name: 'create_part_request', scope: 'schedule', write: true, description: 'One-tap parts: creates a Part Order or Awaiting Equipment flag with model, serial and part number in the note (and links a nameplate/part photo already on the job). Use this instead of a free-form note when a part is needed.',
    input: { job_id: T('integer', ''), type: T('string', '', { enum: ['Part Order', 'Awaiting Equipment'] }), model: T('string', ''), serial: T('string', ''), part_number: T('string', ''), note: T('string', ''), photo_id: T('integer', ''), ...idem }, required: ['job_id'],
    run: (e, a, x, c) => W.createPartRequest(e, a, x, c) },
  { name: 'list_chat_threads', scope: 'chat', description: 'Internal chat threads (needs the chat scope).', input: {}, run: (e, a) => O.listThreads(e, a) },
  { name: 'read_chat_thread', scope: 'chat', description: 'Messages in a chat thread (sent messages and drafts).', input: { thread_id: T('integer', '') }, required: ['thread_id'], run: (e, a, x) => O.getThread(e, a, { id: x.thread_id }) },
  { name: 'draft_chat_message', scope: 'chat', write: true, description: 'Write a chat DRAFT as the assistant integration (never as a tech). It is NOT sent. A person must approve the exact wording in the app; only then can send_chat_message post it. You can retract your own draft.',
    input: { thread_id: T('integer', ''), body: T('string', ''), ...idem }, required: ['thread_id', 'body'], run: (e, a, x, c) => O.composeMessage(e, a, x, c) },
  { name: 'send_chat_message', scope: 'chat', write: true, description: 'Send a draft that a person has already approved. Fails if nobody approved it or the text changed.',
    input: { message_id: T('integer', ''), expected_body: T('string', 'Exact text you expect to send'), ...idem }, required: ['message_id'], run: (e, a, x, c) => O.sendMessage(e, a, { id: x.message_id, expected_body: x.expected_body }, c) },
  { name: 'retract_chat_draft', scope: 'chat', write: true, description: 'Retract (cancel) one of your unsent drafts.', input: { message_id: T('integer', ''), ...idem }, required: ['message_id'], run: (e, a, x, c) => O.retractDraft(e, a, { id: x.message_id }, c) },
  { name: 'get_invoice', scope: 'read', description: 'Invoice/estimate with lines and totals.', input: { document_id: T('integer', '') }, required: ['document_id'], run: (e, a, x) => C.getDocument(e, a, { id: x.document_id }) },
  { name: 'list_agreements_due', scope: 'read', description: 'Maintenance agreements with the next visit due within N days.', input: { due_within_days: T('integer', 'Default 30') },
    run: (e, a, x) => C.listAgreements(e, a, { due_within_days: x.due_within_days || 30 }) },
  { name: 'import_wex', scope: 'import', write: true, description: 'Jobs may carry visits[] (multi-visit: visit_key, date, start, end, duration_min or duration H:MM, status Idle/En Route/At Job/Complete, status_at, en_route_at, actual_start, actual_end, notes, visit_type (Service call, Emergency call, Overtime call, Install, Callback, Return with part, Follow-up / recheck, …; omitted or blank never overwrites an existing type), techs/tech_names/tech_wex_ids); matched by visit_key else date+start, upserted, never removed. Idempotent, add/merge-only WEX/Payzerware upsert (never deletes; never blanks a field; notes are appended and de-duplicated). Match on wex_id. Send price_book, techs, customers (with contacts, locations, notes), jobs (actual_start/actual_end per tech, several techs, equipment_wex_ids, duration_min or duration as H:MM like 1:30), equipment (make, model, serial, type, install date, tonnage, filter size, data-tag notes), notes (author + time), flags (follow-ups), checklist_templates and checklists (typed items with answers) on jobs/invoices, files (photos/PDF as base64), invoices and estimates (line_items, subtotal/tax/total/balance, wex_number like I-31364-1, issue_date, payment_terms, due_date, payments). Our J- and INV-/EST- numbers are assigned once. dry_run=true writes nothing and returns counts plus report.records with every create/update per field, unmatched_staff, warnings and errors. See /AGENTS.md "WEX import" for the full payload. Send batches (about 25 jobs or 100 price book items per call; files: at most about 4 MB of decoded files per call while storage is the database, photos shrunk to about 300 KB, PDFs up to 2 MB; see get_file_limits). Use fake data in examples.',
    input: { dry_run: T('boolean', 'If true, write nothing'), create_missing_techs: T('boolean', 'Create a tech user when no existing user matches (default false: unmatched names are reported)'),
      price_book: { type: 'array', description: 'Items: wex_id, name, sku|code, description, category, unit_price, cost, taxable, unit, active, kind, lower_price, aliases' },
      customers: { type: 'array', description: 'Customers: wex_id, name, phone, email, customer_type, tags, billing_address, extra_phones, alert_note, notes (text or array), contacts[], locations[] (access_code, gate_code, access_notes, property_type, notes)' },
      techs: { type: 'array', description: 'Staff (alias staff): wex_id, name, nickname, email, phone, optional username or user_id to map to an existing user. Matched by wex_id, explicit mapping, then name/nickname/email (case-insensitive)' },
      staff_map: { type: 'object', description: 'Optional {"<wex staff id>": "<fsm username>"} mapping' },
      jobs: { type: 'array', description: 'Jobs: wex_id, customer_wex_id, location_wex_id, tech_wex_id or techs[] (first = primary), status, type, scheduled_start/end, actual_start/end, summary, notes (text or array); techs[] entries may carry their own actual_start/actual_end; equipment_wex_ids[]' },
      invoices: { type: 'array', description: 'Invoices: wex_id, wex_number, job_wex_id, status, issue_date, payment_terms, due_date, line_items[], subtotal, tax, total, balance, tax_rate, payments[]' }, estimates: { type: 'array', description: 'Estimates/proposals: same shape as invoices' },
      equipment: { type: 'array', description: 'Units: wex_id, location_wex_id (or customer_wex_id when the customer has one location), type (ac|furnace|heat_pump|mini_split|package|other, free text is mapped), make|brand, model, serial, install_date, warranty_end, tonnage, filter_size, refrigerant, label, data_tag_notes, notes, active, job_wex_ids[]' },
      notes: { type: 'array', description: 'Standalone notes: wex_id, customer_wex_id|job_wex_id|location_wex_id, type, body, author, created_at (de-duplicated on wex_id, else body + time)' },
      flags: { type: 'array', description: 'Follow-ups: wex_id, job_wex_id, type, assignee {wex_id,name} | assignee_name, due_date, status (open|done|canceled), note, completed_at, completed_by' },
      checklist_templates: { type: 'array', description: 'Templates: wex_id, name, description, applies_to_types[], attach_to (job|invoice|both), auto_add, active, items[] {label, type checkbox|pass_fail|text|number, unit, required, help, wex_id}' },
      checklists: { type: 'array', description: 'Checklists on a job (and optionally an invoice): wex_id, job_wex_id, invoice_wex_id, template_wex_id|template_name, items[] {label, checked|result|value, note, completed_by, completed_at}. Creates the template from items when it does not exist.' },
      files: { type: 'array', description: 'Photos/PDFs: wex_id, filename, content_type, data_base64, job_wex_id|customer_wex_id|location_wex_id|equipment_wex_id|invoice_wex_id, kind, note, uploaded_by. Without data_base64 only a metadata row is stored (alias attachments).' },
      attachments: { type: 'array', description: 'Same as files; entries without data_base64 are metadata/URLs only' }, ...idem },
    run: (e, a, x, c) => importWex(e, a, x, c) },
  { name: 'update_invoice_line', scope: 'invoice', write: true, description: 'Edit a line on a DRAFT invoice/proposal: qty, unit_price, description, taxable, or point it at a different price book item (price_book_id / item). Totals are recomputed on the server and the edit is logged.',
    input: { document_id: T('integer', ''), line_id: T('integer', ''), qty: T('number', ''), unit_price: T('number', ''), description: T('string', ''), taxable: T('boolean', ''), price_book_id: T('integer', ''), item: T('string', 'Price book item name or SKU'), ...idem }, required: ['document_id', 'line_id'],
    run: (e, a, x, c) => C.updateLine(e, a, x, c) },
  { name: 'list_job_attachments', scope: 'read', description: 'Files attached to a job (photos, PDFs, documents), newest first, with uploader, size, type and the job number.',
    input: { job_id: T('integer', '') }, required: ['job_id'], run: (e, a, x) => ATT.listJobAttachments(e, a, { job_id: x.job_id }) },
  { name: 'add_job_attachment', scope: 'schedule', write: true, description: 'Attach a file to a job. Pass filename and data_base64 (max 15 MB). Photos, PDFs and office documents are accepted. Prefer the job-page upload in the app when a person is adding a file.',
    input: { job_id: T('integer', ''), filename: T('string', ''), content_type: T('string', ''), data_base64: T('string', 'Raw file bytes, base64-encoded'), note: T('string', ''), kind: T('string', 'photo | nameplate | part | attachment'), ...idem }, required: ['job_id', 'filename', 'data_base64'],
    run: (e, a, x, c) => ATT.addAttachmentFromJson(e, a, x, c) },
  { name: 'list_customer_attachments', scope: 'read', description: 'All attachments from every job for this customer, newest first. Each item includes the job number (link to that job in the app).',
    input: { customer_id: T('integer', '') }, required: ['customer_id'], run: (e, a, x) => ATT.listCustomerAttachments(e, a, { customer_id: x.customer_id }) },
  { name: 'list_job_history', scope: 'read', description: 'Append-only edit history for a job, newest first (who, when, fields changed). Times are UTC in the log; the app shows America/Phoenix.',
    input: { job_id: T('integer', '') }, required: ['job_id'], run: (e, a, x) => C.entityHistory(e, 'job', x.job_id) },
  { name: 'list_customer_history', scope: 'read', description: 'Append-only edit history for a customer, newest first.',
    input: { customer_id: T('integer', '') }, required: ['customer_id'], run: (e, a, x) => C.entityHistory(e, 'customer', x.customer_id) },
  { name: 'list_invoice_history', scope: 'read', description: 'Append-only edit history for an invoice or estimate, newest first.',
    input: { document_id: T('integer', '') }, required: ['document_id'], run: (e, a, x) => C.entityHistory(e, 'document', x.document_id) },
  { name: 'geocode_address', scope: 'read', description: 'Look up a street address and return lat/lng (Tucson AZ / US bias). Uses a cached, key-free geocoder. Does not save. If nothing is found, found is false and warning explains what to do.',
    input: { address: T('string', 'Street address'), city: T('string', 'Default Tucson'), zip: T('string', ''), state: T('string', 'Default AZ') }, required: ['address'],
    run: (e, a, x) => PE.geocodeAddress(e, a, x) },
  { name: 'geocode_location', scope: 'schedule', write: true, description: 'Look up a saved service location from its address and save the pin (and optional geofence radius).',
    input: { location_id: T('integer', ''), geofence_radius_m: T('number', 'Optional radius in meters, default 75'), ...idem }, required: ['location_id'],
    run: (e, a, x, c) => PE.regeocodeLocation(e, a, { id: x.location_id, geofence_radius_m: x.geofence_radius_m }, c) },
  { name: 'list_activity', scope: 'admin', description: 'Shop-wide append-only activity log (admin). Filters: entity, actor, action, q, from, to. There is no way to edit or delete log rows.',
    input: { entity: T('string', ''), actor: T('string', ''), action: T('string', ''), q: T('string', ''), from: T('string', 'ISO date or datetime'), to: T('string', ''), limit: T('integer', 'Default 100, max 500') },
    run: (e, a, x) => C.listAudit(e, a, x) },
];

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

async function handle(msg, env, actor) {
  const { id, method, params = {} } = msg;
  const ok = result => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  switch (method) {
    case 'initialize':
      return ok({ protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'fsm', title: BRAND_TITLE, version: '1.0.0' },
        instructions: 'Scheduling and invoicing for ' + BRAND.companyName + '.  Times are Arizona local (no DST). Typical flow: lookup_customer + check_duplicate -> (get_work_queue) -> find_available_slots -> create_job / schedule_request; draft_invoice_from_dictation -> tech approves -> add_invoice_line as needed. Customer texts/emails are OFF. Tech statuses (Idle/En Route/At Job/Complete) come from the techs and truck GPS, not agents. Bookings and invoices may need office approval.' });
    case 'ping': return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS.filter(t => canUse(actor, t)).map(t => ({ name: t.name, description: `${t.description} [scope: ${t.scope}]`,
        inputSchema: { type: 'object', properties: t.input, ...(t.required ? { required: t.required } : {}) },
        annotations: { readOnlyHint: !t.write, destructiveHint: t.name === 'cancel_job', idempotentHint: !t.write } })) });
    case 'tools/call': {
      const tool = TOOLS.find(t => t.name === params.name);
      if (!tool) return fail(-32602, `Unknown tool ${params.name}`);
      const args = params.arguments || {};
      try {
        if (!canUse(actor, tool)) throw C.err(`This API key lacks the "${tool.scope}" scope`, 403);
        const run = () => tool.run(env, actor, args, { via: 'mcp' });
        let result = tool.write ? await idempotent(env, actor, args.idempotency_key, run) : await run();
        if (result?.__replayed) result = { ...result.body, _idempotent_replay: true };
        return ok({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: Array.isArray(result) ? { items: result } : result, isError: false });
      } catch (e) {
        return ok({ content: [{ type: 'text', text: `Error ${e.status || 500}: ${e.message}` }], isError: true });
      }
    }
    default:
      return id === undefined ? null : fail(-32601, `Method not found: ${method}`);
  }
}

export async function onRequest({ request, env }) {
  if (request.method === 'GET') return new Response('This MCP server uses Streamable HTTP POST (no SSE stream).', { status: 405, headers: { allow: 'POST' } });
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
  // Do not use the public demo-user fallback. Anonymous callers must not list or
  // invoke tools (including writes). Require an agent API key or Access JWT.
  const authz = request.headers.get('Authorization') || '';
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!/^Bearer cpk_/.test(authz) && !jwt) {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Sign-in required: agent API key (Bearer cpk_…) or Cloudflare Access' } }, 401, { 'www-authenticate': 'Bearer' });
  }
  let actor;
  try { actor = await authenticate(request, env); }
  catch (e) { return json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: e.message } }, e.status || 401, { 'www-authenticate': 'Bearer' }); }
  if (!(actor.type === 'agent' || actor.auth === 'access')) return json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Sign-in required: a valid agent API key (Bearer cpk_…) or a verified Cloudflare Access login' } }, 401, { 'www-authenticate': 'Bearer' });
  let body;
  try { body = await request.json(); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400); }
  const batch = Array.isArray(body);
  const out = (await Promise.all((batch ? body : [body]).map(m => handle(m, env, actor)))).filter(Boolean);
  if (!out.length) return new Response(null, { status: 202 });
  return json(batch ? out : out[0]);
}
