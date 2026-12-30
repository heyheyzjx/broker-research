"""Use synthetic contracts only, in a disposable database."""
from hashlib import sha256
from io import BytesIO
import json
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient
import sqlalchemy as sa
from sqlalchemy.pool import StaticPool

from app import contract_store as store, contract_archive as archive, contract_text
from app.main import app
from test_margin_contracts import fixture, API

BASE = API + "/library"

PAGES = [
    "目录\n第一条........1\n松屿证券融资融券合同\n第一章 声明\n第一条 客户知悉风险。\n"
    "第二章 交易管理\n第一节 期限\n第二条 合同期限为",
    "两年，届满通知以书面为准。\n第二节 担保与还款\n第 三 条 维持担保比例低于 125.5% 时发送通知。\n"
    "第四条 卖券还款。\n（以下无正文）\n签署页\n风险揭示书",
]
RAW = b"%PDF-1.7\nSynthetic version A\n%%EOF"
DATE_PAGES = [
    "第一条 适用范围。\n第二条 按申请日登记。",
    "第 三 条　约定的核对日为非交易日的，",
    "顺延一个交易日。\n第四条 送达。\n（以下无正文）",
]


def pack(original=RAW, pages=PAGES, state="indexed", count=4, modify=None, page_count=2):
    notice = "变更公告\n新条款自发布之日起生效。".encode()
    doc = fixture()
    info = {}
    objects = {}
    for i, (body, media, text) in enumerate(((notice, "text", []), (original, "pdf", pages))):
        digest = sha256(body).hexdigest()
        doc["records"][i]["digest"] = digest
        encoded = json.dumps(text, ensure_ascii=False).encode()
        info[digest] = dict(media=media, size=len(body), text=sha256(encoded).hexdigest(),
                            textSize=len(encoded), state=state if i else "original",
                            pages=page_count if i else 0, count=count if i else 0)
        objects[digest] = body + encoded
    doc["records"][1]["published"] = "2025-01-08"
    if modify:
        modify(doc)
    current = store.scope(doc)
    manifest = dict(format="margin-library/1", catalog=current.batch, files=info)
    return current, json.dumps(manifest).encode() + b"\n" + b"".join(objects[d] for d in sorted(objects))


