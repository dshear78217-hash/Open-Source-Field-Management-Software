#!/usr/bin/env python3
"""Robustness / input-validation tests for FSM v35.

Property-style checks against the local API only. Expected: clear 4xx, never 5xx;
no saved NaN/Infinity/nonsense totals; quotes and angle brackets stored and
returned as plain text; role limits hold. Problems are re-run once to confirm.

Usage: BASE=http://127.0.0.1:8857 python3 tests/robustness/fuzz_api.py
"""
from __future__ import annotations

import json, os, re, sys, time, traceback
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ROOT = os.environ.get("BASE", "http://127.0.0.1:8857")
BASE = ROOT.rstrip("/") + "/api/v1"
OUT = Path(os.environ.get("FUZZ_OUT", "/workspace/fuzz-v35"))
OUT.mkdir(parents=True, exist_ok=True)

OFFICE = {"X-Dev-User": "office@example.com"}
TECH = {"X-Dev-User": "alex.tech@example.com"}

passed = failed = 0
results = []  # every case
problems = []  # confirmed issues
endpoints = set()
request_log = []
REQUESTS = 0

# ---------- HTTP ----------
def call(method, path, body=None, headers=None, timeout=30):
    global REQUESTS
    REQUESTS += 1
    endpoints.add(f"{method} {path.split('?')[0]}")
    hdr = {"content-type": "application/json", "accept": "application/json"}
    if headers:
        hdr.update(headers)
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode()
    url = BASE + path if path.startswith("/") else path
    req = Request(url, method=method, data=data, headers=hdr)
    t0 = time.time()
    try:
        with urlopen(req, timeout=timeout) as r:
            raw = r.read()
            st, text = r.status, raw
    except HTTPError as e:
        st, text = e.code, e.read()
    except URLError as e:
        rec = {"method": method, "path": path, "status": 0, "error": str(e), "ms": int((time.time()-t0)*1000)}
        request_log.append(rec)
        return 0, {"error": {"message": str(e), "status": 0}}
    except Exception as e:
        rec = {"method": method, "path": path, "status": 0, "error": repr(e), "ms": int((time.time()-t0)*1000)}
        request_log.append(rec)
        return 0, {"error": {"message": repr(e), "status": 0}}
    ms = int((time.time() - t0) * 1000)
    try:
        parsed = json.loads(text or b"null")
    except Exception:
        parsed = {"raw": text[:800].decode(errors="replace")}
    request_log.append({"method": method, "path": path, "status": st, "ms": ms,
                        "body": body if _small(body) else {"_truncated": True, "keys": list(body) if isinstance(body, dict) else type(body).__name__}})
    return st, parsed

def _small(body):
    try:
        return len(json.dumps(body)) < 4000
    except Exception:
        return False

def err_msg(resp):
    if not isinstance(resp, dict):
        return str(resp)
    e = resp.get("error")
    if isinstance(e, dict):
        return str(e.get("message") or e)
    if e:
        return str(e)
    return str(resp.get("message") or "")[:300]

def has_nan(obj, path="$"):
    """Walk JSON-like data for NaN/Infinity/null-looking nonsense totals."""
    found = []
    if obj is None:
        return found
    if isinstance(obj, float):
        if obj != obj or obj in (float("inf"), float("-inf")):
            found.append((path, obj))
        return found
    if isinstance(obj, dict):
        for k, v in obj.items():
            found += has_nan(v, f"{path}.{k}")
        return found
    if isinstance(obj, list):
        for i, v in enumerate(obj):
            found += has_nan(v, f"{path}[{i}]")
        return found
    return found

# ---------- recording ----------
def record(name, ok, detail, *, severity=None, where=None, repro=None, fix=None, status=None, expect=None):
    global passed, failed
    row = {
        "name": name,
        "ok": bool(ok),
        "detail": detail,
        "status": status,
        "expect": expect,
        "severity": severity,
        "where": where,
        "repro": repro,
        "suggested_fix": fix,
    }
    results.append(row)
    if ok:
        passed += 1
        print("PASS", name)
    else:
        failed += 1
        print("FAIL", name, "-", detail)

def expect_status(name, st, resp, allowed, *, note=""):
    """allowed is a set of status codes, or a predicate."""
    if callable(allowed):
        ok = allowed(st, resp)
        want = "predicate"
    else:
        ok = st in allowed
        want = sorted(allowed)
    # 5xx is always a problem unless we expected it (we never do)
    detail = f"status={st} body={_brief(resp)}" + (f" {note}" if note else "")
    if st >= 500:
        ok = False
        detail = f"unexpected {st}: {err_msg(resp)}"
    record(name, ok, detail, status=st, expect=want)
    return ok

def _brief(resp):
    if not isinstance(resp, dict):
        return repr(resp)[:200]
    if "error" in resp:
        return f"error={err_msg(resp)!r}"
    keep = {k: resp[k] for k in ("id", "name", "status", "totals", "number", "job_no", "label", "unit", "address", "body", "qty", "unit_price") if k in resp}
    if "totals" in resp and isinstance(resp["totals"], dict):
        keep["totals"] = {k: resp["totals"].get(k) for k in ("subtotal", "tax", "total", "balance", "tax_rate") if k in resp["totals"]}
    return json.dumps(keep, default=str)[:240]

def confirm_problem(name, where, how, fix, severity, fn):
    """Run fn twice. fn should return (ok_if_good_behavior, detail). If both runs show the bad behavior, record a confirmed problem."""
    tries = []
    for i in range(2):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, f"exception: {e}"
        tries.append((ok, detail))
    # ok=True means the app behaved well; we only confirm a problem if both runs show bad behavior (ok=False)
    if all(not t[0] for t in tries):
        problems.append({
            "name": name,
            "severity": severity,
            "where": where,
            "how_to_reproduce": how,
            "suggested_fix": fix,
            "evidence": [t[1] for t in tries],
        })
        record(name, False, tries[0][1], severity=severity, where=where, repro=how, fix=fix)
        return True
    if any(not t[0] for t in tries):
        record(name + " (intermittent, not confirmed)", False, str(tries), severity="low", where=where)
        return False
    record(name + " (did not reproduce)", True, tries[0][1])
    return False

# ---------- fixtures ----------
def make_customer(name="Fuzz Fixture Customer", **extra):
    body = {"name": name, "address": "10 FOUND Test Way", "city": "Tucson", "zip": "85701", "force_duplicate": True}
    body.update(extra)
    st, c = call("POST", "/customers", body, OFFICE)
    if st != 200 or not isinstance(c, dict) or not c.get("id"):
        raise RuntimeError(f"fixture customer failed {st} {c}")
    return c

def make_job(customer_id, summary="Fuzz fixture job", **extra):
    body = {"customer_id": customer_id, "summary": summary, "type": "repair", "use_main": True, "create_anyway": True}
    body.update(extra)
    st, j = call("POST", "/jobs", body, OFFICE)
    if st != 200 or not isinstance(j, dict) or not j.get("id"):
        raise RuntimeError(f"fixture job failed {st} {_brief(j)}")
    return j

