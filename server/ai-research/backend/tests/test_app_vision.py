import unittest
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

from app.model_config import load_routes
from app.routers import broker


class _FakeInfoItem:
    """最小 InfoItem 替身：score_json 可变，summary 可设。"""

    def __init__(self, summary, score_json=None):
        self.summary = summary
        self.score_json = score_json
        self.url = "https://example.com/app?v=9.9.9"


class _FakeQuery:
    def __init__(self, rows):
        self._rows = rows

    def filter(self, *a, **k):
        return self

    def order_by(self, *a, **k):
        return self

    def first(self):
        return self._rows[0] if self._rows else None

    def all(self):
        return self._rows


class _FakeDB:
    def __init__(self, rows):
        self._rows = rows
        self.committed = 0

    def query(self, *a, **k):
        return _FakeQuery(self._rows)

    def commit(self):
        self.committed += 1

    def rollback(self):
        pass

    def close(self):
        pass


class VersionNotesTests(unittest.TestCase):
    """当次更新说明 = 发布方更新说明 + 界面识图要点，逐版本持久保存。"""

    def _run(self, db_rows, redis_get=None, legacy_text="识图要点 A"):
        redis = MagicMock()
        redis.get.return_value = redis_get
        captured = {}

        def fake_post(url, **kw):
            captured["url"] = url
            captured["headers"] = kw["headers"]
            captured["body"] = kw["json"]
            resp = MagicMock()
            resp.json.return_value = {"choices": [{"message": {"content": legacy_text}}]}
            resp.raise_for_status = lambda: None
            return resp

        with patch("app.deps.SessionLocal", return_value=_FakeDB(db_rows)), \
                patch("app.deps.redis_client", redis), \
                patch("httpx.post", side_effect=fake_post), \
                patch("app.app_versions.mark_version_for_reextraction"), \
                patch("builtins.open", unittest.mock.mock_open(read_data='[{"broker":"测试券商","app_name":"测试APP","version":"9.9.9","screenshots":["https://example.com/shot.png"]}]')):
            result = broker.broker_apps_vision(broker="测试券商", version="9.9.9")
        return result, redis, captured

    def test_vision_model_is_explicit_and_cache_stays_available(self):
        env = dict(LLM_BASE_URL="http://model-gateway:19002/v1", LLM_MODEL="text", LLM_API_KEY="test")
        with patch.object(broker, "routes", load_routes(env)):
            self.assertTrue(self._run([], redis_get="已有说明")[0]["cached"])
            with self.assertRaises(HTTPException) as error:
                self._run([])
            self.assertEqual(error.exception.status_code, 503)
        with patch.object(broker, "routes", load_routes(dict(env, LLM_VISION_MODEL="image"))):
            _, _, captured = self._run([])
            self.assertEqual(captured["url"], "http://model-gateway:19002/v1/chat/completions")
            self.assertEqual(captured["headers"], {"Authorization": "Bearer test"})
            self.assertEqual(captured["body"]["model"], "image")

    def test_new_version_merges_publisher_notes_and_vision(self):
        rows = [_FakeInfoItem(summary="修复了已知问题", score_json={"attentionScore": 80})]
        result, redis, captured = self._run(rows)
        self.assertIn("【发布方说明】", result["summary"])
        self.assertIn("修复了已知问题", result["summary"])
        self.assertIn("【界面识图要点】", result["summary"])
        self.assertIn("识图要点 A", result["summary"])
        # 逐版本写回 score_json.version_notes
        self.assertIn("version_notes", rows[0].score_json)
        self.assertEqual(rows[0].score_json["version_notes"], result["summary"])
        # Redis key 含版本号
        key = redis.set.call_args[0][0]
        self.assertIn("9.9.9", key)
        # 识图请求带截图
        content = captured["body"]["messages"][0]["content"]
        self.assertTrue(any(p.get("type") == "image_url" for p in content))

    def test_saved_version_notes_returned_without_new_call(self):
        saved = {"version_notes": "已保存的当次说明"}
        rows = [_FakeInfoItem(summary="旧说明", score_json=saved)]
        result, redis, _ = self._run(rows)
        self.assertEqual(result["summary"], "已保存的当次说明")
        self.assertTrue(result["cached"])
        # 从数据库读到已保存说明后回填 Redis；不应再调用识图模型
        redis.set.assert_called_once()
        self.assertEqual(redis.set.call_args[0][0], "app-vision:测试券商:9.9.9")

    def test_legacy_vision_summary_still_readable(self):
        rows = [_FakeInfoItem(summary="旧说明", score_json={"vision_summary": "旧识图结果"})]
        result, _, _ = self._run(rows)
        self.assertEqual(result["summary"], "旧识图结果")
        self.assertTrue(result["cached"])

    def test_no_publisher_notes_only_vision(self):
        rows = [_FakeInfoItem(summary=None, score_json=None)]
        result, _, _ = self._run(rows)
        self.assertEqual(result["summary"], "识图要点 A")
        self.assertNotIn("【发布方说明】", result["summary"])


if __name__ == "__main__":
    unittest.main()
