"""长台账的排序、范围、别名与证据边界。只使用本地虚构记录。"""
from datetime import datetime, timedelta
import json
import unittest
from unittest.mock import patch

from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from app.app_features import feature_timeline
from app.app_identity import AppMap
from app.models import AppFeature, AppVersion, Base
from app.routers import broker


class LongLedgerTests(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite:///:memory:")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.factory = sessionmaker(bind=engine)
        self.db = self.factory()
        self.addCleanup(self.db.close)
        self.now = datetime.utcnow() - timedelta(days=1)
        self.enterContext(patch("app.deps.SessionLocal", self.factory))
        self.enterContext(patch("app.wechat_pool.snapshot", return_value={"rows": []}))

    def row(self, number, age=0, **extra):
        defaults = dict(app_key="app-cc", store="app_store", platform="ios",
                        broker="长城证券", app_name="长城炼金术", version=number,
                        external_version_id=number, store_app_id="801000001",
                        published_at=self.now - timedelta(days=age), quality="valid",
                        url="https://apps.apple.com/cn/app/id801000001", notes="新增两融合约查询")
        return AppVersion(**(defaults | extra))

    def page(self, **kw):
        return broker.broker_apps(**(dict(days=0, broker="", appKey="", store="", limit=10) | kw))

    def test_updates_filter_after_official_identity_and_read_only_the_matching_page(self):
        from app.app_identity import catalog
        from app.app_ledger import update_digest

        self.db.add_all(self.row(f"1.{i}", notes="一般说明") for i in range(521))
        self.db.add(self.row("1.1", app_key="legacy:cc", notes="合约展期旧说明"))
        self.db.add(self.row("1.1", app_key="unrelated", app_name="测试", broker="松屿证券"))
        self.db.add(self.row("1.2", store="xiaomi", notes="小米两融专有说明"))
        self.db.add(self.row("1.2", store="tencent", notes=""))
        self.db.add(self.row("0.1", 45, notes="信用账户 50% 提示_提醒"))
        self.db.add(self.row("0.2", 67, notes="信用账户 50 提示提醒"))
        self.db.add(self.row("0.3", 119))
        self.db.add(self.row("0.4", -3))
        self.db.commit()

        def page(**options):
            base = dict(user_id=None, days=90, store="app_store", app="", q="", margin=False, offset=0, limit=30)
            return update_digest(self.db, **(base | options))
        first = page()
        self.assertEqual((first["apps"], first["total"], len(first["items"])), (2, 524, 30))
        self.assertFalse({"url", "raw_payload", "features_status"} & first["items"][0].keys())
        self.assertEqual(page(app="长 城", offset=520)["total"], 523)
        self.assertEqual(page(app="松屿")["total"], 1)
        self.assertEqual(page(q="旧说明")["total"], 0)
        self.assertEqual(page(q="1.32")["total"], 0)
        self.assertEqual(page(margin=True)["total"], 3)
        self.assertEqual(page(store="tracked", margin=True)["total"], 4)
        self.assertEqual(page(store="tencent")["items"][0]["summary"], "")
        self.assertEqual(page(store="xiaomi", margin=True)["items"][0]["version"], "1.2")
        self.assertEqual(page(q="%")["items"][0]["version"], "0.1")
        self.assertEqual(page(q="_")["total"], 1)
        self.assertEqual(page(offset=999), dict(offset=999, total=524, apps=2, items=[]))
        initials = next(a for a in catalog() if a["source_id"] == "app-cc")["initials"]
        self.assertEqual(page(app=initials.upper())["total"], 523)

    def test_channel_snapshot_uses_exact_product_and_text_across_pages(self):
        self.db.add_all(self.row(f"2.{i}", i, notes="普通更新") for i in range(80))
        self.db.add(self.row("1.2", 99, notes="支持两融合约批量展期"))
        self.db.add(self.row("1.2", 10, notes="旧标识", app_key="legacy:cc", app_name="长城证券"))
        self.db.add(self.row("1.3", 2, app_key="another", notes="支持两融合约批量展期"))
        for kind, title, note in (("tencent", "2.9", None), ("xiaomi", "2.6", "支持两融合约批量展期")):
            self.db.add(self.row(title, store=kind, platform="android", notes=note, url="https://example.org",
                                 raw_payload={"private":"不要返回"}))
        self.db.add(self.row("1.0", store="appgallery", platform="android"))
        self.db.commit()
        self.assertEqual(self.page(appKey="app-cc",store="tracked")["total"], 83)
        queries = []
        event.listen(self.db.get_bind(), "before_cursor_execute", lambda c, u, sql, *args: queries.append(sql))
        data = broker.broker_app_channels("app-cc")
        self.assertLessEqual(len(queries), 3)
        self.assertNotIn("private", json.dumps(data))
        apple, mi, qq = data["items"]
        self.assertEqual([apple["store"], mi["store"], qq["store"]], ["app_store","xiaomi","tencent"])
        self.assertEqual((apple["total"], apple["version"]), (81,"2.0"))
        self.assertEqual(mi["apple_match"]["version"], "1.2")
        self.assertNotIn("apple_match", qq)
        self.assertEqual(broker.broker_app_channels("unknown")["items"], [])
        from app.app_icons import listings
        item = next(a for a in listings(self.db, []) if a["app_key"]=="app-cc")
        self.assertEqual((item["xiaomi"],item["tencent"]), (1,1))

    def test_full_history_stats_empty_page_and_literal_search(self):
        self.db.add_all(self.row(f"21.{i}", i) for i in range(2010))
        self.db.add(self.row("2.00.1", 4000, notes="尾页专有 条件单 100%_OK", version_code="code088"))
        self.db.commit()
        queries=[]
        event.listen(self.db.get_bind(), "before_cursor_execute", lambda c, u, sql, *args: queries.append(sql))
        initial = self.page()
        self.assertEqual((initial["total"], len(initial["items"])), (2011, 10))
        self.assertEqual(initial["stats"], dict(count=364, averageDays=1.0,
                         oldest=(self.now-timedelta(days=4000)).isoformat(), newest=self.now.isoformat()))
        self.assertLessEqual(len(queries), 3)
        self.assertFalse(any("raw_payload" in s for s in queries))
        self.assertTrue(any(("row_number()" in s.lower() or "distinct on" in s.lower()) and "limit" in s.lower() for s in queries))
        last = self.page(offset=2010)
        self.assertEqual(last["stats"], initial["stats"])
        self.assertEqual([r["version"] for r in last["items"]], ["2.00.1"])
        self.assertEqual(self.page(offset=2011), dict(initial, items=[], offset=2011))
        for term in ("v2.00.1", "V2.00.1", "尾页专有", "%_oK", "CODE08", "专有 条件单"):
            with self.subTest(q=term):
                self.assertEqual(self.page(q=term)["items"], last["items"])
        self.assertEqual(self.page(q="v21.20")["total"], 1)
        self.assertEqual(self.page(q="100_a")["total"], 0)
        self.assertEqual(self.page(days=7, q="尾页")["total"], 0)
        self.assertEqual(self.page(quality="duplicate")["total"], 0)
        self.assertIsNone(self.page(q="V2.00.1")["stats"]["averageDays"])

    def test_broker_scope_uses_display_identity_before_pick_and_paging(self):
        self.db.add_all([
            self.row("3.1", broker=None, notes="正式版本"),
            self.row("3.1", app_key="legacy:cc", notes="原始副本"),
            self.row("3.0", age=1, broker="", app_key="legacy:cc"),
            self.row("2.9", age=2, broker="旧名称"),
            self.row("2.8", age=3, app_key="second", store_app_id="77", app_name="另一终端"),
            self.row("3.2", store="xiaomi", platform="android", broker=None),
            self.row("1.0", app_key="external", broker="旧名称", app_name="独立终端"),
        ])
        self.db.commit()
        results = self.page(broker="长城证券", store="tracked")
        self.assertEqual(results["total"], 5)
        items = {r["version"]: r for r in results["items"]}
        self.assertEqual(items["3.1"]["summary"], "正式版本")
        self.assertEqual(items["3.0"]["app_key"], "app-cc")
        self.assertEqual(items["2.8"]["app_key"], "second")
        self.assertTrue(all(r["broker"] == "长城证券" and r["source"] == "长城证券APP更新"
                            for r in items.values()))
        self.assertEqual(self.page(broker="长城证券", appKey="app-cc", store="app_store")["total"], 3)
        self.assertEqual(self.page(broker="长城证券", store="xiaomi")["total"], 1)
        self.assertEqual(self.page(broker="长城证券", q="原始副本")["total"], 0)
        self.assertEqual(self.page(broker="旧名称")["total"], 1)
        self.assertEqual(self.page(broker="旧名称", appKey="app-cc")["total"], 0)
        self.assertEqual(self.page(broker="不存在")["total"], 0)

    def test_broker_filter_keeps_conflicting_legacy_key_unmapped(self):
        self.db.add_all([
            self.row("1", broker=None, app_key="legacy:mixed"),
            self.row("2", broker="长城证券", app_key="legacy:mixed", store_app_id="9"),
            self.row("3", broker=None, app_key="separate"),
        ])
        self.db.commit()
        data = self.page(broker="长城证券")
        self.assertEqual([(i["app_key"], i["version"]) for i in data["items"]], [("legacy:mixed", "2")])
        self.assertEqual(self.page(appKey="app-cc", broker="长城证券")["total"], 0)

    def test_exact_integer_and_already_prefixed_versions_keep_source_labels(self):
        self.db.add_all(self.row(n) for n in ("7", "70", "7.0", "v3.2", "V3.09", "V3.090"))
        self.db.commit()
        for lookup, number in (("v7", "7"), ("V7.0", "7.0"), ("V3.2", "v3.2"), ("v3.09", "V3.09")):
            result = self.page(q=lookup)
            self.assertEqual([item["version"] for item in result["items"]], [number])
            self.assertIn(f" {lookup.lower()} ", result["items"][0]["title"].lower())
        self.assertEqual(self.page(q="7")["total"], 3)

    def test_sql_winners_match_registry_and_do_not_split_alias_across_pages(self):
        self.db.add_all(self.row(str(i), age=i) for i in range(13))
        # 排在最前的旧名不能挤占第 1 页，正式版本即便时间较早也优先。
        self.db.add(self.row("\u300011\t", app_key="legacy:cc", notes="旧键专有", quality="duplicate"))
        self.db.add(self.row("11", app_key="legacy:conflict", store_app_id="99"))
        self.db.add(self.row("11", app_key="legacy:conflict", external_version_id="C2"))
        for i in range(2):
            self.db.add(self.row("11", store="android", platform="android", external_version_id=str(i)))
            self.db.add(self.row("", external_version_id="unknown"+str(i), published_at=None))
        self.db.commit()
        mapping = AppMap(self.db)
        rows = self.db.query(AppVersion).order_by(AppVersion.published_at.desc().nullslast(), AppVersion.id.desc())
        winners = mapping.unique(rows)
        ids = {r.id for r in winners}
        expected = [r.id for r in rows if r.id in ids]
        result = self.page()["items"] + self.page(offset=10)["items"]
        self.assertEqual([r["id"] for r in result], expected)
        self.assertEqual(len(result), 18)
        self.assertEqual(sum(r["store"] == "android" for r in result), 2)
        self.assertEqual(self.page(q="旧键专有")["total"], 0)
        self.assertEqual(self.page(quality="duplicate")["total"], 0)
        self.assertEqual(self.page(appKey="legacy:cc", store="app_store")["total"], 15)

    def test_collapse_before_paging_respects_listing_and_missing_notes(self):
        for i in range(13):
            self.db.add(self.row(f"4.{i}", i, notes=f"  新增\n合约 {i} "))
            self.db.add(self.row(f"3.{i}", i+20, notes=f"新增 合约 {i}"))
        # 缺少原生编号时仍保持独立的上架范围。编号与已登记产品冲突的记录不参与折叠。
        self.db.add(self.row("2.1", 80, notes="新增 合约 1", store_app_id="4321"))
        self.db.add(self.row("2.1.1", 80, notes="新增 合约 1", store_app_id=None))
        self.db.add(self.row("2.2", 82, notes="新增 合约 1", package="other"))
        self.db.add(self.row("2.3", 84, notes=""))
        self.db.add(self.row("2.4", 86, notes=None))
        self.db.commit()
        data = self.page(collapse=True)
        self.assertEqual(self.page(q="v2.1")["total"], 0)
        self.assertEqual(self.page(q="v2.1.1")["total"], 1)
        self.assertEqual((data["total"], len(self.page(collapse=True, offset=10)["items"])), (17, 7))
        self.assertEqual(data["stats"]["count"], 17)
        self.assertAlmostEqual(data["stats"]["averageDays"], 86/16)
        self.assertEqual(self.page(collapse=True, q="新增 合约")["total"], 15)
        self.assertEqual(self.page(collapse=True, q="3.1")["total"], 4)
        self.assertEqual(self.page(q="新增 合约")["total"], 28)

    def test_catalog_counts_and_archive_use_same_official_winners_as_pages(self):
        from app.app_icons import listings
        from app.app_identity import catalog
        from app.routers.app_archive import archive

        # 旧键时间较新，但不应改变主记录的日期或遮住实际较新的 5.3。
        self.db.add_all((self.row("5.2", age=10), self.row("5.2", age=1, app_key="legacy:cc"),
                         self.row("5.3", age=6), self.row("5.2", age=8, store="appgallery",
                                                        platform="android", store_app_id="C4321")))
        self.db.commit()
        ledger = self.page(appKey="app-cc")
        lite = next(app for app in listings(self.db, catalog()) if app["app_key"] == "app-cc")
        full = next(app for app in broker.broker_apps_catalog()["apps"] if app["app_key"] == "app-cc")
        detail, = archive(self.db, "batch")["apps"]
        self.assertEqual((lite["app_store"], lite["appgallery"]), (2, 1))
        self.assertEqual(detail["stores"]["app_store"]["count"], 2)
        self.assertEqual((detail["version"], lite["version"]), ("5.3", "5.3"))
        self.assertEqual(full["update_count"], ledger["total"])
        self.assertEqual(full["latest_at"], ledger["stats"]["newest"])
        self.assertEqual(lite["published_at"], full["latest_at"])

    def test_page_disclosures_find_legacy_only_evidence_and_keep_private_payload_out(self):
        history = [{"notes": "较早说明"}]
        self.db.add_all(self.row(str(i), age=i) for i in range(10))
        self.db.add(self.row("5.22.0", 11, raw_payload={"_notes_history": history, "other": "private"}))
        old = self.row("5.22.0", app_key="legacy:cc", features_status="done")
        self.db.add(old)
        self.db.flush()
        self.db.add(AppFeature(app_version_id=old.id, feature_key="margin_contract",
                               feature="合约查询", evidence="新增两融合约查询", domain="margin"))
        self.db.commit()
        page = self.page(offset=10, appKey="legacy:cc")
        item, = page["items"]
        self.assertEqual([x["key"] for x in item["disclosures"]], ["margin_contract"])
        self.assertFalse(item["store_hints"])
        self.assertEqual(item["revisions"], history)
        self.assertNotIn("private", json.dumps(page))

    def test_previous_uses_unfiltered_store_history_and_refuses_ambiguous_dates(self):
        self.db.add_all(self.row(f"3.{i}", age=i) for i in range(15))
        self.db.add(self.row("2.1", age=9.5, store_app_id="5555"))
        self.db.add(self.row("2.1.1", age=9.5, store_app_id=None))
        self.db.add(self.row("1.9", age=4, store="appgallery"))
        self.db.commit()
        kw = dict(store="app_store", appKey="app-cc", adjacent=True)
        self.assertEqual(self.page(**kw)["items"][-1]["previous"]["version"], "3.10")
        second = self.page(**kw, offset=10)["items"]
        self.assertEqual(self.page(**kw, q="v2.1")["total"], 0)
        self.assertEqual(second[0]["version"], "2.1.1")
        self.assertIsNone(second[0]["previous"])
        self.assertEqual(second[1]["previous"]["version"], "3.11")
        def jump(version):
            return self.page(**kw, q="v"+version)["items"][0]["previous"]
        self.assertEqual(jump("3.9")["version"], "3.10")
        self.assertIsNone(jump("2.1.1"))
        self.assertIsNone(jump("3.14"))
        self.db.add(self.row("3.10.1", age=10))
        self.db.commit()
        self.assertIsNone(jump("3.9"))
        self.assertIsNone(jump("3.10"))
        self.assertEqual(jump("3.11")["version"], "3.12")

    def test_timeline_sources_have_independent_offsets_and_filter_covers_old_hints(self):
        for i in range(26):
            row = self.row(f"1.{i}", i, features_status="done" if i%2 else "pending")
            self.db.add(row)
            if i%2:
                self.db.flush()
                self.db.add(AppFeature(app_version_id=row.id, feature_key="margin_contract", feature="展期",
                                       evidence="两融合约查询", domain="margin"))
        self.db.add(self.row("0.0", 380, notes="优化体验"))
        self.db.commit()
        kw = dict(feature_key="margin_contract", days=0)
        clues = [dict(app_key="app-cc", title=str(i)) for i in range(11)]
        with patch("app.app_features.mapped_clues", return_value=clues):
            one = feature_timeline(self.db, limit=10, **kw)
            two = feature_timeline(self.db, limit=10, offset=10, **kw)
            all_data = feature_timeline(self.db, **kw)
        for key,total in (("items",13),("store_hints",13),("wechat",11)):
            self.assertEqual(len(all_data[key]),total)
            self.assertEqual(one[key]+two[key], all_data[key])
        with patch("app.app_features.mapped_clues", side_effect=AssertionError("不读取公众号")):
            result = self.page(offset=20, featureKey="margin_contract", store="app_store")
        self.assertEqual(result["total"], 26)
        self.assertEqual([r["version"] for r in result["items"]], [f"1.{i}" for i in range(20,26)])
        self.assertTrue(result["items"][0]["match"]["hint"])
        self.assertEqual(result["items"][1]["match"]["feature"], "展期")
        with self.assertRaises(broker.HTTPException):
            self.page(featureKey="unused")

    def export_rows(self, **kwargs):
        import csv
        import io
        from app.app_ledger_csv import write_ledger
        params = dict(store="tracked", app_key="", broker="", q="", quality="", feature_key="")
        target = io.BytesIO()
        count = write_ledger(self.db, target, **(params | kwargs))
        content = target.getvalue()
        self.assertTrue(content.startswith(b"\xef\xbb\xbf"))
        rows = list(csv.reader(io.StringIO(content.decode("utf-8-sig"), newline="")))
        self.assertEqual(count, len(rows)-1)
        self.assertEqual({len(row) for row in rows}, {len(rows[0])})
        return rows

    def test_full_export_is_one_filtered_cursor_with_canonical_products(self):
        self.db.add_all(self.row(f"7.{i}", i, notes="常规更新") for i in range(2010))
        self.db.add(self.row("5.22.0", 4010, notes="合约\n  展期 100%_OK", version_code="build088",
                             raw_payload={"debug": "private"}, extraction_error="private"))
        self.db.add(self.row("5.22.0", 3, app_key="legacy:cc", app_name="长城证券", notes="旧名已撤下"))
        self.db.add(self.row("1.0", store="tencent", platform="android", notes=None, quality="undisclosed",
                             url="https://sj.qq.com/appdetail/example"))
        self.db.add(self.row("2.0", store="appgallery", notes="不参与三店对读"))
        self.db.commit()
        queries = []
        event.listen(self.db.get_bind(), "before_cursor_execute", lambda c, u, sql, *args: queries.append(sql))
        rows = self.export_rows()
        self.assertEqual(len(rows), 2013)
        self.assertLessEqual(len(queries), 2)
        self.assertNotIn("raw_payload", "\n".join(queries))
        self.assertNotIn("private", str(rows))
        self.assertEqual(rows[-1][0:3], ["长城证券","长城炼金术","app-cc"])
        self.assertEqual(rows[-1][6:8], ["v5.22.0","build088"])
        self.assertEqual(rows[-1][10], "合约\n  展期 100%_OK")
        self.assertEqual(rows[1][3], "应用宝")
        self.assertEqual(len(self.export_rows(q="旧名已撤下")), 1)
        for q in ("合约 展期", "%_ok", "BUILD088", "v5.22.0"):
            self.assertEqual(self.export_rows(app_key="legacy:cc", q=q)[1:], rows[-1:])
        self.assertEqual(len(self.export_rows(quality="undisclosed",store="tencent")), 2)
        self.assertEqual(len(self.export_rows(broker="其他证券")), 1)

    def test_export_distinguishes_hints_disclosures_and_stores(self):
        one = self.row("1.20", 1, features_status="done")
        self.db.add_all([one, self.row("1.10", 2), self.row("1.30", 0, notes="常规更新")])
        self.db.flush()
        self.db.add(AppFeature(app_version_id=one.id, feature_key="margin_contract",
                               feature="合约查询", evidence="新增两融合约查询", domain="margin"))
        self.db.commit()
        with patch("app.app_features.mapped_clues", side_effect=AssertionError("不读取公众号")):
            rows = self.export_rows(feature_key="margin_contract", app_key="app-cc")
        self.assertEqual([r[6] for r in rows[1:]], ["v1.20", "v1.10"])
        self.assertEqual([r[-2] for r in rows[1:]], ["已确认","待核实"])
        self.assertTrue(all("合约" in r[-1] and "合约" in r[-3] for r in rows[1:]))

    def test_export_quotes_cells_and_only_links_to_official_stores(self):
        from app.app_ledger_csv import _cell, _link
        notes = ' \t＝表格,"说明"\r\n换行'
        self.db.add(self.row("9.04.001", notes=notes, published_at=datetime(2026, 7, 4, 16, 1),
                             url="https://apps.apple.com/cn/app/id801000001?v=9.04.001&ignore=value#extra"))
        self.db.commit()
        row = self.export_rows()[1]
        self.assertEqual(row[6], "v9.04.001")
        self.assertEqual(row[8], "2026-07-05")
        self.assertEqual(row[10], "'" + notes)
        self.assertEqual(row[11], "https://apps.apple.com/cn/app/id801000001?v=9.04.001")
        for bad in ("https://invalid.example/", "https://demo-identity@app.mi.com/", "https://apps.apple.com/",
                    "http://app.mi.com/","https://app.mi.com/\n", "https://["):
            self.assertEqual(_link("xiaomi", bad), "")
        self.assertEqual(_link("xiaomi","https://app.mi.com/details?id=abc"), "https://app.mi.com/details?id=abc")
        for text in ("=1", "\nabc", " +1", "-1", "\ufeff@value", "\x01＠x"):
            self.assertEqual(_cell(text), "'" + text)

    def test_export_releases_temporary_file_on_failure_and_cancellation(self):
        import asyncio
        import io
        from app import app_ledger_csv as ledger

        stream = io.BytesIO()
        with patch.object(ledger, "SpooledTemporaryFile", return_value=stream), \
                patch.object(ledger, "write_ledger", side_effect=RuntimeError("interrupted")):
            with self.assertRaises(RuntimeError):
                ledger.download()
        self.assertTrue(stream.closed)

        result = broker.broker_app_versions_csv()
        self.assertFalse(result.stream.closed)
        with patch.object(ledger.StreamingResponse, "__call__", side_effect=asyncio.CancelledError):
            with self.assertRaises(asyncio.CancelledError):
                asyncio.run(result({}, None, None))
        self.assertTrue(result.stream.closed)