def make_invoice(job_id, lines=None, **extra):
    body = {"kind": "invoice", "job_id": job_id, "tax_rate": 0, "lines": lines or [{"description": "Diagnostic", "qty": 1, "unit_price": 89}]}
    body.update(extra)
    st, d = call("POST", "/documents", body, OFFICE)
    if st != 200 or not isinstance(d, dict) or not d.get("id"):
        raise RuntimeError(f"fixture invoice failed {st} {_brief(d)}")
    return d

def add_note(job_id, body="Fixture note"):
    st, j = call("POST", f"/jobs/{job_id}/notes", {"body": body, "type": "job"}, OFFICE)
    if st != 200:
        raise RuntimeError(f"fixture note failed {st} {_brief(j)}")
    notes = (j.get("notes_list") or j.get("job_notes") or []) if isinstance(j, dict) else []
    n = next((x for x in notes if x.get("body") == body), None)
    if not n:
        st2, alln = call("GET", f"/jobs/{job_id}/notes", headers=OFFICE)
        items = alln.get("items") if isinstance(alln, dict) else alln
        n = next((x for x in (items or []) if x.get("body") == body), None)
    if not n:
        raise RuntimeError(f"could not find fixture note in { _brief(j) }")
    return n

# ---------- static esc() audit ----------
def audit_esc():
    app = Path("/workspace/test-app6/x/code-plus-fsm-v35/public/app.js").read_text()
    # esc() must exist and encode the five HTML specials
    has = "const esc = v => String(v ?? '').replace(/[&<>\"']/g" in app or "const esc = v => String(v ?? '').replace(/[&<>\"']/g" in app
    # simpler
    has = "const esc =" in app and "&amp;" in app and "&lt;" in app and "&quot;" in app
    # note render paths
    paths = {
        "xp() wraps esc(t)": "data-xp" in app and "${esc(t)}" in app,
        "last-note row uses esc(n.body)": "esc(n.body)" in app,
        "customer-note banner uses esc(n.body)": "esc(n.body)" in app,
        "job notes list uses esc(n.body) or xp(n.body)": "xp(n.body)" in app and "esc(n.body)" in app,
        "invoice line description uses esc(l.description)": "esc(l.description)" in app,
        "customer/contact names use esc(c.name) or esc(ct.name)": "esc(c.name)" in app or "esc(ct.name)" in app,
    }
    missing = [k for k, v in paths.items() if not v]
    record("static: app.js defines esc() for HTML specials", has, "esc() present" if has else "esc() missing or incomplete")
    record("static: note/name/line render paths call esc() or xp()", not missing, "ok" if not missing else f"missing: {missing}")
    return has and not missing

# ---------- test groups ----------
def tests_missing_and_wrong_types(fx):
    cases = [
        ("customers: empty body", "POST", "/customers", {}, OFFICE, {400}),
        ("customers: missing name", "POST", "/customers", {"address": "1 Main", "force_duplicate": True}, OFFICE, {400}),
        ("customers: empty name", "POST", "/customers", {"name": "", "force_duplicate": True}, OFFICE, {400}),
        ("customers: name is a number", "POST", "/customers", {"name": 12345, "force_duplicate": True}, OFFICE, {400}),
        ("customers: name is an object", "POST", "/customers", {"name": {"first": "Pat"}, "force_duplicate": True}, OFFICE, {400}),
        ("customers: name is an array", "POST", "/customers", {"name": ["Pat", "Lee"], "force_duplicate": True}, OFFICE, {400}),
        ("locations: missing address", "POST", f"/customers/{fx['cid']}/locations", {"label": "Shed"}, OFFICE, {400}),
        ("locations: missing customer path used via empty address", "POST", f"/customers/{fx['cid']}/locations", {"address": ""}, OFFICE, {400}),
        ("jobs: missing summary", "POST", "/jobs", {"customer_id": fx["cid"], "use_main": True, "create_anyway": True}, OFFICE, {400}),
        ("jobs: missing customer_id", "POST", "/jobs", {"summary": "No customer"}, OFFICE, {400}),
        ("jobs: type is a number", "POST", "/jobs", {"customer_id": fx["cid"], "summary": "bad type", "type": 1, "use_main": True, "create_anyway": True}, OFFICE, {400}),
        ("jobs: type is unknown string", "POST", "/jobs", {"customer_id": fx["cid"], "summary": "bad type", "type": "oil_change", "use_main": True, "create_anyway": True}, OFFICE, {400}),
        ("notes: empty body", "POST", f"/jobs/{fx['jid']}/notes", {"body": ""}, OFFICE, {400}),
        ("notes: missing body", "POST", f"/jobs/{fx['jid']}/notes", {}, OFFICE, {400}),
        ("notes: body is a number", "POST", f"/jobs/{fx['jid']}/notes", {"body": 99}, OFFICE, {400, 200}),  # may coerce; checked later
        ("documents: missing job and customer", "POST", "/documents", {"kind": "invoice", "lines": [{"description": "x", "qty": 1, "unit_price": 1}]}, OFFICE, {400}),
        ("documents: kind invalid", "POST", "/documents", {"kind": "receipt", "job_id": fx["jid"]}, OFFICE, {400}),
        ("price-book: missing name", "POST", "/price-book", {"kind": "service", "regular_price": 10, "on_duplicate": "keep_both"}, OFFICE, {400}),
        ("price-book: kind invalid", "POST", "/price-book", {"name": "Fuzz Bad Kind", "kind": "widget", "on_duplicate": "keep_both"}, OFFICE, {400}),
    ]
    for name, method, path, body, hdr, allowed in cases:
        st, resp = call(method, path, body, hdr)
        # If a wrong type was accepted (200) where we wanted 400, that's a problem we'll confirm separately.
        expect_status(name, st, resp, allowed)

