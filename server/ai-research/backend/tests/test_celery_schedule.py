import unittest

from app.celery_app import celery_app


class CeleryScheduleTests(unittest.TestCase):
    def test_removed_legacy_tasks_are_gone(self):
        schedule = celery_app.conf.beat_schedule
        self.assertNotIn("fetch-and-analyze-daily-09", schedule)
        self.assertNotIn("cluster-events-hourly", schedule)
        self.assertNotIn("refresh-token-offers-daily", schedule)
        include = celery_app.conf.include
        self.assertNotIn("app.tasks_broker", include)
        self.assertNotIn("app.tasks_events", include)
        self.assertNotIn("app.tasks_tokens", include)

    def test_aihot_projection_runs_every_15_minutes(self):
        entry = celery_app.conf.beat_schedule["project-aihot-selected-every-15-minutes"]
        self.assertEqual(entry["task"], "app.tasks_aihot.project_aihot_selected")
        self.assertEqual(entry["schedule"], 900.0)

    def test_app_versions_sync_runs_every_15_minutes(self):
        entry = celery_app.conf.beat_schedule["app-versions-sync-every-15-minutes"]
        self.assertEqual(entry["task"], "app.tasks_app_versions.sync_app_versions")
        self.assertEqual(entry["schedule"], 900.0)
        self.assertIn("app.tasks_app_versions", celery_app.conf.include)


if __name__ == "__main__":
    unittest.main()

    def test_redis_transport_loads_without_network(self):
        from kombu import Connection

        with Connection("redis://localhost:6379/0") as connection:
            self.assertEqual(connection.transport.driver_type, "redis")
