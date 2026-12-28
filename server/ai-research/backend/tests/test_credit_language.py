"""只有明确的操作能把例行稿保留为同业案例，未核实的演进单独标注。"""
from unittest import TestCase

from app.broker_relevance import credit_action, credit_update, routine_reason
from app.credit_language import RULES, STORE_RULES, credit_operation, credit_pairs
from app.peer_research import classify


def material(text, **kwargs):
    return {"title": "融资融券数据日报", "summary": text, "tags": ["金融科技"],
            "businessLine": "terminal", "subTopic": "peer_data", "selected": False, **kwargs}


class CreditLanguageTests(TestCase):
    def test_account_tools_beyond_holdings_and_loans(self):
        for text in [
            "信用条件单全新上线", "【交易】信用银证转账增加流水汇总", "【新增】信用交易试算功能",
            "信用交易支持科创板盘后委托", "北交所信用交易新股申购优化",
            "新增信用大宗交易", "信用交易支持利息券发放核销", "信用交易新增适当性匹配",
            "增加专项融券功能", "信用交易首页新增月度结息提醒", "新增信用合约展期申请",
            "支持信用新股申购", "信用持仓新增交易明细", "信用账户新增批量撤单",
            "【两融】支持批量买、卖、撤", "信用交易升级，支持批量卖出", "优化信用交易，支持批量交易操作",
            "信用投资账单功能优化", "条件单也支持信用交易了", "信用账户新增可转债转股、回售业务操作",
        ]:
            with self.subTest(text):
                self.assertTrue(credit_update("两融数据服务", text))
                row = classify(material(text), {})
                self.assertEqual(row["evidence"], text)
                self.assertIn("融资融券", row["domains"])
                self.assertEqual(row["provenance"], "summary")
                self.assertFalse(row["selected"])
                self.assertFalse(routine_reason({"title": "两融标的证券调整", "summary": text}))

    def test_guards(self):
        for text in [
            "新增可充抵保证金证券", "新增融资融券标的", "两融新增担保品折算率", "两融余额数据日报",
            "调整维持担保比例", "融资融券余额同比增长", "两融日报新增数据看板", "利息券发放情况",
            "信用交易改版", "信用支持修改成本价", "信用交易即将支持利息券功能", "信用卡支持利息券抵扣",
            "普通账户新增担保品查询功能", "期权交易支持批量撤单，信用交易改版", "期货支持担保品查询功能",
            "【信用交易】行情改版 【普通账户】支持批量卖出", "信用账户升级，支持期权批量撤单",
            "信用账户新增止盈止损条件单教学视频", "使用指南，信用账户批量撤单", "信用交易尚未支持利息券",
            "信用交易不再支持专项融券", "信用交易暂停批量卖出", "信用交易试算功能下线", "信用交易没有新增条件单",
            "新增模拟信用交易批量卖出", "信用账户暂缓推出批量买入", "信用账户。普通交易新增条件单",
            "信用债二级交易新增一键撤单", "融资融券拟新增合约查询", "信用账户停止受理合约展期申请",
        ]:
            with self.subTest(text):
                self.assertFalse(credit_update("", text))
                self.assertFalse(classify(material(text), {})["evidence"])
        self.assertFalse(credit_update("信用交易", "新增合约查询"))
        self.assertFalse(credit_update("信用交易升级", "支持批量卖出"))
        self.assertFalse(credit_action("非信用账户新增批量撤单"))

    def test_announcement_personal_feedback_and_marketing_are_distinct(self):
        announced = "信用交易即将支持利息券发放核销"
        ordinary = material(announced, title="平台预告", subTopic=None)
        row = classify(ordinary, {})
        self.assertEqual((row["evidence"], row["stage"]), (announced, "预告待核实"))
        current = material("信用交易新增利息券功能")
        self.assertFalse(classify(current, {}, {"consensus": "irrelevant"})["evidence"])
        self.assertEqual(classify(current, {}, {"suggested": "wealth"})["domains"], ["财富管理"])
        self.assertFalse(classify(dict(current, title="开户有礼"), {})["evidence"])
        self.assertFalse(classify(material("上线智能投顾工作台"), {})["evidence"])

    def test_context_and_operation_are_on_same_side_of_other_accounts(self):
        smart = STORE_RULES["margin_smart"]
        self.assertFalse(credit_operation("信用交易新增普通账户批量卖出", smart))
        self.assertFalse(credit_operation("拟上线信用条件单", smart))
        self.assertTrue(credit_operation("信用条件单全新上线", smart))
        self.assertTrue(credit_operation("条件单也支持信用交易", smart))
        # 多个远处的业务词不能使之后的独立操作失效。
        long_text = ("信用账户。" * 500) + "非交易内容" * 10 + "信用交易支持科创板盘后委托"
        pairs = list(credit_pairs(long_text, RULES["margin_after_hours"]))
        self.assertEqual(len(pairs), 1)
        self.assertEqual(pairs[0][0][0], "信用交易")


    def test_older_release_is_searchable_but_not_new_evidence(self):
        title = "甲证券 v10.6.5 更新"
        original = "【本期更新】细节优化【往期更新】信用交易账户新增网格交易策略"
        news = material(original, title=title, source="甲证券APP更新", subTopic=None)
        row = classify(news, {})
        self.assertFalse(row["evidence"])
        self.assertEqual((news["summary"], row["summary"]), (original, original))
        self.assertFalse(credit_update(title, original, {"name": "甲证券APP更新"}))
        self.assertFalse(credit_update(title, "v10.6.4 新增信用条件单", "甲证券APP更新"))
        self.assertTrue(credit_update(title, "v10.6.5 信用交易新增利息券功能 v10.6.4 新增信用条件单", "甲证券APP更新"))
        self.assertFalse(credit_update("甲证券 更新", "v10.6.5 更新 v10.6.4 新增信用条件单", "甲证券APP更新"))
        self.assertTrue(credit_update("信用业务", "近期更新的信用条件单全新上线", "甲证券信用业务"))
        newer = "【本期更新】信用交易新增利息券功能 【往期更新】信用交易账户新增网格交易策略"
        result = classify(dict(news, summary=newer), {})
        self.assertIn("利息券", result["evidence"])
        self.assertNotIn("网格", result["evidence"])
        self.assertEqual(result["summary"], newer)