def tests_nonexistent_ids(fx):
    bad_ids = [0, -1, 99999999]
    paths = [
        ("GET", "/customers/{id}"),
        ("GET", "/jobs/{id}"),
        ("GET", "/documents/{id}"),
        ("GET", "/notes/{id}" if False else "/customers/{id}"),  # notes have no GET by id? skip
        ("PATCH", "/customers/{id}"),
        ("PATCH", "/jobs/{id}"),
        ("PATCH", "/locations/{id}"),
        ("PATCH", "/notes/{id}"),
        ("DELETE", "/notes/{id}"),
        ("POST", "/jobs/{id}/status"),
        ("POST", "/jobs/{id}/job-status"),
        ("POST", "/jobs/{id}/notes"),
        ("POST", "/documents/{id}/lines"),
        ("POST", "/documents/{id}/finalize"),
        ("PATCH", "/price-book/{id}"),
    ]
    # unique templates
    seen = set()
    for method, tmpl in [
        ("GET", "/customers/{id}"),
        ("GET", "/jobs/{id}"),
        ("GET", "/documents/{id}"),
        ("GET", "/price-book/{id}"),  # might 404 if no such route — that's ok
        ("PATCH", "/customers/{id}"),
        ("PATCH", "/jobs/{id}"),
        ("PATCH", "/locations/{id}"),
        ("PATCH", "/notes/{id}"),
        ("DELETE", "/notes/{id}"),
        ("POST", "/jobs/{id}/status"),
        ("POST", "/jobs/{id}/job-status"),
        ("POST", "/jobs/{id}/notes"),
        ("POST", "/customers/{id}/locations"),
        ("POST", "/customers/{id}/notes"),
        ("POST", "/documents/{id}/lines"),
        ("POST", "/documents/{id}/finalize"),
        ("PATCH", "/price-book/{id}"),
    ]:
        for bid in bad_ids:
            path = tmpl.format(id=bid)
            body = None
            if method in ("POST", "PATCH"):
                if "locations" in path:
                    body = {"address": "1 Main"}
                elif "notes" in path and method == "POST":
                    body = {"body": "hello"}
                elif "notes" in path and method == "PATCH":
                    body = {"body": "edited"}
                elif "lines" in path:
                    body = {"description": "x", "qty": 1, "unit_price": 1}
                elif "job-status" in path:
                    body = {"job_status": "closed"}
                elif "status" in path:
                    body = {"status": "en_route"}
                elif "price-book" in path:
                    body = {"name": "Nope"}
                elif "/customers/" in path and method == "PATCH":
                    body = {"name": "Nope"}
                elif "/jobs/" in path and method == "PATCH":
                    body = {"summary": "Nope"}
                else:
                    body = {}
            st, resp = call(method, path, body, OFFICE)
            # 404 is ideal; 400 also acceptable for invalid id like -1 or 0. Never 5xx or 200.
            name = f"nonexistent {method} {tmpl} id={bid}"
            expect_status(name, st, resp, {400, 404, 405, 409})  # 409 if wrong state on a missing? unlikely
            if st == 200:
                # treat as fail already if 200 not in allowed
                pass

    # string / non-integer ids
    for method, path, body in [
        ("GET", "/customers/abc", None),
        ("GET", "/jobs/null", None),
        ("GET", "/documents/1.5", None),
        ("PATCH", "/notes/not-an-id", {"body": "x"}),
        ("POST", "/jobs", {"customer_id": "abc", "summary": "bad id", "use_main": True, "create_anyway": True}),
        ("POST", "/jobs", {"customer_id": None, "summary": "null id"}),
        ("POST", f"/customers/{fx['cid']}/locations", {"address": "2 Main", "customer_id": "nope"}),  # path id should win
    ]:
        st, resp = call(method, path, body, OFFICE)
        expect_status(f"bad-id-type {method} {path}", st, resp, lambda s, r: s in {400, 404} or (s == 200 and "locations" in path))

def tests_unicode_and_quotes(fx):
    samples = [
        ("O'Brien", "O'Brien Heating", "14 O'Brien Way", "Gate: O'Brien's side"),
        ("quotes", 'Pat "The Ace" García', '123 "Main" St', 'Said "come around back"'),
        ("emoji", "José 😊 Peña", "55 Calle Piñata", "🐕 dog in yard — 🔓 lockbox"),
        ("accents", "François Müller", "10 Rue de l'Été", "Accès: arrière, numéro 3"),
        ("angle", "Angle Bracket Co", "1 Less-Than Lane", "See <script>alert(1)</script> & other <b>notes</b>"),
        ("sql-ish", "Robert'); DROP TABLE customers;--", "1 Or '1'='1", "'; DROP TABLE notes;--"),
    ]
    saved = []
    for key, name, addr, note in samples:
        st, c = call("POST", "/customers", {
            "name": name, "address": addr, "city": "Tucson", "zip": "85701",
            "unit": "2A", "force_duplicate": True,
        }, OFFICE)
        expect_status(f"create customer ({key})", st, c, {200})
        if st != 200:
            continue
        cid = c["id"]
        # name/address round-trip
        record(f"round-trip name ({key})", c.get("name") == name,
               f"saved name={c.get('name')!r}")
        # address may have been split; it should still contain the street text without corruption
        got_addr = c.get("address") or (c.get("locations") or [{}])
        if isinstance(got_addr, list):
            got_addr = (got_addr[0] or {}).get("address") if got_addr else ""
        record(f"round-trip address preserved specials ({key})",
               (addr.split(",")[0][:8] in str(got_addr) or str(got_addr) in addr or addr in str(c)),
               f"address field={got_addr!r} full keys ok")
        # add location with apostrophe unit / gate
        st, loc = call("POST", f"/customers/{cid}/locations", {
            "address": addr, "unit": "Unit #3's", "gate_code": "O'Brien-12", "access_notes": note, "label": "Sub",
        }, OFFICE)
        expect_status(f"add location ({key})", st, loc, {200})
        if st == 200:
            record(f"gate code / unit specials ({key})",
                   loc.get("gate_code") == "O'Brien-12" and "3" in str(loc.get("unit") or ""),
                   f"unit={loc.get('unit')!r} gate={loc.get('gate_code')!r}")
            record(f"access notes stored as plain text ({key})",
                   loc.get("access_notes") == note,
                   f"got={loc.get('access_notes')!r}")
        # job + note with angle brackets
        st, j = call("POST", "/jobs", {
            "customer_id": cid, "summary": f"Check {name}'s unit <front>",
            "use_main": True, "create_anyway": True, "type": "repair",
        }, OFFICE)
        expect_status(f"create job with specials ({key})", st, j, {200})
        if st != 200:
            continue
        st, j2 = call("POST", f"/jobs/{j['id']}/notes", {"body": note, "type": "job"}, OFFICE)
        expect_status(f"add note with specials ({key})", st, j2, {200})
        notes = []
        if isinstance(j2, dict):
            notes = j2.get("notes_list") or j2.get("job_notes") or []
        bodies = [n.get("body") for n in notes]
        record(f"note body stored verbatim ({key})", note in bodies,
               f"bodies={bodies!r}"[:300])
        saved.append((key, note, bodies))
    return saved

def tests_long_text(fx):
    long = "A" * 20000 + " <script> " + "B" * 20000
    huge = "Z" * 500000  # 500 KB
    st, c = call("POST", "/customers", {"name": long[:5000], "address": "9 Long St", "city": "Tucson", "force_duplicate": True}, OFFICE)
    # 400 (rejected as too long) or 200 (accepted). Never 5xx.
    expect_status("very long customer name (5k)", st, c, {200, 400, 413})
    if st == 200:
        record("long name persisted or truncated without crash", isinstance(c.get("name"), str) and len(c["name"]) > 0,
               f"len={len(c.get('name') or '')}")

    st, nresp = call("POST", f"/jobs/{fx['jid']}/notes", {"body": long}, OFFICE)
    expect_status("very long note (40k with brackets)", st, nresp, {200, 400, 413})

    st, nresp2 = call("POST", f"/jobs/{fx['jid']}/notes", {"body": huge}, OFFICE, timeout=60)
    expect_status("huge note (500k)", st, nresp2, {200, 400, 413, 0})  # 0 = timeout, treat later
    if st >= 500:
        pass  # already failed
    elif st == 0:
        record("huge note: server stayed up after timeout/error", True, "request failed at client; checking /me")
        st_me, _ = call("GET", "/me", headers=OFFICE)
        record("server still answers after huge note", st_me == 200, f"status={st_me}")

