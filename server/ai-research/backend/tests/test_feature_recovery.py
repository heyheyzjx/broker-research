"""独立 Redis + 内存台账。所有 HTTP 请求由测试替身接管。"""
import os
import unittest
from unittest.mock import patch
from uuid import uuid4

import httpx
import redis
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import feature_recovery as recovery
from app.models import Base, AppVersion
from app.operations import app_stats


class ProbeTest(unittest.TestCase):
    def test_daily_limit_requires_explicit_opt_out(self):
        self.assertIsNone(recovery.daily_limit("0"))
        self.assertEqual(recovery.daily_limit("82"), 82)
        for value in (None, "", "not-set", "-1", "00", " 0", "0.0", "0" * 1000):
            self.assertEqual(recovery.daily_limit(value), 40)

    def test_probe_only_reads_status(self):
        with patch("app.feature_recovery.httpx.stream") as stream:
            for code, state in [(200, "online"), (403, "auth"), (502, "http")]:
                stream.return_value.__enter__.return_value.status_code = code
                self.assertEqual(recovery.probe(), state)
                self.assertEqual(stream.call_args.args[0], "GET")
                self.assertTrue(stream.call_args.args[1].endswith("/models"))
            stream.side_effect = httpx.ConnectError("refused")
            self.assertEqual(recovery.probe(), "offline")


