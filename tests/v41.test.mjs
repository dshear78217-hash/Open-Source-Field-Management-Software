import test from 'node:test';
import assert from 'node:assert/strict';
import { db, env, office } from './demo-db.mjs';
import { business, saveBusiness } from '../functions/lib/business.js';
import { clockText } from '../public/preferences.js';
import { createDocument, getDocument, listJobs, dashboard, getSchedule } from '../functions/lib/core.js';

test('Company clock switches zones without moving appointments', async () => {
  const appointments = () => db.prepare('SELECT id,scheduled_start,scheduled_end FROM jobs ORDER BY id').all();
  const before = appointments();
  assert.equal((await business(env)).timeZone, 'America/Phoenix');
  await saveBusiness(env, office, { timeZone:'America/New_York' });
  assert.equal((await business(env)).timeZone, 'America/New_York');
  assert.deepEqual(appointments(), before);
  assert.equal(db.prepare("SELECT count(*) n FROM audit_log WHERE action='settings.business'").get().n,1);
});

test('Named time zones follow daylight saving when applicable', () => {
  const winter = new Date('2027-01-08T14:05:00Z');
  const summer = new Date('2027-07-08T14:05:00Z');
  assert.match(clockText('America/New_York',winter), /^9:05/);
  assert.match(clockText('America/New_York',summer), /^10:05/);
  assert.match(clockText('America/Phoenix',winter), /^7:05/);
  assert.match(clockText('America/Phoenix',summer), /^7:05/);
});

test('Only admins can save defaults, and invalid changes leave saved data alone', async () => {
  const before = await business(env);
  for(const actor of [{type:'agent',role:'admin'},{type:'user',role:'tech'}]) {
    await assert.rejects(saveBusiness(env,actor,{timeZone:'UTC'}), {status:403});
  }
  for(const patch of [{timeZone:'Mars/Example'},{timeZone:''},{radius:'-1'},{start:'18:00',end:'11:00'},{tax:26},{terms:'custom'}]) {
    await assert.rejects(saveBusiness(env,office,patch), {status:400});
  }
  assert.deepEqual(await business(env),before);
});

test('Billing defaults apply to new documents and preserve explicit values', async () => {
  const data = {kind:'invoice',customer_id:1,issue_date:'2027-03-01'};
  const initial = await getDocument(env,office,{id:1});
  await saveBusiness(env,office,{tax:8.125,terms:'Net 15'});
  const doc = await createDocument(env,office,data,{});
  assert.equal(doc.tax_rate,8.125);
  assert.equal(doc.payment_terms,'Net 15');
  assert.equal(doc.due_date,'2027-03-16');
  const manual = await createDocument(env,office,{...data,tax_rate:0,payment_terms:'Due on receipt'},{});
  assert.equal(manual.tax_rate,0);
  assert.equal(manual.due_date,'2027-03-01');
  assert.equal((await getDocument(env,office,{id:1})).tax_rate,initial.tax_rate);
  await saveBusiness(env,office,{timeZone:'America/Chicago'});
  assert.equal((await business(env)).tax,8.125);
  assert.equal((await business(env)).terms,'Net 15');
  const proposal = await createDocument(env,office,{...data,kind:'estimate'},{});
  assert.equal(proposal.payment_terms,null);
});

test('The draft editor receives the configured card rate before a payment method is selected', async () => {
  for(const pct of [3,0]) {
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('workflow',?)").run(JSON.stringify({card_surcharge_pct:pct}));
    const doc = await createDocument(env,office,{kind:'invoice',customer_id:1},{});
    assert.equal(doc.totals.card_surcharge_pct,0);
    assert.equal(doc.card_rate,pct);
  }
});

test('Job filters agree with paginated totals and facet counts', async () => {
  db.prepare("UPDATE jobs SET permit_status='issued' WHERE id=2").run();
  const filters={paged:'1',compact:'1',facets:'1',priority:'high',city:'oRo VaLLey',tech_id:3,permit_status:'issued'};
  const result = await listJobs(env,office,filters);
  assert.deepEqual(result.items.map(j=>j.id),[2]);
  assert.equal(result.total,1);
  assert.equal(result.facets.status.all,1);
  const other=await listJobs(env,office,{...filters,city:'Oro Valley North'});
  assert.equal(other.total,0);
  assert.equal(other.facets.status.all,0);
});

test('Overview lists visits once, including those with multiple technicians', async () => {
  const {date,agenda}=await dashboard(env,office);
  const board=await getSchedule(env,office,{date});
  const scheduled=[...board.unassigned,...board.techs.flatMap(t=>t.jobs)].filter(j=>j.status!=='canceled');
  assert.ok(agenda.length > 0);
  assert.deepEqual(agenda.map(a=>a.visit_id).sort(),[...new Set(scheduled.map(j=>j.visit_id))].sort());
});

test('Audit: dashboard() isolates tech users from office-only data', async () => {
  const tech = { type: 'user', id: 2, email: 'tech@example.com', name: 'Tech', role: 'tech' };
  const d = await dashboard(env, tech);
  assert.equal(d.agenda, undefined);
  assert.deepEqual(d.pending_jobs, []);
  assert.deepEqual(d.pending_documents, []);
  assert.deepEqual(d.agreements_due, []);
  assert.deepEqual(d.open_invoices, { n: 0, amount: 0, overdue_n: 0, overdue_amount: 0 });
  for (const f of d.flags_due) assert.equal(f.assignee_id, tech.id);
  for (const s of d.suggestions) assert.equal(s.tech_id, tech.id);
});

test('Audit: saveBusiness rejects malformed payloads and business() survives corrupt JSON', async () => {
  for (const bad of [null, undefined, 'str', 123, []]) {
    await assert.rejects(saveBusiness(env, office, bad), { status: 400 });
  }
  const saved = db.prepare("SELECT value FROM settings WHERE key='business_defaults'").get()?.value;
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('business_defaults','{not-json')").run();
  const fallback = await business(env);
  assert.equal(fallback.timeZone, 'America/Phoenix');
  assert.equal(fallback.city, 'Tucson');
  if (saved) db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('business_defaults',?)").run(saved);
});

test('Audit: listJobs keeps tech isolation when team_job_read is off and extra v41 filters are passed', async () => {
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('access_fields',?)").run(JSON.stringify({ team_job_read: false }));
  const tech = { type: 'user', id: 2, email: 'tech@example.com', name: 'Tech', role: 'tech' };
  const res = await listJobs(env, tech, { paged: '1', compact: '1', facets: '1', tech_id: 3, priority: 'high', city: 'Oro Valley' });
  assert.equal(res.items.length, 0);
  assert.equal(res.total, 0);
  assert.equal(res.facets.status.all, 0);
  db.prepare("DELETE FROM settings WHERE key='access_fields'").run();
});
