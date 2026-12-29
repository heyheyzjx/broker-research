"""离线验证同版复用、跨期保护和状态码，不请求模型。"""
from datetime import datetime
from unittest import TestCase
from unittest.mock import patch

import httpx
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.app_features import (extract_features_for_version, extract_pending, feature_matrix,
                              feature_timeline, store_evidence)
from app.app_versions import (ARCHIVE_KIND, features_input_hash, mark_version_for_reextraction,
                              sync_app_versions)
from app.models import Base, AppFeature, AppVersion
from app.operations import app_stats
from app.release_notes import current_notes, mixed


def reply(evidence="合约批量展期"):
    import json
    items = [] if not evidence else [dict(feature_key="margin_contract", feature="合约展期", evidence=evidence)]
    return httpx.Response(200, request=httpx.Request("POST","https://example.org"),
                          json={"choices":[{"message":{"content":json.dumps(items)}}]})


def release(alias, **changes):
    data = dict(app_key="legacy:cc" if alias else "app-cc", store="app_store",
                platform="ios", version="5.22.0", external_version_id="5.22.0",
                broker="长城证券", app_name="长城证券" if alias else "长城炼金术",
                store_app_id=None if alias else "801000001",
                url="https://apps.apple.com/cn/app/id801000001?v=5.22.0" if alias else "https://example.org/c",
                notes="合约展期批量展期优化，支持合约批量展期", published_at=datetime(2026,8,12))
    return AppVersion(**(data | changes))


