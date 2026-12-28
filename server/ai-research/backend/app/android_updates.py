"""Verified Android store releases. Append only, in the caller's transaction."""
from collections import Counter
from datetime import date, datetime
from hashlib import sha256
import json
import re
from urllib.parse import urlsplit

from sqlalchemy import or_, text
from sqlalchemy.orm import load_only

from app.aihot_sync import acquire_batch
from app.android_apps import FORMAT, PREFIX, directory
from app.android_margin import disclosures, version_text
from app.android_pages import CN, VERSION
from app.app_versions import base_notes_quality, features_input_hash, make_notes_hash
from app.models import AppFeature, AppVersion as V

HEX = re.compile("[a-f0-9]{64}")
COLLECTOR = r"""
SELECT EXISTS (SELECT FROM public.sources WHERE config->>'store' IN ('xiaomi','tencent')
               OR config->>'url' ~* '^https?://(app[.]mi[.]com|sj[.]qq[.]com)/')
    OR EXISTS (SELECT FROM public.articles WHERE url ~* '^https?://(app[.]mi[.]com|sj[.]qq[.]com)/')
"""


def check_ownership():
    # Do not write to a channel that another ingestion pipeline already owns.
    from app.wechat_pool import ledger_rows
    if [row[0] for row in ledger_rows(COLLECTOR)] != [False]:
        raise ValueError("channel already managed")


def fingerprint(records):
    return sha256(json.dumps(records, ensure_ascii=False, separators=(",", ":"),
                             sort_keys=True).encode()).hexdigest()


def validate(records, today=None):
    registered = directory()
    today = today or datetime.now(CN).date()
    if not isinstance(records, dict) or not records or not records.keys() <= registered.keys():
        raise ValueError("unknown product")
    for key, record in records.items():
        app, pair = registered[key]
        if (set(record) != {"identity", "pages"} or pair != record["identity"]
                or set(record["pages"]) != set(PREFIX) or len(app["app_name"]) > 100):
            raise ValueError("identity changed")
        observed = set()
        for store, r in record["pages"].items():
            if set(r) != {"version", "date", "notes", "observed", "page_sha256"}:
                raise ValueError("release fields")
            day, when = map(date.fromisoformat, (r["date"], r["observed"]))
            if (not date(2008, 1, 1) <= day <= when <= today or day.isoformat() != r["date"]
                    or when.isoformat() != r["observed"] or not HEX.fullmatch(r["page_sha256"])
                    or not VERSION.fullmatch(r["version"]) or len(r["version"]) > 50
                    or r["notes"] != version_text(r["notes"]) or (store == "tencent" and r["notes"])):
                raise ValueError("invalid release")
            observed.add(when)
        if (max(observed) - min(observed)).days > 1:
            raise ValueError("stale pair")


def _aliases(db, products):
    """Use existing product IDs only to detect collisions. Never import other stores' notes."""
    tracks = {pair["track"]: key for key, (_, pair) in products.items()}
    rows = db.query(V.app_key, V.broker, V.app_name, V.store_app_id, V.url).filter(
        V.store == "app_store", ~V.app_key.like("legacy:%")).distinct()
    for key, broker, name, native, url in rows:
        try:
            link = urlsplit(url or "")
            match = re.search(r"/id(\d+)/?$", link.path) if link.hostname in (
                "itunes.apple.com", "apps.apple.com") else None
        except ValueError:
            match = None
        linked = match[1] if match else None
        matches = {key, tracks.get(native), tracks.get(linked)} & products.keys()
        if matches:
            app, pair = products.get(key, ({}, {}))
            if (matches != {key} or native != linked or native != pair["track"]
                    or name and name != app["app_name"] or broker and broker != app["broker"]):
                yield from matches


def _ledger(db, products):
    packages = {pair["package"].casefold(): key for key, (_, pair) in products.items()}
    blocked = set(_aliases(db, products))
    current, retired = {}, set()
    rows = db.query(V).options(load_only(
        V.id, V.app_key, V.broker, V.app_name, V.store, V.platform, V.package, V.store_app_id, V.url,
        V.external_version_id, V.version, V.notes_hash)).filter(or_(
        V.store.in_(list(PREFIX)), V.platform == "android",
        *(V.url.ilike(prefix + "%") for prefix in PREFIX.values()))).yield_per(200)
    history = ()
    if db.get_bind().dialect.name == "postgresql":
        history = db.execute(text("""
            SELECT app_key,store,platform,store_app_id,package,version,external_version_id,
                   broker,app_name,url FROM public.app_version_revisions
            WHERE store IN ('xiaomi','tencent') OR url ~* '^https?://(app[.]mi[.]com|sj[.]qq[.]com)/'
        """))
    for group, past in ((rows, False), (history, True)):
        for row in group:
            url = row.url or ""
            linked = next((url[len(p):].split("&")[0].split("?")[0] for p in PREFIX.values()
                           if url.lower().startswith(p.lower())), None)
            keys = {packages.get((s or "").casefold()) for s in (row.package, row.store_app_id, linked)}
            if row.store in PREFIX:
                keys.add(row.app_key)
            keys &= products.keys()
            if not keys:
                continue
            app, pair = products.get(row.app_key, ({}, {}))
            if (keys != {row.app_key} or row.platform != "android" or row.store not in PREFIX
                    or row.broker != app["broker"] or row.app_name != app["app_name"]
                    or row.package != pair["package"] or row.store_app_id != row.package
                    or url != PREFIX[row.store] + row.package or row.version != row.external_version_id
                    or not VERSION.fullmatch(row.version or "")):
                blocked.update(keys)
                continue
            item = (row.app_key, row.store, row.version.lstrip("vV"))
            if past:
                retired.add(item)
            elif item in current:
                blocked.update(keys)
            else:
                current[item] = row
    return blocked, current, retired


