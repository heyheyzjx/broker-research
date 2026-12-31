"""Real requests and isolated document parsing with synthetic materials."""
from io import BytesIO
import json
from hashlib import sha256
from unittest.mock import patch
import unittest
from urllib.parse import quote
import zipfile

from fastapi.testclient import TestClient
from openpyxl import Workbook
from pypdf import PdfWriter
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.main import app
from app import contract_intake as intake
from app.models import ContractIntake

URL = "/admin/contract-imports"
FIRM = "松屿证券股份有限公司"
HEAD = {"X-Contract-Action": "admin"}


def bundle(pairs):
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as archive:
        for key, data in pairs:
            archive.writestr(key, data)
    return buf.getvalue()


def word():
    items = [FIRM + "融资融券合同（2026-1版）", "第一条 交易说明。", "第二条 资金用途。",
             "第三条 风险控制。", "第四条 期限说明。"]
    xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    xml += "".join("<w:p><w:r><w:t>" + line + "</w:t></w:r></w:p>" for line in items)
    return bundle([("word/document.xml", xml + "</w:body></w:document>")])


class IntakeTests(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        self.addCleanup(engine.dispose)
        ContractIntake.__table__.create(engine)
        self.db = sessionmaker(bind=engine)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.actor = self.enterContext(patch("app.main.current_user", return_value={"id": 19, "is_admin": True}))
        self.enterContext(patch.object(intake, "SessionLocal", self.db))
        self.enterContext(patch("app.routers.contract_intake.SessionLocal", self.db))
        self.published = set()
        self.enterContext(patch.object(intake, "issuers", return_value=([FIRM], self.published)))

    def send(self, name, data):
        return self.client.post(URL, headers={**HEAD, "X-File-Name": quote(name)}, content=data)

    def test_permissions(self):
        self.assertEqual(self.client.post(URL, content=b"missing").status_code, 403)
        for user, code in [(None, 401), ({"id": 1, "is_admin": False, "menus": []}, 403)]:
            self.actor.return_value = user
            for verb, path in [("GET", ""), ("GET", "/key"), ("GET", "/key/file"),
                               ("POST", ""), ("PUT", "/key")]:
                self.assertEqual(self.client.request(verb, URL + path, headers=HEAD).status_code, code)

    def test_zip_review_repeat_and_download(self):
        data = word()
        first = self.send("材料.zip", bundle([("目录/融资融券合同.doc", data), ("2.docx", data),
                                           ("错误.pdf", b"not a pdf")]))
        self.assertEqual(first.status_code, 200)
        results = first.json()
        self.assertEqual([r["status"] for r in results][:2], ["待复核", "已导入，跳过"])
        self.assertIn("无法读取", results[2]["status"])
        records = self.client.get(URL).json()
        self.assertEqual(records["total"], 1)
        row = records["items"][0]
        self.assertNotIn("analysis", row)
        self.assertEqual((row["legal"], row["version"], row["kind"], row["count"], row["media"]),
                         (FIRM, "2026-1版", "contract", 4, "docx"))
        target = URL + "/" + sha256(data).hexdigest()
        item = self.client.get(target).json()
        self.assertEqual(item["analysis"]["clauses"][2]["ordinal"], 3)
        file = self.client.get(target + "/file")
        self.assertEqual(file.content, data)
        self.assertIn("attachment", file.headers["content-disposition"])
        review = dict(version="", effective=None, note="示例", kind="contract", legal="未知", revision=1)
        self.assertEqual(self.client.put(target, json=review, headers=HEAD).status_code, 400)
        review.update(legal=FIRM)
        invalid = dict(review, note="bad\x00note")
        self.assertEqual(self.client.put(target, json=invalid, headers=HEAD).status_code, 400)
        self.assertEqual(self.client.put(target, json=review, headers=HEAD).status_code, 200)
        self.assertEqual(self.client.put(target, json=review, headers=HEAD).status_code, 409)
        self.assertEqual(self.client.get(URL + "?pending=true").json()["total"], 0)
        self.assertEqual(self.client.get(target).json()["reviewer"], 19)

    def test_archive_guards(self):
        for f in ["../bad.pdf", "/bad.pdf", "nested.zip", "bad\\x.pdf"]:
            self.assertEqual(self.send("a.zip", bundle([(f, word())])).status_code, 400)
        self.assertEqual(self.send("a.zip", bundle([(str(i), b"a") for i in range(25)])).status_code, 400)
        self.assertEqual(self.send("a.zip", b"invalid").status_code, 400)
        with patch.object(intake, "LIMIT", 4):
            self.assertEqual(self.send("a.docx", b"abcde").status_code, 413)
        data = word()
        self.published.add(sha256(data).hexdigest())
        self.assertIn("正式目录", self.send("a.docx", data).json()[0]["status"])
        self.assertEqual(self.client.get(URL).json()["total"], 0)

    def test_scan_and_sheet(self):
        writer = PdfWriter()
        writer.add_blank_page(300, 200)
        doc = BytesIO()
        writer.write(doc)
        self.assertIn("仅存原件", self.send("扫描.pdf", doc.getvalue()).json()[0]["status"])
        book = Workbook()
        book.active.append(["修订前", None, "修订后"])
        sheet = BytesIO()
        book.save(sheet)
        self.assertEqual(self.send("修订对照.xlsx", sheet.getvalue()).json()[0]["status"], "待复核")
        self.assertEqual(self.client.get(URL).json()["items"][0]["kind"], "comparison")

    def test_ambiguous_sources_and_versions(self):
        firms = [FIRM, "星河证券有限公司"]
        cases = [
            ("依据星河证券交易所规则", ("", "other", "")),
            ("1\n2026-1 版\n松屿证券融资融券业务合同", (FIRM, "contract", "2026-1版")),
            ("松屿证券融资融券合同\n合同版本：202604", (FIRM, "contract", "202604")),
            ("融资融券合同条款变更通知书\n原9.0版", ("", "comparison", "")),
            ("松屿证券融资融券合同 甲方：客户 通知地址：", (FIRM, "contract", "")),
            ("关于启用松屿证券融资融券合同的通知", (FIRM, "notice", "")),
            ("松屿证券与星河证券有限公司", ("", "other", "")),
        ]
        for sample, expected in cases:
            self.assertEqual(intake.identify("1.pdf", sample, firms), expected)

    def test_corrupted_member_does_not_skip_sibling(self):
        payload = bundle([("bad.pdf", b"damaged"), ("good.docx", word())])
        response = self.send("batch.zip", payload.replace(b"damaged", b"invalid", 1))
        first, second = response.json()
        self.assertIn("无法读取", first["status"])
        self.assertEqual(second["status"], "待复核")
        self.assertEqual(self.client.get(URL).json()["total"], 1)

    def test_protected_pdf_is_archive_only(self):
        writer = PdfWriter()
        writer.add_blank_page(300, 200)
        writer.encrypt("synthetic")
        doc = BytesIO()
        writer.write(doc)
        original = doc.getvalue()
        self.assertIn("仅存原件", self.send("old.pdf", original).json()[0]["status"])
        path = URL + "/" + sha256(original).hexdigest()
        self.assertEqual(self.client.get(path).json()["analysis"]["characters"], 0)
        self.assertEqual(self.client.get(path + "/file").content, original)


class RegistryIntegrationTests(unittest.TestCase):
    def test_published_registry_uses_calendar_dates_and_preserves_digests(self):
        entry = dict(legal=FIRM, business="融资融券", domains=["www.demo.example.org"])
        registry = dict(url="https://jg.sac.net.cn/basicPublicityPub", checked="2025-03-01",
                        entries=[entry], other=0, review=0, total=1)
        digest = "a" * 64
        with patch.object(intake.margin_contracts, "INDEX") as index:
            def serve(value):
                index.read_bytes.return_value = json.dumps(
                    dict(registry=value, records=[dict(digest=digest)])).encode()
            serve(None)
            self.assertEqual(intake.issuers(), ([], {digest}))
            serve(registry)
            self.assertEqual(intake.issuers(), ([FIRM], {digest}))
            serve(dict(registry, checked="2999-01-01"))
            with self.assertRaisesRegex(ValueError, "日期"):
                intake.issuers()
