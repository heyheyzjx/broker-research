import asyncio
import json
from contextlib import redirect_stdout
from io import StringIO
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import MagicMock, patch

import httpx

from app import app_features, deepseek_client, feature_recovery, wechat_review
from app.model_config import load_routes

NEW = dict(LLM_BASE_URL="http://model-gateway:19002/v1/", LLM_MODEL="text-id",
           LLM_API_KEY="new-test-only", LLM_VISION_MODEL="image-id")
OLD = dict(LEGACY_TEXT_BASE_URL="http://model-gateway:19001/v1", LEGACY_TEXT_MODEL="group/old",
           LEGACY_TEXT_API_KEY="old-text", DEEPSEEK_API_KEY="old-weekly")


class ModelConfigTests(TestCase):
    def test_legacy_credentials_stay_separate(self):
        current = load_routes(OLD)
        self.assertFalse(current.unified)
        self.assertEqual(current.analysis.chat_url, "https://api.deepseek.com/chat/completions")
        self.assertEqual(current.analysis.api_key, "old-weekly")
        self.assertEqual(current.text.api_key, "old-text")
        self.assertEqual(current.text, current.vision)

    def test_unified_destinations(self):
        for address in ("http://127.0.0.1:19002/v1", "http://model-gateway:19002/v1", "https://api.example.org/v1"):
            chosen = load_routes(OLD | NEW | {"LLM_BASE_URL": address + "/"})
            self.assertNotIn(NEW["LLM_API_KEY"], repr(chosen))
            self.assertEqual(chosen.analysis, chosen.text)
            self.assertEqual(chosen.vision.model, "image-id")
            for route in (chosen.text, chosen.vision):
                self.assertEqual(route.chat_url, address + "/chat/completions")
                self.assertEqual(route.headers()["Authorization"], "Bearer new-test-only")

    def test_incomplete_or_invalid_new_settings_never_use_old_gateway(self):
        cases = [{k: v} for k, v in NEW.items()] + [
            dict(NEW, LLM_BASE_URL=u) for u in ("http://example.org/v1", "http://model-gateway.evil.test/v1",
             "https://name:pass@example.org", "https://example.org/v1?key=x",
             "http://model-gateway:not-a-port", "https://example.org/chat/completions", "https://[bad")]
        for settings in cases:
            chosen = load_routes(OLD | settings)
            self.assertTrue(chosen.unified)
            self.assertFalse(chosen.analysis.api_key)
            self.assertFalse(chosen.vision.model)
            with patch.object(feature_recovery, "routes", chosen), patch("httpx.stream") as stream:
                self.assertEqual(feature_recovery.probe(), "config")
                stream.assert_not_called()

    def test_models_200_requires_requested_model(self):
        with patch.object(feature_recovery, "routes", load_routes(NEW)), patch("httpx.stream") as stream:
            response = stream.return_value.__enter__.return_value
            response.status_code = 200
            for data, status in (({"data": [{"id": "other"}]}, "unlisted"),
                                 ({"data": [{"id": "text-id"}]}, "online"), ({}, "http")):
                response.iter_bytes.return_value = [json.dumps(data).encode()]
                self.assertEqual(feature_recovery.probe(), status)
            self.assertFalse(stream.call_args.kwargs["trust_env"])
            self.assertEqual(stream.call_args.args, ("GET", "http://model-gateway:19002/v1/models"))
            self.assertEqual(stream.call_args.kwargs["headers"], {"Authorization": "Bearer new-test-only"})

    def test_feature_and_review_routes(self):
        settings = load_routes(NEW)
        row = SimpleNamespace(raw_payload={}, app_name="应用", broker="券商", version="1", notes="升级")
        with patch.object(app_features, "routes", settings), patch.object(wechat_review, "routes", settings), \
                patch("httpx.post") as post:
            post.return_value.json.return_value = {"choices": [{"message": {"content": "[]"}}]}
            self.assertEqual(app_features._model_features(row, {}), [])
            cache = MagicMock()
            cache.get.return_value = None
            cache.exists.return_value = False
            cache.pipeline.return_value.__enter__.return_value.incr.return_value.expire.return_value.execute.return_value = (1, True)
            review = wechat_review.Review(cache)
            review.limit = 1
            post.return_value.json.return_value = {"choices": [{"message": {"content": "1"}, "finish_reason": "stop"}]}
            self.assertTrue(review(("id", "券商", ("应用",)), "trade_grid", ("打开应用", "支持网格交易")))
            self.assertEqual(post.call_count, 2)
            for call in post.call_args_list:
                self.assertEqual(call.args[0], settings.text.chat_url)
                self.assertEqual(call.kwargs["headers"], settings.text.headers())
                self.assertEqual(call.kwargs["json"]["model"], "text-id")

    def test_analysis_uses_same_endpoint_and_redacts_errors(self):
        settings = load_routes(NEW)
        with patch.object(deepseek_client, "routes", settings), patch("httpx.AsyncClient") as http:
            request = http.return_value.__aenter__.return_value.post
            request.return_value = httpx.Response(200, request=httpx.Request("POST", settings.text.chat_url),
                json={"choices": [{"message": {"content": '{"label":"PASS","attentionScore":80}'}}]})
            self.assertEqual(asyncio.run(deepseek_client.pre_screen("test"))["label"], "PASS")
            self.assertEqual(asyncio.run(deepseek_client.score_info("test"))["attentionScore"], 80)
            self.assertTrue(asyncio.run(deepseek_client.chat("", "test")))
            for call in request.call_args_list:
                self.assertEqual(call.args[0], settings.text.chat_url)
                self.assertEqual(call.kwargs["headers"], settings.text.headers())
                self.assertEqual(call.kwargs["json"]["model"], "text-id")
            request.side_effect = httpx.ConnectError(NEW["LLM_API_KEY"])
            out = StringIO()
            with redirect_stdout(out):
                self.assertIsNone(asyncio.run(deepseek_client.chat("", "test")))
            self.assertNotIn(NEW["LLM_API_KEY"], out.getvalue())


