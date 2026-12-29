"""Offline importer for already approved, content-addressed originals. No web write endpoint."""
from collections import defaultdict
from datetime import date
from hashlib import sha256
import json
import sys

import sqlalchemy as sa

from app import contract_amendments, contract_attachments, contract_conditions, contract_objections, contract_outline
from app import contract_store as db
from app.contract_store import check
from app.contract_text import extract

METHOD = "numbered-v1"
LIMIT = 64 * 1024 * 1024


def install(con):
    """Called under the import transaction, never by an HTTP request."""
    dialect = con.dialect.name
    check(dialect in ("postgresql", "sqlite"))
    if dialect == "postgresql":
        con.execute(sa.text("SET LOCAL lock_timeout = '4s'"))
        con.execute(sa.text("SET LOCAL statement_timeout = '40s'"))
        con.execute(sa.text("SELECT pg_advisory_xact_lock(1213407022, 503)"))
        inspector = sa.inspect(con)
        if not inspector.has_schema(db.SCHEMA):
            con.execute(sa.schema.CreateSchema(db.SCHEMA))
            db.TABLES.create_all(con, checkfirst=False)
        else:
            # No partial initialization or implicit alteration of a live schema.
            tables = {t.name: set(t.c.keys()) for t in db.TABLES.tables.values()}
            check(set(inspector.get_table_names(schema=db.SCHEMA)) == set(tables))
            for name, cols in tables.items():
                check({c["name"] for c in inspector.get_columns(name, schema=db.SCHEMA)} == cols)
    else:
        check(con.get_execution_options().get("schema_translate_map", {}).get(db.SCHEMA, "missing") is None)
        db.TABLES.create_all(con)


def parse_unique(items):
    result = {}
    for key, value in items:
        check(key not in result)
        result[key] = value
    return result


def header(stream, current):
    line = stream.readline(2 * 1024 * 1024)
    check(line.endswith(b"\n"))
    manifest = json.loads(line.decode("utf8"), object_pairs_hook=parse_unique)
    check(set(manifest) == {"format", "catalog", "files"} and manifest["format"] == "margin-library/1")
    check(manifest["catalog"] == current.batch and current.records and type(manifest["files"]) is dict)
    items = manifest["files"]
    check(set(items) == {r["digest"] for r in current.records.values()})
    for spec in items.values():
        check(set(spec) == {"media", "size", "text", "textSize", "state", "count", "pages"})
        check(spec["media"] in db.MIME and spec["state"] in ("indexed", "scan", "original"))
        check(db.HASH.fullmatch(spec["text"]))
        check(all(type(spec[k]) is int for k in ("size", "textSize", "count", "pages")))
        check(0 < spec["size"] <= LIMIT and 0 < spec["textSize"] <= 4 * 1024 * 1024 and
              0 <= spec["pages"] <= 1000 and 0 <= spec["count"] <= 999)
        check((spec["state"] == "indexed") == (spec["count"] > 0))
    return items, db.fingerprint(manifest)


def original(con, digest, spec, data):
    check(len(data) == spec["size"] and sha256(data).hexdigest() == digest)
    media = spec["media"]
    if media in ("html", "text"):
        check(b"\x00" not in data)
    else:
        sig = {"pdf": b"%PDF-", "doc": b"\xd0\xcf\x11\xe0", "xls": b"\xd0\xcf\x11\xe0",
               "docx": b"PK\x03\x04", "xlsx": b"PK\x03\x04"}[media]
        check(data.startswith(sig))
    row = con.execute(sa.select(db.files).where(db.files.c.digest == digest)).mappings().one_or_none()
    if row is not None:
        check(row["media"] == media and row["size"] == len(data) and row["content"] == data)
        return 0
    con.execute(db.files.insert(), dict(digest=digest, media=media, size=len(data), content=data))
    return 1


def clauses(spec, text):
    check(len(text) == spec["textSize"] and sha256(text).hexdigest() == spec["text"])
    pages = json.loads(text.decode("utf8"))
    check(isinstance(pages, list) and len(pages) <= 1000 and
          all(isinstance(page, str) and "\x00" not in page for page in pages))
    if spec["state"] != "indexed":
        check(not pages)
        return []
    check(pages and (len(pages) == spec["pages"] if spec["media"] == "pdf" else spec["pages"] == 0))
    parts = extract(pages)
    check(len(parts) == spec["count"])
    if not spec["pages"]:
        for item in parts:
            item["firstPage"] = item["lastPage"] = 0
    return parts


