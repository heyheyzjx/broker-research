import types
import unittest
from unittest.mock import patch

import app


PAYLOAD = {
    "layoutData": [
        {"data": {
            "appId": "C80000001",
            "name": "示例财富通",
            "versionName": "8.8.77",
            "versionCode": 808077,
            "releaseDate": "2026-12-01",
            "packageName": "invalid.example.demo",
            "appIntro": "这是应用简介，不是版本更新说明",
            "updateNotes": "即便上游存在也不冒充本次更新说明",
        }},
    ],
}


class AppGallerySnapshotTests(unittest.TestCase):
    def setUp(self):
        app.APPGALLERY_CACHE.clear()
        self.enabled = patch.object(app, "APPGALLERY_COLLECTION_ENABLED", True)
        self.enabled.start()

    def tearDown(self):
        self.enabled.stop()
        app.APPGALLERY_CACHE.clear()

    def test_snapshot_preserves_raw_but_never_uses_app_intro_as_notes(self):
        snapshot = app._snapshot_from_payload("C80000001", PAYLOAD)
        self.assertEqual(snapshot["versionName"], "8.8.77")
        self.assertEqual(snapshot["versionCode"], "808077")
        self.assertEqual(snapshot["date"], "2026-12-01")
        self.assertEqual(snapshot["packageName"], "invalid.example.demo")
        self.assertIsNone(snapshot["updateNotes"])
        self.assertEqual(snapshot["raw"], PAYLOAD)
        self.assertIn("应用简介", snapshot["raw"]["layoutData"][0]["data"]["appIntro"])

    def test_build_code_is_not_a_public_version(self):
        code_only = dict(appId="C80000001", name="示例财富通", versionCode=10203,
                         packageName="example", releaseDate="2026-01-01")
        with self.assertRaises(app.AppGalleryError):
            app._snapshot_from_payload("C80000001", code_only)
        public = dict(appId="C80000001", name="示例财富通", versionName="1.2.3")
        result = app._snapshot_from_payload("C80000001", [code_only, public])
        self.assertEqual(result["versionName"], "1.2.3")
        self.assertIsNone(result["versionCode"])

    def test_visible_notes_require_matching_unique_version_and_boundaries(self):
        snapshot = app._snapshot_from_payload("C80000001", PAYLOAD)
        text = "示例财富通\n版本号：8.8.77\n更新内容\n新增预警设置\n应用介绍\n长期介绍"
        self.assertEqual(app._visible_notes(snapshot, text), "新增预警设置")
        self.assertEqual(app._visible_notes(snapshot, text.replace("更新内容","版本更新说明")
                                           .replace("应用介绍","版本历史")), "新增预警设置")
        for bad in [text.replace("77","78"), text.replace("应用介绍","其他"), text + text,
                    text.replace("示例财富通", "其他")]:
            self.assertIsNone(app._visible_notes(snapshot, bad))
        with self.assertRaises(app.AppGalleryError):
            app._snapshot_from_payload("C80000003", PAYLOAD)

    def test_pilot_rejects_unidentified_or_unrelated_recommendations(self):
        for data in ({"name":"示例财富通"}, {"name":"其他APP", "appId":"C80000001"}):
            with self.assertRaises(app.AppGalleryError):
                app._snapshot_from_payload("C80000001", dict(data, versionName="8.9"))
        sample = {"appId":"C80000002","name":"虚构证券信 Ｅ 投-理财","versionName":"1.0"}
        self.assertEqual(app._snapshot_from_payload("C80000002", sample)["versionName"],"1.0")

    def test_playwright_waits_for_matching_response(self):
        app_id = "C80000001"
        url = ("https://web-drcn.hispace.dbankcloud.cn/uowap/index?"
               f"method=internal.getTabDetail&appid={app_id}")
        response = types.SimpleNamespace(url=url, json=lambda: PAYLOAD)

        class Pending:
            value = response

            def __init__(self, predicate):
                self.predicate = predicate

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                assert self.predicate(response)

        class Page:
            def __init__(self):
                self.loaded = None

            def expect_response(self, predicate, **_kwargs):
                return Pending(predicate)

            def goto(self, target, **_kwargs):
                self.loaded = target

        page = Page()
        browser = types.SimpleNamespace(
            new_page=lambda **_kwargs: page,
            close=lambda: setattr(browser, "closed", True),
            closed=False,
        )
        playwright = types.SimpleNamespace(
            chromium=types.SimpleNamespace(launch=lambda **_kwargs: browser))

        class Context:
            def __enter__(self):
                return playwright

            def __exit__(self, *_args):
                return None

        with patch("playwright.sync_api.sync_playwright", return_value=Context()):
            snapshot = app._capture_appgallery(app_id)
        self.assertEqual(page.loaded, f"https://appgallery.huawei.com/app/{app_id}")
        self.assertTrue(browser.closed)
        self.assertEqual(snapshot["versionName"], "8.8.77")
        self.assertIsNone(snapshot["updateNotes"])

    def test_disabled_returns_503_without_calling_browser(self):
        with patch.object(app, "APPGALLERY_COLLECTION_ENABLED", False):
            called = False

            def snapshotter(_app_id):
                nonlocal called
                called = True

            code, body = app.handle_appgallery_snapshot("appId=C80000001", snapshotter)
        self.assertEqual(code, 503)
        self.assertFalse(called)
        self.assertIn("未启用", body["detail"])

    def test_app_id_validation_rejects_bad_and_duplicate_ids(self):
        for query in ("", "appId=", "appId=c80000001", "appId=C80000001/extra",
                      "appId=C80000001&appId=C80000003", "appId=C" + "1" * 21):
            with self.subTest(query=query):
                code, _ = app.handle_appgallery_snapshot(query, lambda _app_id: self.fail("不应调用采集"))
                self.assertEqual(code, 400)

    def test_success_is_cached_by_app_id(self):
        calls = []

        def snapshotter(app_id):
            calls.append(app_id)
            return app._snapshot_from_payload(app_id, PAYLOAD)

        first = app.handle_appgallery_snapshot("appId=C80000001", snapshotter)
        second = app.handle_appgallery_snapshot("appId=C80000001", snapshotter)
        self.assertEqual(first, second)
        self.assertEqual(first[0], 200)
        self.assertEqual(calls, ["C80000001"])
        self.assertIsNone(first[1]["updateNotes"])

    def test_failure_backoff_and_success_cache_expiry(self):
        calls = []

        def fail(_app_id):
            calls.append("call")
            raise app.AppGalleryError("fixture failure")

        with patch.object(app.time, "monotonic", return_value=1000):
            first = app.handle_appgallery_snapshot("appId=C80000003", fail)
        with patch.object(app.time, "monotonic", return_value=1001):
            second = app.handle_appgallery_snapshot("appId=C80000003", fail)
        self.assertEqual(first, second)
        self.assertEqual(first[0], 502)
        self.assertEqual(len(calls), 1)
        with patch.object(app, "APPGALLERY_FAILURE_BACKOFF", 10), \
                patch.object(app.time, "monotonic", return_value=1011):
            app.handle_appgallery_snapshot("appId=C80000003", fail)
        self.assertEqual(len(calls), 2)

    def test_timeout_returns_504_and_is_also_backed_off(self):
        calls = []

        def timeout(_app_id):
            calls.append("call")
            raise app.AppGalleryTimeout("fixture timeout")

        first = app.handle_appgallery_snapshot("appId=C80000002", timeout)
        second = app.handle_appgallery_snapshot("appId=C80000002", timeout)
        self.assertEqual(first[0], 504)
        self.assertEqual(second[0], 504)
        self.assertEqual(len(calls), 1)

    def test_response_url_must_be_trusted_https_detail_for_same_app(self):
        good = ("https://web-drcn.hispace.dbankcloud.cn/uowap/index?"
                "method=internal.getTabDetail&uri=app%7CC80000003&appid=C80000003")
        self.assertTrue(app._is_appgallery_response(good, "C80000003"))
        for bad in (
            good.replace("https://", "http://"),
            good.replace("web-drcn.hispace.dbankcloud.cn", "example.com"),
            good.replace("internal.getTabDetail", "internal.user.commentList"),
            good.replace("C80000003", "C80000001"),
            good.replace("appid=C80000003", "appid=C80000001"),
            good.replace("app%7CC80000003", "app%7CC80000001"),
            good.replace("/uowap/index", "/other"),
        ):
            with self.subTest(bad=bad):
                self.assertFalse(app._is_appgallery_response(bad, "C80000003"))


if __name__ == "__main__":
    unittest.main()
