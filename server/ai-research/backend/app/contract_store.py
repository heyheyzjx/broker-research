"""Append-only, issuer-bound contract library. Ordinary web requests only run SELECTs."""
from collections import defaultdict
from dataclasses import dataclass
from datetime import timezone
from functools import lru_cache
from hashlib import sha256
import json
import re

import sqlalchemy as sa

from app import contract_amendments, contract_conditions, contract_objections, contract_outline
from app import margin_contracts as catalog

SCHEMA = "margin_archive"
TABLES = sa.MetaData(schema=SCHEMA)
MIME = {
    "pdf": "pdf", "docx": "docx", "xlsx": "xlsx", "xls": "xls", "doc": "doc",
    # Browser code is never served as active content, even for same-origin downloads.
    "html": "html.txt", "text": "txt",
}
ID = re.compile("[0-9a-f]{32}")
HASH = re.compile("[0-9a-f]{64}")

# Keep the original bytes independent of editions, provenance snapshots and extraction runs.
files = sa.Table(
    "originals", TABLES,
    sa.Column("digest", sa.String(64), primary_key=True),
    sa.Column("media", sa.String(10), nullable=False),
    sa.Column("size", sa.Integer, nullable=False),
    sa.Column("content", sa.LargeBinary, nullable=False),
    sa.Column("created", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    sa.CheckConstraint("size > 0 AND length(digest) = 64"),
)
editions = sa.Table(
    "editions", TABLES,
    sa.Column("id", sa.String(32), primary_key=True),
    sa.Column("legal", sa.String(80), nullable=False),
    sa.Column("digest", sa.String(64), sa.ForeignKey(files.c.digest), nullable=False),
    sa.Column("kind", sa.String(20), nullable=False),
    sa.Column("created", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    sa.UniqueConstraint("legal", "digest"),
)
readings = sa.Table(
    "readings", TABLES,
    sa.Column("id", sa.String(64), primary_key=True),
    sa.Column("edition", sa.String(32), sa.ForeignKey(editions.c.id), nullable=False),
    sa.Column("parser", sa.String(32), nullable=False),
    sa.Column("text_hash", sa.String(64), nullable=False),
    sa.Column("pages", sa.Integer, nullable=False),
    sa.Column("state", sa.String(16), nullable=False),
    sa.Column("count", sa.Integer, nullable=False),
    sa.CheckConstraint("count >= 0 AND pages >= 0"),
    sa.UniqueConstraint("edition", "parser", "text_hash"),
)
articles = sa.Table(
    "clauses", TABLES,
    sa.Column("reading", sa.String(64), sa.ForeignKey(readings.c.id), primary_key=True),
    sa.Column("ordinal", sa.Integer, primary_key=True),
    sa.Column("label", sa.String(40), nullable=False),
    sa.Column("chapter", sa.Text, nullable=False),
    sa.Column("section", sa.Text, nullable=False),
    sa.Column("body", sa.Text, nullable=False),
    sa.Column("first_page", sa.Integer, nullable=False),
    sa.Column("last_page", sa.Integer, nullable=False),
    sa.CheckConstraint("ordinal > 0 AND first_page >= 0 AND last_page >= first_page"),
)
batches = sa.Table(
    "catalogs", TABLES,
    sa.Column("id", sa.String(64), primary_key=True),
    sa.Column("manifest", sa.String(64), nullable=False),
    sa.Column("registry_date", sa.Date, nullable=False),
    sa.Column("count", sa.Integer, nullable=False),
    sa.Column("created", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
)
citations = sa.Table(
    "citations", TABLES,
    sa.Column("serial", sa.Integer, primary_key=True),
    sa.Column("batch", sa.String(64), sa.ForeignKey(batches.c.id), nullable=False),
    sa.Column("edition", sa.String(32), sa.ForeignKey(editions.c.id), nullable=False),
    sa.Column("reading", sa.String(64), sa.ForeignKey(readings.c.id), nullable=False),
    sa.Column("provenance", sa.JSON, nullable=False),
    sa.UniqueConstraint("batch", "edition"),
)


def check(ok):
    if not ok:
        raise ValueError("合同存档与核验材料不一致")


def key(text):
    return sha256(text.encode()).hexdigest()


def edition_key(legal, digest):
    return key(legal + "\n" + digest)[:32]


def fingerprint(value):
    return key(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False))


@dataclass(frozen=True)
class Scope:
    batch: str
    day: str
    records: dict
    firms: dict
    hosts: dict
    attachments: dict


def scope(doc):
    sources, owners, rows, _, registry = catalog.listing(doc, include_amendments=True)
    firms = {item["broker"]: item["legal"] for item in sources}
    domains = defaultdict(set)
    for host, name in owners.items():
        domains[firms[name]].add(host)
    documents = {}
    digests = {}
    attachments = defaultdict(list)
    for item in doc["records"]:
        u = catalog.official_url(item["url"], owners)
        pin = item.get("attachment")
        digests[catalog.identity(item["broker"], u, pin["number"] if pin else None)] = item["digest"]
        if pin:
            attachments[pin["noticeDigest"]].append(pin)
    for row in rows:
        legal = firms[row["broker"]]
        digest = digests[row["id"]]
        name = edition_key(legal, digest)
        check(name not in documents)
        documents[name] = dict(row, legal=legal, digest=digest)
    return Scope(fingerprint(doc), registry["checked"] if registry else "", documents,
                 {legal: name for name, legal in firms.items()}, dict(domains), dict(attachments))


@lru_cache(maxsize=1)
def active():
    return scope(json.loads(catalog.INDEX.read_text(encoding="utf-8")))


def authorized(con, current, requested=None):
    """Verify the current catalog every time. Old files survive replacement at the same URL.

    Historic entries only appear for currently reviewed issuers, source hosts and URL
    families still present in the active catalog. A withdrawn URL cannot be fetched by ID.
    """
    if not current.records:
        return []
    if requested is not None and not ID.fullmatch(requested):
        return []
    marker = con.execute(sa.select(batches.c.count).where(batches.c.id == current.batch)).scalar()
    if marker is None:
        raise LookupError("本批原件尚未入库")
    check(marker == len(current.records))
    active_urls = {(r["legal"], r["kind"], r["url"], r.get("attachmentNumber"))
                   for r in current.records.values()}
    as_of = sa.select(sa.func.max(citations.c.serial)).where(citations.c.batch == current.batch).scalar_subquery()
    q = (sa.select(editions.c.id, editions.c.legal, editions.c.digest, editions.c.kind,
                   editions.c.created, citations.c.batch, citations.c.provenance,
                   files.c.size, files.c.media, readings.c.pages, readings.c.state, readings.c.count,
                   readings.c.text_hash, readings.c.id.label("reading"))
         .select_from(citations.join(editions, editions.c.id == citations.c.edition)
                      .join(readings, sa.and_(readings.c.id == citations.c.reading,
                                              readings.c.edition == editions.c.id))
                      .join(files, files.c.digest == editions.c.digest))
         .where(editions.c.legal.in_(list(current.hosts)), citations.c.serial <= as_of)
         .order_by(sa.case((citations.c.batch == current.batch, 0), else_=1), citations.c.serial.desc()))
    if requested is not None:
        q = q.where(editions.c.id == requested)
    found = {}
    for r in con.execute(q).mappings():
        if r["id"] in found:
            continue
        legal = r["legal"]
        entry = r["provenance"]
        check(edition_key(legal, r["digest"]) == r["id"] and entry["kind"] == r["kind"] and
              entry["legal"] == legal and entry["digest"] == r["digest"] and r["media"] in MIME)
        if (legal, entry["kind"], entry["url"], entry.get("attachmentNumber")) not in active_urls:
            continue
        if not all(catalog.official_url(entry[k], current.hosts[legal]) == entry[k] for k in ("url", "source")):
            continue
        retained = r["batch"] != current.batch
        if not retained:
            check(entry == current.records.get(r["id"]))
            if "conditions" in entry:
                # Python equality alone would equate a corrupted True or 1.0 with page 1.
                approved = current.records[r["id"]]["conditions"]
                check(fingerprint(entry["conditions"]) == fingerprint(approved))
                check(approved["text"] == r["text_hash"] and r["state"] == "indexed")
        # The same slot can point to an unrelated file after a notice changes.
        # Preserve the old bytes without serving a file whose explicit approval has lapsed.
        if retained and (r["id"] in current.records or "attachmentNumber" in entry):
            continue
        if "outline" in entry:
            contract_outline.validate(entry["outline"], legal, r["digest"], r["kind"])
            contract_outline.check_reading(entry["outline"], r["media"], r["state"], r["pages"],
                                           r["count"], r["text_hash"])
        instant = r["created"]
        if instant.tzinfo is None:
            instant = instant.replace(tzinfo=timezone.utc)
        found[r["id"]] = dict(entry, id=r["id"], catalogId=entry["id"], retained=retained,
                              broker=current.firms[legal], archived=instant.astimezone(catalog.CN).date().isoformat(),
                              size=r["size"], fileType=MIME[r["media"]], state=r["state"],
                              pages=r["pages"], count=r["count"], reading=r["reading"])
    if requested is None:
        check(current.records.keys() <= found.keys())
    return list(found.values())


def search_key(current, records):
    # Do not expose private file and reading digests. Invalidate a search on catalogue,
    # retained-edition or transcription changes, even if the number of clauses is unchanged.
    return fingerprint([current.batch, sorted((r["id"], r["reading"], r["count"]) for r in records)])


def reading_key(current, row):
    # The same file can be re-transcribed without changing its edition id or clause count.
    return fingerprint([current.batch, row["id"], row["reading"]])


def condition_report(con, current):
    """Opt in to extracts. Recheck the numbered clauses in bounded batches, never read files here."""
    records = authorized(con, current)
    targets = [row for row in records if not row["retained"] and "conditions" in current.records[row["id"]]]
    docs = []
    for i in range(0, len(targets), 100):
        batch = targets[i:i + 100]
        keys = {(row["reading"], item["ordinal"]) for row in batch for item in row["conditions"]["items"]}
        q = sa.select(articles).where(sa.tuple_(articles.c.reading, articles.c.ordinal).in_(keys))
        texts = {(r["reading"], r["ordinal"]): r for r in con.execute(q).mappings()}
        check(texts.keys() == keys)
        for row in batch:
            items = []
            for item in row["conditions"]["items"]:
                clause = texts[row["reading"], item["ordinal"]]
                contract_conditions.match_clause(item, clause["body"], clause["first_page"], clause["last_page"],
                                                  clause["label"])
                items.append(dict(item, label=clause["label"], marks=contract_conditions.markers(item)))
            docs.append(dict(id=row["id"], readingKey=reading_key(current, row), items=items))
    return dict(checked=current.day, searchKey=search_key(current, records), documents=docs)


def library(con, current, *, amendments=False):
    result = authorized(con, current)
    revision = search_key(current, result)
    tables = []
    ids = {r["catalogId"]: r["id"] for r in result if not r["retained"]}
    for row in result:
        if row["state"] == "indexed":
            row["readingKey"] = reading_key(current, row)
        if "outline" in row:
            row["outline"] = dict(marks=contract_outline.locators(row["outline"]))
        # A new capture at the same URL does not authorize old directory links or dates.
        if row["retained"]:
            row.pop("directory", None)
        row.pop("reading")
        row.pop("digest")
        # Replaced files remain readable, but their superseded transcriptions are withdrawn.
        row.pop("conditions", None)
        if not row["retained"] and "conditions" in current.records[row["id"]]:
            row["conditionCount"] = len(current.records[row["id"]]["conditions"]["items"])
        row.pop("objection", None)
        if not row["retained"] and "objection" in current.records[row["id"]]:
            row["objection"] = contract_objections.public_excerpt(
                current.records[row["id"]]["objection"], row["fileType"], row["pages"])
        row.pop("amendments", None)
        if not row["retained"] and "amendments" in current.records[row["id"]]:
            data = current.records[row["id"]]["amendments"]
            contract_amendments.check_file(data, row["fileType"], row["pages"])
            row["amendmentCount"] = len(data["rows"])
            row["amendmentKey"] = key(current.batch + row["id"])
            if amendments:
                tables.append(dict(id=row["id"], amendmentKey=row["amendmentKey"],
                                   table=contract_amendments.public_table(data)))
        # Don't point from an older capture to a subsequently replaced attachment.
        row["related"] = [] if row["retained"] else [ids[k] for k in row["related"] if k in ids]
    return dict(checked=current.day, documents=tables if amendments else result, searchKey=revision)


def read(con, current, uid, file=False):
    rows = authorized(con, current, uid)
    if not rows:
        return None
    row = rows[0]
    if file:
        blob = con.execute(sa.select(files.c.content).where(files.c.digest == row["digest"])).scalar_one()
        check(len(blob) == row["size"] and sha256(blob).hexdigest() == row["digest"])
        return row, bytes(blob)
    provisions = con.execute(sa.select(articles).where(articles.c.reading == row["reading"])
                             .order_by(articles.c.ordinal)).mappings()
    data = [dict(ordinal=r["ordinal"], label=r["label"], chapter=r["chapter"], section=r["section"], body=r["body"],
                 firstPage=r["first_page"], lastPage=r["last_page"]) for r in provisions]
    check(len(data) == row["count"] and all(i == c["ordinal"] for i, c in enumerate(data, 1)))
    result = dict(id=uid, state=row["state"], count=row["count"], pages=row["pages"], clauses=data)
    if row["state"] == "indexed":
        result["readingKey"] = reading_key(current, row)
    if "outline" in row:
        result["outline"] = dict(marks=row["outline"]["marks"])
    return result
