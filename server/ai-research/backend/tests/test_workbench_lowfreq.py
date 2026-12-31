"""低频判读不能借用未来日期，也不能偷偷改旧工作台的阈值。"""
from datetime import date
import unittest
from unittest.mock import patch

from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session

from app import workbench
from app.lowfreq import _zigzag_walk
from app.models import (Base, IndustrySentimentDaily, LowfreqDaily, LowfreqFundDaily,
                        MarketDaily, TrendSignalDaily)
from app.routers.lowfreq import _reading


def day(n):
    return date(2026, 1, n)


def period(n, anchor=0):
    return LowfreqDaily(date=day(n), anchor_dev=anchor, fund_3y_ann=30, equity_bond_gap=0,
                        zz500_seg_dir="下跌", zz500_seg_amp=-8, zz500_seg_pct=90, zz500_seg_days=12)


class WorkbenchTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine)
        self.addCleanup(self.db.close)
        self.sql = []
        event.listen(engine, "before_cursor_execute",
                     lambda _c, _x, sql, *_: self.sql.append(sql))

    def load(self, *rows):
        self.db.add_all(rows)
        self.db.commit()
        self.sql.clear()
        return workbench.invest_brief(self.db)

    def test_empty_and_single_period(self):
        self.assertEqual(self.load()["low_frequency"],
                         {"current": None, "previous": None, "cache_through": {}})
        self.assertFalse(any("lowfreq_fund_daily" in sql for sql in self.sql))
        data = self.load(LowfreqDaily(date=day(15), anchor_dev=0))
        self.assertIn("低频", data["incomplete_signals"])
        low = data["low_frequency"]
        self.assertIsNone(low["previous"])
        self.assertEqual(low["current"]["readings"]["anchor_dev"]["value"], 0)
        self.assertIsNone(low["current"]["readings"]["zz500"]["value"])
        self.assertIsNone(low["cache_through"]["anchor_dev"])

    def test_cache_dates_use_common_observation_and_stop_at_period(self):
        funds = [LowfreqFundDaily(code=code, date=day(d), close=100)
                 for code, dates in (("930950", (6, 8, 10)), ("H11023", (6, 7, 10)), ("other", (9,)))
                 for d in dates]
        data = self.load(*funds, LowfreqFundDaily(code="H11023", date=day(8)),
                         MarketDaily(date=day(7), index_close=100), MarketDaily(date=day(8)),
                         MarketDaily(date=day(10), index_close=119),
                         period(6, -20), period(7, 14), period(9, 15))
        low = data["low_frequency"]
        self.assertEqual(low["cache_through"], dict(anchor_dev=day(7).isoformat(),
                         fund_3y_ann=day(8).isoformat(), equity_bond_gap=day(6).isoformat()))
        self.assertEqual(low["previous"]["date"], day(7).isoformat())
        self.assertEqual(low["current"]["date"], data["source_dates"]["低频"])
        now = low["current"]["readings"]
        self.assertEqual(now, _reading(period(9, 15)))
        self.assertIn("暂停", now["anchor_dev"]["label"])
        self.assertIn("泡沫", now["fund_3y_ann"]["label"])
        self.assertIn("股弱", now["equity_bond_gap"]["label"])
        self.assertIn("深度", now["zz500"]["label"])
        self.assertEqual(data["signal_changes"], [])
        self.assertEqual(data["market_strip"][-1]["state"], "neutral")
        self.assertEqual(len([s for s in self.sql if "lowfreq_fund_daily" in s]), 1)
        alert = self.load(period(10, 20))
        self.assertIn("明显高于", alert["signal_changes"][0]["text"])
        self.assertEqual(alert["market_strip"][-1]["state"], "warn")

    def test_cache_error_does_not_discard_sample_or_reload_rows(self):
        with patch.object(workbench, "_cached_through", side_effect=RuntimeError), \
                self.assertLogs("app.workbench", level="ERROR"):
            data = self.load(period(7, -19), period(8, -20))
        self.assertEqual(data["errors"], ["低频底层行情"])
        self.assertEqual(data["low_frequency"]["cache_through"], {})
        self.assertEqual(data["low_frequency"]["current"]["readings"]["anchor_dev"]["value"], -20)
        self.assertEqual(data["signal_changes"][0]["tone"], "bull")
        self.assertEqual(len([s for s in self.sql if "FROM lowfreq_daily" in s]), 1)

    def test_industry_date_is_obtained_once_even_if_data_arrives_during_render(self):
        # 在查询日期和读取快照之间模拟另一批已入库。
        original = workbench._industry_dates

        def during_read(session):
            result = original(session)
            session.add(IndustrySentimentDaily(date=day(8), code="B", name="乙", sentiment=95))
            session.flush()
            return result

        with patch.object(workbench, "_industry_dates", side_effect=during_read) as fetch:
            data = self.load(IndustrySentimentDaily(date=day(7), code="A", name="甲", sentiment=53),
                             TrendSignalDaily(date=day(6), object_type="industry", code="A", var2=23),
                             TrendSignalDaily(date=day(7), object_type="index", code="B", var2=90))
        self.assertFalse(data["errors"])
        self.assertEqual(data["source_dates"]["行业"], day(7).isoformat())
        self.assertEqual(data["source_dates"]["行业趋势"], day(6).isoformat())
        self.assertEqual(data["industry"]["top5"][0]["name"], "甲")
        fetch.assert_called_once()
        self.assertEqual(sum("max(industry_sentiment_daily.date)" in sql for sql in self.sql), 1)

    def test_no_undated_industry_snapshot_after_failure(self):
        with patch.object(workbench, "_industry_dates", side_effect=[RuntimeError, (day(7), None)]) as fetch, \
                self.assertLogs("app.workbench", level="ERROR"):
            data = self.load(IndustrySentimentDaily(date=day(7), code="A", name="甲", sentiment=53),
                             period(7))
        fetch.assert_called_once()
        self.assertEqual(data["errors"], ["行业日期"])
        self.assertFalse(data["industry"]["top5"])
        self.assertEqual(data["low_frequency"]["current"]["date"], day(7).isoformat())
        self.assertEqual(workbench.compute_industry_stance(50, "主升", 20), (51, "谨慎"))

    def test_wave_state_at_each_cutoff_ignores_later_prices(self):
        prices = [100, 110, 111, 100, 99, 107, 113, 115, 101, 84, 99, 98, 93, 97, 105, 93]
        _, states = _zigzag_walk(prices)
        self.assertTrue(any(value and value[-1] is not None for value in states))
        for cut in range(1, len(prices) + 1):
            self.assertEqual(_zigzag_walk(prices[:cut])[1], states[:cut])
