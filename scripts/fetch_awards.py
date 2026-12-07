#!/usr/bin/env python3
"""Fetch recent federal contract awards from USAspending and store them as JSON.

Standard library only. Run from the repo root:

    python scripts/fetch_awards.py

What it does
  1. Lists contracts (award types A, B, C, D) first signed in the last
     WINDOW_DAYS with at least MIN_AMOUNT obligated, using
     POST /api/v2/search/spending_by_award/ (date_type "new_awards_only").
  2. Merges them with what is already in data/, keyed by the unique award key
     (generated_internal_id), keeping each award's first_seen timestamp.
  3. Adds detail from GET /api/v2/awards/{id}/ for awards that are new or were
     modified since their detail was last fetched. Resumable: anything left
     over when the time budget runs out is picked up on the next run.
  4. Writes one file per month of award date (data/awards-YYYY-MM.json) plus
     data/meta.json. Files are only rewritten when their content changed.

Every field name used here was checked against the live API in December 2026.
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

API = "https://api.usaspending.gov/api/v2"
DATA_DIR = Path(os.environ.get("DATA_DIR", "data"))

WINDOW_DAYS = int(os.environ.get("WINDOW_DAYS") or 180)
MIN_AMOUNT = float(os.environ.get("MIN_AMOUNT") or 1_000_000)
RETAIN_DAYS = int(os.environ.get("RETAIN_DAYS") or WINDOW_DAYS + 30)
DETAIL_WORKERS = int(os.environ.get("DETAIL_WORKERS") or 6)
DETAIL_BUDGET_SECONDS = int(os.environ.get("DETAIL_BUDGET_SECONDS") or 40 * 60)
SLICE_DAYS = 7
PAGE_SIZE = 100
DESC_MAX = 400
USER_AGENT = "award-explorer (GitHub Actions nightly job)"

SEARCH_FIELDS = [
    "Award ID", "Recipient Name", "Recipient UEI", "Award Amount",
    "Total Outlays", "Description", "Contract Award Type", "Start Date",
    "End Date", "Base Obligation Date", "Last Modified Date",
    "Awarding Agency", "Awarding Sub Agency", "Funding Agency",
    "Funding Sub Agency", "Recipient Location",
    "Primary Place of Performance", "NAICS", "PSC",
]

# Column order of the rows in each data file. Append only; the site reads
# columns by name, so the order itself does not matter to it.
COLUMNS = [
    "id", "piid", "recipient", "uei", "parent", "obligated", "current",
    "potential", "outlays", "signed", "start", "end", "potential_end",
    "modified", "first_seen", "agency", "subagency", "office",
    "funding_agency", "funding_subagency", "type", "pricing", "set_aside",
    "competition", "offers", "naics", "naics_desc", "psc", "psc_desc",
    "pop_state", "pop_city", "pop_country", "rec_state", "rec_city",
    "rec_country", "parent_award", "solicitation", "description",
    "detail_at",
]


def log(msg: str) -> None:
    print(msg, flush=True)


def request(url: str, body: dict | None = None, tries: int = 5):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    if data:
        headers["Content-Type"] = "application/json"
    last: Exception | None = None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=headers)
            with urllib.request.urlopen(req, timeout=90) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as err:
            if err.code == 404:
                return None
            last = err
            if err.code not in (429, 500, 502, 503, 504):
                detail = err.read().decode("utf-8", "replace")[:300]
                raise RuntimeError(f"{url} -> HTTP {err.code}: {detail}") from err
        except (urllib.error.URLError, TimeoutError, ConnectionError, json.JSONDecodeError) as err:
            last = err
        time.sleep(min(60, 2 ** attempt * 2))
    raise RuntimeError(f"{url} failed after {tries} tries: {last}")


def clean(value):
    """Trim strings and turn empty values into None."""
    if isinstance(value, str):
        value = " ".join(value.split())
        return value or None
    return value


def title_state(loc: dict | None, key: str):
    return clean((loc or {}).get(key))


def from_search(row: dict) -> dict:
    rec_loc = row.get("Recipient Location") or {}
    pop = row.get("Primary Place of Performance") or {}
    naics = row.get("NAICS") or {}
    psc = row.get("PSC") or {}
    desc = clean(row.get("Description"))
    if desc and len(desc) > DESC_MAX:
        desc = desc[: DESC_MAX - 1].rstrip() + "…"
    return {
        "id": row["generated_internal_id"],
        "piid": clean(row.get("Award ID")),
        "recipient": clean(row.get("Recipient Name")),
        "uei": clean(row.get("Recipient UEI")),
        "obligated": row.get("Award Amount"),
        "outlays": row.get("Total Outlays"),
        "signed": clean(row.get("Base Obligation Date")),
        "start": clean(row.get("Start Date")),
        "end": clean(row.get("End Date")),
        "modified": clean(row.get("Last Modified Date")),
        "agency": clean(row.get("Awarding Agency")),
        "subagency": clean(row.get("Awarding Sub Agency")),
        "funding_agency": clean(row.get("Funding Agency")),
        "funding_subagency": clean(row.get("Funding Sub Agency")),
        "type": clean(row.get("Contract Award Type")),
        "naics": clean(naics.get("code")),
        "naics_desc": clean(naics.get("description")),
        "psc": clean(psc.get("code")),
        "psc_desc": clean(psc.get("description")),
        "pop_state": title_state(pop, "state_code"),
        "pop_city": title_state(pop, "city_name"),
        "pop_country": title_state(pop, "country_name"),
        "rec_state": title_state(rec_loc, "state_code"),
        "rec_city": title_state(rec_loc, "city_name"),
        "rec_country": title_state(rec_loc, "country_name"),
        "description": desc,
    }


def from_detail(d: dict) -> dict:
    contract = d.get("latest_transaction_contract_data") or {}
    recipient = d.get("recipient") or {}
    pop = d.get("period_of_performance") or {}
    awarding = d.get("awarding_agency") or {}
    parent_award = d.get("parent_award") or {}
    potential_end = clean(pop.get("potential_end_date"))
    offers = contract.get("number_of_offers_received")
    try:
        offers = int(offers) if offers not in (None, "") else None
    except (TypeError, ValueError):
        offers = None
    return {
        "parent": clean(recipient.get("parent_recipient_name")),
        "current": d.get("base_exercised_options"),
        "potential": d.get("base_and_all_options"),
        "potential_end": potential_end[:10] if potential_end else None,
        "office": clean(awarding.get("office_agency_name")),
        "pricing": clean(contract.get("type_of_contract_pricing_description")),
        "set_aside": clean(contract.get("type_set_aside_description")),
        "competition": clean(contract.get("extent_competed_description")),
        "offers": offers,
        "parent_award": clean(parent_award.get("piid")),
        "solicitation": clean(contract.get("solicitation_identifier")),
    }


def list_awards(start: date, end: date) -> dict[str, dict]:
    """All matching awards signed between start and end, keyed by award id."""
    found: dict[str, dict] = {}
    slice_end = end
    while slice_end >= start:
        slice_start = max(start, slice_end - timedelta(days=SLICE_DAYS - 1))
        page = 1
        while True:
            body = {
                "filters": {
                    "award_type_codes": ["A", "B", "C", "D"],
                    "time_period": [{
                        "start_date": slice_start.isoformat(),
                        "end_date": slice_end.isoformat(),
                        "date_type": "new_awards_only",
                    }],
                    "award_amounts": [{"lower_bound": MIN_AMOUNT}],
                },
                "fields": SEARCH_FIELDS,
                "limit": PAGE_SIZE,
                "page": page,
                "sort": "Award Amount",
                "order": "desc",
            }
            resp = request(f"{API}/search/spending_by_award/", body)
            results = (resp or {}).get("results") or []
            for row in results:
                if row.get("generated_internal_id"):
                    rec = from_search(row)
                    found[rec["id"]] = rec
            # hasNext is unreliable past 10,000 rows, so go by page size.
            if len(results) < PAGE_SIZE:
                break
            page += 1
        log(f"  {slice_start} to {slice_end}: {page} page(s), {len(found)} awards so far")
        slice_end = slice_start - timedelta(days=1)
    return found


def load_existing() -> dict[str, dict]:
    existing: dict[str, dict] = {}
    for path in sorted(DATA_DIR.glob("awards-*.json")):
        try:
            blob = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError) as err:
            log(f"  could not read {path}: {err}")
            continue
        cols = blob.get("columns") or []
        for row in blob.get("rows") or []:
            rec = dict(zip(cols, row))
            if rec.get("id"):
                existing[rec["id"]] = rec
    return existing


def enrich(records: dict[str, dict], now_iso: str) -> tuple[int, int, int]:
    todo = [
        r for r in records.values()
        if not r.get("detail_at") or (r.get("modified") or "") > r["detail_at"].replace("T", " ")[:19]
    ]
    # Newest awards first so they are complete even if the budget runs out.
    todo.sort(key=lambda r: r.get("signed") or "", reverse=True)
    if not todo:
        return 0, 0, 0
    log(f"Fetching detail for {len(todo)} award(s) with {DETAIL_WORKERS} workers")
    deadline = time.monotonic() + DETAIL_BUDGET_SECONDS
    done = failed = skipped = 0

    def work(rec: dict):
        if time.monotonic() > deadline:
            return rec, "skipped"
        try:
            detail = request(f"{API}/awards/{urllib.request.quote(rec['id'], safe='')}/", tries=4)
        except RuntimeError as err:
            return rec, err
        return rec, detail

    with ThreadPoolExecutor(max_workers=DETAIL_WORKERS) as pool:
        futures = [pool.submit(work, r) for r in todo]
        for n, fut in enumerate(as_completed(futures), 1):
            rec, result = fut.result()
            if isinstance(result, str):
                skipped += 1
            elif isinstance(result, Exception):
                failed += 1
                if failed <= 5:
                    log(f"  detail failed for {rec['id']}: {result}")
            else:
                if result:
                    rec.update(from_detail(result))
                rec["detail_at"] = now_iso
                done += 1
            if n % 500 == 0:
                log(f"  {n}/{len(todo)} processed")
    return done, failed, skipped


def write_if_changed(path: Path, text: str) -> bool:
    if path.exists() and path.read_text() == text:
        return False
    path.write_text(text)
    return True


def main() -> int:
    now = datetime.now(timezone.utc).replace(microsecond=0)
    now_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    today = now.date()
    window_start = today - timedelta(days=WINDOW_DAYS)
    DATA_DIR.mkdir(parents=True, exist_ok=True)

    log(f"Window {window_start} to {today}, minimum ${MIN_AMOUNT:,.0f} obligated")
    existing = load_existing()
    log(f"Existing awards on disk: {len(existing)}")

    listed = list_awards(window_start, today)
    log(f"Listed from API: {len(listed)}")
    if not listed and existing:
        log("API returned nothing; leaving existing data untouched.")
        return 1

    added = updated = 0
    for award_id, fresh in listed.items():
        old = existing.get(award_id)
        if old is None:
            fresh["first_seen"] = now_iso
            existing[award_id] = fresh
            added += 1
        else:
            if any(old.get(k) != v for k, v in fresh.items()):
                updated += 1
            old.update(fresh)

    cutoff = (today - timedelta(days=RETAIN_DAYS)).isoformat()
    before = len(existing)
    existing = {k: r for k, r in existing.items() if (r.get("signed") or "9999") >= cutoff}
    pruned = before - len(existing)

    done, failed, skipped = enrich(existing, now_iso)
    log(f"Added {added}, updated {updated}, pruned {pruned}; "
        f"detail fetched {done}, failed {failed}, deferred {skipped}")

    # One file per month of award date.
    months: dict[str, list[dict]] = {}
    for rec in existing.values():
        months.setdefault((rec.get("signed") or "unknown")[:7], []).append(rec)

    changed = False
    files = []
    for month in sorted(months, reverse=True):
        recs = sorted(months[month], key=lambda r: ((r.get("signed") or ""), r["id"]), reverse=True)
        rows = [[r.get(c) for c in COLUMNS] for r in recs]
        text = json.dumps({"columns": COLUMNS, "rows": rows}, ensure_ascii=False, separators=(",", ":"))
        name = f"awards-{month}.json"
        changed |= write_if_changed(DATA_DIR / name, text + "\n")
        files.append({"file": name, "month": month, "count": len(rows), "bytes": len(text.encode())})
    keep = {f["file"] for f in files}
    for path in DATA_DIR.glob("awards-*.json"):
        if path.name not in keep:
            path.unlink()
            changed = True

    meta_path = DATA_DIR / "meta.json"
    old_meta = {}
    if meta_path.exists():
        try:
            old_meta = json.loads(meta_path.read_text())
        except json.JSONDecodeError:
            pass
    signed = [r["signed"] for r in existing.values() if r.get("signed")]
    meta = {
        # "updated" only moves when the data itself changed, so a quiet night
        # produces no commit.
        "updated": now_iso if changed or not old_meta.get("updated") else old_meta["updated"],
        "window_days": WINDOW_DAYS,
        "min_amount": MIN_AMOUNT,
        "count": len(existing),
        "newest_signed": max(signed) if signed else None,
        "oldest_signed": min(signed) if signed else None,
        "detail_pending": sum(1 for r in existing.values() if not r.get("detail_at")),
        "files": files,
    }
    write_if_changed(meta_path, json.dumps(meta, indent=1) + "\n")

    total_mb = sum(f["bytes"] for f in files) / 1e6
    log(f"Wrote {len(files)} file(s), {len(existing)} awards, {total_mb:.1f} MB; changed={changed}")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a") as fh:
            fh.write(
                f"**{len(existing):,} awards** ({total_mb:.1f} MB in {len(files)} files). "
                f"Added {added}, updated {updated}, pruned {pruned}. "
                f"Detail fetched {done}, failed {failed}, deferred {skipped}. "
                f"Newest award date {meta['newest_signed']}.\n"
            )
    return 0


if __name__ == "__main__":
    sys.exit(main())