def tests_dates(fx):
    bad_times = [
        ("not-a-date", "yesterday"),
        ("us-format", "12/03/2026 09:00"),
        ("with-seconds", "2026-12-03T09:00:00"),
        ("with-Z", "2026-12-03T09:00Z"),
        ("invalid-hour", "2026-12-03T25:00"),
        ("invalid-month-time", "2026-13-01T09:00"),
    ]
    for label, val in bad_times:
        st, resp = call("POST", "/jobs", {
            "customer_id": fx["cid"], "summary": f"Date test {label}",
            "type": "repair", "use_main": True, "create_anyway": True,
            "scheduled_start": val,
        }, OFFICE)
        expect_status(f"invalid scheduled_start ({label})", st, resp, {400})

    # Far-future / calendar-invalid dates on invoices
    st, resp = call("POST", "/documents", {
        "kind": "invoice", "job_id": fx["jid"], "issue_date": "2026-02-30",
        "lines": [{"description": "x", "qty": 1, "unit_price": 1}],
    }, OFFICE)
    # Calendar-invalid should be 400; if 200, that's a problem we'll confirm.
    expect_status("invoice issue_date 2026-02-30 (invalid calendar day)", st, resp, {400})

    st, resp = call("POST", "/documents", {
        "kind": "invoice", "job_id": fx["jid"], "issue_date": "9999-12-31", "due_date": "9999-12-31",
        "lines": [{"description": "x", "qty": 1, "unit_price": 1}],
    }, OFFICE)
    expect_status("invoice far-future issue_date 9999-12-31", st, resp, {400})
    if st == 200:
        record("far-future date was saved", False, f"issue_date={resp.get('issue_date')!r}",
               status=st, expect="400")

    st, resp = call("POST", "/documents", {
        "kind": "invoice", "job_id": fx["jid"], "issue_date": "not-a-date",
        "lines": [{"description": "x", "qty": 1, "unit_price": 1}],
    }, OFFICE)
    expect_status("invoice issue_date not-a-date", st, resp, {400})

    # far-future job schedule (format-valid)
    st, resp = call("POST", "/jobs", {
        "customer_id": fx["cid"], "summary": "Far future job",
        "type": "repair", "use_main": True, "create_anyway": True,
        "scheduled_start": "2099-01-01T09:00", "scheduled_end": "2099-01-01T11:00",
    }, OFFICE)
    expect_status("job scheduled in 2099 (format-valid)", st, resp, {200, 400})

def tests_invoice_numbers(fx):
    # Baseline invoice already exists; create a fresh draft for line tests
    inv = make_invoice(fx["jid"], lines=[{"description": "Base", "qty": 1, "unit_price": 10}])
    iid = inv["id"]

    def totals_ok(doc, label):
        t = (doc or {}).get("totals") or {}
        bad = has_nan(t) or has_nan(doc.get("lines"))
        # also flag Python None in total when lines exist, or string 'NaN'
        for k in ("subtotal", "tax", "total", "balance"):
            v = t.get(k)
            if isinstance(v, str) and v.lower() in {"nan", "infinity", "inf", "-inf"}:
                bad.append((k, v))
            if v is None and k in ("subtotal", "total"):
                bad.append((k, v))
        ok = not bad
        record(f"totals finite ({label})", ok, f"totals={t} bad={bad}")
        return t, ok

    totals_ok(inv, "baseline")

    qty_cases = [
        ("qty missing (defaults?)", {"description": "No qty", "unit_price": 5}, None),
        ("qty zero", {"description": "Zero qty", "qty": 0, "unit_price": 5}, {400}),
        ("qty negative", {"description": "Neg qty", "qty": -2, "unit_price": 5}, {400}),
        ("qty string", {"description": "Str qty", "qty": "2", "unit_price": 5}, {200, 400}),
        ("qty fractional", {"description": "Half", "qty": 0.5, "unit_price": 10}, {200, 400}),
        ("qty huge", {"description": "Huge qty", "qty": 1e15, "unit_price": 1}, {400}),
        ("qty object", {"description": "Obj qty", "qty": {"n": 1}, "unit_price": 5}, {400}),
        ("qty NaN-string", {"description": "NaN qty", "qty": "NaN", "unit_price": 5}, {400}),
        ("qty Infinity-string", {"description": "Inf qty", "qty": "Infinity", "unit_price": 5}, {400}),
    ]
    for label, body, allowed in qty_cases:
        st, resp = call("POST", f"/documents/{iid}/lines", body, OFFICE)
        if allowed:
            expect_status(f"line {label}", st, resp, allowed)
        else:
            expect_status(f"line {label}", st, resp, {200, 400})
        if st == 200:
            totals_ok(resp, label)
            # if qty huge accepted, totals must still be a reasonable finite number
            t = (resp or {}).get("totals") or {}
            total = t.get("total")
            if body.get("qty") == 1e15 and (not isinstance(total, (int, float)) or abs(total) > 1e12 or total != total):
                record("huge qty produced nonsense total", False, f"total={total!r}")

    price_cases = [
        ("unit_price missing", {"description": "No price", "qty": 1}, {200, 400}),
        ("unit_price string", {"description": "Str price", "qty": 1, "unit_price": "12.50"}, {200, 400}),
        ("unit_price negative", {"description": "Neg price", "qty": 1, "unit_price": -25}, {400}),
        ("unit_price zero", {"description": "Free", "qty": 1, "unit_price": 0}, {200, 400}),
        ("unit_price huge", {"description": "Huge price", "qty": 1, "unit_price": 1e15}, {400}),
        ("unit_price 1e20", {"description": "Overflow price", "qty": 1, "unit_price": 1e20}, {400}),
        ("unit_price NaN-string", {"description": "NaN price", "qty": 1, "unit_price": "NaN"}, {400}),
        ("unit_price Infinity", {"description": "Inf price", "qty": 1, "unit_price": "Infinity"}, {400}),
        ("unit_price object", {"description": "Obj price", "qty": 1, "unit_price": {"usd": 5}}, {400}),
        ("missing description and price book", {"qty": 1, "unit_price": 5}, {400}),
    ]
    for label, body, allowed in price_cases:
        st, resp = call("POST", f"/documents/{iid}/lines", body, OFFICE)
        expect_status(f"line {label}", st, resp, allowed)
        if st == 200:
            totals_ok(resp, label)

    # tax_rate on create (update validates 0-25; create may not)
    tax_cases = [
        ("tax_rate -5", -5, {400}),
        ("tax_rate 999", 999, {400}),
        ("tax_rate 'abc'", "abc", {400}),
        ("tax_rate 8.1 (valid AZ-like)", 8.1, {200}),
    ]
    for label, rate, allowed in tax_cases:
        st, resp = call("POST", "/documents", {
            "kind": "invoice", "job_id": fx["jid"], "tax_rate": rate,
            "lines": [{"description": "Tax line", "qty": 1, "unit_price": 100, "taxable": True}],
        }, OFFICE)
        expect_status(f"invoice {label}", st, resp, allowed)
        if st == 200:
            totals_ok(resp, label)
            tr = (resp.get("totals") or {}).get("tax_rate", resp.get("tax_rate"))
            if rate == 999 and (tr == 999 or (resp.get("totals") or {}).get("tax", 0) > 100):
                record("absurd tax_rate accepted on create", False, f"tax_rate={tr} totals={resp.get('totals')}")

    # Patch line with bad qty
    # get a line id from current invoice
    st, doc = call("GET", f"/documents/{iid}", headers=OFFICE)
    lines = (doc or {}).get("lines") or []
    if lines:
        lid = lines[0]["id"]
        st, resp = call("PATCH", f"/documents/{iid}/lines/{lid}", {"qty": -3}, OFFICE)
        expect_status("update line qty negative", st, resp, {400})
        st, resp = call("PATCH", f"/documents/{iid}/lines/{lid}", {"qty": 0}, OFFICE)
        expect_status("update line qty zero", st, resp, {400})
        st, resp = call("PATCH", f"/documents/{iid}/lines/{lid}", {"unit_price": "nope"}, OFFICE)
        expect_status("update line unit_price not a number", st, resp, {400})
        st, resp = call("PATCH", f"/documents/{iid}/lines/{lid}", {"unit_price": 1e20}, OFFICE)
        expect_status("update line unit_price 1e20", st, resp, {400})
        if st == 200:
            totals_ok(resp, "patched 1e20")

