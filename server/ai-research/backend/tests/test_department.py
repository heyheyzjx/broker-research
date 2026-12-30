import os
from datetime import date
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.main import app
from app.models import MarketSentimentDaily, Base, User, Role, UserRole, Menu, RoleMenu
from app.security import hash_password
from app.workbench import invest_brief


class DepartmentTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.hashed = hash_password("temporary-test-only")

    def setUp(self):
        engine = create_engine("sqlite://", poolclass=StaticPool,
                               connect_args={"check_same_thread": False})
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.session = sessionmaker(bind=engine)
        for module in ("deps", "routers.auth", "routers.workbench"):
            mock = patch("app." + module + ".SessionLocal", self.session)
            mock.start()
            self.addCleanup(mock.stop)
        with self.session.begin() as db:
            db.add_all([User(id=1, username="reader", password_hash=self.hashed),
                        Role(id=1, code="viewer"), UserRole(user_id=1, role_id=1),
                        Menu(id=1, code="broker-about", path="/broker-about.html"),
                        Menu(id=2, code="invest-workbench", path="/briefdesk.html"),
                        RoleMenu(role_id=1, menu_id=1), RoleMenu(role_id=1, menu_id=2)])
        self.client = TestClient(app, base_url="https://testserver")
        self.addCleanup(self.client.close)

    def login(self):
        with patch.dict(os.environ, AUTH_COOKIE_SECURE="true"):
            r = self.client.post("/auth/login", json={"username": "reader",
                                                      "password": "temporary-test-only"})
        self.assertEqual(r.status_code, 200)
        self.assertIn("Secure", r.headers["set-cookie"])

    def test_admin_feed_activity_does_not_probe_on_unauthorized_access(self):
        from sqlalchemy.exc import SQLAlchemyError
        path = "/admin/operations/feed"
        with patch("app.feed_activity.snapshot", return_value={"sources": 6}) as read:
            self.assertEqual(self.client.get(path).status_code, 401)
            self.login()
            self.assertEqual(self.client.get(path).status_code, 403)
            read.assert_not_called()
            with self.session.begin() as db:
                db.get(Role, 1).code = "admin"
            result = self.client.get(path)
            self.assertEqual(result.status_code, 200)
            self.assertIn("no-store", result.headers["cache-control"])
            self.assertEqual(result.json(), {"sources": 6})
            read.return_value = None
            self.assertEqual(self.client.get(path).status_code, 503)
            read.side_effect = SQLAlchemyError("private-failure")
            failed = self.client.get(path)
            self.assertEqual(failed.status_code, 503)
            self.assertNotIn("private-failure", failed.text)

    def test_release_log_requires_admin_even_with_an_old_menu_assignment(self):
        path = "/admin/releases"
        self.assertEqual(self.client.get(path).status_code, 401)
        with self.session.begin() as db:
            db.add_all([Menu(id=3, code="broker-versions", path="/broker-versions.html"),
                        Menu(id=4, code="admin-versions", path="/admin-versions.html"),
                        RoleMenu(role_id=1, menu_id=3), RoleMenu(role_id=1, menu_id=4)])
        self.login()
        menus = self.client.get("/auth/me").json()["menus"]
        self.assertEqual([m["code"] for m in menus], ["broker-about"])
        self.assertEqual(self.client.get(path).status_code, 403)
        with self.session.begin() as db:
            db.get(Role, 1).code = "admin"
        with patch("app.routers.admin.SessionLocal", self.session):
            for endpoint in ("/admin/menus", "/auth/me"):
                data = self.client.get(endpoint).json()
                items = data if isinstance(data, list) else data["menus"]
                self.assertNotIn("broker-versions", [m["code"] for m in items])
        result = self.client.get(path)
        self.assertEqual(result.status_code, 200)
        self.assertIn("no-store", result.headers["cache-control"])
        self.assertTrue(result.json()[0]["version"])
        with self.session.begin() as db:
            db.get(Role, 1).code = "viewer"
        self.assertEqual(self.client.get(path).status_code, 403)

    def test_app_channels_uses_the_existing_terminal_read_scope(self):
        path = "/broker/apps/channels?appKey=app-cc"
        self.assertEqual(self.client.get(path).status_code, 401)
        self.login()
        self.assertEqual(self.client.get(path).status_code, 403)
        with self.session.begin() as db:
            db.add(Menu(id=5, code="broker-terminal", path="/broker-terminal.html"))
            db.add(RoleMenu(role_id=1, menu_id=5))
        self.assertEqual(self.client.get(path).json(), {"app_key":"app-cc", "items":[]})
        self.assertEqual(self.client.get("/broker/apps/channels?appKey=%00").status_code, 400)
        with self.session.begin() as db:
            db.query(RoleMenu).filter_by(menu_id=5).delete()
        self.assertEqual(self.client.get(path).status_code, 403)

    @patch.dict(os.environ, AIHOT_BROKER_ENABLED="true")
    @patch("app.routers.broker._pool_all")
    @patch("app.routers.broker._aihot_pool_items")
    def test_margin_series_public_titles_and_access(self, pool, recent):
        path = "/broker/margin-series"
        self.assertEqual(self.client.get(path).status_code, 401)
        self.login()
        self.assertEqual(self.client.get(path).status_code, 403)
        pool.assert_not_called()
        recent.assert_not_called()
        with self.session.begin() as db:
            db.add(Menu(id=4, code="broker-margin", path="/broker-margin.html"))
            db.add(RoleMenu(role_id=1, menu_id=4))
        base = dict(source={"name": "样例证券"}, title="两融业务百问百答（第二十七期）",
                    selected=False, publishedAt="2026-01-01T16:00:00Z", body="private-body",
                    url="https://example.org/hidden", summary="公开摘要")
        pool.return_value = ({}, [dict(base, id="a"), dict(base, id="a"),
            dict(base, id="b", title="融资融券百问第2问：合约展期"),
            dict(base, id="c", title="两融业务百问百答（27）下篇"),
            dict(base, id="d", source={"name": "另一家证券"}),
            dict(base, id="e", title="基金百问百答（27）")])
        recent.return_value = [dict(base, id="a", source="样例证券"),
            dict(base, id="class", source="样例证券", title="两融小课堂 | 27.持仓集中度常见解答"),
            dict(base, id="mobile", source="样例证券", title="App功能介绍第6期：网格交易"),
            dict(base, id="ai", source="样例证券金融科技", title="AI时代系列（1）"),
            dict(base, id="credit", source="乙证券信用业务", title="小课堂第3期：办理流程")]
        response = self.client.get(path)
        self.assertEqual(response.status_code, 200)
        pool.assert_called_once_with(q="百问")
        self.assertNotIn("private-body", response.text)
        self.assertNotIn("example.org", response.text)
        groups = {(s["source"], s["column"]): s for s in response.json()["series"]}
        self.assertEqual(len(groups), 5)
        self.assertEqual(groups["样例证券", "APP功能介绍"]["category"], "APP 功能")
        self.assertEqual(groups["样例证券", "APP功能介绍"]["items"][0]["topics"], ["网格与算法交易"])
        self.assertEqual(groups["样例证券", "两融小课堂"]["category"], "融资融券")
        self.assertEqual(groups["样例证券", "两融小课堂"]["items"][0]["issue"], 27)
        self.assertEqual(groups["乙证券信用业务", "小课堂"]["items"][0]["issue"], 3)
        group = groups["样例证券", "两融业务百问百答"]
        self.assertEqual(group["issues"], 2)
        self.assertEqual([r["issue"] for r in group["items"]], [2, 27, 27])
        self.assertEqual(group["broker"], "样例证券")
        self.assertEqual(groups["样例证券", "两融小课堂"]["items"][0]["topics"], ["持仓集中度"])
        first = group["items"][0]
        self.assertEqual(first["topics"], ["合约展期"])
        self.assertEqual(first["day"], "2026-01-02")
        link = first["url"].removeprefix("/api")
        with patch("app.routers.broker.get_json", return_value={"links":{"original":"https://example.org/original"}}):
            self.assertEqual(self.client.get(link, follow_redirects=False).headers["location"],
                             "https://example.org/original")
        pool.return_value = ({}, [])
        recent.return_value = []
        self.assertEqual(self.client.get(path).json(), {"series": []})

    def test_lookup_outage_is_not_logout(self):
        self.login()
        with patch("app.main.current_user", side_effect=RuntimeError("private-test-marker")), \
                self.assertLogs("app.main", level="ERROR") as logs:
            response = self.client.get("/auth/me")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertNotIn("private-test-marker", response.text + str(logs.output))
        self.assertNotIn("set-cookie", response.headers)
        self.assertEqual(self.client.get("/auth/me").status_code, 200)

    def test_member_scope_and_revocation(self):
        self.assertEqual(self.client.get("/auth/me").status_code, 401)
        self.login()
        me = self.client.get("/auth/me").json()
        self.assertEqual([m["code"] for m in me["menus"]], ["broker-about"])
        with patch("app.routers.broker._require_aihot"), patch(
                "app.routers.broker.get_json", return_value={"items": 7}):
            self.assertEqual(self.client.get("/broker/about").json()["items"], 7)
        for path in ("/invest/brief", "/admin/menus", "/broker/apps/catalog"):
            self.assertEqual(self.client.get(path).status_code, 403, path)
        with self.session.begin() as db:
            db.query(RoleMenu).delete()
        self.assertEqual(self.client.get("/broker/about").status_code, 403)
        with self.session.begin() as db:
            db.get(User, 1).status = "disabled"
        self.assertEqual(self.client.get("/auth/me").status_code, 401)

    def test_shared_menu_and_role_without_menu(self):
        with self.session.begin() as db:
            db.add_all([Role(id=2, code="other"), UserRole(user_id=1, role_id=2),
                        RoleMenu(role_id=2, menu_id=1), Role(id=3, code="empty"),
                        UserRole(user_id=1, role_id=3)])
        self.login()
        result = self.client.get("/auth/me")
        self.assertIn("auth;dur=", result.headers["server-timing"])
        self.assertEqual(len(result.json()["menus"]), 1)
        with self.session.begin() as db:
            db.query(UserRole).delete()
        self.assertEqual(self.client.get("/auth/me").json()["menus"], [])

    def test_admin_and_logout(self):
        with self.session.begin() as db:
            db.get(Role, 1).code = "admin"
        self.login()
        data = self.client.get("/invest/brief").json()
        self.assertEqual(data["errors"], [])
        self.assertIsNone(data["source_dates"]["低频"])
        self.assertEqual(self.client.post("/auth/logout").status_code, 200)
        self.assertEqual(self.client.get("/invest/brief").status_code, 401)

    def test_comparison_requires_two_samples(self):
        with self.session.begin() as db:
            db.add(MarketSentimentDaily(date=date(2026, 1, 6), fear_greed=18, fg_level="恐惧"))
            first = invest_brief(db)
            self.assertIn("情绪", first["incomplete_signals"])
            self.assertEqual(first["source_dates"]["情绪"], "2026-01-06")
            db.add(MarketSentimentDaily(date=date(2026, 1, 5), fear_greed=55, fg_level="中性"))
            again = invest_brief(db)
            self.assertNotIn("情绪", again["incomplete_signals"])
            self.assertEqual(len(again["signal_changes"]), 1)

    def test_partial_data_failure(self):
        with self.session() as db, patch("app.workbench._signal_changes", side_effect=ValueError), \
                self.assertLogs("app.workbench", level="ERROR"):
            result = invest_brief(db)
        self.assertEqual(result["errors"], ["信号变动"])
        self.assertTrue(result["market_strip"])

    def test_source_review_is_admin_only_and_does_not_query_the_collector(self):
        url = "/admin/source-review"
        self.assertEqual(self.client.get(url).status_code, 401)
        self.login()
        self.assertEqual(self.client.get(url).status_code, 403)
        with self.session.begin() as db:
            db.get(Role, 1).code = "admin"
        with patch("app.routers.admin.SessionLocal", self.session), patch("app.routers.admin._aihot_admin_call") as call:
            result = self.client.get(url)
        self.assertEqual(result.status_code, 200)
        data = result.json()
        self.assertGreater(len(data["organizations"]), 60)
        self.assertGreater(len(data["accounts"]), 20)
        self.assertFalse(any(r["margin"] for r in data["organizations"]))
        call.assert_not_called()

    def test_series_coverage_requires_admin_and_keeps_errors_private(self):
        url = "/admin/series-coverage"
        from sqlalchemy.exc import OperationalError
        with patch("app.series_coverage.snapshot",return_value={"栏目": []}) as snapshot:
            self.assertEqual(self.client.get(url).status_code, 401)
            self.login()
            self.assertEqual(self.client.get(url).status_code, 403)
            snapshot.assert_not_called()
            with self.session.begin() as db:
                db.get(Role, 1).code = "admin"
            resp = self.client.get(url + "?source=not-a-filter")
            self.assertEqual(resp.status_code, 200)
            snapshot.assert_called_once_with()
            self.assertEqual(resp.json(), {"栏目": []})
            self.assertIn("no-store", resp.headers["cache-control"])
            snapshot.side_effect = [None, OperationalError("secret","secret",Exception("secret"))]
            for _ in range(2):
                failure = self.client.get(url)
                self.assertEqual(failure.status_code, 503)
                self.assertNotIn("secret", failure.text)

    def test_history_coverage_is_fixed_private_and_does_not_forward_unverified_payloads(self):
        url = "/admin/history-coverage"
        stamp = "2026-12-23T00:00:00.000Z"
        gap = dict(slot=2, name="松屿证券", kind="wechat", route="feed", count=2, focus=1,
                   title=1, excerpt=1, material=0)
        report = dict(report="history-d-v1", cutoff=stamp, observed=stamp, total=4, done=1,
                      protected=1, pending=2, pool=0, picked=0, grouping=0, recent=0,
                      lastWrite=stamp, lastCall=None, reason="none", calls=0, tokens=0, metered=0,
                      gaps=[gap])
        with patch("app.aihot_admin.request", return_value=(200, report)) as upstream:
            self.assertEqual(self.client.get(url).status_code, 401)
            self.login()
            self.assertEqual(self.client.get(url).status_code, 403)
            upstream.assert_not_called()
            with self.session.begin() as db:
                db.get(Role, 1).code = "admin"
            resp = self.client.get(url + "?q=test&report=other")
            upstream.assert_called_once_with("GET", "/api/admin/sources", params={"report": "history-d-v1"})
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.json()["gaps"], [gap])
            self.assertIn("no-store", resp.headers["cache-control"])
            for bad in ({"items": [{"config": "secret"}]}, report | {"pending": 4}, report | {"url": "secret"},
                        report | {"gaps": [gap | {"name": "https://secret"}]},
                        report | {"gaps": [gap | {"focus": 3}]}, report | {"reason": "secret"}):
                upstream.return_value = (200, bad)
                resp = self.client.get(url)
                self.assertEqual(resp.status_code, 503)
                self.assertNotIn("secret", resp.text)

    def test_failure_review_only_for_admin_and_digest_bound(self):
        from app.feature_review import StalePlan
        from redis.exceptions import LockError
        url = "/admin/operations/features/local"
        with patch("app.routers.admin.SessionLocal", self.session), patch("app.feature_review.apply") as submit:
            self.assertEqual(self.client.get(url).status_code, 401)
            self.assertEqual(self.client.post(url).status_code, 401)
            self.login()
            self.assertEqual(self.client.get(url).status_code, 403)
            self.assertEqual(self.client.post(url).status_code, 403)
            with self.session.begin() as db:
                db.get(Role, 1).code = "admin"
            snapshot = self.client.get(url)
            self.assertEqual(snapshot.status_code, 200)
            self.assertIn("no-store", snapshot.headers["cache-control"])
            self.assertIsNone(snapshot.json()["digest"])
            self.assertEqual(self.client.post(url, json={"digest":"a"*64}).status_code, 400)
            self.assertEqual(self.client.post(url, headers={"X-Feature-Reuse":"z"*64}).status_code, 400)
            submit.assert_not_called()
            submit.side_effect = [StalePlan(), LockError(), OSError("SECRET"), {"applied": 2}]
            for status in (409,409,503,200):
                resp = self.client.post(url, headers={"X-Feature-Reuse":"a"*64})
                self.assertEqual(resp.status_code, status)
                self.assertNotIn("SECRET", resp.text)
                submit.assert_called_with("a"*64, 1)

    def test_operations_requires_admin(self):
        self.login()
        self.assertEqual(self.client.get("/admin/operations").status_code, 403)

        self.assertEqual(self.client.post("/admin/operations/features/retry",
            headers={"X-Feature-Retry": "confirm"}).status_code, 403)

    def test_admin_retry_confirmation_and_duplicate(self):
        with self.session.begin() as db:
            db.get(Role, 1).code = "admin"
        self.login()
        url = "/admin/operations/features/retry"
        with patch("app.feature_recovery.request_retry", side_effect=[True, False]) as retry:
            self.assertEqual(self.client.post(url).status_code, 400)
            for status in [200, 409]:
                self.assertEqual(self.client.post(url, headers={"X-Feature-Retry": "confirm"}).status_code, status)
            self.assertEqual(retry.call_count, 2)

    def test_operations_with_missing_source(self):
        from app.models import AppVersion, InfoItem
        from app.operations import SOURCES
        from redis.exceptions import ConnectionError
        with self.session.begin() as db:
            db.get(Role, 1).code = "admin"
            db.add(InfoItem(title="测试", pre_screen_reason="AIHOT 精选投影", is_featured=1))
            db.add(MarketSentimentDaily(date=date(2026, 1, 5)))
            db.add(AppVersion(app_key="demo", platform="ios", store="app_store",
                              url="fixture", external_version_id="demo", features_status="failed"))
            SOURCES[0][1].__table__.drop(db.connection())
        self.login()
        with patch("app.operations.SessionLocal", self.session), \
                patch("app.operations.redis_client.ping", side_effect=ConnectionError), \
                self.assertLogs("app.operations", level="WARNING"):
            result = self.client.get("/admin/operations").json()
        self.assertEqual(result["feedback"], [])
        self.assertEqual(result["errors"], ["市场行情", "Redis"])
        self.assertTrue(result["database"])
        self.assertEqual(result["dates"]["市场情绪"], "2026-01-05")
        self.assertEqual(result["apps"]["failed"], 1)
        self.assertEqual(result["selected"]["count"], 1)
        self.assertIsNone(result["tasks"])

    @patch.dict(os.environ, AIHOT_BROKER_ENABLED="true")
    @patch("app.routers.broker.get_json")
    @patch.dict("app.routers.broker._HOME_PAGES", clear=True)
    def test_news_feedback_access_and_lazy_links(self, upstream):
        self.login()
        with self.session.begin() as db:
            db.add(Menu(id=3, code="broker-feed", path="/broker-feed.html"))
            db.add(RoleMenu(role_id=1, menu_id=3))
        upstream.return_value = {"items": [{"id": str(i), "businessLine": "margin"} for i in range(20)]}
        page_response = self.client.get("/broker/pool")
        self.assertIn("pool;dur=", page_response.headers["Server-Timing"])
        page = page_response.json()
        self.assertEqual(upstream.call_count, 1)
        row = page["items"][0]
        upstream.return_value = {"links": {"original": "https://example.org/news"}}
        link = row["url"].removeprefix("/api")
        self.assertEqual(self.client.get(link, follow_redirects=False).headers["location"],
                         "https://example.org/news")
        upstream.return_value = {"links": {"original": "javascript:alert(1)"}}
        self.assertEqual(self.client.get(link, follow_redirects=False).status_code, 404)
        post = "/broker/feedback/0?key=" + row["key"]
        with self.session.begin() as db:
            db.add(User(id=2, username="other", password_hash=self.hashed))
            db.add(UserRole(user_id=2,role_id=1))
        other = TestClient(app, base_url="https://testserver")
        self.addCleanup(other.close)
        response = other.post("/auth/login", json={"username": "other", "password": "temporary-test-only"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(other.post(post, json={"choice": "useful"}).status_code, 403)
        self.assertEqual(self.client.post(post+"x", json={"choice":"useful"}).status_code, 403)
        self.client.post(post, json={"choice": "useful"})
        with patch("app.routers.broker.get_json") as fetch:
            own = self.client.get("/broker/pool").json()["items"][0]
            peer = other.get("/broker/pool").json()["items"][0]
            fetch.assert_not_called()
        self.assertEqual(own["feedback"]["mine"], "useful")
        self.assertEqual(peer["feedback"]["mine"], "")
        self.assertNotEqual(own["key"], peer["key"])
        for choice in ("useful", "wealth", "irrelevant", "clear"):
            self.assertEqual(self.client.post(post, json={"choice":choice}).json()["mine"],
                             "" if choice == "clear" else choice)
        with self.session.begin() as db:
            db.query(RoleMenu).filter_by(menu_id=3).delete()
        self.assertEqual(self.client.post(post, json={"choice":"useful"}).status_code, 403)
        self.assertEqual(self.client.get(link).status_code, 403)

    def test_releases_csv_requires_active_terminal_menu_and_valid_filters(self):
        path = "/broker/apps/versions.csv"
        self.assertEqual(self.client.get(path).status_code, 401)
        self.login()
        self.assertEqual(self.client.get(path).status_code, 403)
        with self.session.begin() as db:
            db.add(Menu(id=5, code="broker-terminal", path="/broker-terminal.html"))
            db.add(RoleMenu(role_id=1, menu_id=5))
        result = self.client.get(path)
        self.assertEqual(result.status_code, 200)
        self.assertTrue(result.headers["content-type"].startswith("text/csv"))
        self.assertIn("no-store", result.headers["cache-control"])
        self.assertIn("attachment", result.headers["content-disposition"])
        self.assertEqual(result.headers["x-export-rows"], "0")
        self.assertEqual(int(result.headers["content-length"]), len(result.content))
        self.assertTrue(result.content.startswith(b"\xef\xbb\xbf"))
        self.assertIn("更新说明原文", result.text)
        for key in ("broker", "q", "appKey"):
            self.assertEqual(self.client.get(path, params={key:"\x00"}).status_code, 400)
        self.assertEqual(self.client.get(path+"?featureKey=unknown").status_code, 400)
        self.assertEqual(self.client.get(path+"?store=other").status_code, 422)
        self.assertEqual(self.client.get(path, params={"q":"a"*101}).status_code, 422)
        with self.session.begin() as db:
            db.query(RoleMenu).filter_by(menu_id=5).delete()
        self.assertEqual(self.client.get(path).status_code, 403)
