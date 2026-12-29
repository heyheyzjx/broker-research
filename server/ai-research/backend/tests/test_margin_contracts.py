"""只用虚构样例。合同原件、资格名单与入池的公告线索分别校验。"""
from copy import deepcopy
from datetime import datetime, timezone
import json
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError

from app import margin_contracts as mc
from app.main import app


DAY = "2025-03-01"
FIRM = "松屿证券"
FULL = FIRM + "股份有限公司"
BASE = "https://www.demo.example.org"
FILE = "https://pdf.demo.example.org"
NOTICE = BASE + "/announcements/01"
GUIDE = FILE + "/2025.pdf"
INDEX = BASE + "/margin/"
STAMP = datetime(2025, 2, 27, 17, 0, tzinfo=timezone.utc)
API = "/broker/margin-contracts"


def fixture():
    return dict(
        format="margin-contracts/1",
        registry=dict(url="https://jg.sac.net.cn/basicPublicityPub", checked=DAY, total=4, other=1, review=1,
                      entries=[dict(legal=FULL, business="融资融券", domains=["www.demo.example.org"]),
                               dict(legal="云岫证券有限公司", business="融资融券", domains=[])]),
        sources=[dict(broker=FIRM, legal=FULL, hosts=["www.demo.example.org", "pdf.demo.example.org"],
                      page=INDEX, section="证券金融 / 融资融券", checked=DAY)],
        records=[dict(broker=FIRM, url=NOTICE, source=INDEX, title="关于修订《融资融券合同》的公告", published="2025-01-01",
                      effective="2025-02-01", evidence="新合同自2025年2月1日起适用。", digest="a" * 64, checked=DAY,
                      kind="notice", topics=["生效时间"], related=[GUIDE]),
                 dict(broker=FIRM, url=GUIDE, source=NOTICE, title="融资融券合同（2025版）", version="2025版",
                      digest="b" * 64, checked=DAY, kind="contract", related=[NOTICE])])


def row(path, title="关于修订《融资融券合同》的公告", published_at=STAMP, url=""):
    return SimpleNamespace(title=title, url=url or BASE + path, published_at=published_at,
                           discovered_at=STAMP, body="不可外发")


