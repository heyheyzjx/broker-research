"""Synthetic notice extracts. The public feed must never carry excerpts from the archive."""
from copy import deepcopy
import json
from unittest import TestCase

import sqlalchemy as sa

from app import contract_archive, contract_objections as obj, contract_store, margin_contracts
from test_contract_attachments import digest, package
from test_margin_contracts import fixture, FULL

TERM = "2025年1月6日前（含）"
FORM = "书面提交并同时电话告知"
SECOND = "自本公告之日起三个工作日内"
QUOTE = f"如有异议，应于{TERM}{FORM}，下一交易日核对。投资者{SECOND}未书面提出异议的，视为接受。"
STEPS = [dict(role="request", period=TERM, action=FORM),
         dict(role="silence", period=SECOND, action="未书面提出异议")]


def sample(content=QUOTE, quote=QUOTE, steps=STEPS, codec="utf-8", media="html"):
    doc, raw = fixture(), content.encode(codec)
    row = doc["records"][0]
    row.update(digest=digest(raw), related=[])
    row["objection"] = dict(format="margin-objection/1", legal=FULL, digest=row["digest"],
                            quote=quote, page=0, steps=deepcopy(steps))
    doc["records"] = [row]
    return doc, {digest(raw): (media, raw)}


class ReviewTests(TestCase):
    def test_dates_or_relative_language_are_not_normalized_to_a_deadline(self):
        for expression, categories in [
            ("2025年1月3日至2025年1月6日", ["fixed"]),
            ("本公告发布之日起三日内", ["unspecified"]),
            ("2025年1月3日起2个交易日内", ["trading"]),
            ("公告之日起十个自然日内", ["calendar"]),
            ("本公告之日起五个工作日内（即2025年1月8日前）", ["working", "fixed"]),
            ("生效日前", ["effective"]),
        ]:
            self.assertEqual(obj.measures(expression), categories)
        for expression in ["下一交易日", "2025年1月6日", "2025年2月29日前",
                           "2025年3月2日至2025年1月3日", "工作日", "本公告之日起零日内", "两周"]:
            with self.subTest(expression=expression), self.assertRaises(ValueError):
                obj.measures(expression)

    def test_invalid_binds_or_ambiguous_fragment(self):
        for error in [dict(quote=QUOTE + "\u202e。"), dict(quote="x<script>。" + QUOTE), dict(page=True),
                      dict(legal="别的机构"), dict(steps=[]), dict(digest="f"*64), dict(annotation="ignored")]:
            doc, _ = sample()
            doc["records"][0]["objection"].update(**error)
            with self.subTest(error=error), self.assertRaises(ValueError):
                contract_store.scope(doc)
        for key, value in [("published", ""), ("kind", "contract"), ("kind", "comparison")]:
            doc, _ = sample()
            doc["records"][0][key] = value
            with self.assertRaises(ValueError):
                margin_contracts.listing(doc)
        for ix, key, value in [(0, "period", TERM[:-3]), (0, "action", "书面提交"),
                               (0, "period", "2025年1月7日前"), (1, "role", "request"),
                               (1, "period", SECOND[2:]), (0, "action", STEPS[1]["action"])]:
            doc, _ = sample()
            doc["records"][0]["objection"]["steps"][ix][key] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                contract_store.scope(doc)
        doc, _ = sample(quote=QUOTE.replace("应于", "未于"), steps=STEPS[:1])
        with self.assertRaises(ValueError):
            contract_store.scope(doc)

    def test_same_version_with_different_evidence_rejected(self):
        doc, _ = sample()
        doc["records"].append(deepcopy(doc["records"][0]))
        self.assertEqual(len(contract_store.scope(doc).records), 1)
        del doc["records"][1]["objection"]
        with self.assertRaises(ValueError):
            margin_contracts.listing(doc)

    def test_page_bound_for_checked_documents(self):
        doc, _ = sample()
        evidence = doc["records"][0]["objection"]
        obj.check_file(evidence, "docx", 0)
        evidence["page"] = 2
        obj.check_file(evidence, "pdf", 2)
        for media, pages in [("pdf", 1), ("docx", 0), ("html", 0), ("xls", 2)]:
            with self.assertRaises(ValueError):
                obj.check_file(evidence, media, pages)

    def test_cited_clause_and_notice_may_give_different_conditions(self):
        terms = [dict(role="reference", period="乙方公告或提示之日起五个交易日内", action="向柜台提出书面异议"),
                 dict(role="request", period="生效日前", action="书面提出并办理注销")]
        clause = ("原合同第一条约定，您未在乙方公告或提示之日起五个交易日内向柜台提出书面异议的，视为同意。"
                  "如不接受，请在生效日前书面提出并办理注销。")
        doc, _ = sample(clause, clause, terms)
        self.assertTrue(contract_store.scope(doc).records)
        doc["records"][0]["objection"]["steps"].reverse()
        with self.assertRaises(ValueError):
            contract_store.scope(doc)


class ImportTests(TestCase):
    def setUp(self):
        self.db = sa.create_engine("sqlite://").execution_options(schema_translate_map={contract_store.SCHEMA: None})
        self.addCleanup(self.db.dispose)
        with self.db.begin() as con:
            contract_archive.install(con)

    def load(self, doc, files):
        scope, stream = package(doc, files)
        with self.db.begin() as con:
            contract_archive.ingest(con, scope, stream)
            return contract_store.library(con, scope)["documents"]

    def test_html_is_bound_to_visible_once_or_rollback(self):
        for raw in ["<template>" + QUOTE + "</template>", "<script>" + QUOTE + "</script>",
                    '<div style="display: none;">' + QUOTE + "</div>", QUOTE * 2,
                    QUOTE.replace("工作日", "交易日"), QUOTE.replace("（含）", "")]:
            with self.subTest(raw=raw[:12]), self.assertRaises(ValueError):
                self.load(*sample(raw))
        with self.db.connect() as con:
            for t in contract_store.TABLES.tables.values():
                self.assertFalse(con.execute(t.select()).fetchall())

    def test_library_only_keeps_current_approved_quotes_without_private_metadata(self):
        doc, files = sample(QUOTE.replace("同时", "<b>同</b> 时\n"), codec="gb18030")
        feed = margin_contracts.listing(doc)[2]
        self.assertNotIn("objection", feed[0])
        rows = self.load(doc, files)
        self.assertEqual(rows, self.load(doc, files))
        self.assertNotIn(doc["records"][0]["digest"], json.dumps(rows))
        proof = rows[0]["objection"]
        self.assertEqual(set(proof), {"quote", "page", "steps"})
        self.assertEqual(proof["quote"], QUOTE)
        self.assertEqual([p["units"] for p in proof["steps"]], [["fixed"], ["working"]])
        doc, files = sample("新版本。" + QUOTE, media="text")
        rows = self.load(doc, files)
        self.assertEqual(sorted((r["retained"], "objection" in r) for r in rows),
                         [(False, True), (True, False)])