class NumberedText(TestCase):
    def test_chapters_sections_and_physical_pages(self):
        rows = contract_text.extract(PAGES)
        self.assertEqual([r["ordinal"] for r in rows], [1, 2, 3, 4])
        self.assertEqual(rows[0]["chapter"], "第一章 声明")
        self.assertEqual(rows[1]["chapter"], "第二章 交易管理")
        self.assertEqual(rows[1]["section"], "第一节 期限")
        self.assertEqual(rows[2]["section"], "第二节 担保与还款")
        self.assertNotIn("第二节", rows[1]["body"])
        self.assertIn("合同期限为两年", rows[1]["body"])
        self.assertIn("125.5%", rows[2]["body"])
        self.assertEqual((rows[1]["firstPage"], rows[1]["lastPage"]), (1, 2))
        self.assertNotIn("签署页", rows[-1]["body"])
        self.assertEqual(rows[-1]["label"], "第四条")

    def test_printed_page_labels_and_separate_execution_sheet(self):
        heading = "松屿证券\n松屿证券股份有限公司融资融券合同\n"
        clauses = contract_text.extract([
            heading + "第一条 客户。\n第二条 资金。\n融资融券合同 1",
            heading + "第三条 交易。\n2 融资融券合同",
            heading + "第四条 期限。\n融资融券合同 3",
            "松屿证券股份有限公司融资融券合同签署页\n预留签名栏。",
        ])
        self.assertEqual([r["body"] for r in clauses], ["第一条客户。", "第二条资金。", "第三条交易。", "第四条期限。"])
        self.assertEqual(clauses[-1]["lastPage"], 3)

    def test_date_condition_can_start_a_numbered_provision(self):
        rows = contract_text.extract(DATE_PAGES)
        self.assertEqual([r["label"] for r in rows], ["第一条", "第二条", "第三条", "第四条"])
        self.assertEqual(rows[1]["body"], "第二条按申请日登记。")
        self.assertEqual(rows[2]["body"], "第三条约定的核对日为非交易日的，顺延一个交易日。")
        self.assertEqual((rows[2]["firstPage"], rows[2]["lastPage"]), (2, 3))

    def test_date_condition_is_not_enough_to_infer_a_missing_heading(self):
        text = "\n".join(DATE_PAGES)
        for bad in (
            text.replace("登记。", "登记，适用"),
            text.replace("条　约定", "条约定"),
            text.replace("第二条 ", "第二条"),
            text.replace("交易日。", "交易日，参见"),
            text.replace("第四条", "第五条"),
            text.replace("第 三 条", "第二条"),
            text.replace("核对日为非交易日的，", "核对程序仍适用，"),
            text.replace("约定的", "规定的"),
            text.replace("第四条 送达。", "第四条 约定的交割日为非交易日的，顺延。\n第五条 送达。"),
        ):
            with self.subTest(text=bad):
                self.assertEqual(contract_text.extract([bad]), [])

    def test_existing_full_chain_takes_precedence_over_apparent_date_heading(self):
        rows = contract_text.extract([DATE_PAGES[0], DATE_PAGES[1],
                                      "不另通知。\n第三条 凭证。\n第四条 送达。"])
        self.assertEqual(len(rows), 4)
        self.assertIn("核对日", rows[1]["body"])
        self.assertEqual(rows[2]["body"], "第三条凭证。")

    def test_date_condition_cannot_join_separate_documents(self):
        text = "\n".join(DATE_PAGES)
        for boundary in ("目录", "目 次", "签署页", "（以下无正文）", "附件一", "附表……5"):
            with self.subTest(boundary=boundary):
                self.assertFalse(contract_text.extract([text.replace("第二条", boundary + "\n第二条")]))

    def test_cross_references_and_gaps_do_not_create_clauses(self):
        self.assertFalse(contract_text.extract(["第一条 定义\n第三条 交收\n第四条 费用"]))
        self.assertFalse(contract_text.extract(["依照合同第一条、第二条、第三条和第四条。"]))
        self.assertFalse(contract_text.extract(["", "存档封面"]))
        self.assertFalse(contract_text.extract(["第一条 甲\n第二条 乙\n第三条 丙\n第四条 丁\n第六条 己"]))
        self.assertFalse(contract_text.extract(["第一条 甲\n第二条 乙\n第三条 丙\n第三条 疑义\n第四条 丁"]))
        self.assertEqual(contract_text.number("一百〇六"), 106)
        self.assertEqual(contract_text.number("壹佰贰拾伍"), 125)
        self.assertEqual(contract_text.number("０９"), 9)
        self.assertEqual(contract_text.number("一〇二"), 102)
        self.assertIsNone(contract_text.number("十百"))
        self.assertEqual(len(contract_text.extract(["第一条 客户满足\n第二条所述条件后申请。\n"
                        "第二条 实际条件。\n第三条 期限。\n第四条 送达。"])), 4)


