"""Exercise numbered attachments without publishing real materials or making network calls."""
from copy import deepcopy
from hashlib import sha256
from io import BytesIO
import json
from unittest import TestCase

import sqlalchemy as sa

from app import contract_amendments, contract_archive as archive, contract_store as store, margin_contracts as catalog
from test_margin_contracts import fixture, FIRM, FULL, NOTICE

STORAGE = "云岫证券有限公司"
BASE = "https://files.storage.example.net/doc/"
TITLE = FULL + "关于融资融券合同变更的公告"
DATE = "2025-01-01"
DOCS = (("contract", "电子合同", "pdf", b"%PDF-test"), ("comparison", "修订表", "xlsx", b"PK\x03\x04sheet"))


def digest(data):
    return sha256(data).hexdigest()


def example(links=lambda s: s, documents=DOCS, heading=TITLE, issued=DATE):
    doc = fixture()
    doc["registry"]["entries"][1]["domains"] = ["www.storage.example.net"]
    notice = doc["records"][0]
    notice.update(version="2025版", title=TITLE, related=[])
    markup, originals, children = [], {}, []
    for i, (kind, title, media, content) in enumerate(documents, 1):
        label = f"附件{i}、{title}.{media}"
        href = BASE + f"release-{i}.{media}"
        markup.append(f'<a href="{href}">{label}</a>')
        originals[digest(content)] = (media, content)
        pin = dict(number=i, label=label, href=href, legal=FULL, fileDigest=digest(content), storageLegal=STORAGE)
        children.append(dict(doc["records"][1], kind=kind, title=title, published=DATE,
                             url=NOTICE, related=[], digest=digest(content), attachment=pin))
    body = f'<article><h2>{heading}</h2><time>{issued} 12:21:00</time>{links("".join(markup))}</article>'.encode()
    notice.update(digest=digest(body))
    originals[digest(body)] = ("html", body)
    for child in children:
        child["attachment"]["noticeDigest"] = digest(body)
    doc["records"] = [notice, *children]
    return doc, originals


def package(doc, originals):
    current = store.scope(doc)
    info = {d: dict(media=media, size=len(body), text=digest(b"[]"), textSize=2, state="original",
                    pages=0, count=0) for d, (media, body) in originals.items()}
    manifest = dict(format="margin-library/1", catalog=current.batch, files=info)
    return current, BytesIO(json.dumps(manifest).encode() + b"\n" + b"".join(
        originals[d][1] + b"[]" for d in sorted(info)))


class NumberedLinks(TestCase):
    def test_one_notice_three_documents_in_any_order_no_file_hosts_published(self):
        doc, _ = example()
        sources, owners, rows, urls, _ = catalog.listing(doc)
        self.assertEqual(len(sources), 1)
        self.assertEqual(urls, {NOTICE})
        self.assertNotIn("files.storage.example.net", owners)
        self.assertEqual([r.get("attachmentNumber") for r in rows], [None, 1, 2])
        self.assertEqual(rows[0]["id"], digest((FIRM + "\n" + NOTICE).encode())[:20])
        ids = [r["id"] for r in rows]
        self.assertEqual(len(set(ids)), 3)
        for row in rows:
            self.assertEqual(row["related"], [key for key in ids if key != row["id"]])
        doc["records"].reverse()
        self.assertEqual(list(reversed(catalog.listing(doc)[2])), list(rows))
        self.assertNotIn(BASE, str(rows))
        self.assertNotIn("Digest", str(rows))

    def test_reject_ambiguous_locations_changed_provenance_and_missing_notice(self):
        bad_pins = (dict(number=2), dict(number=True), dict(legal=STORAGE), dict(storageLegal=FULL),
                    dict(label="附件1、电子合同.xlsx"), dict(fileDigest="0" * 64), dict(noticeDigest="a" * 64),
                    dict(href=BASE + "file.pdf?sid=a"), dict(href=BASE + "file.docx"),
                    dict(href=BASE + "../file.pdf"), dict(href=BASE + "file.pdf#x"),
                    dict(href="https://storage.example.net.invalid/f.pdf"), dict(extra=1))
        for fields in bad_pins:
            doc, _ = example()
            doc["records"][1]["attachment"].update(fields)
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                store.scope(doc)
        for fields in (dict(published="2024-01-01"), dict(version=""), dict(checked="2025-02-20"),
                       dict(url=NOTICE + "?utm_source=test"), dict(source=NOTICE + "/other"),
                       dict(attachment=None), dict(kind="notice"), dict(related=[NOTICE])):
            doc, _ = example()
            doc["records"][1].update(fields)
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                store.scope(doc)
        doc, _ = example()
        doc["records"].pop(0)
        with self.assertRaises(ValueError):
            store.scope(doc)

    def test_reject_duplicate_number_owner_or_direct_copy(self):
        doc, _ = example()
        doc["records"][2]["attachment"].update(number=1, label="附件1、修订表.xlsx")
        with self.assertRaises(ValueError):
            store.scope(doc)
        doc, _ = example()
        doc["registry"]["entries"][0]["domains"].append("files.storage.example.net")
        with self.assertRaises(ValueError):
            store.scope(doc)
        for index in (0, 3):
            doc, _ = example()
            direct = dict(doc["records"][1], url=NOTICE + "/download.pdf")
            del direct["attachment"]
            doc["records"].insert(index, direct)
            with self.assertRaises(ValueError):
                store.scope(doc)


