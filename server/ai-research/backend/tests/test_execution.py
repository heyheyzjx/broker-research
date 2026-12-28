from unittest import TestCase

import pandas as pd

from app.backtest import strategy_backtest, threshold_backtest


class ExecutionTests(TestCase):
    def setUp(self):
        self.days = pd.to_datetime(["2026-01-09", "2026-01-12", "2026-01-14", "2026-01-15"]).date
        self.p = pd.Series([50, 100, 110, 120], index=self.days)
        self.signal = pd.Series([1, 0, 0, 1], index=self.days)

    def test_threshold_uses_exact_trade_window(self):
        benchmark = pd.Series([100, 110, 140, 121],
                              index=pd.to_datetime(["2026-01-09", "2026-01-12", "2026-01-13", "2026-01-14"]).date)
        result = threshold_backtest(self.signal, self.p, "ge", 1, 1,
                                    benchmark=benchmark, next_close=True)
        self.assertEqual(result["stats"]["count"], 1)
        row = result["signals"][0]
        self.assertEqual((row["date"], row["entry_date"], row["exit_date"]),
                         ("2026-01-09", "2026-01-12", "2026-01-14"))
        self.assertEqual(row["fwd_ret"], 10)
        self.assertEqual(row["excess_ret"], 0)
        self.assertEqual(threshold_backtest(self.signal, self.p, "ge", 1, 1)["stats"]["avg_ret"], 100)

    def test_dual_delays_both_and_drops_unexecutable_last_signal(self):
        result = strategy_backtest(self.signal, self.p, "ge", 1, "le", 0, next_close=True)
        self.assertEqual(len(result["trades"]), 1)
        trade = result["trades"][0]
        self.assertEqual((trade["buy_date"], trade["sell_date"]), ("2026-01-12", "2026-01-14"))
        self.assertEqual(trade["ret"], 10)

    def test_no_next_price(self):
        result = threshold_backtest(self.signal.tail(1), self.p, "ge", 1, 1, next_close=True)
        self.assertEqual(result["signals"], [])