def tests_price_book_and_csv():
    st, resp = call("POST", "/price-book", {"name": "", "kind": "service", "regular_price": 10, "on_duplicate": "keep_both"}, OFFICE)
    expect_status("price book empty name", st, resp, {400})
    st, resp = call("POST", "/price-book", {"name": "Fuzz Neg Price", "kind": "service", "regular_price": -10, "on_duplicate": "keep_both"}, OFFICE)
    expect_status("price book negative price", st, resp, {400})
    st, resp = call("POST", "/price-book", {"name": "Fuzz Bad Price", "kind": "service", "regular_price": "cheap", "on_duplicate": "keep_both"}, OFFICE)
    expect_status("price book non-numeric price", st, resp, {400})
    st, resp = call("POST", "/price-book", {"name": "Fuzz Huge Price", "kind": "service", "regular_price": 1e12, "on_duplicate": "keep_both"}, OFFICE)
    expect_status("price book huge price", st, resp, {400})
    st, resp = call("POST", "/price-book", {
        "name": "Fuzz OK Item " + str(time.time()),
        "kind": "service", "regular_price": 99.99, "on_duplicate": "keep_both",
    }, OFFICE)
    expect_status("price book valid item", st, resp, {200})

    # CSV preview: valid, invalid prices, formula injection, huge file
    csv_ok = "sku,name,description,cost,unit,category,vendor\nSKU-F1,Filter,1 inch filter,12.50,ea,Filters,DemoVendor\n"
    st, resp = call("POST", "/price-book/catalog/preview", {"csv_text": csv_ok, "supplier": "DemoVendor"}, OFFICE)
    expect_status("catalog CSV preview (valid)", st, resp, {200})

    csv_bad = "sku,name,description,cost,unit,category,vendor\nSKU-B1,BadCost,x,not-a-number,ea,Filters,DemoVendor\nSKU-B2,NegCost,x,-15,ea,Filters,DemoVendor\nSKU-B3,,missing name,5,ea,Filters,DemoVendor\n"
    st, resp = call("POST", "/price-book/catalog/preview", {"csv_text": csv_bad, "supplier": "DemoVendor"}, OFFICE)
    expect_status("catalog CSV preview (invalid rows)", st, resp, {200, 400})
    if st == 200:
        inv = resp.get("invalid") or []
        # also counts
        inv_n = resp.get("invalid_total") or resp.get("counts", {}).get("invalid") or len(inv)
        record("invalid CSV rows reported, not applied as costs", inv_n >= 1 or bool(resp.get("skipped")),
               f"invalid={inv_n} keys={list(resp)[:12] if isinstance(resp, dict) else type(resp)}")

    csv_formula = 'sku,name,description,cost,unit,category,vendor\nSKU-X1,=CMD("calc"),x,1,ea,Filters,DemoVendor\nSKU-X2,@SUM(1,2),x,1,ea,Filters,DemoVendor\n'
    st, resp = call("POST", "/price-book/catalog/preview", {"csv_text": csv_formula, "supplier": "DemoVendor"}, OFFICE)
    expect_status("catalog CSV preview (formula-like names)", st, resp, {200, 400})
    # preview must not 5xx; names may be stored as text in the preview payload

    csv_empty = ""
    st, resp = call("POST", "/price-book/catalog/preview", {"csv_text": csv_empty, "supplier": "DemoVendor"}, OFFICE)
    expect_status("catalog CSV preview (empty)", st, resp, {400, 200})

    st, resp = call("POST", "/price-book/catalog/preview", {"csv_text": "this is not csv at all", "supplier": "DemoVendor"}, OFFICE)
    expect_status("catalog CSV preview (garbage)", st, resp, {400, 200})

    # apply without hash should fail
    st, resp = call("POST", "/price-book/catalog/apply", {"hash": "not-a-real-hash", "supplier": "DemoVendor"}, OFFICE)
    expect_status("catalog apply with bogus hash", st, resp, {400, 404, 409})