@unittest.skipUnless(os.getenv("RECOVERY_TEST_REDIS"), "需要隔离 Redis")
class RecoveryTest(unittest.TestCase):
    def setUp(self):
        self.cache = redis.from_url(os.environ["RECOVERY_TEST_REDIS"], decode_responses=True)
        prefix = "test:" + uuid4().hex + ":"
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.session = sessionmaker(bind=self.engine)
        self.enterContext(patch.multiple(recovery, redis_client=self.cache, SessionLocal=self.session,
            PREFIX=prefix, STATE=prefix+"state", LOCK=prefix+"lock", MANUAL=prefix+"manual", PAUSE=prefix+"pause"))
        self.probe = self.enterContext(patch.object(recovery, "probe", return_value="online"))
        self.post = self.enterContext(patch("app.app_features.httpx.post"))
        self.post.return_value.json.return_value = {"choices": [{"message": {"content": "[]"}}]}

    def tearDown(self):
        keys = list(self.cache.scan_iter(match=recovery.PREFIX + "*"))
        if keys:
            self.cache.delete(*keys)
        self.cache.close()
        self.engine.dispose()

    def seed(self, n, status="pending"):
        with self.session.begin() as db:
            for i in range(n):
                db.add(AppVersion(app_key="demo", platform="ios", store="app_store",
                    url=str(i), external_version_id=str(i), notes="新增条件单", features_status=status,
                    extraction_error="connection refused SECRET" if status == "failed" else None))

    def stats(self):
        with self.session() as db:
            return app_stats(db)

    def test_offline_then_recover_in_batches(self):
        self.seed(5, "failed")
        self.probe.return_value = "offline"
        self.assertTrue(recovery.recover()["skipped"])
        self.assertFalse(recovery.request_retry())
        self.assertEqual(self.stats()["reasons"], {"connection": 5})
        self.post.assert_not_called()
        self.probe.return_value = "online"
        recovery.recover()
        self.assertEqual(self.stats()["done"], 4)
        recovery.recover()
        recovery.recover()
        self.assertEqual(self.post.call_count, 5)
        self.assertEqual(recovery.snapshot()["used"], 5)

    @patch.object(recovery, "DAILY", None)
    def test_unlimited_keeps_metering_batch_size_and_backoff(self):
        self.seed(5, "failed")
        self.cache.set(recovery.daily_key(), 98)
        recovery.recover()
        self.assertEqual(self.post.call_count, 4)
        self.assertIsNone(recovery.snapshot()["limit"])
        self.assertTrue(recovery.request_retry())
        recovery.recover()
        self.assertEqual(self.post.call_count, 5)
        self.assertEqual(recovery.snapshot()["used"], 103)
        self.assertGreater(self.cache.ttl(recovery.daily_key()), 0)
        self.cache.set(recovery.PAUSE, "1", ex=30)
        self.assertFalse(recovery.request_retry())
        self.assertEqual(recovery.recover()["reason"], "backoff")

    @patch.object(recovery, "DAILY", 40)
    def test_busy_and_budget(self):
        self.seed(2)
        with self.cache.lock(recovery.LOCK, timeout=20):
            self.assertEqual(recovery.recover()["reason"], "busy")
        self.cache.set(recovery.daily_key(), 39)
        recovery.recover()
        recovery.recover()
        self.assertEqual(self.stats()["pending"], 1)
        self.assertFalse(recovery.request_retry())
        self.post.assert_called_once()

    def test_manual_only_failed_and_deduplicated(self):
        self.seed(1)
        self.post.side_effect = httpx.ConnectError("refused")
        recovery.recover()
        recovery.recover()
        self.post.assert_called_once()
        self.assertTrue(recovery.request_retry())
        self.assertFalse(recovery.request_retry())
        self.post.side_effect = None
        recovery.recover()
        self.assertEqual(self.stats()["done"], 1)
        self.assertEqual(recovery.snapshot()["trigger"], "manual")
        self.assertFalse(recovery.snapshot()["requested"])

    def test_quota_pauses_without_losing_pending(self):
        self.seed(5)
        self.post.return_value = httpx.Response(429, request=httpx.Request("POST", "https://example.org"))
        self.assertEqual(recovery.recover()["status"], "failed")
        self.assertEqual(recovery.recover()["reason"], "backoff")
        self.assertEqual(self.stats()["pending"], 4)
        self.assertFalse(recovery.request_retry())
        self.post.assert_called_once()

    def test_new_versions_and_old_failures_both_make_progress(self):
        self.seed(7)
        with self.session.begin() as db:
            for name in ("old", "old2"):
                db.add(AppVersion(app_key=name,platform="ios",store="app_store",url=name,
                                  external_version_id="1",notes="新增智能网格",features_status="failed"))
        recovery.recover()
        self.assertEqual((self.stats()["pending"],self.stats()["failed"]),(4,1))
        recovery.recover()
        self.assertEqual((self.stats()["pending"],self.stats()["failed"]),(1,0))
        self.assertEqual(recovery.snapshot()["used"],8)

    def test_manual_failures_rotate_past_recent_attempts(self):
        self.seed(9,"failed")
        self.post.side_effect = httpx.ConnectError("refused")
        for expected in (6,3,0):
            # 用户手动重试，模拟三次失败后的暂停均已走完。
            self.cache.delete(recovery.PAUSE)
            self.cache.set(recovery.MANUAL, "1")
            recovery.recover()
            with self.session() as db:
                unseen = db.query(AppVersion).filter(AppVersion.input_hash.is_(None)).count()
                self.assertEqual(unseen,expected)
        self.assertEqual(recovery.snapshot()["used"],9)

    def test_duplicate_uses_one_request_and_one_shared_cooldown(self):
        from test_app_extraction import release
        with self.session.begin() as db:
            db.add_all([release(False), release(True)])
        self.post.side_effect = httpx.ConnectError("drop")
        recovery.recover()
        recovery.recover()
        self.post.assert_called_once()
        self.assertEqual(recovery.snapshot()["used"],1)
        self.assertTrue(recovery.request_retry())
        self.post.side_effect = None
        recovery.recover()
        self.assertEqual(self.stats()["done"],1)
        recovery.recover()
        self.assertEqual(self.stats()["done"],2)
        self.assertEqual(recovery.snapshot()["reused"],"1")
        self.assertEqual(self.post.call_count,2)
        self.assertEqual(recovery.snapshot()["used"],2)

    def test_changed_vision_still_gets_a_separate_attempt(self):
        from test_app_extraction import release
        with self.session.begin() as db:
            db.add_all([release(False),release(True,raw_payload={"version_notes":"新增合约提醒"})])
        recovery.recover()
        self.assertEqual(self.stats()["done"],2)
        self.assertEqual(recovery.snapshot()["reused"],"0")
        self.assertEqual(self.post.call_count,2)

    def test_mixed_history_does_not_consume_an_attempt(self):
        from test_app_extraction import release
        with self.session.begin() as db:
            db.add(release(False,notes="修复问题 近期更新：新增条件单"))
        recovery.recover()
        self.assertEqual(self.stats()["done"],1)
        self.assertEqual(recovery.snapshot()["used"],0)
        self.post.assert_not_called()

    def test_archived_releases_never_enter_recovery_or_starve_new_notes(self):
        from sqlalchemy import event
        from app.app_versions import ARCHIVE_KIND
        self.seed(501)
        with self.session.begin() as db:
            db.query(AppVersion).filter(AppVersion.id > 1).update({
                AppVersion.raw_payload: {"_defer_extraction": ARCHIVE_KIND, "original": "x" * 500}})
        self.assertEqual((self.stats()["pending"], self.stats()["archived"]), (1, 500))
        recovery.recover()
        self.post.assert_called_once()
        self.assertEqual((self.stats()["done"], self.stats()["archived"]), (1, 500))
        statements = []
        @event.listens_for(self.engine, "before_cursor_execute")
        def count(conn, cursor, statement, params, ctx, many):
            statements.append(statement)
        self.assertEqual(recovery.recover()["reason"], "idle")
        self.post.assert_called_once()
        self.assertEqual(len(statements), 2)
        for statement in statements:
            self.assertNotIn("raw_payload", statement.split("FROM")[0])
            self.assertNotIn("app_versions.notes", statement)

    def test_waiting_uses_compact_lookup_across_batches_without_hydrating_ledger(self):
        from sqlalchemy import event
        self.seed(181,"failed")
        with self.session.begin() as db:
            keys = {}
            for row in db.query(AppVersion):
                row.input_hash = recovery.features_input_hash(row)
                keys[recovery.PREFIX + "wait:%s:%s" % (row.id,row.input_hash)] = "1"
            self.cache.mset(keys)
        statements = []
        @event.listens_for(self.engine,"before_cursor_execute")
        def count(conn,cursor,statement,params,ctx,many):
            statements.append(statement)
        with patch.object(self.cache,"mget",wraps=self.cache.mget) as mget:
            self.assertEqual(recovery.recover()["reason"],"idle")
            self.assertEqual(mget.call_count,2)
        self.post.assert_not_called()
        self.assertEqual(len(statements),1)
        self.assertNotIn("raw_payload",statements[0])
        self.assertNotIn("app_versions.notes",statements[0])

    def test_local_reuse_shares_worker_lock_and_never_checks_gateway_or_spends(self):
        from redis.exceptions import LockError
        from app import feature_review
        from app.models import AppFeature
        from test_app_extraction import release
        from datetime import datetime
        done = release(False, features_status="done", extracted_at=datetime.utcnow())
        done.input_hash = recovery.features_input_hash(done)
        with self.session.begin() as db:
            db.add_all([done, release(True, features_status="failed")])
            db.flush()
            db.add(AppFeature(app_version_id=done.id, feature_key="margin_contract",
                              feature="展期", evidence="合约批量展期"))
        with self.session() as db:
            signature = feature_review.inspect(db)["digest"]
        self.assertIsNotNone(signature)
        with self.cache.lock(recovery.LOCK, timeout=5):
            with self.assertRaises(LockError):
                feature_review.apply(signature, 1)
        self.assertEqual(self.stats()["failed"],1)
        self.cache.set(recovery.PAUSE, "1", ex=30)
        self.cache.set(recovery.daily_key(), "40", ex=30)
        self.assertEqual(feature_review.apply(signature,1),dict(applied=1,empty=0,features=1))
        self.assertEqual(self.stats()["failed"],0)
        self.assertEqual(self.cache.get(recovery.daily_key()), "40")
        self.assertTrue(self.cache.exists(recovery.PAUSE))
        self.assertFalse(self.cache.exists(recovery.LOCK))
        self.probe.assert_not_called()
        self.post.assert_not_called()