class StoredFiles(TestCase):
    def setUp(self):
        self.db = sa.create_engine("sqlite://").execution_options(schema_translate_map={store.SCHEMA: None})
        self.addCleanup(self.db.dispose)
        with self.db.begin() as con:
            archive.install(con)

    def load(self, doc, originals):
        current, stream = package(doc, originals)
        with self.db.begin() as con:
            archive.ingest(con, current, stream)
        return current

    def test_evidence_verified_against_the_actual_html_or_transaction_fails(self):
        mutations = (
            dict(links=lambda s: s + s), dict(links=lambda s: s.replace("release-1", "other")),
            dict(links=lambda s: s.replace("电子合同", "新合同")),
            dict(links=lambda s: s + '<a href="/alt">附件1、其他</a>'),
            dict(links=lambda s: s + f'<a href="{BASE}release-1.pdf">其他</a>'),
            dict(links=lambda s: s + '<a href="/alt"><span>附件1、其他</span></a>'),
            dict(links=lambda s: s + '<a href="/alt">附件 ０１、其他</a>'),
            dict(links=lambda s: s.replace("<a ", "<a hidden ")),
            dict(links=lambda s: '<div hidden><div></div>' + s + '</div>'),
            dict(links=lambda s: '<div style="DISPLAY: none!important">' + s + '</div>'),
            dict(links=lambda s: '<div aria-hidden="true">' + s + '</div>'),
            dict(links=lambda s: "<script>" + s + "</script>"),
            dict(links=lambda s: "<template>" + s + "</template>"),
            dict(links=lambda s: s.replace(" href=", ' href="other" href=')),
            dict(heading="其他机构" + TITLE), dict(issued="2024-01-01"),
        )
        for mutation in mutations:
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                self.load(*example(**mutation))
        doc, files = example()
        files[doc["records"][2]["digest"]] = ("docx", DOCS[1][3])
        with self.assertRaises(ValueError):
            self.load(doc, files)
        with self.db.connect() as con:
            for t in store.TABLES.tables.values():
                self.assertEqual(con.scalar(sa.select(sa.func.count()).select_from(t)), 0)

    def test_replace_or_revoke_does_not_serve_an_old_link_by_id(self):
        first = self.load(*example())
        self.load(*example())
        with self.db.connect() as con:
            visible = store.library(con, first)
            self.assertEqual(len(visible["documents"]), 3)
            for term in (BASE, "noticeDigest", "storageLegal", "fileDigest"):
                self.assertNotIn(term, str(visible))
            ids = {r["kind"]: r["id"] for r in visible["documents"]}
            self.assertEqual(store.read(con, first, ids["contract"], file=True)[1], DOCS[0][3])
        second = self.load(*example(documents=[(*DOCS[0][:3], b"%PDF-replacement")]))
        with self.db.connect() as con:
            for kind in ("contract", "comparison"):
                self.assertIsNone(store.read(con, second, ids[kind], file=True))
            self.assertEqual(store.read(con, first, ids["contract"], file=True)[1], DOCS[0][3])
            self.assertEqual(sum("attachmentNumber" in r for r in store.authorized(con, second)), 1)
            self.assertEqual(con.scalar(sa.select(sa.func.count()).select_from(store.files)), 5)


class YearTables(TestCase):
    def test_forward_years_only_and_long_cells_are_bounded(self):
        doc, originals = example()
        sheet = doc["records"][2]
        evidence = dict(format="margin-amendments/1", legal=FULL, digest=sheet["digest"],
                        beforeHeading="2023年版", afterHeading="2025年版", beforeColumn=3, afterColumn=2,
                        rows=[dict(table=1, page=0, row=4, label="1", action="",
                                   before="旧" * 9342, after="新" * 12000)])
        sheet["amendments"] = evidence
        current, _ = package(doc, originals)
        self.assertEqual(contract_amendments.validate(evidence, FULL, sheet["digest"], "comparison"), 21343)
        self.assertEqual(len(current.records), 3)
        for fields in (dict(beforeHeading="2026年版"), dict(afterHeading="2023年版"), dict(afterColumn=3),
                       dict(afterHeading="2026"), dict(beforeHeading="原文", afterHeading="修订后")):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                contract_amendments.validate(dict(evidence, **fields), FULL, sheet["digest"], "comparison")
        bad = deepcopy(evidence)
        bad["rows"][0]["after"] += "一"
        with self.assertRaises(ValueError):
            contract_amendments.validate(bad, FULL, sheet["digest"], "comparison")
        evidence["rows"] = [dict(evidence["rows"][0], row=i) for i in range(1, 26)]
        with self.assertRaises(ValueError):
            store.scope(doc)
