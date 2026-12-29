"""All transcriptions here are artificial, including any doubtful words."""
from copy import deepcopy
from hashlib import sha256
from io import BytesIO
import json
from unittest import TestCase

import sqlalchemy as sa

from app import contract_archive as archive, contract_store as store, margin_contracts as catalog
from test_contract_library import PAGES, RAW, pack


def prepare(pages=PAGES, marks=None, change=None, original=RAW):
    def inject(doc):
        firm = doc["sources"][0]["legal"]
        item = doc["records"][1]
        text = sha256(json.dumps(pages, ensure_ascii=False).encode()).hexdigest()
        item["outline"] = dict(format="margin-outlines/1", legal=firm, digest=item["digest"],
                               pages=2, text=text, count=4,
                               marks=[dict(ordinal=3, page=2, quote="维持担保比例")] if marks is None else marks)
        if change:
            change(doc)
    return pack(original, pages, modify=inject)


class ReviewedOutline(TestCase):
    def setUp(self):
        self.engine = sa.create_engine("sqlite://").execution_options(schema_translate_map={store.SCHEMA: None})
        self.addCleanup(self.engine.dispose)
        with self.engine.begin() as con:
            archive.install(con)

    def load(self, active, bundle):
        with self.engine.begin() as con:
            return archive.ingest(con, active, BytesIO(bundle))

    def test_no_raw_hash_or_quote_on_listing(self):
        def view(doc):
            self.assertNotIn("outline", catalog.listing(doc)[2][1])
        active, data = prepare(change=view)
        self.load(active, data)
        self.assertTrue(self.load(active, data)["repeat"])
        with self.engine.begin() as con:
            first = store.library(con, active)
            doc = next(r for r in first["documents"] if r["kind"] == "contract")
            self.assertEqual(doc["outline"], {"marks": [{"ordinal": 3, "page": 2}]})
            self.assertNotIn("维持担保比例", str(first))
            reading = store.read(con, active, doc["id"])
            self.assertRegex(doc["readingKey"], "^[a-f0-9]{64}$")
            self.assertEqual(reading["readingKey"], doc["readingKey"])
            self.assertEqual(reading["outline"]["marks"][0]["quote"], "维持担保比例")
            self.assertEqual(reading["clauses"][2]["body"].count("维持担保比例"), 1)
            proof = active.records[doc["id"]]["outline"]
            for secret in (proof["digest"], proof["text"]):
                self.assertNotIn(secret, str([first, reading]))
            self.assertEqual(store.read(con, active, doc["id"], file=True)[1], RAW)

    def test_same_file_and_ordinal_with_new_reading_and_rollback(self):
        before, a = prepare()
        later, b = prepare([PAGES[0], PAGES[1].replace("125.5%", "127.5%")])
        self.load(before, a)
        self.load(later, b)
        self.assertTrue(self.load(before, a)["repeat"])
        with self.engine.begin() as con:
            uid = store.edition_key(next(iter(before.firms)), sha256(RAW).hexdigest())
            versions = [store.read(con, cur, uid) for cur in (before, later)]
            for scope, item, rate in zip([before, later], versions, ["125.5%", "127.5%"]):
                card = next(r for r in store.library(con, scope)["documents"] if r["id"] == uid)
                self.assertEqual(card["count"], 4)
                self.assertEqual(card["readingKey"], item["readingKey"])
                self.assertIn(rate, item["clauses"][2]["body"])
            self.assertNotEqual(versions[0]["readingKey"], versions[1]["readingKey"])
            self.assertEqual(con.scalar(sa.select(sa.func.count()).select_from(store.files)), 2)

    def test_stale_unbound_and_unsafe_material_is_rejected(self):
        def changed(value):
            return lambda doc: doc["records"][1]["outline"].update(value)
        for edit in [
            dict(legal="其他机构"), dict(digest="0"*64), dict(format="unverified"),
            dict(text="0"*64), dict(text="x"), dict(pages=1), dict(pages=True), dict(count=5),
            dict(extra=1), dict(marks=None), dict(marks=[dict(ordinal=1, page=1)]),
        ]:
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                self.load(*prepare(change=changed(edit)))
        for extra in [
            dict(ordinal=True), dict(ordinal=10), dict(page=3), dict(quote="误\u202e字样"),
            dict(page=1), dict(ordinal=4), dict(quote="待核文字"), dict(quote="条"),
        ]:
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                self.load(*prepare(marks=[dict(dict(ordinal=3, page=2, quote="维持担保比例"), **extra)]))
        mark = dict(ordinal=3, page=2, quote="维持担保比例")
        with self.assertRaises(ValueError):
            prepare(marks=[mark, mark])
        with self.engine.begin() as con:
            for table in store.TABLES.tables.values():
                self.assertEqual(con.scalar(sa.select(sa.func.count()).select_from(table)), 0, table.name)

    def test_quote_on_page_belongs_to_another_clause(self):
        # Article 2 spans both pages. A quote from article 2 on page 1 occurs
        # again in article 4 on page 2. The two independent subset checks pass.
        for copy in ["合同期限为", "合 同期限为", "合\n同期限为"]:
            pages = [PAGES[0], PAGES[1].replace("卖券还款", copy + "两年")]
            with self.subTest(copy=copy), self.assertRaises(ValueError):
                self.load(*prepare(pages, [dict(ordinal=2, page=2, quote="合同期限为")]))
        self.load(*prepare(marks=[dict(ordinal=2, page=2, quote="届满通知")]))

    def test_reposted_duplicate_and_notice_do_not_borrow_proof(self):
        def duplicate(doc):
            item = deepcopy(doc["records"][1])
            item["url"] += "?another=1"
            item.pop("outline")
            doc["records"].append(item)
        def notice(doc):
            a, b = doc["records"]
            a["outline"] = dict(b.pop("outline"), digest=a["digest"])
        for modify in [duplicate, notice]:
            with self.assertRaises(ValueError):
                prepare(change=modify)
