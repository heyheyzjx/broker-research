"""An internal product key cannot override a contrary Apple ID. No external services."""
from datetime import datetime, timedelta
from io import BytesIO
import json
from unittest import TestCase
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import app_features as features
from app.android_updates import _ledger
from app.app_icons import listings
from app.app_identity import AppMap, catalog, apple_conflict
from app.app_ledger import channel_snapshot, update_digest, version_page
from app.app_ledger_csv import write_ledger
from app.app_versions import features_input_hash
from app.app_wechat import app_list
from app.models import AppFeature, AppVersion as V, Base
from app.routers.app_archive import archive

APP = dict(source_id="app-fixture", trackId="123456001", broker="样本机构", app_name="样本终端")
OTHER = "123456002"
APPLE = "https://apps.apple.com/cn/app/id"
OK = APPLE + APP["trackId"]
BAD = APPLE + OTHER
QUOTE = "新增两融合约批量展期"
KEY = "margin_contract"


class ProductEvidence(TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = sessionmaker(bind=engine)()
        self.addCleanup(self.db.close)
        self.enterContext(patch("app.app_identity.catalog", return_value=[*catalog(), APP]))
        self.enterContext(patch("app.wechat_pool.snapshot", return_value={"rows": []}))
        self.model = self.enterContext(patch("app.app_features._model_features", side_effect=AssertionError))

    def add(self, version, day=0, **changes):
        base = dict(app_key=APP["source_id"], broker=APP["broker"], app_name=APP["app_name"], store="app_store",
                    platform="ios", external_version_id=version, version=version, url=OK, store_app_id=APP["trackId"],
                    notes="支持夜间搜索", published_at=datetime.utcnow() - timedelta(days=day+1))
        row = V(**(base | changes))
        self.db.add(row)
        self.db.flush()
        return row

    def evidence(self, row, url):
        row.features_status = "done"
        row.input_hash = features_input_hash(row)
        self.db.add(AppFeature(app_version_id=row.id, feature_key=KEY, domain="margin",
                               feature="批量展期", evidence=QUOTE, published_at=row.published_at, url=url))
        self.db.commit()

    def page(self, **options):
        values = dict(days=0, broker=None, app_key=APP["source_id"], store="app_store", limit=10, offset=0,
                      q="", quality="", collapse=False, feature_key=None, adjacent=True)
        return version_page(self.db, **(values | options))

    def test_apple_paths_versus_references_and_other_stores(self):
        track = APP["trackId"]
        examples = [
            (None, BAD, True), (track, BAD + "/?v=2", True),
            (OTHER, OK, True), (OTHER, BAD, True), (OTHER, "", True),
            (track, OK + "/id" + OTHER, True), (track, BAD + "/id" + track, True),
            (None, "https://ITUNES.APPLE.COM:443/app/name/id" + OTHER + "#x", True),
            (track, "　" + BAD + "　", True), (track, "//apps.apple.com/id" + OTHER, True),
            (track, OK + "0", True), (track, BAD + "xyz", False),
            (None, OK, False), ("", "", False), (track, OK + "?jump=/id" + OTHER, False),
            (None, "https://apps.apple.com.example.invalid/id" + OTHER, False),
            (track, "https://apps.apple.com#x/id" + OTHER, False),
            (track, BAD.replace("apps.apple.com", "apps.apple.com@example.invalid"), False),
            (None, "https://example.invalid/id" + OTHER, False),
        ]
        for i, (native, link, conflict) in enumerate(examples):
            self.assertEqual(apple_conflict(track, native, link), conflict, (i, link))
            self.add(str(i), url=link, store_app_id=native)
        self.add("android", store="xiaomi", platform="android", url=BAD, store_app_id="invalid.example.mock")
        self.add("separate", app_key="unmapped", url=BAD, store_app_id=OTHER)
        self.db.commit()
        m = AppMap(self.db)
        excluded = {str(i) for i, (_, _, bad) in enumerate(examples) if bad}
        self.assertEqual({r.version for r in self.db.query(V).filter(~m.available())}, excluded)
        self.assertEqual({r.version for r in self.db.query(V) if m.disputed(r)}, excluded)
        self.assertIsNone(m.resolve("app_store", APP["broker"], None, track, OK + "/id" + OTHER))

    def test_stale_bad_rows_cannot_win_search_archive_digest_neighbors_or_feature_projection(self):
        self.add("1.0", day=3)
        self.add("2.0", day=1)
        self.add("1.1", day=2, url=BAD, notes=QUOTE, store_app_id=None)
        broken = self.add("3.0", url=BAD, notes=QUOTE)
        self.evidence(broken, BAD)
        key = APP["source_id"]
        out = self.page()
        self.assertEqual([r["version"] for r in out["items"]], ["2.0", "1.0"])
        self.assertNotIn("previous", out["items"][0])
        self.assertEqual(self.page(limit=1)["items"][0]["previous"]["version"], "1.0")
        self.assertEqual(self.page(offset=1, limit=1)["items"][0]["version"], "1.0")
        self.assertEqual(self.page(q=QUOTE)["total"], 0)
        self.assertEqual(self.page(feature_key=KEY)["total"], 0)
        self.assertNotIn(BAD, json.dumps(out))
        item, = listings(self.db, [APP])
        self.assertEqual((item["version"], item["app_store"]), ("2.0", 2))
        account, = archive(self.db, "batch")["apps"]
        self.assertEqual(account["stores"]["app_store"]["count"], 2)
        channel, = channel_snapshot(self.db, key)["items"]
        self.assertEqual((channel["version"], channel["total"]), ("2.0", 2))
        recent = update_digest(self.db, user_id=None, days=30, store="tracked", app="", q="", margin=False,
                               offset=0, limit=10)
        self.assertEqual(recent["total"], 2)
        exported = BytesIO()
        self.assertEqual(write_ledger(self.db, exported, broker="", app_key=key, store="app_store",
                                     q="", quality="", feature_key=None), 2)
        self.assertNotIn(BAD, exported.getvalue().decode("utf8"))
        matrix = features.feature_matrix(self.db, days=0)
        self.assertEqual(matrix["feature_count"], 0)
        self.assertNotIn(QUOTE, json.dumps(matrix, ensure_ascii=False))
        timeline = features.feature_timeline(self.db, days=0)
        self.assertEqual((timeline["items"], timeline["store_hints"]), ([], []))
        self.assertEqual(self.db.query(V).count(), 4)
        self.assertEqual(self.db.query(AppFeature).one().url, BAD)
        self.model.assert_not_called()
        # The raw record remains available to independent collision audits. No Android auto-approval.
        products = {key: (APP, dict(package="invalid.example.demo", track=APP["trackId"]))}
        self.assertEqual(_ledger(self.db, products)[0], {key})

    def test_product_name_cannot_override_a_conflicting_nonstandard_path(self):
        for i, link in enumerate([BAD.replace("/id", "/ID"), BAD.replace(".com/", ".com./"),
                                  OK + "/id" + OTHER, OK + "?jump=/id" + OTHER]):
            self.add(str(i), app_key=f"legacy:{i}", store_app_id=None, url=link)
        self.db.commit()
        aliases = AppMap(self.db).aliases
        self.assertEqual(aliases, {"legacy:3": APP["source_id"]})

    def test_valid_legacy_record_remains_eligible_before_canonical_winner_is_selected(self):
        self.add("2.0", url=BAD, notes=QUOTE)
        alias = self.add("2.0", day=2, app_key="legacy:old", store_app_id=None, app_name=APP["broker"])
        self.db.commit()
        item, = self.page()["items"]
        self.assertEqual((item["id"], item["app_key"], item["url"]), (alias.id, APP["source_id"], OK))
        self.assertEqual(self.page(q=QUOTE)["total"], 0)
        self.assertEqual(self.db.query(V).count(), 2)
        self.assertEqual(alias.app_key, "legacy:old")

    def test_feature_points_to_wrong_product_after_version_repaired(self):
        version = self.add("2.0", notes=QUOTE)
        self.evidence(version, BAD)
        self.assertEqual(features.feature_matrix(self.db, days=0)["feature_count"], 0)
        timeline = features.feature_timeline(self.db, days=0)
        self.assertFalse(timeline["items"])
        self.assertTrue(timeline["store_hints"])
        self.assertNotIn(BAD, json.dumps(self.page()))
        item, = self.page()["items"]
        self.assertFalse(item["disclosures"])
        self.assertTrue(item["store_hints"])
        self.db.query(AppFeature).one().url = OK
        self.db.commit()
        self.assertEqual(features.feature_matrix(self.db, days=0)["feature_count"], 1)
        self.assertTrue(features.feature_timeline(self.db, days=0)["items"])

    def test_only_explicitly_conflicting_historical_links_are_hidden(self):
        keep = [{"notes": "较老说明"}, {"notes": "旧版", "url": OK}]
        history = keep + [{"notes": "错链旧版", "url": BAD}]
        v = self.add("1.1", raw_payload={"_notes_history": history})
        self.db.commit()
        self.assertEqual(self.page()["items"][0]["revisions"], keep)
        self.assertEqual(v.raw_payload["_notes_history"], history)

    def test_no_paid_work_and_no_wechat_bridge_for_conflicts(self):
        record = self.add("1.0", url=BAD, notes=QUOTE)
        self.db.commit()
        self.assertFalse(app_list(self.db))
        self.assertEqual(features.extract_features_for_version(self.db, record), 0)
        self.assertEqual(features.extract_pending(self.db), 0)
        self.model.assert_not_called()
        self.assertEqual(record.features_status, "pending")
        self.assertIsNone(record.input_hash)
        self.assertFalse(self.db.query(AppFeature).count())

    def test_link_changes_during_inference_without_text_change(self):
        v = self.add("1.0", notes=QUOTE)
        self.db.commit()
        def replace_link(*args):
            self.db.query(V).filter_by(id=v.id).update({V.url: BAD})
            self.db.commit()
            return [dict(feature_key=KEY, feature="展期", evidence=QUOTE)]
        self.model.side_effect = replace_link
        self.assertEqual(features.extract_features_for_version(self.db, v), 0)
        self.assertEqual(v.features_status, "pending")
        self.assertFalse(self.db.query(AppFeature).count())
        v.url = OK
        self.db.commit()
        self.model.side_effect = None
        self.model.return_value = [dict(feature_key=KEY,feature="展期",evidence=QUOTE)]
        self.assertEqual(features.extract_pending(self.db), 1)
        self.assertEqual(self.db.query(AppFeature).one().url, OK)
