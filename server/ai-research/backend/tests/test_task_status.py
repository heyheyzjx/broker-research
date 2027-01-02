from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from app.task_status import record_result, report, TASKS
from app.celery_app import celery_app


class Pipeline:
    def __init__(self):
        self.data = {}
        self.results = []

    def __enter__(self):
        self.results = []
        return self

    def __exit__(self, *args):
        pass

    def hset(self, key, mapping):
        self.data.setdefault(key, {}).update(mapping)

    def hincrby(self, key, field, amount):
        counts = self.data.setdefault(key, {})
        counts[field] = counts.get(field, 0) + amount

    def expire(self, key, seconds):
        self.ttl = seconds

    def hgetall(self, key):
        self.results.append(self.data.get(key, {}).copy())

    def execute(self):
        return self.results


def task_row(task):
    return next(row for row in report() if row["name"] == TASKS[task.name][0])


class TaskStatusTests(TestCase):
    def test_covers_schedule(self):
        self.assertEqual(set(TASKS), {t["task"] for t in celery_app.conf.beat_schedule.values()})

    def test_partial_observation(self):
        task = SimpleNamespace(name="app.tasks_macro.update_etf_observations")
        with patch("app.task_status.redis_client.pipeline", return_value=Pipeline()):
            record_result(task, "SUCCESS", {"status": "ok", "industries": 31})
            before = task_row(task)
            record_result(task, "SUCCESS", {"status": "partial", "industries": 27})
            after = task_row(task)
            self.assertEqual(after["last_ok"], before["last_ok"])
            self.assertEqual(after["status"], "partial")
            self.assertEqual(after["industries"], "27")

    def test_features_zero_is_success(self):
        task = SimpleNamespace(name="app.tasks_app_features.extract_app_features")
        with patch("app.task_status.redis_client.pipeline", return_value=Pipeline()):
            record_result(task, "SUCCESS", 0)
            self.assertEqual(task_row(task)["features"], "0")
            record_result(task, "SUCCESS", "fixture failure")
            self.assertEqual(task_row(task)["status"], "failed")

    def test_results_and_recency(self):
        pipe = Pipeline()
        task = SimpleNamespace(name="app.tasks_app_versions.sync_app_versions")
        with patch("app.task_status.redis_client.pipeline", return_value=pipe):
            self.assertEqual(task_row(task)["status"], "unknown")
            record_result(task, "SUCCESS", {"skipped": True})
            self.assertEqual(task_row(task)["status"], "skipped")
            record_result(task, "SUCCESS", {"skipped": True, "reason": "busy"})
            self.assertEqual(task_row(task)["status"], "busy")
            record_result(task, "SUCCESS", {"status": "ok", "created": 0})
            success = task_row(task)
            self.assertEqual(success["created"], "0")
            self.assertFalse(success["late"])
            for state, result in [("SUCCESS", {"status": "failed"}), ("FAILURE", ValueError())]:
                record_result(task, state, result)
                self.assertEqual(task_row(task)["status"], "failed")
                self.assertEqual(task_row(task)["last_ok"], success["last_ok"])
            self.assertEqual(task_row(task)["today"], {"ok": 1, "failed": 2, "busy": 1, "skipped": 1})
            self.assertEqual(pipe.ttl, 8 * 86400)
            next(iter(pipe.data.values()))["finished"] = "2020-01-01T00:00:00+00:00"
            self.assertTrue(task_row(task)["late"])


class BackupStatusTests(TestCase):
    def test_backup_failure_preserves_last_success(self):
        from app.operations import record_backup, backup_status
        store = {}
        with patch("app.operations.redis_client") as redis:
            redis.hset.side_effect = lambda key, mapping: store.update(mapping)
            redis.hgetall.side_effect = lambda key: store
            self.assertEqual(backup_status()["status"], "unknown")
            record_backup("ok")
            first = backup_status()
            self.assertFalse(first["late"])
            record_backup("failed")
            self.assertEqual(backup_status()["last_ok"], first["last_ok"])
            self.assertEqual(backup_status()["status"], "failed")
            store["last_ok"] = "2020-01-01T00:00:00+00:00"
            self.assertTrue(backup_status()["late"])
