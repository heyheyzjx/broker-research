from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from app import feed_activity as feed

NOW = datetime(2026, 6, 1, 8, tzinfo=timezone.utc)


def sample(**kwargs):
    row = {key: NOW for key in feed.TIMES}
    row.update(dict.fromkeys(feed.COUNTS, 0))
    row.update(sources=6, successes=12, fetched_sources=4, arrived=3, browseable=2)
    row.update(kwargs)
    return row


class FeedActivityTest(TestCase):
    def notes(self, **kwargs):
        return "\n".join(feed.observations(sample(**kwargs)))

    def test_dispatch_is_separate_from_sweeping_and_fetch(self):
        text = self.notes(dispatch_ok=None, failures=2, successes=0, fetched_ok=None)
        self.assertIn("采集调度", text)
        self.assertIn("有抓取失败", text)
        self.assertNotIn("请检查处理进程", text)
        text = self.notes(sweep_ok=NOW-timedelta(minutes=21), failed=1, waiting=2)
        self.assertIn("请检查处理进程", text)
        self.assertIn("处理失败", text)
        self.assertNotIn("采集调度", text)

    def test_source_silence_publication_and_historical_backfill(self):
        old = NOW-timedelta(days=8)
        text = self.notes(arrived=0, browseable=0, browse_at=old)
        self.assertIn("有成功抓取，但没有新增", text)
        self.assertNotIn("采集调度", text)
        self.assertIn("可能补入了旧稿", self.notes(browse_at=old))
        self.assertIn("新稿尚未出现在默认列表", self.notes(browseable=0, search_only=3))
        self.assertIn("清空筛选", self.notes(selected_at=old))
        self.assertIn("显示原文发布时间", self.notes(first_card_at=old))
        self.assertIn("没有启用", self.notes(sources=0, successes=0))
        self.assertIn("站点时钟", self.notes(browse_at=NOW+timedelta(days=1)))

    def test_closed_or_unavailable_never_shows_zero_totals(self):
        with patch.object(feed.wechat_pool, "enabled", return_value=False), \
             patch.object(feed.wechat_pool, "ledger_rows") as read:
            self.assertIsNone(feed.snapshot())
            read.assert_not_called()
        with patch.object(feed.wechat_pool, "enabled", return_value=True), \
             patch.object(feed.wechat_pool, "ledger_rows", return_value=(row for row in ())):
            self.assertIsNone(feed.snapshot())

    def test_fixed_statement_and_fields_only(self):
        def rows():
            yield SimpleNamespace(_mapping=sample(url="https://private.invalid", detail="private"))
        with patch.object(feed.wechat_pool, "enabled", return_value=True), \
             patch.object(feed.wechat_pool, "ledger_rows", return_value=rows()) as read:
            result = feed.snapshot()
        read.assert_called_once_with(feed.ACTIVITY_SQL)
        self.assertEqual(set(result), set(feed.TIMES + feed.COUNTS + ("notes",)))
        self.assertNotIn("private", repr(result))