class AppOnlyTests(TestCase):
    settings = dict(APP_FEATURE_BASE_URL="http://model-gateway:19002/v1/",
                    APP_FEATURE_MODEL="example/group", APP_FEATURE_API_KEY="only-app")

    def test_independent_gateway_and_same_route_for_get_and_post(self):
        for defaults in (OLD, OLD | NEW, {"LLM_MODEL":"incomplete"}):
            before, after = load_routes(defaults), load_routes(defaults | self.settings)
            for field in ("analysis", "vision", "text", "unified"):
                self.assertEqual(getattr(before, field), getattr(after, field))
            self.assertNotIn("only-app", repr(after))
            self.assertTrue(after.verify_features)
            with patch.object(feature_recovery,"routes",after), patch.object(app_features,"routes",after), \
                    patch("httpx.stream") as stream, patch("httpx.post") as post:
                res = stream.return_value.__enter__.return_value
                res.status_code = 200
                res.iter_bytes.return_value = [json.dumps({"data":[{"id":"other"}]}).encode()]
                self.assertEqual(feature_recovery.probe(),"unlisted")
                res.iter_bytes.return_value = [json.dumps({"data":[{"id":"example/group"}]}).encode()]
                self.assertEqual(feature_recovery.probe(),"online")
                post.return_value.json.return_value = {"choices":[{"message":{"content":"[]"}}]}
                row = SimpleNamespace(notes="新增条件单", version="5", broker="甲", app_name="甲", raw_payload={})
                self.assertEqual(app_features._model_features(row, {}), [])
                self.assertEqual(stream.call_args.args, ("GET","http://model-gateway:19002/v1/models"))
                self.assertEqual(post.call_args.args[0], "http://model-gateway:19002/v1/chat/completions")
                self.assertEqual(post.call_args.kwargs["json"]["model"], "example/group")
                for call in (stream.call_args, post.call_args):
                    self.assertEqual(call.kwargs["headers"], {"Authorization":"Bearer only-app"})
                    self.assertFalse(call.kwargs["trust_env"])
                    self.assertFalse(call.kwargs["follow_redirects"])

    def test_fail_closed_only_for_app(self):
        cases = [{k:v} for k,v in self.settings.items()]
        cases += [dict(self.settings, **{k:""}) for k in self.settings]
        cases += [dict(self.settings, APP_FEATURE_BASE_URL=u) for u in
                  ("http://model-gateway.other/v1", "https://example.org/v1?token=1", "https://example.org/v1/models")]
        for bad in cases:
            routes = load_routes(OLD | NEW | bad)
            self.assertEqual(routes.text.model,"text-id")
            self.assertFalse(routes.features.api_key)
            with patch.object(feature_recovery,"routes",routes), patch("httpx.stream") as stream:
                self.assertEqual(feature_recovery.probe(), "config")
                stream.assert_not_called()
            with self.assertRaises(ValueError):
                _ = routes.features.chat_url