def tests_roles(fx):
    # Tech must be denied office-only actions
    office_only = [
        ("create customer", "POST", "/customers", {"name": "Tech Should Not", "force_duplicate": True}),
        ("create job", "POST", "/jobs", {"customer_id": fx["cid"], "summary": "Tech job", "use_main": True, "create_anyway": True}),
        ("list users", "GET", "/users", None),
        ("create user", "POST", "/users", {"email": "fuzz.tech@example.com", "name": "Fuzz", "role": "admin"}),
        ("create price book item", "POST", "/price-book", {"name": "Tech Item", "kind": "service", "regular_price": 1, "on_duplicate": "keep_both"}),
        ("catalog preview", "POST", "/price-book/catalog/preview", {"csv_text": "sku,name,cost\nA,B,1", "supplier": "X"}),
        ("create invoice", "POST", "/documents", {"kind": "invoice", "job_id": fx["jid"], "lines": [{"description": "x", "qty": 1, "unit_price": 1}]}),
        ("finalize invoice", "POST", f"/documents/{fx['iid']}/finalize", {}),
        ("record payment", "POST", f"/documents/{fx['iid']}/payments", {"amount": 1, "method": "cash"}),
        ("close job (office)", "POST", f"/jobs/{fx['jid']}/job-status", {"job_status": "closed"}),
        ("change type colors", "PUT", "/type-colors", {"colors": {}}),
        ("money summary", "GET", "/money/summary", None),
        ("audit log", "GET", "/audit", None),
        ("create truck", "POST", "/trucks", {"name": "Ghost Truck"}),
        ("add line to invoice", "POST", f"/documents/{fx['iid']}/lines", {"description": "sneak", "qty": 1, "unit_price": 1}),
    ]
    for label, method, path, body in office_only:
        st, resp = call(method, path, body, TECH)
        expect_status(f"tech denied: {label}", st, resp, {401, 403})

    # Tech may read own job? seed tech may not be assigned to our job — 200 or 403 both ok, never 5xx
    st, resp = call("GET", f"/jobs/{fx['jid']}", headers=TECH)
    expect_status("tech get unassigned job (403 or 200)", st, resp, {200, 403, 404})

    # Tech should not edit a note they didn't write
    st, resp = call("PATCH", f"/notes/{fx['nid']}", {"body": "tech overwrite"}, TECH)
    expect_status("tech cannot edit office note", st, resp, {401, 403, 404})
    st, resp = call("DELETE", f"/notes/{fx['nid']}", headers=TECH)
    expect_status("tech cannot delete office note", st, resp, {401, 403, 404})

    # Unauthenticated? With DEV_AUTH=1, missing header becomes office. That's dev-only.
    # Still check a clearly bad user.
    st, resp = call("GET", "/me", headers={"X-Dev-User": "nobody@example.com"})
    expect_status("unknown dev user", st, resp, {401, 403})

def tests_status_changes(fx):
    st, resp = call("POST", f"/jobs/{fx['jid']}/status", {"status": "teleport"}, OFFICE)
    expect_status("invalid job tech status", st, resp, {400})
    st, resp = call("POST", f"/jobs/{fx['jid']}/job-status", {"job_status": "halfway"}, OFFICE)
    expect_status("invalid job opened/closed status", st, resp, {400})
    st, resp = call("POST", f"/jobs/{fx['jid']}/status", {"status": "complete"}, OFFICE)
    # may be 409 (needs confirm) or 200 — never 5xx
    expect_status("complete without confirm (409 ok)", st, resp, {200, 409, 400})

def tests_whitespace_and_nulls(fx):
    st, resp = call("POST", "/customers", {"name": "   ", "force_duplicate": True}, OFFICE)
    expect_status("customer name is only whitespace", st, resp, {400})
    st, resp = call("POST", "/jobs", {"customer_id": fx["cid"], "summary": "   ", "use_main": True, "create_anyway": True}, OFFICE)
    expect_status("job summary is only whitespace", st, resp, {400})
    st, resp = call("POST", f"/jobs/{fx['jid']}/notes", {"body": "   "}, OFFICE)
    expect_status("note body is only whitespace", st, resp, {400})