class Archive(TestCase):
    def setUp(self):
        self.engine = sa.create_engine("sqlite://", connect_args={"check_same_thread": False},
                                      poolclass=StaticPool).execution_options(schema_translate_map={store.SCHEMA: None})
        self.addCleanup(self.engine.dispose)
        with self.engine.begin() as con:
            archive.install(con)

    def load(self, scope, bundle):
        with self.engine.begin() as con:
            return archive.ingest(con, scope, BytesIO(bundle))

    def test_roundtrip_original_numbering_and_metadata_separation(self):
        active, stream = pack()
        a = self.load(active, stream)
        self.assertEqual((a["files"], a["indexed"], a["clauses"], a["comparable"]), (2, 1, 4, 1))
        b = self.load(active, stream)
        self.assertEqual((b["added"], b["repeat"]), (0, True))
        with self.engine.connect() as con:
            result = store.library(con, active)
            self.assertNotIn("digest", str(result))
            self.assertNotIn("卖券还款", str(result))
            doc = next(r for r in result["documents"] if r["kind"] == "contract")
            self.assertEqual(doc["count"], 4)
            self.assertIn(doc["related"][0], {it["id"] for it in result["documents"]})
            self.assertEqual(store.read(con, active, doc["id"], True)[1], RAW)
            self.assertIn("卖券还款", store.read(con, active, doc["id"])["clauses"][3]["body"])

    def test_date_heading_roundtrips_with_page_boundaries(self):
        with self.assertRaises(ValueError):
            self.load(*pack(pages=DATE_PAGES, page_count=2))
        active, stream = pack(pages=DATE_PAGES, page_count=3)
        self.assertEqual(self.load(active, stream)["clauses"], 4)
        self.assertTrue(self.load(active, stream)["repeat"])
        with self.engine.connect() as con:
            doc = next(r for r in store.library(con, active)["documents"] if r["kind"] == "contract")
            provision = store.read(con, active, doc["id"])["clauses"][2]
            self.assertEqual((provision["label"], provision["firstPage"], provision["lastPage"]), ("第三条", 2, 3))
            self.assertIn("顺延一个交易日。", provision["body"])

    def test_retained_edition_does_not_inherit_directory_dates_or_links(self):
        def pin(doc):
            row = doc["records"][1]
            source = doc["sources"][0]
            row.pop("published")
            row["source"] = source["page"] + "redirect"
            row["directory"] = dict(legal=source["legal"], front=source["page"], index=source["page"] + "list/",
                                    source=row["source"], title=row["title"], digest=row["digest"],
                                    listed="2025-01-08", overview="2024-11-16", checked=row["checked"])
        first, saved = pack(modify=pin)
        self.load(first, saved)
        second, later = pack(RAW + b" edition")
        self.load(second, later)
        with self.engine.connect() as con:
            v1 = next(r for r in store.library(con, first)["documents"] if r["kind"] == "contract")
            self.assertEqual(v1["directory"]["listed"], "2025-01-08")
            self.assertEqual(v1["published"], "")
            documents = store.library(con, second)["documents"]
            self.assertEqual(len(documents), 3)
            self.assertFalse(any("directory" in r for r in documents))
            self.assertEqual(store.read(con, second, v1["id"], True)[1], RAW)

    def test_same_url_new_bytes_retains_original_and_old_snapshot_cannot_see_future(self):
        first, raw = pack()
        self.load(first, raw)
        second, new = pack(RAW + b" Edition B", modify=lambda d: d["records"][1].update(
            version="修订乙版", published="2025-02-09"))
        verified = self.load(second, new)
        self.assertEqual(verified["retained"], 1)
        self.assertEqual(verified["added"], 1)
        with self.engine.connect() as con:
            old = store.library(con, first)["documents"]
            latest = store.library(con, second)["documents"]
            self.assertEqual((len(old), len(latest)), (2, 3))
            self.assertEqual(sum(r["retained"] for r in latest), 1)
            v1 = next(r for r in latest if r["retained"])
            v2 = next(r for r in latest if r["kind"] == "contract" and not r["retained"])
            self.assertEqual(v1["url"], v2["url"])
            self.assertEqual(store.read(con, second, v1["id"], True)[1], RAW)
            self.assertIsNone(store.read(con, first, v2["id"]))
            self.assertEqual(v1["related"], [])
        self.assertTrue(self.load(first, raw)["repeat"])

    def test_removed_document_no_longer_accessible_by_old_id(self):
        first, raw = pack()
        self.load(first, raw)
        with self.engine.connect() as con:
            old = store.library(con, first)["documents"]
            old_id = next(r["id"] for r in old if r["kind"] == "contract")
        def new_url(doc):
            doc["records"][1]["url"] += "?doc=2"
            doc["records"][0]["related"] = [doc["records"][1]["url"]]
        second, new = pack(RAW + b" B", modify=new_url)
        self.load(second, new)
        with self.engine.connect() as con:
            self.assertEqual(len(store.library(con, second)["documents"]), 2)
            self.assertIsNone(store.read(con, second, old_id, True))
            self.assertEqual(con.scalar(sa.select(sa.func.count()).select_from(store.files)), 3)

    def test_incomplete_corrupt_and_unbound_material_rolls_back(self):
        scope, bundle = pack()
        other, _ = pack(RAW + b" B")
        for current, bad in [(scope, bundle[:-4]), (scope, bundle + b"x"), (other, bundle),
                             (scope, bundle.replace(b"Synthetic", b"Incorrect")),
                             pack(count=7), pack(state="scan", count=0), pack(original=b"<fake>")]:
            with self.assertRaises(ValueError):
                self.load(current, bad)
            with self.engine.connect() as con:
                for table in store.TABLES.tables.values():
                    self.assertEqual(con.scalar(sa.select(sa.func.count()).select_from(table)), 0)
        self.load(scope, bundle)
        with self.engine.begin() as con:
            con.execute(store.files.update().where(store.files.c.media == "pdf").values(content=b"changed"))
            uid = next(k for k, v in scope.records.items() if v["kind"] == "contract")
            with self.assertRaises(ValueError):
                store.read(con, scope, uid, file=True)

    def test_scans_are_archived_but_excluded_from_clause_counts(self):
        scope, payload = pack(pages=[], state="scan", count=0)
        self.assertEqual(self.load(scope, payload)["comparable"], 0)
        with self.engine.connect() as con:
            uid = next(k for k, v in scope.records.items() if v["kind"] == "contract")
            self.assertEqual(store.read(con, scope, uid)["clauses"], [])
            self.assertEqual(store.read(con, scope, uid, True)[1], RAW)

    def test_permission_file_safety_errors_and_no_store(self):
        scope, bundle = pack()
        self.load(scope, bundle)
        user = {"id": 7, "username": "read", "menus": [], "is_admin": False}
        client = TestClient(app)
        uid = next(k for k, v in scope.records.items() if v["kind"] == "contract")
        end = BASE + "/" + uid
        with patch("app.main.current_user", return_value=None), patch.object(store, "active") as m:
            for path in (BASE, end, end + "/file"):
                self.assertEqual(client.get(path).status_code, 401)
            m.assert_not_called()
        with patch("app.main.current_user", return_value=user), patch("app.deps.engine", self.engine), \
                patch.object(store, "active", return_value=scope) as m:
            for path in (BASE, end, end + "/file"):
                self.assertEqual(client.get(path).status_code, 403)
            m.assert_not_called()
            user["menus"] = [dict(code="broker-margin", path="/broker-margin.html")]
            self.assertEqual(len(client.get(BASE).json()["documents"]), 2)
            self.assertEqual(client.get(end).json()["count"], 4)
            self.assertEqual(client.get(BASE + "/test/file").status_code, 404)
            self.assertEqual(client.get(BASE + "/" + "0" * 32).status_code, 404)
            result = client.get(end + "/file")
            self.assertEqual(result.content, RAW)
            self.assertEqual(result.headers["content-type"], "application/octet-stream")
            self.assertEqual(result.headers["cache-control"], "private, no-store")
            self.assertIn("attachment", result.headers["content-disposition"])
            self.assertIn("sandbox", result.headers["content-security-policy"])
            m.side_effect = ValueError("do not forward")
            failed = client.get(BASE)
            self.assertEqual(failed.status_code, 503)
            self.assertNotIn("do not forward", failed.text)
