from datetime import datetime
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.main import app
from app.app_versions import upsert_app_version
from app.models import Base, User, InfoItem

PUBLIC = "/broker/apps/archive"
PRIVATE = "/admin/app-observations"
NOTE = dict(topic="extend", app_key="mock", platform="iOS", version="", observed_on="2025-01-01",
            finding="未找到", note="个人观察示例")


class ArchiveTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread":False})
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.session = sessionmaker(bind=engine)
        with self.session.begin() as db:
            db.add_all([User(id=i, username=f"demo{i}") for i in [1,2]])
            upsert_app_version(db, dict(app_key="mock", broker="云岫证券", app_name="云岫",
                store="app_store", version="5.2", notes="两融支持批量展期", url="https://example.org",
                published_at="2025-01-01T17:30:00Z"))
            upsert_app_version(db, dict(app_key="mock", broker="云岫证券", app_name="云岫",
                store="appgallery", version="5.2", notes="两融即将支持合约展期", url=""))
            for i, title in enumerate(["云岫证券两融合约展期", "两融 APP v5.2 合约展期",
                                       "两融 APP v5.1 和 v5.2 合约展期","非精选两融展期"]):
                db.add(InfoItem(title=title, source="云岫证券", url=f"https://mp.weixin.qq.com/{i}",
                    published_at=datetime(2025,9,1), pre_screen_reason="AIHOT 精选投影",
                    is_featured=int(i != 3), status="正常"))
        self.user = dict(id=1, is_admin=True, menus=[])
        for obj in (patch("app.deps.SessionLocal",self.session),
                    patch("app.main.current_user",return_value=self.user)):
            obj.start()
            self.addCleanup(obj.stop)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def test_reader_can_only_view_public_archive_with_terminal_menu(self):
        self.user["is_admin"] = False
        self.assertEqual(self.client.get(PUBLIC).status_code,403)
        self.user["menus"] = [dict(code="broker-terminal",path="/broker-terminal.html")]
        self.assertEqual(self.client.get(PUBLIC).status_code,200)
        for method, path in [("GET",PRIVATE),("POST",PRIVATE),("PUT",PRIVATE+"/1"),("DELETE",PRIVATE+"/1")]:
            self.assertEqual(self.client.request(method,path,json=NOTE).status_code,403)

    def test_pool_excerpt_deduplicates_and_cannot_assign_a_version(self):
        clue = dict(app_key="mock", feature_key="margin_contract", title="信用交易指南",
                    quote="两融 APP v5.2 进入合约展期", origin="body", reviewed=False,
                    published_at="2026-01-01T17:00:00", collected_at=None,
                    url="https://mp.weixin.qq.com/0")
        with patch("app.wechat_pool.snapshot", return_value={"rows": [clue, clue]}):
            data = self.client.get(PUBLIC).json()
        row, = [e for e in data["events"] if e["url"] == clue["url"]]
        self.assertEqual(row["quote"], clue["quote"])
        self.assertEqual(row["published"], "2026-01-02")
        self.assertIsNone(row["version"])
        self.assertEqual(row["candidates"], [])

    def test_personal_watchlist(self):
        url = "/broker/apps/follows"
        def change(value):
            return self.client.put(url + "/mock", json={"following": value})
        self.user.update(is_admin=False, menus=[dict(code="broker-feed", path="/broker-feed.html")])
        self.assertEqual(self.client.get(url).status_code, 403)
        self.assertEqual(change(True).status_code, 403)
        self.user["menus"] = [dict(code="broker-terminal", path="/broker-terminal.html")]
        self.assertEqual(self.client.put(url + "/bad", json={"following": True}).status_code, 404)
        self.assertEqual(self.client.put(url + "/mock", json={"following": True, "user_id":2}).status_code, 422)
        for _ in range(2):
            self.assertEqual(change(True).status_code, 200)
        result = self.client.get(url)
        self.assertEqual(result.json(), ["mock"])
        self.assertIn("no-store", result.headers["cache-control"])
        self.user.update(id=2, is_admin=True)
        self.assertEqual(self.client.get(url).json(), [])
        change(True)
        change(False)
        self.assertEqual(self.client.get(url).json(), [])
        self.user.update(id=1, is_admin=False)
        self.assertEqual(self.client.get(url).json(), ["mock"])
        self.assertEqual(self.client.get(PRIVATE).status_code, 403)
        self.assertEqual(change(False).status_code, 200)
        self.assertEqual(self.client.get(url).json(), [])

    def test_recent_updates_are_session_scoped_and_read_only(self):
        url = "/broker/apps/updates"
        with self.session.begin() as db:
            upsert_app_version(db, dict(app_key="mock", broker="云岫证券", app_name="云岫",
                store="app_store", version="5.3", notes="信用持仓查询", url="",
                published_at=datetime.utcnow()))
        self.user.update(is_admin=False, menus=[])
        self.assertEqual(self.client.get(url).status_code, 403)
        self.user["menus"] = [dict(code="broker-terminal", path="/broker-terminal.html")]
        self.assertEqual(self.client.get(url).json()["total"], 1)
        self.assertEqual(self.client.get(url + "?mine=true").json()["items"], [])
        self.client.put("/broker/apps/follows/mock", json={"following": True}).raise_for_status()
        response = self.client.get(url + "?mine=true&margin=true")
        self.assertIn("no-store", response.headers["cache-control"])
        self.assertEqual(response.json()["items"][0]["app_key"], "mock")
        self.user["id"] = 2
        self.assertEqual(self.client.get(url + "?user_id=1&mine=true").json()["items"], [])
        for query in ("days=91", "limit=101", "store=appgallery", "offset=-1", "q=" + "x" * 101):
            self.assertEqual(self.client.get(url + "?" + query).status_code, 422)
        self.assertEqual(self.client.get(url + "?q=%00").status_code, 400)

    def test_owner_scope_and_revision(self):
        response = self.client.post(PRIVATE,json=NOTE)
        self.assertEqual(response.status_code,201)
        url = PRIVATE + "/" + str(response.json()["id"]) + "?revision=1"
        self.assertNotIn(NOTE["note"],self.client.get(PUBLIC).text)
        self.user["id"] = 2
        self.assertEqual(self.client.get(PRIVATE).json(),[])
        self.assertEqual(self.client.put(url,json=NOTE).status_code,409)
        self.assertEqual(self.client.delete(url).status_code,409)
        self.user["id"] = 1
        self.assertEqual(self.client.put(url,json={**NOTE,"note":"更正"}).status_code,200)
        self.assertEqual(self.client.put(url,json=NOTE).status_code,409)
        result = self.client.get(PRIVATE)
        self.assertIn("no-store",result.headers["cache-control"])
        self.assertEqual(result.json()[0]["note"],"更正")
        self.assertEqual(self.client.delete(url[:-1]+"2").status_code,200)
        self.assertFalse(self.client.get(PRIVATE).json())

    def test_validation(self):
        for change in [dict(topic="bad"),dict(app_key="bad"),dict(owner_id=2),dict(note="  "),
                       dict(observed_on="2999-12-31")]:
            self.assertEqual(self.client.post(PRIVATE,json={**NOTE,**change}).status_code,422)

    def test_public_evidence(self):
        data = self.client.get(PUBLIC).json()
        articles = [r for r in data["events"] if r["source"]=="wechat"]
        self.assertEqual(len(articles),3)
        self.assertEqual(sum(bool(a["version"]) for a in articles),1)
        self.assertIn(["app_store","appgallery"],[a["candidates"] for a in articles])
        apple = next(r for r in data["events"] if r["source"]=="app_store")
        self.assertEqual(apple["published"],"2025-01-02")
        self.assertEqual(apple["kind"],"商店披露")
        self.assertEqual(next(r for r in data["events"] if r["source"]=="appgallery")["kind"],"待核实")
        self.assertEqual(data["apps"][0]["stores"]["appgallery"]["missing_date"],1)
        self.assertEqual(len(self.client.get(PUBLIC+"?topic=batch").json()["events"]),1)

    def test_qualified_xiaomi_is_distinct_and_untrusted_material_does_not_count(self):
        from hashlib import sha256
        from app.android_apps import FORMAT, directory
        from app.models import AppVersion
        app, pair = directory()["app-cc"]
        package = pair["package"]
        quote = "两融交易持仓增加展示内容"
        proof = dict(kind=FORMAT, notes=sha256(quote.encode()).hexdigest(), developer=pair["xiaomi"],
                     track=pair["track"], package=package, version="5.2", date="2026-06-02",
                     batch="0"*64, page="1"*64, peer="2"*64)
        with self.session.begin() as db:
            for store, ver in (("xiaomi","5.2"), ("xiaomi","5.1"), ("tencent","5.2")):
                db.add(AppVersion(app_key="app-cc", version=ver, notes=quote, platform="android",
                    app_name=app["app_name"], broker=app["broker"], store=store, package=package,
                    store_app_id=package, published_at=datetime(2026,6,2), external_version_id=ver,
                    url="https://app.mi.com/details?id="+package, raw_payload={"_store_original":proof}))
            upsert_app_version(db, dict(app_key="app-cc", broker=app["broker"], app_name=app["app_name"],
                store="app_store", version="5.2", notes=quote, store_app_id=pair["track"],
                url="https://apps.apple.com/cn/app/id"+pair["track"], published_at="2026-06-01T00:00:00Z"))
        data = self.client.get(PUBLIC+"?topic=positions").json()
        product = next(a for a in data["apps"] if a["key"]=="app-cc")
        self.assertEqual(set(product["stores"]), {"xiaomi", "app_store"})
        self.assertEqual(product["stores"]["xiaomi"]["count"], 1)
        self.assertEqual([(e["source"],e["kind"]) for e in data["events"]],
                         [("xiaomi","商店披露"),("app_store","商店披露")])
        self.assertNotIn("proof", str(data))

    def test_timing_uses_publication_day_not_collection(self):
        from app.routers.app_archive import version_dates
        rows = [("app_store","5.2",datetime(2025,1,1,17)),("appgallery","5.2",None)]
        result = version_dates(rows, "5.2", "2025-01-01")
        self.assertEqual(result[0]["days"], -1)
        self.assertIsNone(result[1]["days"])
        self.assertEqual(version_dates(rows, "5.2", "2025-01-02")[0]["days"], 0)
        self.assertEqual(version_dates(rows, "5.2", "2025-01-04")[0]["days"], 2)
        self.assertTrue(version_dates(rows+rows, "5.2", "2025-01-01")[0]["ambiguous"])
        self.assertIsNone(version_dates(rows, "5.2", None)[0]["days"])
        self.assertEqual(version_dates(rows, None, "2025-01-01"), [])

    def test_missing_context_and_restrictions(self):
        from app.routers.app_archive import disclosure
        pattern = "展期"
        self.assertIn("不同条目", disclosure("两融新增预警；理财产品支持展期",pattern)[1])
        self.assertTrue(disclosure("两融暂不支持展期",pattern)[1])
        self.assertEqual(disclosure("优化体验；两融新增展期",pattern), ("两融新增展期",""))

    def test_archive_and_timeline_share_release_and_action_boundaries(self):
        from app.routers.app_archive import TOPICS, disclosure
        from app.app_features import section_keys
        for topic, key, quote in [
            ("batch", "margin_contract", "【优化】合约展期批量展期优化"),
            ("transfer", "margin_collateral", "【新增】担保品支持批量划转"),
            ("calculator", "margin_calculator", "【两融】新增提保计算器、资产提取计算器"),
            ("warning", "margin_risk", "信用持仓支持表头编辑，增加预计维保比例等信息"),
            ("orders", "margin_smart", "【两融】支持大额委托自动拆单"),
            ("orders", "margin_smart", "新增4个信用条件单，支持时间条件"),
            ("orders", "margin_smart", "新增融资定价买入条件单"),
            ("contract", "margin_contract", "信用负债支持按证券展示"),
            ("contract", "margin_contract", "资产负债和可用保证金查询优化"),
            ("repay", "margin_repay", "优化信用现金还款体验，支持指定合约偿还"),
            ("positions", "margin_positions", "两融持仓增加个股当日盈亏"),
            ("lending", "margin_transfer", "可融券查询增加多维度筛选"),
        ]:
            with self.subTest(topic=topic):
                self.assertIn(key,section_keys(quote))
                self.assertEqual(disclosure(quote, TOPICS[topic][1]), (quote,""))
        fees="新增两融偿还息费查询、到期合约提醒等功能"
        self.assertEqual(disclosure(fees, TOPICS["contract"][1]), ("",""))
        for topic in ("notify","rates"):
            self.assertEqual(disclosure(fees, TOPICS[topic][1]), (fees,""))
        batch=TOPICS["batch"][1]
        self.assertEqual(disclosure("v2.0 新增条件单 v1.0 两融支持批量展期",batch,"2.0"), ("",""))
        self.assertEqual(disclosure("新增条件单。历史更新 两融支持批量展期",batch,"2.0"), ("",""))
        self.assertIn("不同条目",disclosure("1.两融优化 2.理财支持批量展期",batch)[1])
        self.assertTrue(disclosure("两融预计下周上线批量展期",batch)[1])

    def test_trade_controls_require_credit_context(self):
        from app.routers.app_archive import TOPICS, disclosure
        from app.app_features import section_keys, note_sections
        for topic, quote in [
            ("fills", "信用历史成交支持2009年以来数据"),
            ("order_settings", "两融委托增加数量步长设置"),
            ("bank_transfer", "优化两融转账金额提示和转账流水查询"),
        ]:
            self.assertEqual(disclosure(quote, TOPICS[topic][1]), (quote, ""))
        self.assertEqual(disclosure("普通账户新增历史成交查询", TOPICS["fills"][1]), ("",""))
        self.assertIn("其他业务",disclosure("两融首页优化，普通账户新增历史成交查询", TOPICS["fills"][1])[1])
        for q in ("非信用条件单新增提醒", "信用模拟账户支持批量撤单", "信用债交易新增条件单"):
            self.assertNotIn("margin_smart", section_keys(q))
        self.assertEqual(note_sections("捷·交易：担保品支持批量划转 慧·服务：投顾直播上线","2.0"),
                         ["捷·交易：担保品支持批量划转 ", "慧·服务：投顾直播上线"])
