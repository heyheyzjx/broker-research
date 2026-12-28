"""公开操作只作原文线索。版本、产品、账户和证据的边界不能被放宽。"""
from datetime import datetime
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.app_features import (_model_features, _valid_features, feature_catalog_map,
                              feature_matrix, feature_timeline, note_matches, section_keys,
                              store_evidence)
from app.app_wechat import evidence
from app.models import AppFeature, AppVersion, Base
from app.practices import _disclosures
from app.release_notes import current_notes, mixed
from app.routers.app_archive import TOPICS, disclosure


EXAMPLES = [
    ("margin_beijing", "market", "beijing", "支持北交所融资融券业务"),
    ("margin_after_hours", "market", "after_hours", "信用交易支持科创板盘后委托"),
    ("margin_block", "market", "block", "新增信用账户大宗交易"),
    ("margin_special", "special", "special", "信用交易新增专项融资买入功能"),
    ("margin_coupon", "fees", "coupon", "信用交易支持利息券发放核销"),
    ("margin_suitability", "credit", "suitability", "信用交易增加适当性匹配"),
    ("margin_entry", "entry", "order_settings", "两融委托增加数量步长设置"),
    ("margin_fills", "fills", "fills", "信用历史成交支持2009年以来数据"),
    ("margin_bank", "bank", "bank_transfer", "信用银证转账增加流水汇总"),
    ("margin_subscription", "subscription", "subscription", "两融账户支持预约打新"),
    ("margin_conversion", "conversion", "conversion", "信用账户新增可转债转股、回售业务操作"),
    ("margin_service", "service", "service", "融资融券新增指纹、人脸登录功能"),
]


OTHER_ACTIONS = {
    "trade_fast": "新增闪电下单功能",
    "trade_batch": "普通交易支持批量撤单",
    "account_transfer": "银证转账增加失败原因显示",
    "account_risk": "新增风险测评过期提醒",
    "account_online": "新增北交所权限开通活体识别",
    "account_report": "新增普通交易账户分析功能",
    "account_pnl": "持仓增加当日盈亏明细",
    "account_notice": "支持持仓提醒与个股行情预警",
    "wealth_invest": "基金定投新增银行卡扣款功能",
    "wealth_combo": "新增基金投顾组合转换",
    "wealth_contact": "优化投顾问答和客户经理联系入口",
    "terminal_search": "上线智能搜索功能",
    "trade_split": "普通交易新增拆单功能",
    "ai_watch": "新增AI盯盘与自选股异动提醒",
    "ai_screen": "AI选股新增热门问句和条件选股",
    "ai_service": "开户系统新增智能客服",
}


