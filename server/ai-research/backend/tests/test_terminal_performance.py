import unittest
from unittest.mock import MagicMock, patch
import httpx

from app.app_icons import attach_icons, icon_key, refresh_icons
from app.routers import broker


class TerminalTests(unittest.TestCase):
    def test_pool_reuses_session_but_not_cookies_or_incomplete_pages(self):
        from app.aihot_client import AIHOTClient, AIHOTUpstreamError
        calls = []

        def upstream(request):
            self.assertNotIn("cookie", request.headers)
            calls.append(request.url.params.get("page", "1"))
            return httpx.Response(200 if len(calls) == 1 else 503,
                                  headers={"Set-Cookie": "test=private"},
                                  json={"pageCount": 2, "items": [{"id": "new"}]})

        client = AIHOTClient(transport=httpx.MockTransport(upstream))
        with patch.object(broker, "AIHOTClient", return_value=client), patch.dict(
                broker._POOL_CACHE, {"ts": 5, "items": ["old"]}, clear=True), patch.object(
                client, "_client", wraps=client._client) as factory:
            with self.assertRaises(AIHOTUpstreamError):
                broker._load_pool()
            self.assertEqual(calls, ["1", "2"])
            factory.assert_called_once()
            self.assertIsNone(client._session)
            self.assertEqual(broker._POOL_CACHE, {"ts": 5, "items": ["old"]})


    def test_icon_requires_matching_version_track_and_apple_host(self):
        app = {"trackId": "123456", "version": "3.1"}
        cache = MagicMock()
        cache.exists.return_value = False
        cache.get.return_value = None
        url = "https://is1-ssl.mzstatic.com/image/icon.jpg"
        record = {"trackId": 123456, "version": "3.1", "artworkUrl100": url}
        def handle(request):
            if request.url.host == "itunes.apple.com":
                return httpx.Response(200, json={"results": [
                    dict(record, version="4"), dict(record, trackId=999999),
                    dict(record, artworkUrl100="https://is1-ssl.mzstatic.com.invalid/image"), record]})
            self.assertEqual(str(request.url), url)
            return httpx.Response(200, content=b"\xff\xd8\xffjpeg")
        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            self.assertEqual(refresh_icons([app], cache, client), 1)
            cache.exists.return_value = True
            self.assertEqual(refresh_icons([app], cache, client), 0)
        cache.mget.return_value = ["1"]
        attach_icons([app], cache)
        self.assertIn("ref=123456:", app["icon"])
        self.assertNotEqual(icon_key(app), icon_key(dict(app, version="3.2")))

    def test_refresh_does_not_block_or_replace_cache_on_failure(self):
        with patch.dict(broker._POOL_CACHE, {"ts":100, "items":["old"]}, clear=True), \
                patch.object(broker.time, "monotonic", return_value=350), \
                patch.object(broker.threading, "Thread") as thread, \
                patch.object(broker, "_aihot_pool_items", side_effect=ValueError), \
                patch.object(broker.logger, "warning"):
            self.assertEqual(broker._pool_all(), ["old"])
            self.assertEqual(broker._pool_all(), ["old"])
            thread.assert_called_once()
            thread.call_args.kwargs["target"]()
            self.assertEqual(broker._pool_all(), ["old"])
            thread.assert_called_once()