def edition(con, uid, record, spec, parts):
    original_id = record["digest"]
    if "amendments" in record:
        contract_amendments.check_file(record["amendments"], spec["media"], spec["pages"])
    check(not parts or record["kind"] in {"contract", "supplement"})
    existing = con.execute(sa.select(db.editions).where(db.editions.c.id == uid)).mappings().one_or_none()
    info = dict(legal=record["legal"], digest=original_id, kind=record["kind"])
    if existing is None:
        con.execute(db.editions.insert(), dict(info, id=uid))
    else:
        check(all(existing[k] == v for k, v in info.items()))

    rid = db.fingerprint([uid, METHOD, spec])
    reading = dict(id=rid, edition=uid, parser=METHOD, text_hash=spec["text"],
                   pages=spec["pages"], state=spec["state"], count=spec["count"])
    rows = [dict(reading=rid, ordinal=c["ordinal"], label=c["label"], chapter=c["chapter"], section=c["section"],
                 body=c["body"], first_page=c["firstPage"], last_page=c["lastPage"]) for c in parts]
    known = con.execute(sa.select(db.readings).where(db.readings.c.id == rid)).mappings().one_or_none()
    if known is None:
        con.execute(db.readings.insert(), reading)
        if rows:
            con.execute(db.articles.insert(), rows)
    else:
        check(dict(known) == reading)
        prior = con.execute(sa.select(db.articles).where(db.articles.c.reading == rid)
                            .order_by(db.articles.c.ordinal)).mappings()
        check([dict(r) for r in prior] == rows)
    return rid


def ingest(con, current, stream):
    """Consume a bounded manifest followed by (original, pages JSON) pairs in digest order."""
    items, signature = header(stream, current)
    install(con)
    stored = con.execute(sa.select(db.batches).where(db.batches.c.id == current.batch)).mappings().one_or_none()
    if stored is not None:
        check(stored["manifest"] == signature and stored["count"] == len(current.records))
    else:
        con.execute(db.batches.insert(), dict(id=current.batch, manifest=signature,
                    registry_date=date.fromisoformat(current.day), count=len(current.records)))

    owners = defaultdict(list)
    for uid, record in current.records.items():
        owners[record["digest"]].append((uid, record))
    added = 0
    for digest in sorted(items):
        spec = items[digest]
        data = stream.read(spec["size"])
        added += original(con, digest, spec, data)
        if digest in current.attachments:
            contract_attachments.verify_html(current.attachments[digest], data, items, owners[digest])
        for _, record in owners[digest]:
            if "objection" in record:
                contract_objections.verify_original(record["objection"], spec, data)
        del data
        text = stream.read(spec["textSize"])
        parts = clauses(spec, text)
        for uid, row in owners[digest]:
            if "conditions" in row:
                contract_conditions.check_pages(row["conditions"], spec, parts, json.loads(text.decode("utf8")))
            if "outline" in row:
                proof = row["outline"]
                contract_outline.check_reading(proof, spec["media"], spec["state"], spec["pages"],
                                               spec["count"], spec["text"])
                contract_outline.check_marks(proof, parts, json.loads(text.decode("utf8")))
            reading = edition(con, uid, row, spec, parts)
            if stored is None:
                con.execute(db.citations.insert(), dict(batch=current.batch, edition=uid,
                                                        reading=reading, provenance=row))
            else:
                prior = con.execute(sa.select(db.citations.c.reading).where(
                    db.citations.c.batch == current.batch, db.citations.c.edition == uid)).scalar_one()
                check(prior == reading)
    check(not stream.read(1) and (stored is None or not added))
    return dict(stats(con, current), added=added, repeat=stored is not None)


def stats(con, current):
    rows = db.authorized(con, current)
    active = [r for r in rows if not r["retained"]]
    numbers = {r["reading"] for r in active}
    check(len(numbers) == len(current.records))
    total = con.execute(sa.select(sa.func.count()).select_from(db.articles)
                        .where(db.articles.c.reading.in_(numbers))).scalar_one()
    check(total == sum(r["count"] for r in active))
    return dict(catalog=current.batch, documents=len(active), retained=len(rows) - len(active),
                files=len({r["digest"] for r in active}), issuers=len({r["legal"] for r in active}),
                contracts=sum(r["kind"] == "contract" for r in active), clauses=total,
                indexed=sum(bool(r["count"]) for r in active),
                comparable=len({r["legal"] for r in active if r["count"]}))


def main():
    from app.deps import engine

    check(engine.dialect.name == "postgresql" and sys.argv[1:] in (["import"], ["check"]))
    current = db.active()
    with engine.begin() as con:
        if sys.argv[1] == "import":
            result = ingest(con, current, sys.stdin.buffer)
        else:
            con.execute(sa.text("SET TRANSACTION READ ONLY"))
            result = stats(con, current)
    print(json.dumps(result, separators=(",", ":"), sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # Do not serialize SQL parameters, server paths or partial originals.
        raise SystemExit("ARCHIVE_FAILED " + type(exc).__name__) from None
