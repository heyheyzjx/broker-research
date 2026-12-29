"""Synthetic public library tests. The search never reads attachment blobs."""
from io import BytesIO
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient
import sqlalchemy as sa
from sqlalchemy.pool import StaticPool

from app import contract_search as lookup, contract_store as store, contract_archive as archive
from app.main import app
from test_contract_amendments import pair
from test_contract_library import BASE, RAW, pack


class SearchText(TestCase):
    def test_term_boundaries_and_literal_symbols(self):
        body = "查阅附表。维持担\n保 比例为１２５．５％，期限 T 2 日。"
        self.assertIn("维持担保比例", lookup.snippet(body, lookup.terms("维持担保比例 125.5%")))
        self.assertIsNone(lookup.snippet(body, ["t2"]))
        self.assertIsNone(lookup.snippet("12\n5%", ["125%"]))
        self.assertIsNone(lookup.snippet(body, [".*"]))
        self.assertEqual(lookup.terms(" T1　t1 %"), ["t1", "%"])
        self.assertLess(len(lookup.snippet("甲"*200+"合约"+"乙"*200, ["合约"])), 90)
        self.assertEqual(lookup.snippet("T+1 通过 APP 通知", ["app"]), "T+1 通过 APP 通知")
        self.assertIn("T+1", lookup.snippet("ß"*100 + "T+1 日通知", ["t+1"]))
        for text in ("", "  ", "A B C D E", "展"*49, "展\0", "展\u200b期", None):
            with self.subTest(text), self.assertRaises(lookup.NarrowQuery):
                lookup.terms(text)

    def test_business_phrases_are_literal_and_anchor_the_excerpt_at_the_first_mention(self):
        self.assertEqual(len(lookup.SUBJECTS), 15)
        for key, words in lookup.SUBJECTS.items():
            self.assertEqual(len(words), len(set(words)), key)
            for word in words:
                self.assertRegex(word, r"^[一-鿿]{2,16}$")
                found = lookup.snippet("ß" * 80 + " ".join(word) + "后" * 100, words, alternatives=True)
                self.assertIn(word, found)
        self.assertIn("追保", lookup.snippet("追保" + "乙"*70 + "追加担保", lookup.SUBJECTS["追加担保"], alternatives=True))
        self.assertIsNone(lookup.snippet("还款与第三方担保", lookup.SUBJECTS["追加担保"], alternatives=True))
        self.assertIsNone(lookup.snippet("追，保", lookup.SUBJECTS["追加担保"], alternatives=True))