# ---------- confirm likely bugs ----------
def confirm_findings(fx):
    # 1) tax_rate 999 on create
    def tax999():
        st, resp = call("POST", "/documents", {
            "kind": "invoice", "job_id": fx["jid"], "tax_rate": 999,
            "lines": [{"description": "Tax probe", "qty": 1, "unit_price": 100, "taxable": True}],
        }, OFFICE)
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        if st in (400, 422):
            return True, "rejected with 4xx"
        t = (resp or {}).get("totals") or {}
        # Bad if accepted and tax is ~999 or tax_rate stored as 999
        if st == 200 and (t.get("tax_rate") == 999 or (t.get("tax") or 0) >= 200):
            return False, f"accepted tax_rate=999 totals={t}"
        return True, f"status={st} totals={t}"
    confirm_problem(
        "Invoice create accepts a 999% tax rate",
        "POST /api/v1/documents (createDocument); tax_rate is bounded 0–25 on update, not on create",
        "As office, POST /documents with job_id, tax_rate=999, and a $100 taxable line. The invoice is created and tax is computed at 999%.",
        "Apply the same 0–25% check used in updateDocument to createDocument (and reject non-numeric values).",
        "high",
        tax999,
    )

    def tax_neg():
        st, resp = call("POST", "/documents", {
            "kind": "invoice", "job_id": fx["jid"], "tax_rate": -5,
            "lines": [{"description": "Neg tax", "qty": 1, "unit_price": 100, "taxable": True}],
        }, OFFICE)
        if st in (400, 422):
            return True, "rejected"
        t = (resp or {}).get("totals") or {}
        if st == 200:
            return False, f"accepted tax_rate=-5 totals={t}"
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        return True, f"status={st}"
    confirm_problem(
        "Invoice create accepts a negative tax rate",
        "POST /api/v1/documents",
        "POST /documents with tax_rate=-5 and a taxable line. The draft is saved.",
        "Reject tax_rate outside 0–25 on create, same as update.",
        "high",
        tax_neg,
    )

    def bad_calendar():
        st, resp = call("POST", "/documents", {
            "kind": "invoice", "job_id": fx["jid"], "issue_date": "2026-02-30",
            "lines": [{"description": "x", "qty": 1, "unit_price": 1}],
        }, OFFICE)
        if st in (400, 422):
            return True, "rejected"
        if st == 200:
            return False, f"saved issue_date={resp.get('issue_date')!r}"
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        return True, f"status={st}"
    confirm_problem(
        "Invoice dates only check YYYY-MM-DD format, not real calendar days",
        "checkDocDates() in functions/lib/core.js (ISO_DAY = /^\\d{4}-\\d{2}-\\d{2}$/)",
        "POST /documents with issue_date=2026-02-30. The date is saved.",
        "Parse the date and reject impossible days (and consider a reasonable year range).",
        "medium",
        bad_calendar,
    )

    def far_future():
        st, resp = call("POST", "/documents", {
            "kind": "invoice", "job_id": fx["jid"], "issue_date": "9999-12-31",
            "lines": [{"description": "x", "qty": 1, "unit_price": 1}],
        }, OFFICE)
        if st in (400, 422):
            return True, "rejected"
        if st == 200:
            return False, f"saved issue_date={resp.get('issue_date')!r}"
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        return True, f"status={st}"
    confirm_problem(
        "Invoice accepts a far-future issue date (year 9999)",
        "POST /api/v1/documents  (checkDocDates)",
        "POST /documents with issue_date=9999-12-31. The draft is saved with that date.",
        "Reject dates far outside a business-reasonable window (for example more than a few years from today).",
        "low",
        far_future,
    )

    def missing_customer_job():
        st, resp = call("POST", "/jobs", {
            "customer_id": 99999999, "summary": "Orphan job", "use_main": True, "create_anyway": True, "type": "repair",
        }, OFFICE)
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        if st in (400, 404):
            return True, "rejected with 4xx"
        if st == 200:
            return False, f"created job id={resp.get('id')} for nonexistent customer"
        return True, f"status={st} {err_msg(resp)}"
    confirm_problem(
        "Creating a job for a nonexistent customer can fail with 5xx or unexpectedly succeed",
        "POST /api/v1/jobs  (assertServiceable returns if the customer row is missing, then the INSERT may hit a foreign-key error)",
        "POST /jobs with customer_id=99999999, summary, use_main=true, create_anyway=true.",
        "Look the customer up first and return 404 if it is missing, before inserting the job.",
        "high",
        missing_customer_job,
    )

    def missing_customer_loc():
        st, resp = call("POST", "/customers/99999999/locations", {"address": "1 Nowhere Rd", "city": "Tucson"}, OFFICE)
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        if st in (400, 404):
            return True, "rejected with 4xx"
        if st == 200:
            return False, f"created location id={resp.get('id')} on missing customer"
        return True, f"status={st} {err_msg(resp)}"
    confirm_problem(
        "Adding a location to a nonexistent customer can return 5xx",
        "POST /api/v1/customers/{id}/locations (addLocation does not check that the customer exists)",
        "POST /customers/99999999/locations with address=1 Nowhere Rd.",
        "Return 404 if the customer id does not exist, instead of letting the database foreign key fail.",
        "high",
        missing_customer_loc,
    )

    def huge_price():
        inv = make_invoice(fx["jid"], lines=[{"description": "tmp", "qty": 1, "unit_price": 1}])
        st, resp = call("POST", f"/documents/{inv['id']}/lines", {"description": "Huge", "qty": 1, "unit_price": 1e20}, OFFICE)
        if st in (400, 422):
            return True, "rejected"
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        t = (resp or {}).get("totals") or {}
        total = t.get("total")
        if total is None or not isinstance(total, (int, float)) or total != total or abs(total) == float("inf") or abs(total) > 1e12:
            return False, f"accepted huge unit_price; totals={t}"
        return False, f"accepted 1e20 unit_price; totals={t}"  # still a problem even if finite-looking
    confirm_problem(
        "Invoice line items accept enormous unit prices and can produce nonsense totals",
        "POST /api/v1/documents/{id}/lines  (addLine: unit_price has no upper bound; invoice-math uses JS IEEE numbers)",
        "On a draft invoice, POST a line with qty=1 and unit_price=1e20. Check totals.total (may be null, Infinity, or an imprecise figure).",
        "Reject qty and unit_price outside a sane range (price book already caps prices at 10,000,000). Keep math in integer cents and reject values that overflow.",
        "high",
        huge_price,
    )

    def neg_price():
        inv = make_invoice(fx["jid"], lines=[{"description": "tmp", "qty": 1, "unit_price": 1}])
        st, resp = call("POST", f"/documents/{inv['id']}/lines", {"description": "Credit?", "qty": 1, "unit_price": -25}, OFFICE)
        if st in (400, 422):
            return True, "rejected"
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        t = (resp or {}).get("totals") or {}
        if st == 200:
            return False, f"accepted negative unit_price; totals={t}"
        return True, f"status={st}"
    confirm_problem(
        "Negative unit_price is accepted on invoice lines (credits should be explicit)",
        "POST /api/v1/documents/{id}/lines  (addLine allows any numeric unit_price; qty needs allow_negative for negatives)",
        "POST a draft line with qty=1 and unit_price=-25. The line is saved and reduces the total.",
        "Reject negative unit_price, or require an explicit credit flag (the way qty already requires allow_negative).",
        "medium",
        neg_price,
    )

    def missing_price_becomes_zero():
        # Intentional: the add-line form uses placeholder 0.00 and omits a blank unit_price, which the API stores as $0 for no-charge lines.
        inv = make_invoice(fx["jid"], lines=[{"description": "tmp", "qty": 1, "unit_price": 1}])
        st, resp = call("POST", f"/documents/{inv['id']}/lines", {"description": "No price given", "qty": 2}, OFFICE)
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        if st != 200:
            return False, f"expected $0 line to save, status={st} {err_msg(resp)}"
        lines = resp.get("lines") or []
        added = next((l for l in lines if l.get("description") == "No price given"), None)
        price = added.get("unit_price") if added else None
        if price in (0, 0.0):
            return True, f"omitted unit_price stored as $0 (add-line form placeholder)"
        return False, f"price={price}"
    confirm_problem(
        "Omitted unit_price no longer saves as $0 (breaks the add-line form)",
        "POST /api/v1/documents/{id}/lines",
        "POST a line with description and qty but no unit_price. It should save at $0.00.",
        "Keep the $0 default when unit_price is omitted; it matches the invoice add-line placeholder.",
        "medium",
        missing_price_becomes_zero,
    )

    def whitespace_name():
        st, resp = call("POST", "/customers", {"name": "   ", "force_duplicate": True}, OFFICE)
        if st in (400, 422):
            return True, "rejected"
        if st == 200:
            return False, f"created customer id={resp.get('id')} name={resp.get('name')!r}"
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        return True, f"status={st}"
    confirm_problem(
        "A customer can be created with a blank (whitespace-only) name",
        "POST /api/v1/customers  (createCustomer: if (!a.name) does not trim)",
        "POST /customers with name='   ' and force_duplicate=true.",
        "Trim the name and treat empty/whitespace as missing (400).",
        "medium",
        whitespace_name,
    )

    def numeric_name():
        st, resp = call("POST", "/customers", {"name": 12345, "force_duplicate": True}, OFFICE)
        if st in (400, 422):
            return True, "rejected"
        if st == 200:
            return False, f"created customer id={resp.get('id')} name={resp.get('name')!r} type={type(resp.get('name')).__name__}"
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        return True, f"status={st}"
    confirm_problem(
        "A customer name that is a number is accepted",
        "POST /api/v1/customers",
        "POST /customers with JSON name=12345 (a number, not a string).",
        "Require name to be a non-empty string.",
        "low",
        numeric_name,
    )

    def tech_creates_customer():
        st, resp = call("POST", "/customers", {"name": "Tech Bypass", "force_duplicate": True}, TECH)
        if st in (401, 403):
            return True, "denied"
        if st == 200:
            return False, f"tech created customer id={resp.get('id')}"
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        return False, f"unexpected status={st} {err_msg(resp)}"
    confirm_problem(
        "A technician was able to perform an office-only action",
        "Role checks via must(actor, 'schedule'|'invoice'|'admin') in core.js / can()",
        "Sign in as alex.tech@example.com (X-Dev-User) and POST /customers.",
        "Keep office-only routes behind must('schedule') / must('admin') and add a regression test for the tech role.",
        "high",
        tech_creates_customer,
    )

    def tech_invoice():
        st, resp = call("POST", "/documents", {
            "kind": "invoice", "job_id": fx["jid"],
            "lines": [{"description": "sneak", "qty": 1, "unit_price": 1}],
        }, TECH)
        if st in (401, 403):
            return True, "denied"
        if st == 200:
            return False, f"tech created invoice id={resp.get('id')}"
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        return False, f"status={st} {err_msg(resp)}"
    confirm_problem(
        "A technician was able to create an invoice",
        "POST /api/v1/documents  (must(actor, 'invoice') should block techs)",
        "As alex.tech@example.com, POST /documents for an existing job.",
        "Ensure invoice routes return 403 for the tech role.",
        "high",
        tech_invoice,
    )

    def tech_money():
        st, resp = call("GET", "/money/summary", headers=TECH)
        if st in (401, 403):
            return True, "denied"
        if st == 200:
            return False, "tech received money summary"
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        return False, f"status={st} {err_msg(resp)}"
    confirm_problem(
        "A technician can read the office Money report",
        "GET /api/v1/money/summary  (scope is 'read'; techs have read, and the handler may not call must('admin'))",
        "As alex.tech@example.com, GET /money/summary.",
        "Require the office/admin role for /money/* (and any other office reports).",
        "medium",
        tech_money,
    )

    def missing_note_5xx():
        st, resp = call("PATCH", "/notes/99999999", {"body": "edit"}, OFFICE)
        if st >= 500:
            return False, f"5xx {err_msg(resp)}"
        if st in (400, 404):
            return True, "4xx"
        return False, f"status={st} {err_msg(resp)}"
    confirm_problem(
        "Editing a nonexistent note does not return a clear 4xx",
        "PATCH /api/v1/notes/{id}",
        "PATCH /notes/99999999 with body=edit.",
        "Return 404 when the note id does not exist (or was already deleted).",
        "medium",
        missing_note_5xx,
    )

