import json
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from app import series_coverage as series


def post(title, **extra):
    row = dict(title=title, name="甬兴证券融资融券", source_no=1, enabled=True,
               display_title=None, listed=True, body_ready=True, selected=False,
               unlisted_state="状态待核对", suppress_original=False, browse_ok=True)
    row.update(extra)
    return SimpleNamespace(_mapping=row)


class SeriesTest(unittest.TestCase):
    def test_group_conflicts_restrictions_and_no_unknown_text_in_response(self):
        title = "两融小课堂第{}期·核实前不可展示"
        rows = [post(title.format(19), listed=False, selected=True, body_ready=False),
                post(title.format(19), suppress_original=True, browse_ok=False),
                post(title.format(21), listed=False, selected=False, unlisted_state="未到展示时间"),
                post(title.format(22), listed=False, body_ready=False, unlisted_state="无发布记录"),
                post(title.format(23), display_title="APP功能第1期 核实前不可展示"),
                post("核实前不可展示", display_title="【App功能小课堂】第3期·核实前不可展示"),
                post(title.format(20), source_no=2, enabled=False),
                post("两融智通（10）核实前不可展示",source_no=3,name="https://invalid.test"),
                post("两融智通（11）核实前不可展示",source_no=3,name="https://invalid.test"),
                post("上交所公开课第2期",source_no=4,name="其他公司")]
        data = series.summarize(iter(rows))
        payload = json.dumps(data, ensure_ascii=False)
        for secret in ["核实前不可展示", "上交所公开课", "两融智通", "invalid.test"]:
            self.assertNotIn(secret, payload)
        self.assertEqual(data["原题与展示题冲突数"], 1)
        self.assertEqual(data["待确认栏目数"], 1)
        self.assertEqual(data["有候选稿的信源数"], 4)
        self.assertEqual(data["识别出栏目的信源数"], 2)
        app, question, other = data["栏目"]
        self.assertEqual(app["类别"], "APP 功能")
        self.assertEqual(question["类别"], "融资融券")
        self.assertEqual(question["区间内缺号待核实"], [20])
        self.assertEqual(question["已收录但无可用正文"], [22])
        self.assertEqual(question["未入池期号与状态"], {21:["未到展示时间"], 22:["无发布记录"]})
        self.assertEqual(question["入池但仅搜索"], [19])
        self.assertEqual(question["入池但限制原文"], [19])
        self.assertEqual(question["入池且已选期数"], 0)
        self.assertEqual(question["同号多稿"], [19])
        self.assertTrue(other["已暂停"])
        self.assertEqual(other["收录期数"], 1)

    def test_lazy_read_only(self):
        with patch("app.wechat_pool.enabled",return_value=False) as enabled, \
             patch("app.wechat_pool.ledger_rows") as read:
            self.assertIsNone(series.snapshot())
            read.assert_not_called()
            enabled.return_value = True
            read.return_value = (post("两融小课堂（四）") for _ in range(8))
            self.assertEqual(series.snapshot()["栏目"][0]["收录期数"], 1)
            read.assert_called_once_with(series.SERIES_SQL)
            self.assertEqual(series.snapshot()["栏目"], [])
        self.assertIn("participation_mode='editorial'", series.SERIES_SQL)
        self.assertNotIn("config", series.SERIES_SQL)
        self.assertIn("p.source_id=s.id", series.SERIES_SQL)
