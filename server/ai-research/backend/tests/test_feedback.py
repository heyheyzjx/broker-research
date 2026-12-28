import unittest
from types import SimpleNamespace
from app.broker_feedback import quality, noise_reason


class FeedbackTest(unittest.TestCase):
    def test_batch_separates_original_lines(self):
        from unittest.mock import patch
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker
        from app.broker_feedback import BrokerFeedback, research_signals

        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        BrokerFeedback.__table__.create(engine)
        session = sessionmaker(bind=engine)
        with session.begin() as db:
            for uid in range(5):
                db.add(BrokerFeedback(user_id=uid, item_id="901", choice="useful",
                                      original_line="margin" if uid < 3 else "wealth"))
        with patch("app.broker_feedback.deps.SessionLocal", session):
            result = research_signals([dict(id=str(i)) for i in range(902)])
        self.assertEqual(result, {("901", "margin"): dict(consensus="useful", suggested="")})

    def test_consensus_and_private_choice(self):
        def result(*votes):
            return quality([SimpleNamespace(choice=v, user_id=i) for i,v in enumerate(votes)], 0)
        self.assertEqual(result("irrelevant","irrelevant")["consensus"], "")
        mixed = result("useful","irrelevant","irrelevant","irrelevant")
        self.assertEqual(mixed["consensus"], "irrelevant")
        self.assertEqual(mixed["mine"], "useful")
        self.assertEqual(result("margin","margin","margin","wealth")["suggested"], "margin")
        self.assertEqual(result("margin","margin","margin")["consensus"], "")
        self.assertEqual(result("useful","useful","useful","irrelevant","irrelevant")["consensus"], "")

    def test_business_evidence_wins(self):
        self.assertTrue(noise_reason(dict(title="今日收盘速递")))
        self.assertTrue(noise_reason(dict(title="转发有礼")))
        self.assertFalse(noise_reason(dict(title="今日收盘速递",summary="两融风控系统改版")))
        self.assertFalse(noise_reason(dict(title="转发有礼",selected=True)))

    def test_individual_bulletins_and_business_exceptions(self):
        title = "示例股份（600000）融资净买入126.5万元"
        self.assertEqual(noise_reason({"title": title}), "个股两融交易播报")
        for detail in ["信用账户新规", "合约展期流程改版", "调整担保品折算率",
                       "全市场两融周报", "客户经理工作台试点", "上线智能客服"]:
            with self.subTest(detail=detail):
                self.assertFalse(noise_reason({"title":title, "summary":detail}))
        self.assertFalse(noise_reason({"title":title, "selected":True}))
        self.assertFalse(noise_reason({"title":"融资净买入趋势研究"}))
        self.assertFalse(noise_reason({"title":"收盘速递", "summary":"试点合约展期申请"}))
        self.assertFalse(noise_reason({"title":"市场观察：12月1日融资净买入300亿元"}))

    def test_stock_balance_requires_stock_marker_amount_and_no_business_evidence(self):
        for title in ("示例股份（600000.SH）融资余额达3.8亿元",
                      "示例股份000001.sz融券余量减少12万股", "个股两融余额1.2亿元"):
            self.assertEqual(noise_reason({"title": title}), "个股两融交易播报")
            for detail in ("上线自助展期申请", "调整可用额度算法", "全市场趋势分析"):
                self.assertFalse(noise_reason({"title": title,"summary":detail}))
        for title in ("融资余额突破100亿元", "示例股份（600000）融资余额变化", "两融余额月报"):
            self.assertFalse(noise_reason({"title":title}))