class CreditActions(TestCase):
    def test_same_action_in_archive_matrix_and_research(self):
        for feature, scene, topic, sentence in EXAMPLES:
            with self.subTest(sentence=sentence):
                self.assertIn(feature, section_keys(sentence))
                self.assertIn(scene, dict(_disclosures(sentence, "1.0"))[sentence])
                self.assertEqual(disclosure(sentence, TOPICS[topic][1]), (sentence, ""))
                post = "手机端新增操作：" + sentence
                found, pending = evidence(("key", "示例证券", []), [("body", post)])
                self.assertEqual(found[feature], ("body", post, False))
                self.assertFalse(pending)

    def test_no_generic_change_other_account_or_anticipated_feature(self):
        for quote in [
            "新增北交所融资融券标志", "新增两融模拟炒股", "支持普通账户盘后定价交易",
            "信用交易升级，新增普通账户利息券功能", "北交所信用交易行情展示优化",
            "信用交易新增大宗交易数据", "专项债融资业务优化", "新增信用债大宗交易",
            "两融专区尚未支持大宗交易", "两融交易优化，基金账户新增适当性校验",
            "信用债新增转股回售委托", "普通账户新增预约打新", "新增信用卡转账流水查询",
            "融资融券上线新功能，普通交易支持一键申购新股", "两融优化，普通账户支持成交信息汇总",
            "两融交易升级，期权增加转账流水查询", "两融优化，个股支持转股回售",
            "信用交易体验优化，理财产品新增历史成交查询", "两融账户，基金账户新增成交明细查询",
            "新增成交信息汇总，两融优化", "两融交易增加行情，基金账户可查转账流水查询",
            "新增融资融券模拟交易历史成交", "信用账户拟新增预约打新",
            "两融信用账户尚未支持一键申购新股", "非信用账户新增一键申购新股",
            "信用账户预计年底支持转股回售", "两融暂未支持担保品划转", "两融体验优化",
            "信用交易内测新增撤单并卖出", "两融批量交易尚未上线", "信用交易曾支持预约打新，现已下线",
        ]:
            with self.subTest(quote=quote):
                self.assertFalse([k for k in section_keys(quote) if k.startswith("margin_")])
                hits, _ = evidence(("key", "示例证券", []), [("body", "手机端" + quote)])
                self.assertFalse([k for k in hits if k.startswith("margin_")])

    def test_other_business_examples_do_not_prove_margin_capability(self):
        from app.practices import _references
        for key, quote in OTHER_ACTIONS.items():
            with self.subTest(quote=quote):
                self.assertIn(key, section_keys(quote))
                self.assertFalse(any(k.startswith("margin_") for k in section_keys(quote)))
                self.assertEqual(_disclosures(quote, "1.0"), ((quote, ()),))
                examples = list(_references(quote, dict(kind="app", stage="版本记录")))
                self.assertTrue(examples and all(row["reference"] for row in examples))
        for quote in ["新增筹码分布算法", "行情计算优化", "新增期权自动拆单", "提升AI产品体验",
                      "试点AI选股", "智能客服即将上线", "淮安营业部新增智能投教"]:
            self.assertFalse(set(OTHER_ACTIONS).intersection(section_keys(quote)))

    def test_specific_operations_require_credit_scope(self):
        for quote, feature in [
            ("两融批量合约还款修改", "margin_repay"), ("信用交易合约还款流程修改", "margin_repay"), ("两融持仓新增个股交易明细", "margin_fills"),
            ("新增支持信用账户买卖页面自定义下单仓位", "margin_entry"),
            ("信用账户支持成本修改", "margin_positions"), ("两融新增速算器入口", "margin_calculator"),
            ("信用交易支持利息券发放核销", "margin_coupon"), ("支持两融债转股", "margin_conversion"),
            ("新增信用集中度查询菜单", "margin_risk"), ("信用持仓新增折算率字段上线", "margin_collateral"),
        ]:
            self.assertIn(feature, section_keys(quote), quote)
        for quote in ["普通账户增加信用债行情", "期权账户新增批量合约还款",
                      "负债变动流水模块增加按时间搜索功能", "大单拆单支持普通交易", "新增适当性匹配"]:
            self.assertFalse(any(k.startswith("margin_") for k in section_keys(quote)), quote)

    def test_release_heading_and_disclaimer(self):
        text = "【某券商V4.0，焕新升级】 两融账户新增预约打新"
        self.assertEqual(current_notes(text, "4.01"), "")
        self.assertTrue(mixed(text, "4.01"))
        self.assertFalse(mixed(text, "V4.0"))
        self.assertEqual(note_matches(text, "4.01"), ())
        self.assertEqual(_disclosures(text, "4.01"), ())
        self.assertEqual(disclosure(text, TOPICS["subscription"][1], "4.01"), ("", ""))
        self.assertTrue(note_matches(text, "4.0"))
        self.assertTrue(note_matches("【兼容iOS V18.0】两融账户新增预约打新", "4.01"))
        self.assertFalse(mixed("适配系统V3.0，支持转股回售", "1.0"))
        self.assertEqual(current_notes("v2.01 支持两融预约打新", "2.1"), "")
        self.assertEqual(current_notes("v2.1 新增成交汇总 v1.1 新增预约打新", "2.1"), "新增成交汇总")
        self.assertEqual(current_notes("新增成交汇总。往期版本：新增预约打新", "2.1"), "新增成交汇总。")

    def test_rule_only_disclosures_do_not_expand_prompt_or_accept_unverified_model_keys(self):
        catalog = feature_catalog_map()
        self.assertEqual({k for k, item in catalog.items() if item.get("rule_only")}, {r[0] for r in EXAMPLES} | set(OTHER_ACTIONS) | {"margin_vote"})
        notes = "两融账户新增预约打新。模拟交易支持两融担保品划转。"
        row = SimpleNamespace(notes=notes, raw_payload={}, app_name="示例终端", broker="示例证券", version="1.0")
        with patch("app.app_features.httpx.post") as post:
            post.return_value.json.return_value = {"choices": [{"message": {"content": "[]"}}]}
            _model_features(row, catalog)
            prompt = post.call_args.kwargs["json"]["messages"][0]["content"]
        self.assertIn("margin_smart", prompt)
        self.assertNotIn("margin_subscription", prompt)
        self.assertNotIn("margin_vote", prompt)
        for name in OTHER_ACTIONS:
            self.assertNotIn(name, prompt)
        self.assertFalse(store_evidence(row, "两融担保品划转"))
        self.assertEqual(_valid_features([
            dict(feature_key="margin_subscription", evidence="两融账户新增预约打新"),
            dict(feature_key="margin_collateral", evidence="两融担保品划转"),
        ], row, catalog), [])

    def test_cannot_confirm_margin_using_a_different_account_or_bullet(self):
        raw = [{"feature_key": "margin_smart", "evidence": "新增条件单"}]
        for text in ("普通账户新增条件单", "两融服务升级，普通账户新增条件单", "两融服务升级\n新增条件单",
                     "【信用交易】模拟交易新增条件单", "非信用账户新增条件单"):
            row = SimpleNamespace(raw_payload={}, notes=text, version="2.0")
            self.assertFalse(_valid_features(raw, row, feature_catalog_map()))
        row.notes = "普通交易新增止损单。两融新增条件单"
        self.assertEqual(len(_valid_features(raw, row, feature_catalog_map())), 1)

    def test_no_backfill_or_model_and_no_double_count_on_old_key(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        with Session(engine) as db, patch("app.app_features.httpx.post") as post:
            for key in ("app-cc", "legacy:cc"):
                db.add(AppVersion(app_key=key, app_name="长城炼金术" if key=="app-cc" else "长城证券",
                                  broker="长城证券", store="app_store", platform="ios", version="5.22.0",
                                  store_app_id="801000001" if key=="app-cc" else None,
                                  external_version_id="5.22.0", published_at=datetime(2026, 12, 20),
                                  url="https://apps.apple.com/cn/app/id801000001?v=5.22.0",
                                  notes="。".join(r[3] for r in EXAMPLES)))
            db.commit()
            matrix = feature_matrix(db, app_keys=["app-cc"], compact=True, days=0)
            self.assertEqual(matrix["feature_count"], 0)
            by_key = {row["feature_key"]: row for row in matrix["store_hints"]}
            for key, _, _, quote in EXAMPLES:
                self.assertEqual(by_key[key]["quote"], quote)
                self.assertEqual(by_key[key].get("release_count", 1), 1)
                result = feature_timeline(db, days=0, feature_key=key, app_key="app-cc")
                self.assertEqual(result["store_total"], 1)
                self.assertEqual(result["store_hints"][0]["quote"], quote)
            self.assertEqual(db.query(AppFeature).count(), 0)
            post.assert_not_called()

class ScopedStoreActions(TestCase):
    def test_disclosure_binds_action_to_its_own_feature(self):
        from app.credit_language import ARCHIVE_ACTIONS, STORE_ACTIONS
        tests = [
            ("【两融账户自动拆单】自动识别资金属性", "margin_smart", "orders"),
            ("信用业务增加定价买入、定价卖出、止盈止损功能", "margin_smart", "orders"),
            ("信用闪电交易场内基金支持市价委托", "margin_smart", "orders"),
            ("【ETF组合融资批量买入】设定金额与比例", "margin_smart", "orders"),
            ("融资买入支持金额下单", "margin_entry", "order_settings"),
            ("优化两融撤单功能", "margin_entry", "order_settings"),
            ("两融买卖页面焕新，新增买卖参数设置", "margin_entry", "order_settings"),
            ("新增两融独立登录入口", "margin_service", "service"),
            ("日K线增加展示两融账户交易的BST点标识", "margin_fills", "fills"),
            ("【两融】合约信息整合展示，合约查询更便捷", "margin_contract", "contract"),
            ("融资合约、融券负债、可融券源集中展示", "margin_transfer", "lending"),
            ("新增两融持仓行情专区", "margin_positions", "positions"),
            ("信用资产页面加入手续费显示", "margin_rate", "rates"),
            ("两融授信额度申请由500万元调整为1000万元", "margin_credit", "credit"),
            ("信用交易登录后弹出风险揭示弹窗", "margin_risk", "warning"),
            ("信用交易的“新股申购”里增加债券申购菜单", "margin_subscription", "subscription"),
            ("优化北交所两融市价委托", "margin_beijing", "beijing"),
            ("新增融资融券北交所大宗交易", "margin_block", "block"),
        ]
        self.assertEqual({key for _,key,_ in tests},set(STORE_ACTIONS))
        self.assertEqual({topic for _,_,topic in tests},set(ARCHIVE_ACTIONS))
        for quote, key, topic in tests:
            with self.subTest(quote=quote):
                self.assertIn(key, section_keys(quote))
                self.assertIn(quote, dict(_disclosures(quote, "1.0")))
                self.assertEqual(disclosure(quote, TOPICS[topic][1],action_rule=ARCHIVE_ACTIONS[topic]),(quote,""))
                self.assertEqual(note_matches("v3.0 体验优化 v2.0 "+quote, "3.0"), ())
                for prefix in ("预计上线", "下线", "不支持", "模拟交易", "内测", "计划", "已取消"):
                    self.assertNotIn(key, section_keys(prefix+quote), prefix)
        mixed = "支持指纹多账户登录普通交易、融资融券、股票期权"
        self.assertIn("margin_service", section_keys(mixed))
        self.assertIn("其他业务", disclosure(mixed, TOPICS["service"][1],action_rule=ARCHIVE_ACTIONS["service"])[1])
        self.assertEqual(set(section_keys("两融首页总览持仓负债盈亏")),{"margin_contract", "margin_positions"})

    def test_no_marketing_or_neighbouring_account_proof(self):
        for text in [
            "新增北交所融资融券标志", "两融行情展示优化", "两融UI改版", "两融功能优化",
            "支持指纹多账户登录普通交易，融资融券另附说明", "首页新增风险揭示弹窗",
            "信用卡登录后弹出风险揭示弹窗", "新增融资融券北交所大宗交易行情",
            "两融首页更新，普通交易支持自动拆单", "支持普通交易按金额下单", "北交所两融市价委托功能解读",
            "投教公告：优化北交所两融市价委托", "融资买入支持金额下单操作指南", "新增两融独立登录入口演示",
            "信用交易退出登录，期权登录后弹出风险揭示弹窗", "新增融资融券北交所大宗交易公告",
            "信用业务增加体验说明", "融资融券登录入口更新预告", "【信用交易】撤销两融账户自动拆单",
        ]:
            self.assertFalse([k for k in section_keys(text) if k.startswith("margin_")], text)

    def test_other_store_actions_stay_outside_wechat_and_credit(self):
        from app.app_wechat import RULES
        from app.credit_language import REFERENCE_PATTERNS, STORE_RULES
        from app.practices import _references
        self.assertTrue(set(REFERENCE_PATTERNS).isdisjoint(RULES))
        self.assertEqual(set(REFERENCE_PATTERNS) | set(RULES), set(STORE_RULES))
        self.assertEqual(sum(not r.get("rule_only") for r in feature_catalog_map().values()),20)
        self.assertEqual(len(REFERENCE_PATTERNS),12)
        for key in REFERENCE_PATTERNS:
            quote = OTHER_ACTIONS[key]
            self.assertNotIn(key,section_keys("信用交易新增"+quote))
            self.assertNotIn(key,section_keys("尚未支持"+quote))
            self.assertNotIn(key,section_keys("预告"+quote))
            self.assertNotIn(key,section_keys("模拟交易"+quote))
            found, pending = evidence(("key","示例证券",[]),[("body", "APP 新增"+quote)])
            self.assertNotIn(key, found)
            self.assertNotIn(key, pending)
        for quote in ("银证转账功能优化", "风险提示文案更新", "基础交易优化", "支持证券买卖",
                      "新增普通交易", "新增签约公告", "更新产品介绍"):
            self.assertFalse(set(REFERENCE_PATTERNS).intersection(section_keys(quote)), quote)
        records = list(_references("账户分析新增收益日历",dict(kind="app",stage="版本说明")))
        self.assertEqual([r["scene"] for r in records],["position"])
        self.assertTrue(records[0]["reference"])
        self.assertEqual(list(_references("信用账户分析新增收益日历",dict(kind="app",stage="版本说明"))),[])
