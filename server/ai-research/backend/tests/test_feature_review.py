"""同版复用只接受能逐项核对的已完成结果，手动提交不依赖模型网关。"""
from datetime import datetime, timedelta
import json
from unittest import TestCase
from unittest.mock import patch

from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from app import feature_review as review
from app.app_versions import features_input_hash
from app.models import AppVersion, AppFeature, Base
from app.operations import app_stats
from test_app_extraction import release


class ReviewTest(TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.session = sessionmaker(bind=engine, expire_on_commit=False)
        self.db = self.session()
        self.addCleanup(self.db.close)
        self.model = self.enterContext(patch("app.app_features._model_features", side_effect=AssertionError))
        self.enterContext(patch("app.feature_recovery.probe", side_effect=AssertionError))

    def pair(self, version="5.22.0", *, empty=False):
        peer = release(False, features_status="done", extracted_at=datetime(2026, 12, 1),
                       version=version, external_version_id=version)
        target = release(True, features_status="failed", extraction_error="HTTP 404", version=version,
                         external_version_id=version, url="https://apps.apple.com/cn/app/id801000001?token=SECRET")
        peer.input_hash = features_input_hash(peer)
        self.db.add_all([peer,target])
        self.db.flush()
        if not empty:
            self.db.add(AppFeature(app_version_id=peer.id, feature_key="margin_contract",
                                   feature="展期", evidence="合约批量展期"))
        self.db.commit()
        return peer, target

    def test_plan_is_counts_only_no_gateway_identical_input_and_no_overwrite(self):
        peer, row = self.pair()
        self.pair("6.5", empty=True)
        result = review.inspect(self.db)
        self.assertNotIn("SECRET", json.dumps(result))
        self.assertNotIn("合约批量展期", str(result))
        self.assertEqual(result["reasons"], {"http_404": 2})
        self.assertEqual(result["groups"][0]["name"],"长城炼金术")
        self.assertEqual(result["groups"][0]["reasons"], result["reasons"])
        self.assertEqual((result["batch"], result["empty"], result["features"]), (2,1,1))
        self.assertEqual(row.features_status,"failed")
        self.assertEqual(review.inspect(self.db, result["digest"]), dict(applied=2, empty=1,features=1))
        self.db.commit()
        feature=self.db.query(AppFeature).filter_by(app_version_id=row.id).one()
        self.assertEqual((feature.url, feature.app_name, feature.version), (row.url,row.app_name,row.version))
        self.assertIsNone(row.extraction_error)
        self.assertEqual(row.input_hash, peer.input_hash)
        self.assertEqual(app_stats(self.db)["done"],4)
        with self.assertRaises(review.StalePlan):
            review.inspect(self.db, result["digest"])
        self.assertIsNone(review.inspect(self.db)["digest"])
        self.model.assert_not_called()

    def test_existing_feature_stale_source_or_input_must_not_be_replaced(self):
        self.pair()
        peer, target = self.pair("6")
        accepted = review.inspect(self.db)["digest"]
        def stale():
            self.db.flush()
            with self.assertRaises(review.StalePlan):
                review.inspect(self.db,accepted)
            self.db.rollback()
            self.assertEqual(app_stats(self.db)["failed"],2)
        target.notes+="，新增其他操作"
        stale()
        peer.raw_payload={"version_notes":"旧版功能"}
        stale()
        peer.published_at+=timedelta(days=1)
        stale()
        target.store_app_id="801000002"
        stale()
        peer.features_status="processing"
        stale()
        feature = self.db.query(AppFeature).filter_by(app_version_id=peer.id).one()
        feature.evidence="未经披露的功能"
        stale()
        self.db.add(AppFeature(app_version_id=target.id,feature_key="legacy",feature="不得覆盖"))
        stale()
        target.url="https://example.org/id801000001"
        stale()
        self.assertEqual(self.db.query(AppFeature).count(), 2)

    def test_disputed_feature_source_cannot_become_an_empty_verified_set(self):
        peer, target = self.pair()
        before = review.inspect(self.db)
        self.assertEqual(before["batch"], 1)
        bad = "https://apps.apple.com/cn/app/id801000002"
        self.db.query(AppFeature).filter_by(app_version_id=peer.id).one().url = bad
        self.db.commit()
        after = review.inspect(self.db)
        self.assertEqual((after["batch"], after["totals"]["review"]), (0, 1))
        self.assertNotIn(bad, json.dumps(after))
        with self.assertRaises(review.StalePlan):
            review.inspect(self.db, before["digest"])
        self.assertEqual(target.features_status, "failed")
        self.assertEqual(self.db.query(AppFeature).count(), 1)
        self.model.assert_not_called()

    def test_grouped_without_leaks_and_no_queries_per_failure(self):
        for i in range(27):
            self.pair(str(i))
        self.db.add_all([
            release(False, version="9", external_version_id="v9", features_status="failed", notes="修复问题"),
            release(False, version="10", external_version_id="v10", features_status="failed", extraction_error="http_401 SECRET"),
            release(False, external_version_id="uncertain", version=None, features_status="failed", app_name="PRIVATE",
                    extraction_error="connect refused SECRET"),
            release(False, external_version_id="hold", version="h11", features_status="pending"),
            release(False, store="xiaomi", version="12", external_version_id="12",
                    features_status="failed", extraction_error="http_504"),
        ])
        self.db.commit()
        calls=[]
        event.listen(self.db.bind,"before_cursor_execute",lambda *args: calls.append(args[2]))
        report=review.inspect(self.db)
        self.assertLessEqual(len(calls), 6)
        self.assertTrue(all(q.lstrip().upper().startswith("SELECT") for q in calls))
        self.assertEqual([report["totals"][k] for k in ("verified","generic","model","review")],[27,1,1,1])
        self.assertEqual(report["totals"]["failed"],30)
        self.assertEqual(report["reasons"],app_stats(self.db)["reasons"])
        self.assertEqual(report["reasons"],dict(http_404=27,other=1,connection=1,unrecorded=1))
        self.assertNotRegex(str(report),"PRIVATE|SECRET")
        self.assertEqual(sum(x["failed"] for x in report["groups"]),30)

    def test_multi_batch_and_transaction_rollback(self):
        for i in range(4):
            self.pair(str(i))
        with patch.object(review,"MAX_APPLY",3):
            first=review.inspect(self.db)
            self.assertEqual((first["batch"],first["totals"]["verified"]),(3,4))
            original = review.stage_features
            def fail(db, version, digest, catalog, features):
                original(db, version, digest, catalog, features)
                db.flush()
                if version.version=="1":
                    raise ValueError("fixture")
            with patch.object(review,"stage_features",side_effect=fail):
                with self.assertRaises(ValueError), self.session.begin() as db:
                    review.inspect(db,first["digest"])
            self.assertEqual(app_stats(self.db)["failed"],4)
            self.assertEqual(self.db.query(AppFeature).count(),4)
            self.assertEqual(review.inspect(self.db, first["digest"])["applied"],3)
            self.db.commit()
            current=review.inspect(self.db)
            self.assertEqual(current["batch"],1)
            self.assertNotEqual(first["digest"], current["digest"])
