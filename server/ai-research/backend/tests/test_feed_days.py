"""The daily breakdown is an optional, admin-only aggregation. Never send a raw record."""
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from fastapi import HTTPException, Response
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app import feed_days as feed
from app.routers.admin import feed_days as endpoint


# A UTC evening is already the next calendar day in China.
NOW = datetime(2026, 1, 31, 16, 1, tzinfo=timezone.utc)
TODAY = date(2026, 2, 1)


def sample(**overrides):
    for offset in range(31):
        row = dict.fromkeys(feed.COLUMNS, 0)
        row.update(day=TODAY - timedelta(days=offset), checked_at=NOW,
                   processing_error="private", source_id="private", url="private")
        if not offset:
            row.update(arrived=5, browseable=1, search_only=1, outside_pool=1, unpublished=2,
                       failed_unpublished=1, unresolved=1, fetch_ok=9, fetch_failed=1, not_feed=1,
                       calls=7, received=2, request_failed=3, request_unknown=1, in_progress=1)
            row.update(overrides)
        yield SimpleNamespace(_mapping=row)


class FeedDaysTest(TestCase):
    def read(self, it):
        with patch.object(feed.wechat_pool, "enabled", return_value=True), \
                patch.object(feed.wechat_pool, "ledger_rows", return_value=it) as query:
            body = feed.report()
            query.assert_called_once_with(feed.SQL)
            return body

    def test_only_dates_and_counts_leave_ledger(self):
        body = self.read(sample())
        self.assertEqual(set(body), {"checked_at", "days"})
        self.assertEqual(body["days"][0]["day"], "2026-02-01")
        self.assertEqual(body["days"][-1]["day"], "2026-01-02")
        for row in body["days"]:
            self.assertEqual(set(row), {"day", *feed.COLUMNS})
        self.assertNotIn("private", repr(body))
        self.assertEqual(text(feed.SQL).compile().params, {})
        self.assertNotRegex(feed.SQL, r"(?i)\b(update|insert|delete|create|alter|drop|grant|copy|call)\b")

    def test_current_recovery_subsets_never_add_arrivals(self):
        row = self.read(sample(**dict.fromkeys(feed.RECOVERY, 1)))["days"][0]
        self.assertEqual(row["arrived"], 5)
        self.assertEqual(row["browseable"], 1)
        self.assertEqual(sum(row[k] for k in feed.RECOVERY), 3)
        for key in feed.RECOVERY:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "subset"):
                self.read(sample(**{key: 2}))

    def test_screened_and_not_eligible_share_an_upper_bound_and_selection_is_visible(self):
        row = self.read(sample(arrived=7, outside_pool=3, recovered_outside=3, recovered_visible=1,
                               recovered_selected=1, recovered_blocked=1, recovered_ineligible=1))["days"][0]
        self.assertEqual([row[k] for k in feed.RECOVERY_DETAIL], [1, 1, 1])
        self.assertEqual(sum(row[k] for k in feed.RECOVERY), 4)
        for bad in (dict(recovered_selected=1), dict(recovered_blocked=1), dict(recovered_ineligible=1),
                    dict(recovered_blocked=1, recovered_ineligible=1, recovered_outside=1)):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "recovery detail"):
                self.read(sample(**bad))

    def test_regular_evidence_and_recovery_cannot_claim_the_same_space(self):
        row = self.read(sample(regular_verified=2, regular_visible=1, recovered_search=1))["days"][0]
        self.assertEqual(row["regular_verified"], 2)
        self.assertEqual(row["arrived"], 5)
        for invalid in (dict(regular_visible=1), dict(regular_verified=3),
                        dict(regular_verified=1, regular_visible=1, recovered_visible=1),
                        dict(regular_verified=2, recovered_outside=1)):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, "regular subset"):
                self.read(sample(**invalid))
        self.assertIn("r.id=ANY(n.receipt_ids)", feed.SQL)
        self.assertIn("w.attempt=r.attempts", feed.SQL)
        self.assertNotIn("receipt_attempts", feed.SOURCE_SQL[31])

    def test_a_live_response_may_follow_arrival_but_never_precede_it(self):
        rows = list(sample())
        rows[1]._mapping.update(arrived=1, browseable=1, regular_visible=1, regular_verified=1)
        self.assertEqual(self.read(row for row in rows)["days"][1]["regular_verified"], 1)
        rows[0]._mapping.update(received=0, calls=5)
        rows[2]._mapping.update(calls=2, received=2)
        with self.assertRaisesRegex(ValueError, "insufficient"):
            self.read(row for row in rows)

    def test_groups_and_calendar_must_reconcile(self):
        for why in ({"day": TODAY - timedelta(days=1)}, {"checked_at": NOW.replace(tzinfo=None)},
                    {"auth_error": 1}, {"unpublished": 3}, {"fetch_ok": True}, {"not_feed": -5},
                    {"request_failed": None}, {"calls": 1}, {"received": 4}, {"feed_syntax": 2},
                    {"failed_unpublished": 3, "unresolved": 3}):
            with self.subTest(why=why), self.assertRaises(ValueError):
                self.read(sample(**why))
        rows = list(sample())
        for wrong in ([], rows[1:], rows[:-1], [rows[0], *rows], list(reversed(rows))):
            with self.assertRaises(ValueError):
                self.read((row for row in wrong))

    def test_disabled_does_not_connect(self):
        with patch.object(feed.wechat_pool, "enabled", return_value=False), \
                patch.object(feed.wechat_pool, "ledger_rows") as read:
            self.assertIsNone(feed.report())
            read.assert_not_called()

    def test_user_scope_cache_and_failures(self):
        with patch("app.deps.current_user") as identity, patch.object(feed, "report") as report:
            for user, status in [(None, 401), ({"is_admin": False}, 403)]:
                identity.return_value = user
                with self.assertRaises(HTTPException) as err:
                    endpoint(None, Response())
                self.assertEqual(err.exception.status_code, status)
                report.assert_not_called()
            identity.return_value = {"is_admin": True}
            response = Response()
            report.return_value = {"days": []}
            self.assertEqual(endpoint(None, response), {"days": []})
            self.assertIn("no-store", response.headers["Cache-Control"])
            for failure in (None, ValueError("private"), SQLAlchemyError("private")):
                report.side_effect = [failure]
                with self.assertRaises(HTTPException) as err:
                    endpoint(None, Response())
                self.assertEqual(err.exception.status_code, 503)
                self.assertNotIn("private", str(err.exception.detail))