def _build(key, app, record, store, batch):
    pair = record["identity"]
    r = record["pages"][store]
    peer = record["pages"]["tencent" if store == "xiaomi" else "xiaomi"]
    package = pair["package"]
    checksum = make_notes_hash(r["notes"])
    proof = dict(kind=FORMAT, developer=pair[store], package=package, track=pair["track"],
                 observed=r["observed"], date=r["date"], date_precision="day", version=r["version"],
                 notes=checksum, page=r["page_sha256"], peer=peer["page_sha256"], batch=batch)
    return V(app_key=key, broker=app["broker"], app_name=app["app_name"], store=store,
             platform="android", store_app_id=package, package=package, version=r["version"],
             external_version_id=r["version"], published_at=datetime.fromisoformat(r["date"]),
             notes=r["notes"] or None, notes_hash=checksum, quality=base_notes_quality(r["notes"]),
             url=PREFIX[store] + package, raw_payload={"_store_original": proof, "_defer_extraction": FORMAT},
             features_status="pending")


def _consistent(row, proposed):
    if row is None:
        return True
    payload = row.raw_payload if isinstance(row.raw_payload, dict) else {}
    proof = payload.get("_store_original")
    expected = proposed.raw_payload["_store_original"]
    return (row.version == proposed.version and row.published_at == proposed.published_at
            and row.notes == proposed.notes and row.notes_hash == proposed.notes_hash
            and payload.get("_defer_extraction") == FORMAT and isinstance(proof, dict)
            and all(proof.get(k) == expected[k] for k in (
                "kind", "track", "package", "developer", "version", "date", "notes"))
            and all(HEX.fullmatch(str(proof.get(k))) for k in ("page", "peer", "batch")))


def append_pairs(db, records):
    """One transaction per submission. A changed version or conflicting identity holds the whole pair."""
    from app.app_features import feature_catalog_map, stage_features
    validate(records)
    if not acquire_batch(db, "versions"):
        raise RuntimeError("ledger busy")
    products = {key: directory()[key] for key in records}
    blocked, existing, retired = _ledger(db, products)
    seen = {(k, s, row.notes_hash) for (k, s, _), row in existing.items() if row.notes_hash}
    candidates = {(key, store, r["version"].lstrip("vV")) for key, record in records.items()
                  for store, r in record["pages"].items()}
    ids = [row.id for identity, row in existing.items() if identity in candidates]
    marked = set()
    if ids:
        db.query(V).filter(V.id.in_(ids)).populate_existing().with_for_update().all()
        marked = {i for i, in db.query(AppFeature.app_version_id).filter(AppFeature.app_version_id.in_(ids))}
    batch = fingerprint(records)
    counts, new, pending = Counter(), [], []
    for key, record in sorted(records.items()):
        if key in blocked:
            counts["identity_conflict"] += 1
            continue
        group = []
        for store in PREFIX:
            proposal = _build(key, products[key][0], record, store, batch)
            token = key, store, proposal.version.lstrip("vV")
            old = existing.get(token)
            if token in retired or not _consistent(old, proposal):
                break
            group.append((old or proposal, old is None))
        else:
            counts["matched"] += 1
            for row, created in group:
                if created:
                    if (key, row.store, row.notes_hash) in seen:
                        row.quality = "duplicate"
                    db.add(row)
                    new.append(row)
                    counts[row.store] += 1
                if (row.store == "xiaomi" and row.notes and row.quality != "duplicate"
                        and row.features_status == "pending" and row.id not in marked):
                    pending.append(row)
            continue
        counts["review"] += 1
    db.flush()
    catalog, by_key, apps = feature_catalog_map(), Counter(), set()
    for row in pending:
        evidence = disclosures(row.notes, row.version)
        if not evidence:
            continue
        if any(catalog[k]["domain"] != "margin" for k, _, _ in evidence):
            raise ValueError("catalog drift")
        stage_features(db, row, features_input_hash(row), catalog, evidence)
        apps.add(row.app_key)
        by_key.update(k for k, _, _ in evidence)
    db.flush()
    return dict(batch=batch, counts=dict(counts), versions=len(new), apps=len(apps),
                disclosures=sum(by_key.values()), by_key=dict(by_key))