class RegistryTests(TestCase):
    def test_directory_dates_cannot_set_publication_or_effective_dates(self):
        doc = fixture()
        row = doc["records"][1]
        row["source"] = INDEX + "download/one"
        pin = row["directory"] = dict(legal=FULL, front=INDEX, index=INDEX + "files/",
            source=row["source"], title=row["title"], digest=row["digest"],
            listed="2025-02-16", overview="2024-11-30", checked=DAY)
        before = deepcopy(doc)
        listed = next(x for x in mc.listing(doc)[2] if x["kind"] == "contract")
        self.assertEqual(doc, before)
        self.assertEqual(listed["directory"], {k: pin[k] for k in ("front", "index", "listed", "overview", "checked")})
        self.assertEqual((listed["published"], listed["effective"]), ("", ""))
        self.assertNotIn("digest", json.dumps(listed))
        for patch in ({"legal": FIRM}, {"digest": "c" * 64}, {"index": FILE + "/?token=test"},
                      {"source": INDEX}, {"front": INDEX + "other"}, {"title": "同名资料"},
                      {"index": "https://unlisted.example.org/list"}, {"index": row["url"]},
                      {"index": row["source"]}, {"overview": "2025-02-29"}, {"listed": "2100-06-03"},
                      {"listed": "2025-2-11"}, {"checked": "2024-11-29"}, {"listed": False}, {"other": 1}):
            with self.subTest(k=patch), self.assertRaises(ValueError):
                row["directory"] = dict(pin, **patch)
                mc.listing(doc)
        row["directory"] = pin
        for patch in ({"kind": "notice"}, {"published": "2025-02-16"},
                      {"effective": "2025-02-16", "evidence": "目录列示"}, {"directory": []}):
            with self.subTest(k=patch), self.assertRaises(ValueError):
                changed = deepcopy(doc)
                changed["records"][1].update(patch)
                mc.listing(changed)
        # Same bytes at another URL cannot silently lose or change the listing provenance.
        alias = deepcopy(row)
        alias["url"] = FILE + "/mirror.pdf"
        alias["directory"]["listed"] = "2025-02-05"
        doc["records"].append(alias)
        with self.assertRaises(ValueError):
            mc.listing(doc)
        alias.pop("directory")
        with self.assertRaises(ValueError):
            mc.listing(doc)

    def test_emits_only_qualified_firms_and_resolves_links(self):
        data = fixture()
        data["records"].append(dict(data["records"][1], url=FILE + "/alias.pdf"))
        data["records"][0]["related"].append(FILE + "/alias.pdf")
        sources, hosts, rows, aliases, registry = mc.listing(data)
        self.assertEqual(registry["unmatched"], ["云岫证券有限公司"])
        self.assertEqual((registry["total"], registry["qualified"], registry["review"]), (4, 2, 1))
        self.assertEqual(sources[0]["legal"], FULL)
        self.assertEqual(hosts["pdf.demo.example.org"], FIRM)
        self.assertIn(FILE + "/alias.pdf", aliases)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["effective"], "2025-02-01")
        self.assertEqual(rows[0]["related"], [rows[1]["id"]])
        self.assertEqual(rows[1]["related"], [rows[0]["id"]])
        self.assertEqual(rows[1]["effective"], "")
        self.assertEqual(rows[1]["published"], "")
        self.assertNotIn("digest", json.dumps(rows))

    def test_no_matching_licence_no_website(self):
        for licence in ["证券经纪", "融资融券咨询", "不含融资融券", "", "暂缓"]:
            data = fixture()
            data["registry"]["entries"][0]["business"] = licence
            with self.assertRaises(ValueError):
                mc.listing(data)
        for change in [
                dict(legal="松屿证券有限公司"), dict(legal="云岫证券有限公司"),
                dict(hosts=["www.demo.example.org", "other.example.org"]),
                dict(hosts=["www.demo.example.org", "pdf.demo.example.org.fake.example"]),
                dict(checked="2999-01-01"), dict(page="https://other.example.org/")]:
            data = fixture()
            data["sources"][0].update(change)
            with self.assertRaises(ValueError):
                mc.listing(data)
        for change in [dict(total=5), dict(entries=[]), dict(checked="2999-01-01"),
                       dict(review=-1), dict(url="https://demo.example.org/registry")]:
            data = fixture()
            data["registry"].update(change)
            with self.assertRaises(ValueError):
                mc.listing(data)
        data = fixture()
        data["registry"] = None
        with self.assertRaises(ValueError):
            mc.listing(data)
        self.assertFalse(mc.listing(dict(data, sources=[], records=[]))[0])

    def test_roster_counts_and_websites_require_unique_owners(self):
        for domain in ("com.cn", "www.com.cn", "www.cn", "org.cn", "bj.cn", "example.local", "https://example.org"):
            self.assertFalse(mc.official_domain(domain), domain)
        self.assertTrue(mc.official_domain("www.demo.com.cn"))
        self.assertTrue(mc.official_domain("demo.cn"))
        for replacement in [dict(legal=FULL.replace("证券", "证券 ")), dict(domains=["demo.example.org"]),
                            dict(domains=["pdf.demo.example.org"]), dict(domains=["other.cn", "other.cn"])]:
            data = fixture()
            data["registry"]["entries"][1].update(replacement)
            with self.assertRaises(ValueError):
                mc.listing(data)

    def test_ambiguous_identity_date_or_link_is_rejected(self):
        for change in [dict(evidence=""), dict(effective="2025-02-31"), dict(published="2025-03-02"),
                       dict(checked="2025-03-02"), dict(digest=""), dict(related=[INDEX]),
                       dict(related=[NOTICE]), dict(related=[GUIDE + "?ticket=key"]),
                       dict(topics=["重复", "重复"]), dict(kind="other"), dict(broker="其他"),
                       dict(body="不保留正文")]:
            data = fixture()
            data["records"][0].update(change)
            with self.assertRaises(ValueError):
                mc.listing(data)
        for change in [dict(url=GUIDE, digest="c" * 64), dict(version="2023版")]:
            data = fixture()
            data["records"].append({**data["records"][1], **change})
            with self.assertRaises(ValueError):
                mc.listing(data)
        data = fixture()
        data["sources"].append(deepcopy(data["sources"][0]))
        with self.assertRaises(ValueError):
            mc.listing(data)
        data["registry"]["entries"][1]["domains"] = ["second.example.org"]
        data["sources"][1].update(broker="云岫证券", legal="云岫证券有限公司",
                                  hosts=["second.example.org"], page="https://second.example.org/")
        data["records"][1].update(broker="云岫证券", url="https://second.example.org/text",
                                  source="https://second.example.org/")
        data["records"][0]["related"] = [data["records"][1]["url"]]
        with self.assertRaises(ValueError):
            mc.listing(data)

    def test_urls_only_allow_explicit_hosts_and_public_document_identity(self):
        hosts = ["www.demo.example.org"]
        for url in ["javascript:alert(1)", "//www.demo.example.org", BASE + ":81/text",
                    BASE + ".fake.example.org/text", BASE + "@other.example.org/", BASE + "/%2E%2E/secret",
                    BASE + "/a?token=public", BASE + "/b?next=https%3A%2F%2Ffake.example.org",
                    BASE + "/b?redirect=addr", BASE + "/#/%00", BASE + "/?r=%00", BASE + "/login.php", BASE + "/#/login", BASE + "/#//other"]:
            self.assertFalse(mc.official_url(url, hosts), url)
        self.assertEqual(mc.official_url(BASE + "/a?utm_campaign=t&v=2&isBlank#x", hosts),
                         BASE + "/a?v=2&isBlank")
        self.assertEqual(mc.official_url(BASE + "/#/notice/1", hosts), BASE + "/#/notice/1")
        self.assertNotEqual(mc.official_url(BASE + "/a?id=2", hosts), mc.official_url(BASE + "/a?id=4", hosts))


