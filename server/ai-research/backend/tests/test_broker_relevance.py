from datetime import date
from unittest import TestCase
from unittest.mock import patch

from app.broker_relevance import routine_reason, review_item
from app.broker_feedback import noise_reason
from app.peer_research import research, institution_profile
from app.routers import broker

EXAMPLES = [
    "方正证券发布12月18日担保品及标的证券调整提醒",
    "长江证券财富管理：配置研习录•第105期｜高波动持仓，什么时候需要调整？",
    "国盛证券关于警惕不法分子假冒国盛证券及工作人员名义进行非法证券活动的重要公告",
]


def item(title, summary=""):
    return dict(id=title, title=title, summary=summary, selected=True, priority="P0",
                reason="可借鉴上线预警系统和客户触达流程", businessLine="margin",
                tags=["客户服务", "风险管理", "金融科技"], source="测试",
                publishedAt="2026-12-18T01:00:00Z")


class RelevanceTests(TestCase):
    def test_examples_are_not_protected_by_model_fields(self):
        for title in EXAMPLES + [
            "关于调整可充抵保证金证券范围及折算率的公告", "两融标的证券调入调出名单",
            "融资融券担保证券调整通知", "基金定投如何止盈", "投资者教育｜账户安全小课堂",
            "谨防冒用本公司名义开展非法荐股", "防范电信网络诈骗风险提示",
        ]:
            with self.subTest(title=title):
                raw = item(title, "建议上线预警功能，请下载官方 APP 查看详情。")
                reviewed = review_item(raw)
                self.assertTrue(noise_reason(raw))
                self.assertFalse(reviewed["selected"])
                self.assertIsNone(reviewed["priority"])
                self.assertIsNone(reviewed["reason"])
                self.assertTrue(raw["selected"])

    def test_maintenance_is_not_a_feature(self):
        for title in ("清明节休市安排", "两融系统维护公告", "关于交易系统停机维护的通知",
                      "融资融券投教小课堂｜账户知识"):
            self.assertTrue(routine_reason(item(title, "未新增自助还款功能")))
        change = item("关于交易系统停机维护的通知", "信用账户新增自助展期功能")
        self.assertFalse(routine_reason(change))
        self.assertEqual(research([change], {}, broker._aihot_cn_date, date(2026,12,18),
                                  days=1, q="", domain="", technology="", step="", org="",
                                  cases=True, page=1)["total"], 1)

    def test_service_pause_requires_outage_and_maintenance(self):
        title = "关于交易系统升级期间暂停部分业务办理的公告"
        self.assertTrue(routine_reason(item(title)))
        self.assertTrue(routine_reason(item("暂停交易服务的系统维护通知")))
        self.assertFalse(routine_reason(item(title, "新版上线合约展期功能")))
        self.assertFalse(routine_reason(item("关于交易系统升级的公告")))
        self.assertFalse(routine_reason(item("关于暂停部分证券融资买入的公告")))

    def test_real_changes_survive(self):
        for title, detail in [
            (EXAMPLES[0], "信用交易端上线担保品折算率试算功能"),
            (EXAMPLES[1], "公司新增客户持仓诊断工具"),
            (EXAMPLES[2], "券商已启用反诈系统，支持自动拦截异常转账"),
            ("两融投教平台上线模拟交易", ""),
            ("关于修订融资融券业务规则的公告", ""),
            ("关于调整担保品准入规则的公告", ""),
            ("券商投教服务引入智能体", ""),
            ("关于调整担保品折算率计算方式的公告", "启用风险测算模型"),
            ("关于融资融券合约展期改为线上自助办理的公告", ""),
            ("投顾团队试点新客户分层流程", ""),
            ("券商APP新增担保品查询功能", ""),
        ]:
            with self.subTest(title=title):
                self.assertFalse(routine_reason(item(title, detail)))
        self.assertTrue(routine_reason(item("重要公告", "谨防冒充本公司员工进行非法荐股")))
        self.assertTrue(routine_reason(item(EXAMPLES[0], "尚未上线预警系统")))
        self.assertTrue(routine_reason(item(EXAMPLES[2], "假冒平台推出智能投顾服务")))

    def test_exclude_before_workbench_counts_and_export(self):
        rows = [item(t) for t in EXAMPLES] + [item("中信证券上线两融预警系统")]
        today = date(2026,12,18)
        for selected in (False, True):
            result = research(rows, {}, broker._aihot_cn_date, today, days=1, q="", domain="",
                              technology="", step="", org="", cases=False, page=1, selected=selected)
            self.assertEqual(result["total"], 1)
            self.assertEqual(result["cases"], 1)
            self.assertEqual(len(result["briefing"]["highlights"]), 1)
            self.assertEqual(result["matrix"]["客户服务"]["融资融券"], 1)
        profile, flagged = institution_profile(rows, {}, broker._aihot_cn_date, today, "review")
        self.assertEqual(len(flagged), 3)
        self.assertEqual(len(profile["highlights"]), 1)

    def test_pool_keeps_unfeatured_review_copy(self):
        raw = item(EXAMPLES[0])
        with patch.object(broker, "_require_aihot"), patch.object(broker, "_home_page",
                return_value={"items": [raw], "total": 1}):
            row = broker.broker_pool("all", "", "", "", "", "time", "time", "", 1)["items"][0]
        self.assertFalse(row["selected"])
        self.assertIsNone(row["priority"])
        self.assertTrue(row["noise"])
        self.assertTrue(raw["selected"])

    def test_timeline_skips_filtered_page_keeps_cursor(self):
        pages = [{"cards": [{"item": item(t)} for t in EXAMPLES], "nextCursor": "b"},
                 {"cards": [{"item": item("信用账户展期流程升级")}], "nextCursor": "c"}]
        with patch.object(broker, "_require_aihot"), patch.object(broker, "get_json", side_effect=pages) as fetch:
            result = broker.broker_timeline("all", "", "", "", "", "time", 40, "")
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(result["nextCursor"], "c")
        self.assertEqual(result["cards"][0]["item"]["title"], "信用账户展期流程升级")