class LibrarySearch(TestCase):
    def setUp(self):
        self.engine = sa.create_engine("sqlite://", connect_args={"check_same_thread": False},
                                      poolclass=StaticPool).execution_options(schema_translate_map={store.SCHEMA: None})
        self.addCleanup(self.engine.dispose)
        with self.engine.begin() as con:
            archive.install(con)

    def ingest(self, pair):
        current, raw = pair
        with self.engine.begin() as con:
            archive.ingest(con, current, BytesIO(raw))
        return current

    def test_search_reports_only_explicit_matches_and_one_query_for_readings(self):
        one = self.ingest(pack())
        two = self.ingest(pack(original=RAW + b" edition B"))
        statements = []
        sa.event.listen(self.engine, "before_cursor_execute", lambda _, _c, sql, *args: statements.append(sql))
        with self.engine.connect() as con:
            found = lookup.search(con, two, "通知 比例")
            self.assertEqual(len([s for s in statements if "clauses" in s]), 1)
            self.assertFalse(any("content" in s for s in statements))
            self.assertEqual(len(found["matches"]), 2)
            self.assertEqual(len({m["id"] for m in found["matches"]}), 2)
            for item in found["matches"]:
                self.assertEqual((item["ordinal"], item["firstPage"], item["lastPage"]), (3, 2, 2))
                self.assertEqual(set(item), {"id", "ordinal", "label", "firstPage", "lastPage", "snippet"})
            self.assertEqual(found["searchKey"], store.library(con, two)["searchKey"])
            self.assertNotEqual(found["searchKey"], store.library(con, one)["searchKey"])
            self.assertEqual(len(lookup.search(con, one, "通知 比例")["matches"]), 1)
            self.assertEqual(lookup.search(con, two, "卖券还款 比例")["matches"], [])
            with patch.object(lookup, "MAX_HITS", 1), self.assertRaises(lookup.NarrowQuery):
                lookup.search(con, two, "通知")

    def test_subject_uses_one_scan_even_with_multiple_terms_and_keeps_every_edition(self):
        self.ingest(pack())
        scope = self.ingest(pack(original=RAW + b" edition B"))
        statements = []
        sa.event.listen(self.engine, "before_cursor_execute", lambda _, _c, sql, *args: statements.append(sql))
        with self.engine.connect() as con:
            found = lookup.search(con, scope, None, subject="还款还券")
            self.assertEqual(len([s for s in statements if "clauses" in s]), 1)
            self.assertFalse(any("content" in s for s in statements))
            self.assertIsNone(found["query"])
            self.assertEqual(found["subject"], "还款还券")
            self.assertIn("卖券还款", found["words"])
            self.assertEqual(found["searchKey"], store.library(con, scope)["searchKey"])
            self.assertEqual([m["ordinal"] for m in found["matches"]], [4, 4])
            self.assertEqual(len({m["id"] for m in found["matches"]}), 2)
            with patch.object(lookup, "MAX_HITS", 1), self.assertRaises(lookup.NarrowQuery):
                lookup.search(con, scope, None, subject="还款还券")
            self.assertNotIn("words", lookup.search(con, scope, "还款"))

    def test_scan_and_unauthorised_urls_never_contribute_text(self):
        self.ingest(pack())

        def other_url(doc):
            doc["records"][1]["url"] += "?edition=new"
            doc["records"][0]["related"] = [doc["records"][1]["url"]]

        new = self.ingest(pack(original=RAW + b" scan", pages=[], count=0, state="scan", modify=other_url))
        with self.engine.connect() as con:
            self.assertEqual(lookup.search(con, new, "比例")["matches"], [])
            self.assertEqual(lookup.search(con, new, None, subject="还款还券")["matches"], [])

    def test_missing_reading_fails_even_when_no_lines_match(self):
        current = self.ingest(pack())
        with self.engine.begin() as con:
            con.execute(sa.delete(store.articles).where(store.articles.c.ordinal == 4))
            with self.assertRaises(ValueError):
                lookup.search(con, current, "不存在")

    def test_amendments_match_both_words_in_one_column_and_respect_withdrawal(self):
        original = self.ingest(pair())
        later = self.ingest(pair(RAW+b" B"))
        withdrawn = self.ingest(pack(original=RAW+b" B", pages=[], state="original", count=0,
                                     modify=lambda d: d["records"][1].update(kind="comparison")))
        with self.engine.connect() as con:
            self.assertEqual(lookup.search(con, later, "120% 125%")["matches"], [])
            found = lookup.search(con, later, None, subject="展期续期")["matches"]
            self.assertEqual(len(found), 1)
            self.assertIsNone(found[0]["before"])
            self.assertIn("展期", found[0]["after"])
            self.assertEqual(lookup.search(con, withdrawn, None, subject="展期续期")["matches"], [])
            for word, before, after in (("125%", False, True), ("120%", True, False), ("比例", True, True),
                                        ("展期", False, True), ("旧附表", True, False)):
                hits = lookup.search(con, later, word)["matches"]
                self.assertEqual(len(hits), 1)
                self.assertEqual((bool(hits[0]["before"]), bool(hits[0]["after"])), (before, after))
                self.assertIn(hits[0]["id"], later.records)
            self.assertEqual(len(lookup.search(con, original, "125%")["matches"]), 1)
            self.assertEqual(lookup.search(con, withdrawn, "125%")["matches"], [])

    def test_route_reuses_existing_entitlement_and_does_not_disclose_before_authorisation(self):
        scope = self.ingest(pack())
        client = TestClient(app)
        user = {"id": 7, "username": "read", "menus": [], "is_admin": False}
        with patch.object(store, "active", return_value=scope) as active, patch("app.deps.engine", self.engine):
            for identity, status in [(None, 401), (user, 403)]:
                with patch("app.main.current_user", return_value=identity):
                    self.assertEqual(client.get(BASE, params={"search": "比例"}).status_code, status)
                    self.assertEqual(client.get(BASE, params={"subject": "还款还券"}).status_code, status)
                    active.assert_not_called()
            user["menus"] = [dict(code="broker-margin", path="/broker-margin.html")]
            with patch("app.main.current_user", return_value=user):
                self.assertNotIn("125.5%", client.get(BASE).text)
                response = client.get(BASE, params={"search": "比例"})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers["cache-control"], "private, no-store")
                self.assertEqual(len(response.json()["matches"]), 1)
                self.assertNotIn("卖券还款", response.text)
                result = client.get(BASE, params={"subject": "还款还券"})
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.headers["cache-control"], "private, no-store")
                self.assertIn("卖券还款", result.json()["matches"][0]["snippet"])
                for params in ({"subject": "不存在"}, {"subject": ""},
                               {"subject": "还款还券", "search": "通知"},
                               {"subject": "还款还券", "amendments": "true"},
                               {"search": ""}, {"search": "1 2 3 4 5"}, {"search": "比例", "amendments": "true"}):
                    self.assertEqual(client.get(BASE, params=params).status_code, 422)
