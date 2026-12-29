import httpx
import unittest
from datetime import datetime
from unittest.mock import MagicMock, patch

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.app_features import extract_pending, extract_features_for_version, feature_matrix
from app.app_versions import upsert_app_version
from app.model_config import load_routes
from app.models import AppFeature, AppFeatureState, AppVersion, Base
from app.routers import broker as broker_router


def response(items):
    result = MagicMock()
    result.raise_for_status = lambda: None
    result.json.return_value = {"choices": [{"message": {"content": items}}]}
    return result


class AppFeatureTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def version(self, app_key="app-cj", version="1.0.0", notes="新增条件单和两融担保品查询", **extra):
        data = {
            "app_key": app_key, "broker": "长江证券", "app_name": "长江证券APP",
            "store": "app_store", "platform": "ios", "version": version,
            "url": f"https://example.com/{app_key}?v={version}",
            "publishedAt": extra.pop("publishedAt", "2026-01-02T00:00:00Z"),
            "summary": notes,
        }
        data.update(extra)
        row, _ = upsert_app_version(self.db, data)
        self.db.commit()
        return row

    def test_legacy_identity_across_terminal(self):
        from app.app_features import feature_timeline
        from app.app_icons import listings
        from app.app_identity import catalog
        from app.app_wechat import app_list
        from app.routers.app_archive import archive
        from app.models import AppFollow
        from app.routers.app_archive import my_follows, update_follow, FollowChoice
        from fastapi import Response
        for key, broker, product, number, apple in [
                ("app-cc", "长城证券", "长城炼金术", "5.22.0", "801000001"),
                ("app-gj", "国金证券", "国金佣金宝", "9.04.001", "801000002")]:
            primary = self.version(key, number, broker=broker, app_name=product, storeAppId=apple,
                                   notes="新增两融合约批量展期")
            alias = "legacy:" + key
            legacy = AppVersion(app_key=alias, broker=broker, app_name=broker, version=number,
                                store="app_store", platform="ios", external_version_id=number,
                                published_at=primary.published_at, url=f"https://apps.apple.com/cn/app/id{apple}?v={number}",
                                features_status="done")
            primary.features_status = "done"
            self.db.add(legacy)
            self.db.flush()
            for v in (legacy, primary):
                self.db.add(AppFeature(app_version_id=v.id, feature_key="margin_contract", domain="margin",
                                       feature=v.app_name, evidence="合约批量展期", published_at=v.published_at))
            self.db.add(AppFollow(user_id=12, app_key=alias))
            self.db.commit()
            matrix = feature_matrix(self.db, app_keys=[key], days=0)
            self.assertEqual([a["app_name"] for a in matrix["apps"]], [product])
            self.assertEqual(matrix["feature_count"], 1)
            self.assertEqual(matrix["cells"]["margin_contract"][key]["feature"], product)
            self.assertEqual(next(a for a in listings(self.db, catalog()) if a["app_key"] == key)["app_store"], 1)
            with patch("app.deps.SessionLocal", sessionmaker(bind=self.engine)):
                self.assertEqual(my_follows(Response(), {"id":12}), [key])
                update_follow(key, FollowChoice(following=False), Response(), {"id":12})
                self.assertFalse(my_follows(Response(), {"id":12}))
                result = broker_router.broker_apps(days=0, broker="", appKey=alias, store="app_store", limit=10)
                self.assertEqual(result["total"], 1)
                self.assertEqual(result["items"][0]["app_name"], product)
        self.assertEqual(len(archive(self.db, "batch")["apps"]), 2)
        self.assertEqual(len(app_list(self.db)), 2)
        timeline = feature_timeline(self.db, feature_key="margin_contract", days=0)
        self.assertEqual(len(timeline["items"]), 2)
        self.assertTrue(all(len(item["features"]) == 1 for item in timeline["items"]))
        self.assertEqual(self.db.query(AppVersion).count(), 4)

    def test_missing_source_uses_apple_id_on_sync(self):
        row = self.version(app_key="", broker="长城证券", app_name="长城证券",
                           url="https://apps.apple.com/cn/app/id801000001?v=1.0.0")
        self.assertEqual((row.app_key, row.app_name), ("app-cc","长城炼金术"))
        again = self.version("app-cc", broker="长城证券", app_name="长城炼金术")
        self.assertEqual(again.id, row.id)

    def test_mapping_requires_unique_product_and_consistent_store_id(self):
        from app.app_identity import AppMap
        records = [dict(source_id=k, broker="甲证券", app_name=n, trackId=t)
                   for k,n,t in [("a","甲交易","12345"),("b","甲财富","54321")]]
        mapping = AppMap(self.db, records)
        self.assertIsNone(mapping.resolve("app_store","甲证券","甲证券",None,""))
        self.assertEqual(mapping.resolve("app_store","甲证券","甲证券",None,
                                         "https://apps.apple.com/cn/app/id54321"),"b")
        self.assertIsNone(mapping.resolve("app_store","甲证券","甲交易","12345",
                                          "https://apps.apple.com/cn/app/id54321"))
        self.assertIsNone(mapping.resolve("app_store","乙证券","甲交易","12345",""))
        with self.assertRaises(ValueError):
            AppMap(self.db, records + records[:1])

    def test_credit_hints_require_explicit_scope_and_dont_affect_coverage(self):
        from app.app_features import feature_timeline
        self.version(notes="【新增】两融交易新增浮动授信额度申请功能 【信用交易】信用转账增加可取金额测算。"
                     "1、融资融券交易新增拆单功能 2、信用持仓支持成交明细查询。"
                     "新增两融净佣金查询功能。可融券查询增加多维度筛选。")
        matrix = feature_matrix(self.db, days=0, compact=True)
        hints = {r["feature_key"]: r for r in matrix["store_hints"]}
        self.assertEqual(set(hints), {"margin_credit", "margin_calculator", "margin_smart",
                                     "margin_positions", "margin_fills", "margin_rate", "margin_transfer"})
        self.assertEqual(hints["margin_calculator"]["quote"], "【信用交易】信用转账增加可取金额测算")
        self.assertEqual(matrix["feature_count"], 0)
        self.assertEqual(feature_timeline(self.db, days=0, feature_key="margin_smart")["store_hints"],
                         [hints["margin_smart"]])
        self.assertTrue(all(not v for v in matrix["cells"].values()))

    def test_site_review_only_counts_matching_store_identity_and_keeps_latest(self):
        from app.source_review import review
        for day, note, track in [(1,"新增信用持仓盈亏查询","801000001"),(2,"优化信用持仓盈亏查询","801000001"),
                                 (3,"支持两融持仓盈亏","9876543")]:
            item = self.version("app-cc", f"1.0.{day}", note, broker="长城证券", app_name="长城炼金术",
                                publishedAt=f"2026-01-0{day}T00:00:00Z")
            item.store_app_id = track
            self.db.commit()
        record = next(row for row in review(self.db)["organizations"] if row["name"] == "长城证券")
        app = next(v for v in record["apps"] if v["app_key"] == "app-cc")
        self.assertEqual(app["margin"], 1)
        self.assertEqual(app["sample"]["version"], "1.0.2")
        self.assertEqual(app["sample"]["store"], "app_store")
        self.assertNotIn("url", app["sample"])

    def test_verified_xiaomi_keeps_separate_versions_and_requires_exact_proof(self):
        from hashlib import sha256
        from app.app_features import feature_timeline
        from app.android_apps import FORMAT, directory
        app, pair = directory()["app-cc"]
        note = "1、两融交易持仓增加展示内容 2、两融资产负债查询增加展示内容"
        self.version("app-cc", "5.22.0", notes=note, broker=app["broker"], app_name=app["app_name"])
        package = pair["package"]
        proof = dict(kind=FORMAT, notes=sha256(note.encode()).hexdigest(), developer=pair["xiaomi"],
                     track=pair["track"], package=package, version="5.22.0", date="2026-06-02",
                     batch="0"*64, page="1"*64, peer="2"*64)
        row = AppVersion(app_key="app-cc", broker=app["broker"], app_name=app["app_name"], notes=note,
                         store="xiaomi", platform="android", package=package, store_app_id=package,
                         url="https://app.mi.com/details?id="+package, published_at=datetime(2026,6,2),
                         version="5.22.0", external_version_id="5.22.0", raw_payload={"_store_original":proof})
        self.db.add(row)
        self.db.commit()
        def store_hints():
            return feature_timeline(self.db, days=0, feature_key="margin_positions")["store_hints"]
        data = feature_matrix(self.db, days=0, compact=True)
        self.assertEqual(data["feature_count"],0)
        self.assertEqual([a["store"] for a in data["apps"]], ["app_store"])
        self.assertEqual({r["feature_key"] for r in data["store_hints"]}, {"margin_contract","margin_positions"})
        self.assertTrue(all(r["store"]=="xiaomi" and r["other_store"]=="app_store" and r["release_count"]==2
                            for r in data["store_hints"]))
        self.assertEqual([r["store"] for r in store_hints()], ["xiaomi","app_store"])
        self.assertNotIn("proof", store_hints()[0])
        from app.app_ledger import version_page
        def ledger(feature=""):
            return version_page(self.db, store="xiaomi", app_key="app-cc", days=0, broker="", limit=15, offset=0,
                                q="", quality="", collapse=False, feature_key=feature, adjacent=True)
        item = ledger()["items"][0]
        self.assertNotIn("proof", item)
        self.assertEqual({h["key"] for h in item["store_hints"]}, {"margin_contract", "margin_positions"})
        self.assertTrue(ledger("margin_positions")["items"][0]["match"]["hint"])
        for change in ({"package":"other.pkg"}, {"track":"1"}, {"version":"5.22"}, {"notes":"1"*64},
                       {"peer":None}, {"developer":"别家证券"}, {"date":"2026-06-01"}):
            row.raw_payload = {"_store_original":proof | change}
            self.db.commit()
            self.assertEqual([r["store"] for r in store_hints()], ["app_store"])
        self.assertFalse(ledger()["items"][0]["store_hints"])
        self.assertEqual(ledger("margin_positions")["total"], 0)
        row.raw_payload = {"_store_original":proof}
        row.store = "tencent"
        self.db.commit()
        self.assertEqual([r["store"] for r in store_hints()], ["app_store"])

    def test_no_cross_bullet_or_proposed_capabilities(self):
        self.version(notes="1、两融信息优化 2、普通账户新增条件单。新增信用卡授信额度申请。"
                     "【两融】临时维护 【理财】新增资产转出试算。融资融券暂不支持批量撤单。"
                     "优化两融登录；计划新增信用持仓盈亏。两融持仓成本价暂未支持。")
        hints = feature_matrix(self.db, days=0)["store_hints"]
        self.assertEqual([h["feature_key"] for h in hints], ["trade_conditional_order"])
        self.assertEqual(hints[0]["quote"], "2、普通账户新增条件单")

    def test_reminder_and_fee_query_are_not_contract_lookup(self):
        self.version(notes="新增两融偿还息费查询、到期合约提醒等功能。普通账户新增持仓股管理。"
                     "信用交易暂不支持担保品批量操作。计划新增两融持仓风险提示标记。")
        hints = feature_matrix(self.db, days=0)["store_hints"]
        self.assertEqual({h["feature_key"] for h in hints}, {"margin_rate", "margin_notify"})

    def test_explicit_credit_actions_are_hints_per_product(self):
        self.version(notes="信用资产负债查询增加逾期息费字段。信用交易新增持仓股管理。"
                     "信用交易支持担保品批量操作。两融持仓新增风险提示标记。"
                     "信用持仓账户新增证券资格属性变动提醒。")
        self.version("app-other", notes="信用交易新增负债汇总查询。")
        matrix = feature_matrix(self.db, days=0)
        pairs = {(h["app_key"], h["feature_key"]) for h in matrix["store_hints"]}
        self.assertEqual(pairs, {("app-cj", "margin_contract"), ("app-cj", "margin_positions"),
                                 ("app-cj", "margin_collateral"), ("app-cj", "margin_risk"),
                                 ("app-cj", "margin_notify"), ("app-other", "margin_contract")})
        self.assertEqual(matrix["feature_count"], 0)

    def test_all_app_versions_leave_out_raw_payload(self):
        from sqlalchemy import event
        self.version(raw={"vision_summary": "只应在单款核对时读取的材料"})
        statements = []
        event.listen(self.engine, "before_cursor_execute",
                     lambda conn, cur, sql, *args: statements.append(sql))
        with patch("app.deps.SessionLocal", sessionmaker(bind=self.engine)):
            data = broker_router.broker_apps(days=0, broker="", appKey="", store="", limit=10)
        self.assertEqual(len(data["items"]), 1)
        self.assertTrue(all("raw_payload" not in statement for statement in statements))
        self.assertNotIn("revisions", data["items"][0])
        self.assertNotIn("store_hints", data["items"][0])

    def test_store_hints_do_not_inflate_coverage(self):
        from app.app_features import feature_timeline
        row = self.version(notes="新增两融合约批量展期。即将支持网格交易。优化体验。新增登录；合约查询。")
        data = feature_matrix(self.db, days=0, compact=True)
        hint, = data["store_hints"]
        self.assertEqual(hint["quote"], "新增两融合约批量展期")
        self.assertEqual(hint["feature_key"], "margin_contract")
        self.assertNotIn(row.app_key, data["cells"]["margin_contract"])
        self.assertEqual(data["feature_count"], 0)
        self.assertEqual(feature_timeline(self.db, days=0, feature_key="margin_contract")["store_hints"], [hint])

    def test_timeline_keeps_source_rows_for_unversioned_and_historical_stores(self):
        from app.app_features import feature_timeline
        first = self.version(notes="新增两融合约展期")
        first.version = None
        second = self.version(store="appgallery", platform="android", storeAppId="C123456",
                              notes="新增两融合约展期")
        for row in (first, second):
            row.features_status = "done"
            self.db.add(AppFeature(app_version_id=row.id, feature_key="margin_contract",
                                   domain="margin", evidence="新增两融合约展期", feature="展期"))
        self.db.commit()
        history = feature_timeline(self.db, days=0, feature_key="margin_contract")
        self.assertEqual({i["id"]: i["features"][0]["text_verified"] for i in history["items"]},
                         {first.id: True, second.id: False})

    def test_timeline_text_must_be_literal_same_version_without_weakening_old_readings(self):
        from app.app_features import feature_timeline, timeline_text_evidence
        from types import SimpleNamespace
        row = self.version(notes="新增两融合约展期。信用账户支持额度查询。")
        row.features_status = "done"
        value = AppFeature(app_version_id=row.id, feature_key="margin_contract", domain="margin",
                           evidence="新增两融合约展期", feature="展期")
        self.db.add(value)
        self.db.commit()
        for evidence, flag in [("新增两融合约展期", True), ("合约 展期", False), ("图片中的合约展期", False)]:
            value.evidence = evidence
            self.db.commit()
            item, = feature_timeline(self.db, days=0, feature_key="margin_contract")["items"]
            self.assertEqual(item["features"][0]["evidence"], evidence)
            self.assertIs(item["features"][0]["text_verified"], flag)
        feature = SimpleNamespace(id=row.id, evidence="新增两融合约展期", feature_key="margin_contract")
        for text in ("暂不支持新增两融合约展期。", "普通账户新增两融合约展期暂未上线。", "", None):
            row.notes = text
            self.assertFalse(timeline_text_evidence(row, feature))
        row.notes = feature.evidence
        feature.id += 1
        self.assertFalse(timeline_text_evidence(row, feature))

    def test_verified_old_release_keeps_newer_evidence_and_limits_by_app_after_identity(self):
        from app.app_features import feature_timeline
        number = "801000001"
        def add(version, day, notes):
            return self.version("app-cc", version, broker="长城证券", app_name="长城炼金术",
                                publishedAt=f"2026-01-{day:02d}T00:00:00Z", notes=notes,
                                url=f"https://apps.apple.com/cn/app/id{number}?v={version}", storeAppId=number)
        first = add("5.20.0", 2, "新增信用合约查询。")
        known = add("5.21.0", 3, "新增两融合约批量展期。")
        newest = add("5.22.0", 4, "优化两融合约查询。新增两融负债查询。优化两融合约查询。")
        known.features_status = "done"
        self.db.add(AppFeature(app_version_id=known.id, feature_key="margin_contract", domain="margin",
                               evidence="新增两融合约批量展期", published_at=known.published_at, feature="批量展期"))
        for v in [known, newest]:
            self.db.add(AppVersion(app_key="legacy:cc", broker=v.broker, app_name=v.broker, version=v.version,
                                    external_version_id=v.version, store=v.store, platform=v.platform,
                                    notes="新增旧版两融合约查询。", published_at=v.published_at, url=v.url))
        self.version("app-cj", "6.00", notes="新增两融负债查询。", publishedAt="2026-01-06T00:00:00Z")
        args = dict(feature_key="margin_contract", days=0)
        data = feature_timeline(self.db, **args)
        self.assertEqual((data["version_total"], data["store_total"]), (1, 3))
        self.assertEqual([r["version"] for r in data["store_hints"]], ["6.00", newest.version, first.version])
        self.assertEqual(data["store_hints"][1]["quotes"], ["优化两融合约查询", "新增两融负债查询"])
        self.assertEqual(data["items"][0]["version"], known.version)
        limited = feature_timeline(self.db, app_key="legacy:cc", limit=1, **args)
        self.assertEqual(limited["store_total"], 2)
        self.assertEqual([r["version"] for r in limited["store_hints"]], [newest.version])
        self.assertEqual(feature_timeline(self.db, app_key="absent", **args)["items"], [])
        matrix = feature_matrix(self.db, app_keys=["app-cc"], days=0)
        self.assertEqual(matrix["feature_count"], 1)
        self.assertEqual(matrix["cells"]["margin_contract"]["app-cc"]["version"], known.version)
        self.assertEqual(matrix["store_hints"], [data["store_hints"][1]])
        self.db.add(AppFeatureState(app_key="app-cc", feature_key="margin_contract", state="covered",
                                    verified_at=datetime(2026, 2, 3), evidence_url="https://example.org/manual"))
        self.db.commit()
        self.assertEqual(feature_matrix(self.db, app_keys=["app-cc"], days=0)["store_hints"], [])
        self.assertEqual(feature_timeline(self.db, app_key="app-cc", **args)["store_total"], 2)

    def test_readonly_store_hints_keep_consecutive_versions_while_matrix_uses_latest(self):
        from app.app_features import feature_timeline
        for i in range(1, 5):
            self.version("app-cj", f"1.0.{i}", notes="【两融】新增提保计算器、资产提取计算器。",
                         publishedAt=f"2026-02-0{i}T00:00:00Z")
        matrix = feature_matrix(self.db, compact=True, days=0)
        hint, = matrix["store_hints"]
        self.assertEqual(hint["release_count"], 4)
        self.assertEqual(hint["version"], "1.0.4")
        self.assertFalse(matrix["cells"]["margin_calculator"])
        full = feature_timeline(self.db, feature_key="margin_calculator", days=0)
        self.assertEqual([r["version"] for r in full["store_hints"]], ["1.0.4","1.0.3","1.0.2","1.0.1"])
        self.assertEqual(full["items"], [])

    def test_margin_actions_require_explicit_context_not_plans_or_practice_mode(self):
        from app.app_features import section_keys
        for quote, key in [
            ("两融持仓可显示自有/融资股数","margin_positions"),
            ("【两融】支持大额委托自动拆单","margin_smart"),
            ("信用交易升级，支持批量卖出","margin_smart"),
            ("【两融】新增成交提醒","margin_notify"),
            ("【信用交易】新增现金还息功能","margin_repay"),
            ("两融持仓新增融券负债列表","margin_contract"),
            ("两融交易北极星账户诊断功能升级","margin_analysis"),
            ("信用持仓支持表头编辑，增加预计维保比例等信息","margin_risk"),
        ]:
            with self.subTest(quote=quote):
                self.assertIn(key, section_keys(quote))
        for quote in ["信用交易预计年底新增一键撤单", "信用交易模拟交易新增批量卖出",
                      "两融增加开户信息，普通交易支持批量买入", "新增现金还息功能",
                      "两融专区将支持大额委托自动拆单", "普通账户新增提保计算器"]:
            with self.subTest(quote=quote):
                self.assertFalse(section_keys(quote))

    def test_wechat_clues_deduplicate_without_claiming_version_or_coverage(self):
        from app.app_features import feature_timeline
        from app.app_wechat import RULES
        from app.models import InfoItem
        from app.app_features import feature_catalog_map
        from app.credit_language import STORE_RULES, REFERENCE_PATTERNS
        catalog = feature_catalog_map()
        android_only = {k for k, v in catalog.items() if v.get("android_only")}
        self.assertEqual(android_only, {"margin_vote"})
        self.assertEqual(set(STORE_RULES), set(catalog) - android_only)
        self.assertEqual(set(RULES), set(STORE_RULES) - set(REFERENCE_PATTERNS))
        row = self.version()
        def add(title, path, day=1, source="长江证券财富管理", featured=1):
            self.db.add(InfoItem(title=title, source=source, is_featured=featured,
                status="正常", pre_screen_reason="AIHOT 精选投影", published_at=datetime(2026, 1, day),
                url="https://mp.weixin.qq.com/" + path))
        add("APP v5.2 支持两融合约查询", "s?__biz=X&mid=1&idx=1&sn=old")
        add("APP 新增两融合约查询", "s?idx=1&mid=1&__biz=X&sn=new", 4)
        add("APP 即将上线两融合约查询", "s/plan")
        add("两融展期服务。APP 新增行情", "s/mixed")
        add("APP 支持两融合约查询", "s/other", source="其他机构")
        add("APP 支持两融合约查询", "s/out", featured=0)
        add("APP 上线条件单", "s/abc?scene=1")
        add("APP 上线条件单", "s/abc?scene=2", 3)
        self.db.commit()
        data = feature_matrix(self.db, days=0, compact=True)
        for key in ("margin_contract", "trade_conditional_order"):
            cell = data["cells"][key][row.app_key]
            self.assertEqual((cell["state"],cell["wechat_count"]), ("unknown", 1))
            self.assertNotIn("version", cell)
            result = feature_timeline(self.db, feature_key=key, days=0)
            self.assertEqual(result["items"], [])
            self.assertEqual(result["wechat_total"], 1)
            self.assertEqual(result["wechat"][0]["published_at"], "2026-01-01T00:00:00")
        self.assertEqual(data["feature_count"], 0)
        self.db.add(AppFeatureState(app_key=row.app_key, feature_key="margin_contract", state="absent",
                                    evidence_url="https://example.com/manual", verified_at=datetime(2026, 3, 1)))
        self.db.commit()
        self.assertEqual(feature_matrix(self.db, days=0)["cells"]["margin_contract"][row.app_key]["state"], "absent")
        self.version(app_key="other", app_name="同券商第二款")
        narrowed = feature_matrix(self.db, days=0, app_keys=[row.app_key], compact=True)
        self.assertNotIn("wechat_count", narrowed["cells"]["margin_contract"][row.app_key])

    def test_legacy_route_is_passed_through(self):
        row = self.version()
        with patch("app.app_features.routes", load_routes({"LEGACY_TEXT_MODEL": "group/example", "LEGACY_TEXT_BASE_URL": "https://models.example.invalid/v1"})), patch(
                "app.app_features.httpx.post", return_value=response("[]")) as post:
            extract_pending(self.db)
            self.assertEqual(post.call_args.kwargs["json"]["model"], "group/example")
            self.assertEqual(row.features_status, "done")

    def test_malformed_or_truncated_is_not_empty(self):
        row = self.version()
        cut = response("[]")
        cut.json.return_value["choices"][0]["finish_reason"] = "length"
        for reply in [response("{}"), response("[null]"), cut, response("bad")]:
            with patch("app.app_features.httpx.post", return_value=reply):
                extract_features_for_version(self.db, row)
                self.assertEqual((row.features_status, row.extraction_error), ("failed", "format"))
        with patch("app.app_features.httpx.post", return_value=response("[]")):
            extract_pending(self.db)
        self.assertEqual(row.features_status, "done")

    def test_outage_is_bounded_and_new_rows_first(self):
        rows = [self.version(app_key="app-" + str(i)) for i in range(5)]
        for row in rows[1:]:
            row.features_status = "failed"
        self.db.commit()
        with patch("app.app_features.httpx.post", side_effect=httpx.ConnectError("secret")) as post:
            extract_pending(self.db)
            self.assertEqual(post.call_count, 3)
        self.assertEqual(rows[0].extraction_error, "connection")
        self.assertIsNone(rows[1].extraction_error)
        for code in (401, 403, 429):
            reply = httpx.Response(code, request=httpx.Request("POST", "https://example.org"))
            with patch("app.app_features.httpx.post", return_value=reply) as post:
                extract_pending(self.db)
                self.assertEqual(post.call_count, 1)
                self.assertEqual(rows[-1].extraction_error, "quota" if code == 429 else "auth")

    def test_changed_notes_during_request(self):
        row = self.version()
        def update(**kwargs):
            self.assertFalse(self.db.in_transaction())
            row.notes = "新说明"
            row.features_status = "pending"
            self.db.commit()
            return response("[]")
        with patch("app.app_features.httpx.post", side_effect=lambda *a, **kw: update(**kw)):
            extract_pending(self.db)
        self.assertEqual(row.notes, "新说明")
        self.assertEqual(row.features_status, "pending")

    def test_negative_screenshot_quote(self):
        row = self.version(notes="优化体验")
        row.raw_payload = {"vision_summary": "暂不支持两融担保品查询"}
        self.db.commit()
        with patch("app.app_features.httpx.post", return_value=response(
                '[{"feature_key":"margin_collateral","evidence":"两融担保品查询"}]')):
            self.assertEqual(extract_pending(self.db), 0)
        self.assertEqual(row.features_status, "done")

    def test_catalog_evidence_validation_and_empty_completion(self):
        row = self.version()
        model_json = '''[
          {"feature_key":"trade_conditional_order","feature":"条件单","evidence":"新增条件单"},
          {"feature_key":"not_in_catalog","feature":"虚构","evidence":"新增条件单"},
          {"feature_key":"margin_collateral","feature":"担保品","evidence":"原文不存在"}
        ]'''
        with patch("app.app_features.httpx.post", return_value=response(model_json)) as post:
            self.assertEqual(extract_features_for_version(self.db, row), 1)
            self.assertEqual(extract_features_for_version(self.db, row), 1)
            self.assertEqual(post.call_count, 1)
        self.assertEqual(row.features_status, "done")
        feature = self.db.query(AppFeature).one()
        self.assertEqual(feature.feature_key, "trade_conditional_order")

        empty = self.version(app_key="app-empty", notes="修复已知问题")
        with patch("app.app_features.httpx.post", return_value=response("[]")) as post:
            self.assertEqual(extract_features_for_version(self.db, empty), 0)
            self.assertEqual(extract_features_for_version(self.db, empty), 0)
            post.assert_not_called()
        self.assertEqual(empty.features_status, "done")
        self.assertIsNotNone(empty.extracted_at)

    def test_version_notes_participate_and_hash_change_reextracts(self):
        row = self.version(notes="新增条件单")
        row.raw_payload = {"version_notes": "界面确认新增两融担保品查询"}
        row.features_status = "pending"
        self.db.commit()
        model_json = '[{"feature_key":"margin_collateral","feature":"担保品查询","evidence":"两融担保品查询"}]'
        with patch("app.app_features.httpx.post", return_value=response(model_json)) as post:
            self.assertEqual(extract_features_for_version(self.db, row), 1)
            prompt = post.call_args.kwargs["json"]["messages"][0]["content"]
        self.assertIn("1.0.0", prompt)
        self.assertIn("界面确认新增两融担保品查询", prompt)
        self.assertEqual(self.db.query(AppFeature).one().feature_key, "margin_collateral")

    def test_matrix_has_latest_evidence_three_states_and_selected_empty_app(self):
        old = self.version(version="1.0.0", publishedAt="2026-01-01T00:00:00Z")
        old_json = '[{"feature_key":"trade_conditional_order","feature":"旧版条件单","evidence":"新增条件单"}]'
        with patch("app.app_features.httpx.post", return_value=response(old_json)):
            extract_features_for_version(self.db, old)
        self.db.query(AppFeature).delete()
        latest = self.version(version="1.1.0", publishedAt="2026-02-01T00:00:00Z")
        model_json = '[{"feature_key":"trade_conditional_order","feature":"新版条件单","evidence":"新增条件单"}]'
        with patch("app.app_features.httpx.post", return_value=response(model_json)):
            extract_features_for_version(self.db, latest)
        other = self.version(app_key="app-other", version="2.0.0", notes="")
        self.db.add(AppFeatureState(
            app_key=other.app_key, feature_key="trade_conditional_order", state="absent",
            evidence_url="https://example.com/manual", verified_at=datetime(2026, 3, 1)))
        self.db.commit()
        matrix = feature_matrix(self.db, app_keys=[old.app_key, other.app_key])
        self.assertEqual(len(matrix["apps"]), 2)
        self.assertEqual(
            matrix["cells"]["trade_conditional_order"][old.app_key]["version"], "1.1.0")
        self.assertEqual(
            matrix["cells"]["trade_conditional_order"][other.app_key]["state"], "absent")
        manual = matrix["cells"]["trade_conditional_order"][other.app_key]
        self.assertEqual(manual["url"], "https://example.com/manual")
        self.assertNotIn("version", manual)
        self.assertEqual(matrix["cells"]["margin_risk"][old.app_key], {"state": "unknown"})
        self.assertEqual(
            matrix["cells"]["margin_risk"][old.app_key]["state"], "unknown")

    def test_legacy_basics_are_retained_but_never_counted(self):
        from app.app_features import feature_timeline
        row = self.version()
        row.features_status = "done"
        self.db.add(AppFeature(app_version_id=row.id, feature_key="trade_ipo", domain="trade",
                               feature="打新", evidence="打新", published_at=row.published_at))
        self.db.commit()
        for compact in (False, True):
            data = feature_matrix(self.db, days=0, compact=compact)
            self.assertEqual(data["feature_count"], 0)
            self.assertEqual(len(data["cells"]), 49)
            self.assertNotIn("trade_ipo", data["cells"])
        self.assertEqual(feature_timeline(self.db, days=0)["items"], [])
        self.assertEqual(self.db.query(AppFeature).count(), 1)

    def test_compact_keeps_ledger_and_omits_only_unknown_cells(self):
        from app.app_icons import listings
        self.version(storeAppId="123456")
        self.version(store="appgallery", platform="android", storeAppId="C123456")
        app, = listings(self.db, [])
        self.assertEqual((app["app_store"], app["appgallery"], app["trackId"]), (1,1,"123456"))
        dense = feature_matrix(self.db, days=0)
        sparse = feature_matrix(self.db, days=0, compact=True)
        self.assertEqual(dense["apps"], sparse["apps"])
        self.assertTrue(all(not row for row in sparse["cells"].values()))
        self.assertTrue(all(row for row in dense["cells"].values()))

    def test_versions_route_reads_full_ledger_with_store_fields(self):
        row = self.version()
        with patch("app.deps.SessionLocal", return_value=self.db):
            result = broker_router.broker_apps(
                days=0, broker="", appKey=row.app_key, store="app_store", limit=500)
        self.assertEqual(result["total"], 1)
        item = result["items"][0]
        self.assertEqual(item["app_key"], row.app_key)
        self.assertEqual(item["store"], "app_store")
        self.assertEqual(item["platform"], "ios")
        self.assertEqual(item["version"], "1.0.0")
        self.assertEqual(item["quality"], "valid")

    def test_store_disclosures_exclude_vision_plans_and_stale_extraction(self):
        row = self.version(notes="两融担保品查询已上线。即将支持合约展期")
        row.raw_payload = {"vision_summary":"新增条件单", "private":"ignored"}
        row.features_status = "done"
        for key, quote in [("margin_collateral", "两融担保品查询"),
                           ("margin_contract", "合约展期"),
                           ("trade_conditional_order", "新增条件单")]:
            self.db.add(AppFeature(app_version_id=row.id, feature_key=key, evidence=quote))
        self.db.commit()
        key = row.app_key
        def read():
            with patch("app.deps.SessionLocal", return_value=self.db):
                return broker_router.broker_apps(days=0, broker="", appKey=key,
                                                 store="", limit=500)["items"][0]
        result = read()
        self.assertEqual([x["key"] for x in result["disclosures"]], ["margin_collateral"])
        self.assertEqual(result["store_hints"], [])
        self.assertNotIn("raw_payload", result)
        self.db.query(AppVersion).update({"features_status": "pending"})
        self.db.commit()
        pending = read()
        self.assertEqual(pending["disclosures"], [])
        self.assertEqual([(r["key"],r["quotes"]) for r in pending["store_hints"]],
                         [("margin_collateral",["两融担保品查询已上线"])])

    def test_feature_routes_support_comparison_limit_and_feature_key(self):
        with self.assertRaises(broker_router.HTTPException):
            broker_router.broker_feature_matrix(
                days=365, brokers="", appKeys="a,b,c,d,e")
        row = self.version()
        model_json = '[{"feature_key":"trade_conditional_order","feature":"条件单","evidence":"新增条件单"}]'
        with patch("app.app_features.httpx.post", return_value=response(model_json)):
            extract_features_for_version(self.db, row)
        with patch("app.deps.SessionLocal", return_value=self.db):
            result = broker_router.broker_feature_timeline(
                domain="", featureKey="trade_conditional_order", days=0, limit=200)
        self.assertEqual(result["feature_key"], "trade_conditional_order")
        self.assertEqual(len(result["items"]), 1)


if __name__ == "__main__":
    unittest.main()