def source(**overrides):
    row = next(sample())._mapping
    row.update(source_id="source-one", name="同名演示", kind="rss", last_at=NOW, last_ok_at=NOW,
               latest="ok", config="private", error="private", detail="private")
    row.update(overrides)
    return SimpleNamespace(_mapping=row)


class SourceTraceTest(TestCase):
    def test_single_day_uses_only_fixed_windows_and_one_snapshot(self):
        for offset in (0, 1, 30):
            day = TODAY - timedelta(days=offset)
            stamp = NOW - timedelta(days=offset)
            records = (r for r in (source(last_at=stamp, last_ok_at=stamp),))
            with patch.object(feed.wechat_pool, "enabled", return_value=True), \
                    patch.object(feed.wechat_pool, "ledger_rows", return_value=records) as query:
                snapshot = feed.source_report(offset + 1, day=day)
            statement = feed.DAY_SOURCES[offset + 1]
            query.assert_called_once_with(statement)
            self.assertEqual(snapshot["day"], day.isoformat())
            self.assertEqual(snapshot["span"], 1)
            self.assertNotIn("private", repr(snapshot))
            self.assertNotIn("receipt_attempts", statement)
            self.assertEqual(text(statement).compile().params, {})
            self.assertNotIn(day.isoformat(), statement)
            self.assertNotRegex(statement, r"(?i)\b(update|insert|delete|create|alter|drop|grant|copy|call)\b")
        self.assertEqual(set(feed.DAY_SOURCES), set(range(1, 32)))
        # Midnight passed before the database snapshot. Never relabel the next day's articles.
        with patch.object(feed.wechat_pool, "enabled", return_value=True), \
                patch.object(feed.wechat_pool, "ledger_rows", return_value=(r for r in [source()])):
            with self.assertRaisesRegex(ValueError, "calendar"):
                feed.source_report(1, day=TODAY - timedelta(days=1))

    def test_day_opened_from_browser_keeps_admin_and_calendar_boundary(self):
        from app.routers.admin import feed_day_sources
        with patch("app.deps.current_user") as who, patch.object(feed, "source_report") as read:
            for account, error in ((None, 401), ({"is_admin": False}, 403)):
                who.return_value = account
                with self.assertRaises(HTTPException) as exc:
                    feed_day_sources(None, Response(), "bad")
                self.assertEqual(exc.exception.status_code, error)
            who.return_value = {"is_admin": True}
            with patch.object(feed, "datetime", wraps=datetime) as clock:
                clock.now.return_value = NOW.astimezone(feed.CN)
                for bad in ("2026-02-02", "2026-01-01", "20260131", "2026-01-31'", "2026-02-29"):
                    with self.assertRaises(HTTPException) as exc:
                        feed_day_sources(None, Response(), bad)
                    self.assertEqual(exc.exception.status_code, 400)
                read.assert_not_called()
                response = Response()
                read.return_value = {"sources": []}
                self.assertEqual(feed_day_sources(None, response, "2026-01-02"), {"sources": []})
                read.assert_called_once_with(31, day=date(2026, 1, 2))
                self.assertIn("no-store", response.headers["Cache-Control"])

    def read(self, *records, span=14):
        with patch.object(feed.wechat_pool, "enabled", return_value=True), \
                patch.object(feed.wechat_pool, "ledger_rows", return_value=(r for r in records)) as query:
            report = feed.source_report(span)
            query.assert_called_once_with(feed.SOURCE_SQL[span])
            return report

    def test_same_name_stays_distinct_and_only_fixed_fields_leave(self):
        for span in (7, 14, 31):
            second = source(source_id="other", latest="not_feed", last_ok_at=NOW - timedelta(days=1))
            report = self.read(source(), second, span=span)
            self.assertEqual(report["checked_at"], NOW)
            self.assertEqual(report["span"], span)
            self.assertEqual([s["id"] for s in report["sources"]], ["source-one", "other"])
            self.assertNotIn("private", repr(report))
            for row in report["sources"]:
                self.assertEqual(set(row), {"id", "name", "kind", "last_at", "last_ok_at", "latest", *feed.SOURCE_COLUMNS})
                self.assertNotIn("calls", row)
            statement = feed.SOURCE_SQL[span]
            self.assertIn("f.last_ok_at", statement)
            self.assertEqual(text(statement).compile().params, {})
            self.assertNotRegex(statement, r"(?i)\b(update|insert|delete|create|alter|drop|grant|copy|call)\b")

    def test_empty_source_window_is_not_a_failure(self):
        self.assertEqual(self.read(source(source_id=None))["sources"], [])
        quiet = source(fetch_ok=0, fetch_failed=0, not_feed=0, last_at=None, last_ok_at=None, latest=None)
        self.assertIsNone(self.read(quiet)["sources"][0]["latest"])
        missed = source(fetch_ok=0, latest="not_feed", last_ok_at=None)
        self.assertEqual(self.read(missed)["sources"][0]["latest"], "not_feed")

    def test_reject_duplicate_source_wrong_clock_or_changed_denominator(self):
        for bad in [(), (source(), source()), (source(source_id=None), source()),
                    (source(), source(source_id="other", checked_at=NOW + timedelta(seconds=1)))]:
            with self.assertRaises(ValueError):
                self.read(*bad)
        for invalid in (dict(last_ok_at=NOW + timedelta(hours=1)), dict(latest="unknown message"),
                        dict(last_at=None), dict(last_ok_at=None), dict(latest="feed_syntax"),
                        dict(latest="ok", last_ok_at=NOW - timedelta(hours=1)),
                        dict(fetch_failed=9), dict(unresolved=2), dict(recovered_visible=5),
                        dict(recovered_selected=1), dict(recovered_blocked=1), dict(recovered_ineligible=1)):
            with self.subTest(row=invalid), self.assertRaises(ValueError):
                self.read(source(**invalid))

    def test_no_access_outside_admin_and_fixed_windows_only(self):
        from app.routers.admin import feed_sources

        with patch("app.deps.current_user") as who, patch.object(feed, "source_report") as report:
            for user, span, status in [(None, 14, 401), ({"is_admin": False}, 14, 403), ({"is_admin": True}, 29, 400)]:
                who.return_value = user
                with self.assertRaises(HTTPException) as err:
                    feed_sources(None, Response(), span)
                self.assertEqual(err.exception.status_code, status)
                report.assert_not_called()
            response = Response()
            report.return_value = {"sources": []}
            self.assertEqual(feed_sources(None, response), {"sources": []})
            report.assert_called_once_with(14)
            self.assertIn("no-store", response.headers["Cache-Control"])
            report.side_effect = SQLAlchemyError("private")
            with self.assertRaises(HTTPException) as err:
                feed_sources(None, Response(), 7)
            self.assertEqual(err.exception.status_code, 503)
            self.assertNotIn("private", err.exception.detail)

        with patch.object(feed.wechat_pool, "enabled", return_value=False), patch.object(feed.wechat_pool, "ledger_rows") as read:
            self.assertIsNone(feed.source_report(14))
            read.assert_not_called()
