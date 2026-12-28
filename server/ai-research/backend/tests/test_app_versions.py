import unittest
from datetime import datetime
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from app.app_features import load_catalog
from app.app_versions import (
    base_notes_quality, mark_version_for_reextraction, sync_app_versions,
    upsert_app_version, version_from_url,
)
from app.models import AppFeatureState, AppVersion, Base, InfoItem
from app.tasks_app_versions import sync_app_versions as sync_task


def payload(store="app_store", platform="ios", app_key="app-cj", version="1.0.0", **extra):
    data = {
        "app_key": app_key, "broker": "长江证券", "app_name": "长江证券APP",
        "store": store, "platform": platform, "store_app_id": "801000003",
        "version": version, "url": f"https://example.com/app?v={version}",
        "publishedAt": "2026-01-02T00:00:00Z", "summary": "新增两融担保品查询功能",
    }
    data.update(extra)
    return data


class AppVersionTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_upsert_is_idempotent_and_stores_do_not_share_versions(self):
        first, created = upsert_app_version(self.db, payload())
        first_id = first.id
        again, created_again = upsert_app_version(self.db, payload())
        android, android_created = upsert_app_version(
            self.db, payload(store="appgallery", platform="android", version_code="100"))
        self.db.commit()
        self.assertTrue(created)
        self.assertFalse(created_again)
        self.assertTrue(android_created)
        self.assertEqual(first_id, again.id)
        self.assertNotEqual(first_id, android.id)
        self.assertEqual(self.db.query(AppVersion).count(), 2)
        self.assertEqual(android.external_version_id, "100")
        self.assertEqual(first.notes_hash, again.notes_hash)

    def test_appgallery_source_shares_app_identity_with_ios(self):
        ios, _ = upsert_app_version(self.db, payload(
            app_key="app-ht", sourceId="app-ht", store="app_store"))
        android, _ = upsert_app_version(self.db, {
            "appKey": "app-ht", "sourceId": "app-ht-appgallery", "store": "appgallery",
            "platform": "android", "source": "涨乐财富通APP更新（华为）",
            "version": "1.0.0", "versionCode": "100",
            "url": "https://appgallery.huawei.com/app/C80000001?v=1.0.0&versionCode=100",
        })
        self.db.commit()
        self.assertEqual(ios.app_key, android.app_key)
        self.assertNotEqual(ios.id, android.id)
        self.assertEqual(android.broker, "涨乐财富通")

    def test_duplicate_notes_keep_versions_and_quality_is_deterministic(self):
        first, _ = upsert_app_version(self.db, payload(version="1.0.0"))
        second, _ = upsert_app_version(self.db, payload(version="1.1.0"))
        self.db.commit()
        self.assertEqual(first.quality, "valid")
        self.assertEqual(second.quality, "duplicate")
        self.assertEqual(self.db.query(AppVersion).count(), 2)
        self.assertEqual(base_notes_quality("修复已知问题"), "vague")
        self.assertEqual(base_notes_quality(""), "undisclosed")

    def test_revision_history_deduplicates_and_rechecks_quality(self):
        first, _ = upsert_app_version(self.db, payload(), datetime(2026, 1, 3))
        second, _ = upsert_app_version(self.db, payload(version="1.1.0"), datetime(2026, 1, 4))
        self.assertEqual(second.quality, "duplicate")
        first.features_status = "done"
        change = payload(summary="优化用户体验，修复已知问题", raw={"_notes_history": ["invalid"]})
        upsert_app_version(self.db, change, datetime(2026, 1, 5))
        upsert_app_version(self.db, change, datetime(2026, 1, 6))
        self.db.commit()
        self.assertEqual(first.quality, "vague")
        self.assertEqual(first.features_status, "pending")
        self.assertEqual(second.quality, "valid")
        history = first.raw_payload["_notes_history"]
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["notes"], payload()["summary"])
        self.assertEqual(history[0]["observed_at"], "2026-01-03T00:00:00Z")
        upsert_app_version(self.db, payload(summary=""))
        self.assertEqual(len(first.raw_payload["_notes_history"]), 2)
        self.assertEqual(base_notes_quality("新增合约展期"), "valid")

    def test_manual_evidence_requires_url_and_date(self):
        self.db.add(AppFeatureState(
            app_key="app-cj", feature_key="margin_order", state="absent",
            evidence_url="", verified_at=datetime.utcnow()))
        with self.assertRaises(IntegrityError):
            self.db.commit()
        self.db.rollback()
        self.db.add(AppFeatureState(
            app_key="app-cj", feature_key="margin_order", state="absent",
            evidence_url="https://example.com/evidence", verified_at=datetime.utcnow()))
        self.db.commit()
        self.assertEqual(self.db.query(AppFeatureState).count(), 1)

    def test_formal_sync_adopts_legacy_row_by_url(self):
        legacy = AppVersion(
            app_key="legacy:abc", broker="长江证券", app_name="长江证券APP",
            store="app_store", platform="ios", version="1.0.0",
            external_version_id="1.0.0", quality="undisclosed",
            url="https://example.com/app?v=1.0.0")
        self.db.add(legacy)
        self.db.commit()
        row, created = upsert_app_version(self.db, payload())
        self.assertFalse(created)
        self.assertEqual(row.id, legacy.id)
        self.assertEqual(row.app_key, "app-cj")
        self.assertEqual(self.db.query(AppVersion).count(), 1)

    def test_full_sync_has_no_selected_requirement_and_keeps_version_notes(self):
        info = InfoItem(
            source="长江证券APP更新", title="长江证券 v1.0.0 更新",
            url="https://example.com/app?v=1.0.0", fingerprint="unique",
            score_json={"version_notes": "截图确认新增担保品查询"})
        self.db.add(info)
        result = sync_app_versions(self.db, [payload(selected=False)])
        version = self.db.query(AppVersion).one()
        self.assertEqual(result["created"], 1)
        self.assertEqual(version.raw_payload["version_notes"], "截图确认新增担保品查询")
        self.assertEqual(mark_version_for_reextraction(
            self.db, version.id, version_notes="最新识图说明"), 1)
        self.assertEqual(version.features_status, "pending")
        self.assertEqual(version.raw_payload["version_notes"], "最新识图说明")

    def test_sync_pages_use_bounded_queries_and_preserve_failed_inputs(self):
        from sqlalchemy import event
        from app.app_versions import features_input_hash
        rows = [payload(version=f"v{i}", url=f"https://example.com/item/{i}") for i in range(270)]
        rows[-1]["publishedAt"] = "2025-01-02"
        self.assertEqual(sync_app_versions(self.db, rows)["created"], len(rows))
        self.db.commit()
        first = self.db.query(AppVersion).filter_by(version="v0").one()
        self.assertEqual(first.quality, "duplicate")
        self.assertEqual(self.db.query(AppVersion).filter_by(quality="valid").one().version, "v269")
        first.features_status, first.extraction_error = "failed", "timeout"
        first.input_hash = features_input_hash(first)
        self.db.commit()
        statements = []
        event.listen(self.engine, "before_cursor_execute",
                     lambda conn, cur, sql, *args: statements.append(sql.split()[0]))
        self.assertEqual(sync_app_versions(self.db, rows)["updated"], len(rows))
        self.assertLess(statements.count("SELECT"), 12)
        self.assertEqual((first.features_status, first.extraction_error), ("failed", "timeout"))
        self.assertEqual(first.input_hash, features_input_hash(first))
        self.assertNotIn("_notes_history", first.raw_payload)
        rows[0]["publishedAt"] = "2024-01-15"
        sync_app_versions(self.db, rows)
        self.assertEqual(first.quality, "valid")
        self.assertEqual(self.db.query(AppVersion).filter_by(version="v269").one().quality, "duplicate")
        self.assertEqual(first.features_status, "failed")

    def test_repeat_within_page_revision_and_transaction_rollback(self):
        row = payload()
        changed = dict(row, summary="信用交易支持批量撤单")
        result = sync_app_versions(self.db, [row, row, changed])
        self.assertEqual(result, {"total": 3, "created": 1, "updated": 2})
        only = self.db.query(AppVersion).one()
        self.assertEqual(only.notes, changed["summary"])
        self.assertEqual([n["notes"] for n in only.raw_payload["_notes_history"]], [row["summary"]])
        self.db.rollback()
        self.assertEqual(self.db.query(AppVersion).count(), 0)

    def test_unchanged_observations_share_one_write_and_changes_still_keep_old_text(self):
        from sqlalchemy import event

        original = datetime(2026, 1, 2)
        observed = datetime(2026, 1, 3)
        entries = [payload(version=f"1.0.{i}") for i in range(48)]
        sync_app_versions(self.db, entries, original)
        self.db.commit()
        old = self.db.query(AppVersion).order_by(AppVersion.id).all()
        writes = []

        @event.listens_for(self.engine, "before_cursor_execute")
        def count(conn, cursor, statement, params, context, many):
            if statement.startswith("UPDATE app_versions"):
                writes.append(len(params) if many else 1)

        sync_app_versions(self.db, entries, observed)
        self.assertEqual(writes, [1])
        self.assertTrue(all(x.last_observed_at == observed and x.first_observed_at == original for x in old))
        changed = dict(entries[0], summary="新增信用资产查询")
        sync_app_versions(self.db, [entries[0], changed, changed], datetime(2026, 1, 4))
        self.assertEqual(old[0].raw_payload["_notes_history"][0]["observed_at"], "2026-01-03T00:00:00Z")
        self.assertEqual(old[0].last_observed_at, datetime(2026, 1, 4))
        self.db.rollback()
        self.assertEqual(old[0].notes, entries[0]["summary"])
        self.assertEqual(old[0].last_observed_at, original)

    def test_task_follows_every_page(self):
        calls = []

        def response(path, params=None):
            calls.append(dict(params or {}))
            if len(calls) == 1:
                return {"items": [payload(version="1.0.0")], "nextPage": 2}
            return {"items": [payload(version="1.1.0")], "nextPage": None}

        with patch.dict("os.environ", {"AIHOT_BROKER_ENABLED": "true"}), \
                patch("app.tasks_app_versions.SessionLocal", return_value=self.db), \
                patch("app.tasks_app_versions.get_json", side_effect=response):
            result = sync_task()
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["total"], 2)
        self.assertEqual([call["page"] for call in calls], [1, 2])
        self.assertEqual(self.db.query(AppVersion).count(), 2)

    def test_incomplete_batch_rolls_back(self):
        first = {"items": [payload(id="one")], "page": 1, "total": 2, "nextPage": 2}
        for bad in (first, {"items": [], "total": 2, "nextPage": None},
                    {"items": [payload(id="one")], "total": 2, "nextPage": None},
                    {"items": [payload(id="two")], "total": 2},
                    {"items": [payload(id="two")], "total": 2, "nextPage": 2}):
            with self.subTest(bad=bad), patch.dict("os.environ", AIHOT_BROKER_ENABLED="true"), \
                    patch("app.tasks_app_versions.SessionLocal", return_value=self.db), \
                    patch("app.tasks_app_versions.get_json", side_effect=[first, bad]), \
                    self.assertLogs("app.tasks_app_versions", level="ERROR"):
                self.assertEqual(sync_task()["status"], "failed")
                self.assertEqual(self.db.query(AppVersion).count(), 0)

    def test_appgallery_catalog_contains_only_verified_samples(self):
        expected = {
            "app-ht": ("app-ht-appgallery", "C80000001"),
            "app-citics": ("app-citics-appgallery", "C80000002"),
            "app-ths": ("app-ths-appgallery", "C80000003"),
        }
        rows = [row for row in load_catalog() if row.get("appGalleryId")]
        self.assertEqual(len(rows), len(expected))
        for row in rows:
            source_id, app_id = expected[row["source_id"]]
            self.assertEqual(row["appgallery_source_id"], source_id)
            self.assertEqual(row["appGalleryId"], app_id)
            self.assertEqual(row["appGalleryUrl"], f"https://appgallery.huawei.com/app/{app_id}")

    def test_version_comes_from_url(self):
        self.assertEqual(version_from_url("https://example.com/app?v=1.2.3-beta"), "1.2.3-beta")


if __name__ == "__main__":
    unittest.main()
