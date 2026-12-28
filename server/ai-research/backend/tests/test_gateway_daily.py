"""Separate daily task health, connectivity, verified canary and ordinary model completions."""
from datetime import datetime, timedelta, timezone
import os
import unittest
from unittest.mock import patch
from uuid import uuid4

import httpx
import redis
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import app_features as features, feature_recovery as jobs
from app.android_updates import append_pairs
from app.model_config import load_routes
from app.models import AppFeature, AppVersion, Base
from test_android_updates import A, K, PAIR, sample


def result(text="[]"):
    return httpx.Response(200, json={"choices":[{"finish_reason":"stop","message":{"content":text}}]},
                          request=httpx.Request("POST", "https://example.invalid/v1/chat/completions"))


@unittest.skipUnless(os.getenv("RECOVERY_TEST_REDIS"), "isolated Redis required")
class DailyGateway(unittest.TestCase):
    def setUp(self):
        self.cache = redis.Redis.from_url(os.environ["RECOVERY_TEST_REDIS"], decode_responses=True)
        self.addCleanup(self.cache.close)
        self.prefix = "unit:" + uuid4().hex + ":"
        self.addCleanup(self.clear)
        self.engine = create_engine("sqlite:///:memory:")
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.factory = sessionmaker(bind=self.engine, autoflush=False)
        self.post = self.enterContext(patch("app.app_features.httpx.post", return_value=result()))
        routes = load_routes({"APP_FEATURE_BASE_URL":"https://example.invalid/v1",
                              "APP_FEATURE_API_KEY":"test-only", "APP_FEATURE_MODEL":"task-only"})
        self.enterContext(patch.object(features, "routes", routes))
        self.enterContext(patch.multiple(jobs, routes=routes, redis_client=self.cache, SessionLocal=self.factory,
                          STATE=self.prefix+"status", PREFIX=self.prefix, LOCK=self.prefix+"lock",
                          MANUAL=self.prefix+"retry", PAUSE=self.prefix+"pause", DAILY=None))
        self.enterContext(patch("app.android_updates.directory", return_value={K:(A,PAIR)}))
        self.enterContext(patch("app.android_apps.directory", return_value={K:(A,PAIR)}))
        self.probe = self.enterContext(patch.object(jobs, "probe", return_value="online"))

    def clear(self):
        keys = list(self.cache.scan_iter(match=self.prefix+"*"))
        if keys:
            self.cache.delete(*keys)

    def seed(self, n=1):
        with self.factory.begin() as db:
            for i in range(n):
                db.add(AppVersion(app_key="example", platform="ios", store="app_store", version=str(i),
                                  url="https://example.invalid", external_version_id=str(i),
                                  features_status="pending", notes="新增信用委托功能" + str(i)))

    def marker(self):
        with self.factory.begin() as db:
            append_pairs(db, sample())
            feature = db.query(AppFeature).filter_by(feature_key="margin_credit").one()
            self.cache.set(self.prefix+"check_release", feature.id, ex=900)

    def test_one_shot_uses_only_verified_quote_and_does_not_insert(self):
        self.marker()
        self.post.return_value = result('[{"feature_key":"margin_credit","evidence":"两融交易新增浮动授信额度申请功能"}]')
        self.assertEqual(jobs.recover()["status"], "verified")
        self.assertEqual(jobs.recover()["reason"], "idle")
        self.post.assert_called_once()
        request = self.post.call_args.kwargs["json"]
        self.assertEqual(request["model"], "task-only")
        self.assertIn("浮动授信额度申请", request["messages"][0]["content"])
        self.assertNotIn("网络投票", request["messages"][0]["content"])
        state = jobs.snapshot()
        self.assertEqual((state["used"], state["verification"]), (1, "ok"))
        self.assertNotIn("last_auto_inference", state)
        self.assertNotIn("test-only", str(state))
        with self.factory() as db:
            self.assertEqual(db.query(AppFeature).count(), 2)

    def test_no_verification_for_ambient_route_untrusted_marker_or_modified_notes(self):
        self.marker()
        with patch.object(jobs, "routes", load_routes({})):
            self.assertEqual(jobs._check_release("1"), "config")
        self.assertEqual(jobs._check_release("https://example.invalid"), "config")
        with self.factory.begin() as db:
            db.query(AppVersion).filter_by(store="xiaomi").one().notes="其他材料"
        self.assertEqual(jobs.recover()["status"], "failed")
        self.assertEqual(jobs.snapshot()["verification"], "unverified")
        self.post.assert_not_called()

    def test_unreachable_then_verified_schedule_does_not_double_count(self):
        self.seed()
        self.probe.return_value = "offline"
        self.assertEqual(jobs.recover()["reason"], "offline")
        self.assertTrue(jobs.snapshot()["worker_tick"])
        self.assertNotIn("last_auto_inference", jobs.snapshot())
        self.probe.return_value = "online"
        self.assertEqual(jobs.recover()["status"], "ok")
        self.assertEqual(jobs.recover()["reason"], "idle")
        self.post.assert_called_once()
        state = jobs.snapshot()
        self.assertEqual((state["auto_inferences"], state["used"]), ("1",1))
        self.assertTrue(state["last_auto_inference"])
        for bad in ("bad", "2026-12-28T12:00", (datetime.now(timezone.utc)-timedelta(hours=1)).isoformat()):
            self.cache.hset(jobs.STATE,"checked",bad)
            self.assertEqual(jobs.snapshot()["gateway"], "stale")

    def test_noise_and_prior_review_are_not_inferences(self):
        self.seed(2)
        with self.factory.begin() as db:
            old, empty = list(db.query(AppVersion).order_by(AppVersion.id))
            old.features_status = "failed"
            old.input_hash = jobs.features_input_hash(old)
            self.cache.hset(self.prefix+"reviewed",old.id,old.input_hash)
            empty.notes = "修复已知问题"
        jobs.recover()
        self.assertNotIn("last_auto_inference", jobs.snapshot())
        self.assertEqual(jobs.snapshot()["held"], 1)
        self.assertEqual(jobs.recover()["reason"], "idle")
        self.post.assert_not_called()
        with self.factory.begin() as db:
            old = db.query(AppVersion).filter_by(features_status="failed").one()
            old.features_status="pending"
            old.notes="新增网格下单功能"
        self.assertEqual(jobs.recover()["status"],"ok")
        self.post.assert_called_once()

    def test_quota_hint_and_invalid_endpoint_preserve_remaining(self):
        for code in (404, 429):
            with self.subTest(code=code):
                self.clear()
                with self.factory.begin() as db:
                    db.query(AppVersion).delete()
                self.post.reset_mock()
                self.seed(3)
                self.post.return_value = httpx.Response(code, headers={"Retry-After":"6300"},
                    request=httpx.Request("POST","https://example.invalid/v1"))
                self.assertEqual(jobs.recover()["status"], "failed")
                self.assertEqual(jobs.recover()["reason"],"backoff")
                self.post.assert_called_once()
                self.assertNotIn("last_auto_inference", jobs.snapshot())
                self.assertGreater(jobs.snapshot()["pause"],6200 if code == 429 else 3400)
                with self.factory() as db:
                    self.assertEqual(db.query(AppVersion).filter_by(features_status="pending").count(),2)

    def test_listing_throttle_does_not_consume_probe_or_model_quota(self):
        self.marker()
        self.probe.return_value="quota"
        self.assertEqual(jobs.recover()["reason"], "quota")
        self.assertEqual(jobs.recover()["reason"], "backoff")
        self.probe.assert_called_once()
        self.assertTrue(self.cache.exists(self.prefix+"check_release"))
        self.post.assert_not_called()
        self.assertEqual(jobs.snapshot()["used"], 0)
