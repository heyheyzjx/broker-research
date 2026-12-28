import json
import os
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import MagicMock, patch

from redis.exceptions import RedisError

from app import wechat_pool as pool
from app.app_wechat import analyze, clues
from app.wechat_review import Review

APP = ("demo-xy", "星云证券", ("星云通",))
BODY = "登录星云通，在信用账户点击合约展期"


def post(**values):
    return SimpleNamespace(**dict(dict(title="信用业务新服务", body=BODY, source="星云证券（内部备注）",
        summary="APP 新增条件单", url="https://mp.weixin.qq.com/s/news",
        published_at=datetime(2026, 1, 2, tzinfo=timezone.utc), collected_at=None), **values))


class WechatPoolTests(TestCase):
    def test_original_over_summary_and_no_implicit_version(self):
        data = analyze([post(body="不应显示这段文字。" + BODY), post(url=post().url + "?scene=2")], [APP])
        self.assertEqual(data["stats"]["duplicate"], 1)
        row, = data["rows"]
        self.assertEqual((row["origin"], row["quote"], row["feature_key"]), ("body", BODY, "margin_contract"))
        self.assertEqual(row["source"], "星云证券")
        self.assertNotIn("version", row)
        self.assertNotIn("不应显示", json.dumps(data, ensure_ascii=False))
        with patch.object(pool, "snapshot", return_value=data):
            self.assertEqual(clues(None, ["margin_contract"]), [row])
            self.assertFalse(clues(None, ["trade_conditional_order"]))
            self.assertFalse(clues(None, ["margin_contract"], datetime(2026, 1, 3)))

    def test_no_body_labels_summary_never_promotes_announcement(self):
        row, = analyze([post(body=None)], [APP])["rows"]
        self.assertEqual((row["origin"], row["quote"]), ("summary", "APP 新增条件单"))
        for bad in (dict(title="APP 新增条件单", body="APP 暂不支持条件单"),
                    dict(title="即将推出新功能"), dict(body="APP 暂未开通信用账户合约展期"),
                    dict(body="信用账户合约查询。APP 新增行情"), dict(body="APP 上线到期提醒"),
                    dict(source="同业观察"), dict(body=BODY + "。远山证券也已支持"),
                    dict(url="https://mp.weixin.qq.com.example/s/news")):
            with self.subTest(bad=bad):
                self.assertFalse(analyze([post(**bad)], [APP, ("other", "远山证券", ())])["rows"])

    def test_same_broker_multiple_apps(self):
        apps = [APP, ("app2", APP[1], ("云投资",))]
        self.assertFalse(analyze([post(body="APP 新增条件单")], apps)["rows"])
        self.assertEqual(analyze([post()], apps)["rows"][0]["app_key"], APP[0])
        self.assertFalse(analyze([post(body=BODY + "。云投资也有。")], apps)["rows"])

    def test_only_adjacent_original_can_be_reviewed(self):
        review = MagicMock(return_value=True)
        for item in (post(body="打开APP。即将支持网格交易"),
                     post(body="打开APP\n进入条件单"), post(body=None, summary="进入APP。点击条件单")):
            self.assertFalse(analyze([item], [APP], review)["rows"])
        review.assert_not_called()
        item = post(body="打开星云通。进入信用账户选择合约展期。")
        data = analyze([item], [APP])
        self.assertFalse(data["rows"])
        self.assertEqual(data["stats"]["candidates"], 1)
        row, = analyze([item], [APP], review)["rows"]
        self.assertTrue(row["reviewed"])
        self.assertIn("进入信用账户选择合约展期", row["quote"])

    @patch.dict(os.environ, AIHOT_BROKER_ENABLED="true", WECHAT_REVIEW_DAILY="0")
    @patch.object(pool, "client")
    def test_complete_snapshot_replaces_old_even_when_empty(self, cache):
        with patch.object(pool, "publications", side_effect=[[post()], [], RuntimeError("not exposed")]), \
                patch.object(pool, "SessionLocal"), patch.object(pool, "app_list", return_value=[APP]):
            self.assertEqual(pool.refresh()["features"], 1)
            cache.get.return_value = cache.set.call_args.args[1]
            self.assertEqual(pool.snapshot()["stats"]["accepted"], 1)
            self.assertEqual(pool.refresh()["features"], 0)
            self.assertEqual(json.loads(cache.set.call_args.args[1])["rows"], [])
            self.assertEqual(pool.refresh()["status"], "failed")
            self.assertEqual(cache.set.call_count, 2)
            self.assertEqual(cache.lock.return_value.release.call_count, 3)
            cache.get.side_effect = RedisError()
            self.assertIsNone(pool.snapshot())

    @patch("app.wechat_review.httpx.post")
    def test_review_opt_in_budget_and_strict_output(self, request):
        cache = MagicMock()
        cache.get.return_value = None
        cache.exists.return_value = False
        cache.pipeline.return_value.__enter__.return_value.incr.return_value.expire.return_value.execute.return_value = [1, True]
        args = (APP, "trade_grid", ("打开星云通", "选择网格交易"))
        with patch.dict(os.environ, WECHAT_REVIEW_DAILY="0"):
            self.assertFalse(Review(cache)(*args))
            request.assert_not_called()
        with patch.dict(os.environ, WECHAT_REVIEW_DAILY="5"):
            review = Review(cache)
        request.return_value.json.return_value = {"choices": [
            {"finish_reason": "stop", "message": {"content": "1"}}]}
        self.assertTrue(review(*args))
        cache.get.side_effect = [None, "5"]
        self.assertFalse(review(*args))
        cache.get.side_effect = None
        request.return_value.json.return_value["choices"][0]["message"]["content"] = "1；虚构版本"
        self.assertFalse(review(*args))
        self.assertEqual((review.errors, request.call_count), (1, 2))