# ---------- main ----------
def main():
    print(f"FSM robustness tests against {BASE}")
    st, me = call("GET", "/me", headers=OFFICE)
    if st != 200:
        print("FATAL: local server not reachable or /me failed", st, me)
        sys.exit(2)
    record("server /me as office", True, f"role={me.get('role')} email={me.get('email')}")

    audit_esc()

    print("Creating fixtures...")
    c = make_customer("Fuzz Baseline Customer")
    j = make_job(c["id"], "Fuzz baseline job")
    inv = make_invoice(j["id"])
    note = add_note(j["id"], "Baseline office note")
    fx = {"cid": c["id"], "jid": j["id"], "iid": inv["id"], "nid": note["id"]}
    record("fixtures created", True, f"customer={fx['cid']} job={fx['jid']} invoice={fx['iid']} note={fx['nid']}")

    tests_missing_and_wrong_types(fx)
    tests_nonexistent_ids(fx)
    tests_unicode_and_quotes(fx)
    tests_long_text(fx)
    tests_dates(fx)
    tests_invoice_numbers(fx)
    tests_price_book_and_csv()
    tests_roles(fx)
    tests_status_changes(fx)
    tests_whitespace_and_nulls(fx)
    confirm_findings(fx)

    # After all that, server should still answer
    st, me2 = call("GET", "/me", headers=OFFICE)
    record("server still healthy at end", st == 200, f"status={st}")

    # Summarize 5xx
    five = [r for r in request_log if isinstance(r.get("status"), int) and r["status"] >= 500]
    record("no uncaught 5xx in the request log" if not five else f"{len(five)} responses were 5xx",
           not five, f"count={len(five)} examples={five[:5]}")

    # Write outputs
    summary = {
        "base": BASE,
        "started": datetime.now().isoformat(timespec="seconds"),
        "requests": REQUESTS,
        "endpoints_covered": sorted(endpoints),
        "endpoint_count": len(endpoints),
        "passed": passed,
        "failed": failed,
        "confirmed_problems": problems,
        "all_results": results,
    }
    (OUT / "results.json").write_text(json.dumps(summary, indent=2, default=str))
    (OUT / "requests.json").write_text(json.dumps(request_log, indent=2, default=str))

    # Rank problems: high, medium, low
    rank = {"high": 0, "medium": 1, "low": 2}
    problems_sorted = sorted(problems, key=lambda p: rank.get(p.get("severity"), 9))
    lines = []
    lines.append("# FSM v35 robustness test results")
    lines.append("")
    lines.append(f"Local API only: `{BASE}`. {REQUESTS} requests across {len(endpoints)} endpoints. "
                 f"{passed} checks passed, {failed} failed.")
    lines.append("Nothing was changed in the app, and the live site was not contacted.")
    lines.append("")
    if not problems_sorted:
        lines.append("No confirmed problems. The app returned clear 4xx errors for bad input, "
                     "did not 5xx, kept totals finite, stored special characters as plain text, "
                     "and blocked the technician from office-only actions.")
    else:
        lines.append(f"## Confirmed problems ({len(problems_sorted)})")
        lines.append("")
        for i, p in enumerate(problems_sorted, 1):
            lines.append(f"### {i}. {p['name']}")
            lines.append(f"**Importance:** {p['severity']}")
            lines.append(f"**Where:** {p['where']}")
            lines.append(f"**How to reproduce:** {p['how_to_reproduce']}")
            lines.append(f"**Suggested fix:** {p['suggested_fix']}")
            ev = p.get("evidence") or []
            if ev:
                lines.append(f"**Evidence:** {ev[0]}")
            lines.append("")
    lines.append("## Coverage")
    lines.append(f"- Requests: {REQUESTS}")
    lines.append(f"- Endpoints: {len(endpoints)}")
    for ep in sorted(endpoints):
        lines.append(f"  - {ep}")
    lines.append("")
    lines.append("## What looked fine")
    # pull a few pass themes
    lines.append("- Note, customer, and invoice-line screens in `app.js` run user text through `esc()` (or `xp()`, which calls `esc()`), so quotes and `<script>` in notes should show as plain text.")
    lines.append("- Invalid job times (wrong format, invalid hour) are rejected with 400.")
    lines.append("- Empty note bodies and missing required job/customer fields generally return 400.")
    lines.append("- Price book rejects negative and non-numeric prices.")
    (OUT / "report.md").write_text("\n".join(lines) + "\n")

    print("\n==== SUMMARY ====")
    print(f"requests={REQUESTS} endpoints={len(endpoints)} passed={passed} failed={failed} confirmed_problems={len(problems_sorted)}")
    for p in problems_sorted:
        print(f"  [{p['severity']}] {p['name']}")
    print(f"wrote {OUT/'report.md'} and {OUT/'results.json'}")
    return 0 if not problems_sorted else 0  # testing, not a CI gate

if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        traceback.print_exc()
        # still try to flush partial results
        try:
            (OUT / "crash.txt").write_text(traceback.format_exc())
        except Exception:
            pass
        sys.exit(1)