class Leads(TestCase):
    def test_classification(self):
        for text, kind in [("《融资融券业务合同》（2025年版）.PDF", "contract"),
                           ("两融补充协议", "supplement"), ("《融资融券合同》修订对照表", "comparison"),
                           ("关于发布新版融资融券合同的公告", "notice"),
                           ("关于《融资融券业务合同》条款变更的公告", "notice"),
                           ("《融资融券合同》补充协议", "supplement")]:
            self.assertEqual(mc.classify(text), kind, text)
        for title in ["关于调整融资融券标的证券的公告", "关于调整融资融券合同约定的保证金比例的公告",
                      "关于两融合约变更公告", "股票质押合同", "两融业务合同知识问答", "融资融券合同纠纷公告",
                      "协议回购业务公告", "融资融券合同到期提醒", "《融资融券风险揭示书》", "如何签订两融合同"]:
            self.assertIsNone(mc.classify(title), title)

    def test_pool_terms_and_deduplication(self):
        for term in ["p.visibility='public'", "s.kind='web_list'", "p.eligible", "NOT p.suppress_original",
                     "s.participation_mode='editorial'", "p.visible_after<=now()", "p.source_id=s.id", "a.title"]:
            self.assertIn(term, mc.PUBLIC)
        records = [row("/announcements/01?utm_source=old"), row("/new"), row("/new#top"),
                   row("/no-date", published_at=None), row("", url="https://foreign.example.org"),
                   row("/future", published_at=datetime(2099, 1, 2)), row("/news", "手续费调整通知")]
        _, hosts, _, urls, _ = mc.listing(fixture())
        found = list(mc.updates(hosts, urls, DAY, records))
        self.assertEqual([r["url"] for r in found], [BASE + "/new", BASE + "/no-date"])
        self.assertEqual(found[0]["published"], "2025-02-28")
        self.assertEqual(found[1]["published"], "")
        self.assertEqual(found[1]["collected"], "2025-02-28")
        self.assertFalse(any(r["verified"] or r["effective"] for r in found))
        self.assertNotIn("不可外发", str(found))

    def test_partial_increment_is_discarded(self):
        def broken(query):
            yield row("/new")
            raise SQLAlchemyError("隐藏")
        with patch.object(mc, "catalog", return_value=mc.listing(fixture())), \
                patch.object(mc.wechat_pool, "enabled", return_value=True), \
                patch.object(mc.wechat_pool, "ledger_rows", side_effect=broken):
            data = mc.index()
        self.assertEqual(data["updates"], "unavailable")
        self.assertEqual(len(data["records"]), 2)
        self.assertNotIn("/new", str(data))
        self.assertNotIn("隐藏", str(data))


class ContractAccess(TestCase):
    def test_actual_permission_and_no_store(self):
        user = dict(id=3, username="demo", is_admin=False, menus=[])
        client = TestClient(app)
        with patch("app.main.current_user", return_value=None), patch.object(mc, "index") as read:
            self.assertEqual(client.get(API).status_code, 401)
            read.assert_not_called()
        with patch("app.main.current_user", return_value=user), \
                patch.object(mc.wechat_pool, "enabled", return_value=False), \
                patch.object(mc, "catalog", return_value=mc.listing(fixture())) as read:
            for code, path in [("broker-margin", "/broker-feed.html"), ("broker-terminal", "/broker-terminal.html")]:
                user["menus"] = [dict(code=code, path=path)]
                self.assertEqual(client.get(API).status_code, 403)
            read.assert_not_called()
            user["menus"] = [dict(code="broker-margin", path="/broker-margin.html")]
            result = client.get(API)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.headers["cache-control"], "private, no-store")
            self.assertEqual(len(result.json()["records"]), 2)
            user["menus"] = []
            self.assertEqual(client.get(API).status_code, 403)
            self.assertEqual(read.call_count, 1)
            user["is_admin"] = True
            read.side_effect = ValueError("不应泄露")
            result = client.get(API)
            self.assertEqual(result.status_code, 503)
            self.assertNotIn("不应泄露", result.text)