class ExtractionTest(TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        self.addCleanup(self.engine.dispose)
        self.addCleanup(self.db.close)
        self.post = self.enterContext(patch("app.app_features.httpx.post",return_value=reply()))

    def pair(self, **delta):
        primary, alias = release(False), release(True, **delta)
        self.db.add_all([primary,alias])
        self.db.commit()
        return primary, alias

    def test_android_version_references_stay_out_of_extraction_and_vision(self):
        from app.app_versions import ANDROID_ARCHIVE
        rows = [release(False, store=s, platform="android", raw_payload=payload,
                        url="https://app.mi.com/details?id=cgws.test" if s == "xiaomi"
                        else "https://sj.qq.com/appdetail/cgws.test")
                for s, payload in (("xiaomi", {"_defer_extraction": ANDROID_ARCHIVE}), ("tencent", {}))]
        self.db.add_all(rows)
        self.db.commit()
        for row in rows:
            self.assertEqual(mark_version_for_reextraction(self.db, url=row.url, version_notes="测试"), 0)
            self.assertEqual(extract_features_for_version(self.db, row), 0)
            self.assertNotIn("version_notes", row.raw_payload)
        self.assertEqual(extract_pending(self.db), 0)
        self.assertEqual(app_stats(self.db)["archived"], 2)
        self.post.assert_not_called()

    def test_imported_history_is_searchable_and_waits_for_an_explicit_request(self):
        from app.app_ledger import version_page
        held = release(False, raw_payload={"_defer_extraction": ARCHIVE_KIND,
                                         "_store_original":{"page":"0"*64}})
        self.db.add(held)
        self.db.commit()
        self.assertEqual(extract_pending(self.db),0)
        self.assertEqual(extract_features_for_version(self.db,held),0)
        self.post.assert_not_called()
        status = app_stats(self.db)
        self.assertEqual((status["archived"],status["pending"],status["total"]),(1,0,1))
        items = version_page(self.db, app_key="app-cc", q="合约批量展期", days=0, broker="", store="",
                             limit=10, offset=0, quality="", collapse=False, feature_key="", adjacent=False)["items"]
        self.assertEqual(len(items),1)
        self.assertTrue(items[0]["archived_only"])
        self.assertEqual(items[0]["date_precision"], "day")
        self.assertNotIn("raw_payload",items[0])
        mark_version_for_reextraction(self.db,app_version_id=held.id)
        self.assertEqual(extract_pending(self.db),1)
        self.post.assert_called_once()
        self.assertIn("_store_original",held.raw_payload)
        self.assertEqual(app_stats(self.db)["archived"],0)

    def test_ordinary_sync_cannot_inject_an_archive_hold_and_new_material_can_resume(self):
        held = release(False, raw_payload={"_defer_extraction":ARCHIVE_KIND})
        self.db.add(held)
        self.db.commit()
        update = dict(app_key=held.app_key, store=held.store, version=held.version, notes=held.notes,
                      broker=held.broker, url=held.url, platform="ios", raw={"_defer_extraction":ARCHIVE_KIND})
        sync_app_versions(self.db,[update])
        self.db.commit()
        self.assertEqual(extract_pending(self.db),0)
        self.post.assert_not_called()
        sync_app_versions(self.db,[dict(update, notes=held.notes+"，支持历史查询")])
        self.db.commit()
        self.assertEqual(extract_pending(self.db),1)
        self.post.assert_called_once()

    def test_cross_key_reuse_keeps_both_rows_and_own_evidence_links(self):
        primary, alias = self.pair(features_status="failed")
        self.assertEqual(extract_pending(self.db),2)
        self.post.assert_called_once()
        for row in (primary, alias):
            self.assertEqual(row.features_status,"done")
            self.assertEqual(row.input_hash, features_input_hash(row))
            feature = self.db.query(AppFeature).filter_by(app_version_id=row.id).one()
            self.assertEqual((feature.url, feature.app_name), (row.url,row.app_name))
        self.assertEqual(feature_matrix(self.db,days=0)["feature_count"],1)
        self.assertEqual(len(feature_timeline(self.db,days=0)["items"]),1)
        self.assertEqual(extract_pending(self.db),0)
        self.post.assert_called_once()

    def test_reuse_from_legacy_and_empty_result(self):
        primary, alias = self.pair()
        self.post.return_value = reply("")
        self.assertEqual(extract_features_for_version(self.db, alias),0)
        self.assertEqual(extract_features_for_version(self.db, primary),0)
        self.post.assert_called_once()
        self.assertEqual(primary.features_status, "done")
        self.assertEqual(self.db.query(AppFeature).count(), 0)

    def test_disputed_evidence_cannot_be_reused_by_the_scheduler(self):
        primary, alias = self.pair(features_status="failed")
        primary.input_hash = features_input_hash(primary)
        primary.features_status = "done"
        primary.extracted_at = datetime.utcnow()
        self.db.add(AppFeature(app_version_id=primary.id, feature_key="margin_contract", domain="margin",
                               feature="展期", evidence="合约批量展期", url="https://apps.apple.com/id801000002"))
        self.db.commit()
        self.assertEqual(extract_pending(self.db), 1)
        self.post.assert_called_once()
        restored = self.db.query(AppFeature).filter_by(app_version_id=alias.id).one()
        self.assertEqual(restored.url, alias.url)
        self.assertEqual(restored.feature, "合约展期")

    def test_different_or_unverified_material_must_not_reuse(self):
        for delta in (dict(raw_payload={"version_notes":"另一份说明"}),dict(notes="新增条件单"),
                      dict(url="https://example.org/a",app_name="长城炼金术"),
                      dict(store_app_id="801000002"),dict(store="appgallery"),dict(platform="android"),
                      dict(version="5.22.1"),dict(broker="国金证券")):
            with self.subTest(delta=delta):
                self.post.reset_mock()
                primary, alias = self.pair(**delta)
                extract_pending(self.db)
                self.assertEqual(self.post.call_count,2)
                self.db.query(AppFeature).delete()
                self.db.delete(primary)
                self.db.delete(alias)
                self.db.commit()

    def test_stale_or_unsupported_source_cannot_silently_clear_failure(self):
        primary, alias = self.pair(features_status="failed")
        extract_features_for_version(self.db,primary)
        self.db.query(AppFeature).one().evidence = "无相关证据"
        self.db.commit()
        extract_pending(self.db)
        self.assertEqual(self.post.call_count,2)
        alias.features_status = "failed"
        primary.input_hash = "bad"
        self.db.commit()
        extract_features_for_version(self.db, alias)
        self.assertEqual(self.post.call_count,3)

    def test_http_status_is_sanitized_and_same_batch_failure_not_replayed(self):
        self.pair()
        self.post.return_value = httpx.Response(404,request=httpx.Request("POST","https://example.org/secret"))
        extract_pending(self.db)
        self.post.assert_called_once()
        self.assertEqual(app_stats(self.db)["reasons"],{"http_404":1})
        self.db.query(AppVersion).update({"features_status":"failed", "extraction_error":"http_401 secret"})
        self.db.commit()
        self.assertEqual(app_stats(self.db)["reasons"],{"other":2})

    def test_http_5xx_still_stops_after_three(self):
        for i in range(6):
            self.db.add(release(False,external_version_id=str(i),version=str(i)))
        self.db.commit()
        self.post.return_value = httpx.Response(503,request=httpx.Request("POST","https://example.org"))
        extract_pending(self.db)
        self.assertEqual(self.post.call_count,3)
        self.assertEqual(app_stats(self.db)["reasons"],{"http_503":3})

    def test_history_sections_and_wrong_version_hidden_even_for_old_extraction(self):
        raw = "新增条件单。近期更新 1、两融支持合约批量展期。"
        row = release(False,notes=raw)
        self.db.add(row)
        self.db.commit()
        self.assertEqual(extract_pending(self.db),0)
        prompt = self.post.call_args.kwargs["json"]["messages"][0]["content"]
        self.assertIn("新增条件单",prompt)
        self.assertNotIn("两融支持合约批量展期",prompt)
        self.assertFalse(store_evidence(row,"合约批量展期"))
        self.db.add(AppFeature(app_version_id=row.id,feature_key="margin_contract",
                               feature="合约展期",evidence="合约批量展期",domain="margin"))
        self.db.commit()
        matrix = feature_matrix(self.db,days=0)
        self.assertEqual(matrix["feature_count"],0)
        self.assertEqual(matrix["cells"]["margin_contract"]["app-cc"]["state"],"unknown")
        self.assertEqual({h["feature_key"] for h in matrix["store_hints"]},{"trade_conditional_order"})
        self.assertEqual(feature_timeline(self.db,days=0,domain="margin")["items"],[])
        self.assertEqual(row.notes,raw)

    def test_version_tags_are_not_floats_and_do_not_combine_ambiguous_sections(self):
        raw = "v10.10.02 优化开户体验 v10.07.02 修复两融预约拍照 v10.01.00 上线条件单"
        self.assertTrue(mixed(raw))
        self.assertEqual(current_notes(raw, "V10.10.02"), "优化开户体验")
        self.assertEqual(current_notes(raw, "10.07.02"), "修复两融预约拍照")
        for v in ("10.7.2", "10.10.0", None):
            self.assertEqual(current_notes(raw, v),"")
        self.assertEqual(current_notes(raw + " v10.10.02 另一版", "10.10.02"),"")
        self.assertEqual(current_notes("优化体验【往期版本】两融担保品", "1"), "优化体验")
        self.assertEqual(current_notes("新增维保比计算器", "1"), "新增维保比计算器")

    def test_bare_recap_is_not_billable(self):
        self.db.add(release(False,notes="功能使用体验优化 近期更新 1、两融计算器新增资产转入试算"))
        self.db.commit()
        self.assertEqual(extract_pending(self.db),0)
        self.post.assert_not_called()
