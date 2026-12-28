from datetime import date
from unittest import TestCase
from unittest.mock import patch

from app.peer_research import research
from app.routers import broker


def article(key, **extra):
    return dict({"id": key, "title": "中信证券与华泰证券上线两融合约智能展期",
                 "summary": "财富管理 APP 增加 AI 客服", "source": "测试",
                 "tags": [], "businessLine": "margin", "category": "margin",
                 "publishedAt": "2026-01-01T16:00:00Z"}, **extra)


def run_query(rows, **overrides):
    options = dict(days=1, domain="", technology="", step="", org="", q="", cases=False, page=1)
    return research(rows, broker._TOPIC_META, broker._aihot_cn_date, date(2026, 1, 2),
                    **dict(options, **overrides))


class ResearchTests(TestCase):
    def test_reposts_across_days_before_ranking_and_briefing(self):
        summary = ("信用账户新增合约展期入口，客户可批量勾选到期合约，查看展期后的到期日期，"
                   "提交申请前可进行风险测算，提交后可以在业务办理记录中追踪进度。")
        first = article("first", summary=summary, publishedAt="2026-01-01T03:00:00Z",
                        tags=["客户服务"])
        again = dict(first, id="again", publishedAt="2026-01-02T02:00:00Z")
        result = run_query([again, first], days=2)
        self.assertEqual([r["id"] for r in result["items"]], ["first"])
        self.assertEqual(result["matrix"]["客户服务"]["融资融券"], 1)
        self.assertEqual(len(result["briefing"]["highlights"]), 1)
        self.assertTrue(all(n == 1 for _, n in result["orgs"]))
        self.assertEqual(run_query([again, first])["total"], 1)
        again["selected"] = True
        self.assertEqual(run_query([first, again], days=2)["items"][0]["id"], "again")
        self.assertEqual(run_query([first, again], days=2, selected=True)["total"], 1)
        for change in (dict(source="其他机构"), dict(summary=summary+"已支持撤回申请。")):
            self.assertEqual(run_query([first, dict(again, **change)], days=2)["total"], 2)
        self.assertEqual(run_query([article("a"), article("b")])["total"], 2)

    def test_consensus_before_counts_and_ranking(self):
        pool = [article("a"), article("b"), article("c")]
        signals = {("a", "margin"): {"consensus": "useful"},
                   ("b", "margin"): {"consensus": "irrelevant"},
                   ("c", "margin"): {"suggested": "wealth"}}
        result = run_query(pool, signals=signals)
        self.assertEqual((result["total"], result["cases"], result["margin"]), (2, 2, 1))
        self.assertEqual([r["id"] for r in result["items"]], ["a", "c"])
        self.assertEqual(result["items"][1]["domains"], ["财富管理"])
        self.assertTrue(all(n == 2 for _, n in result["orgs"]))
        self.assertEqual(run_query(pool)["margin"], 3)
        self.assertNotIn("domains", pool[0])

    def test_candidate_needs_direct_evidence(self):
        for title in ("活动上线，介绍展期", "尚未上线自助展期", "发布展期操作指南", "推出自助展期教程", "建议新增额度申请", "冒充券商上线还款系统", "上线会员活动"):
            row = article("a", title=title, summary="展期", tags=["预警"], reason="建议上线展期")
            self.assertEqual(run_query([row])["cases"], 0, title)
        row = run_query([article("a", title="上线自助展期")])["items"][0]
        self.assertTrue(row["practice"])
        self.assertEqual(row["evidence"], "上线自助展期")

    def test_terminal_credit_cases_require_activity_in_the_same_clause(self):
        def terminal(key, title):
            return article(key, title=title, summary="", category="fintech", businessLine="terminal",
                           tags=["金融科技"], selected=False)
        rows = [terminal(str(i), t) for i, t in enumerate([
            "华泰证券信用交易新增持仓股管理", "中信证券两融数据查询功能上线",
            "中信证券信用交易支持担保品批量操作", "信用账户增加负债汇总查询",
            "中信证券即将上线两融资金可取金额测算", "中信证券信用交易新增授信额度申请",
        ])]
        result = run_query(rows, cases=True, domain="融资融券")
        self.assertEqual((result["cases"], result["fintech"]), (6, 6))
        self.assertTrue(all(r["steps"] and not r["selected"] for r in result["items"]))
        self.assertEqual(result["briefing"]["stages"]["预告待核实"], 1)
        self.assertEqual(run_query(rows, cases=True, selected=True)["total"], 0)
        self.assertEqual(run_query(rows, cases=True, domain="融资融券",
                                   signals={("0", "terminal"): {"suggested": "wealth"}})["cases"], 5)
        for title in ("银行信用卡新增额度申请", "两融数据查询操作指南", "尚未支持信用持仓盈亏查询",
                      "两融业务暂不支持批量撤单", "两融业务优化 2、普通持仓新增盈亏查询",
                      "两融业务。普通交易支持批量操作", "信用账户已停止提供自助展期功能",
                      "【信用交易】系统维护 【普通账户】新增持仓股管理",
                      "信用账户未增加持仓股管理", "两融业务 -普通交易新增批量操作"):
            self.assertEqual(run_query([terminal("x", title)], domain="融资融券", cases=True)["cases"],
                             0, title)

    def test_detailed_credit_actions_take_priority_over_generic_updates(self):
        text = "新版上线投顾工作台。" + "资讯" * 90 + "信用账户支持担保品批量操作"
        row = run_query([article("x", title=text, summary="")], cases=True)["items"][0]
        self.assertIn("信用账户支持担保品批量操作", row["evidence"])
        self.assertIn(row["evidence"], text)
        self.assertEqual(row["steps"][0], "风险管理")

    def test_cross_domain_and_dedup(self):
        result = run_query([article("1"), article("1")], cases=True, step="合约与交易",
                           technology="人工智能", org="华泰证券", domain="金融科技")
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["items"][0]["domains"], ["融资融券", "财富管理", "金融科技"])
        self.assertEqual(result["items"][0]["orgs"], ["中信证券", "华泰证券"])
        self.assertEqual(result["cases"], 1)

    def test_dates_and_negative_match(self):
        rows = [article("a", publishedAt="2026-01-01T15:59:59Z"),
                article("b", publishedAt="2026-01-03T01:00:00Z"),
                article("c", title="两融余额日报", summary="数据", tags=[])]
        self.assertEqual(run_query(rows)["total"], 1)
        self.assertEqual(run_query(rows, cases=True)["total"], 0)
        self.assertEqual(run_query(rows, domain="金融科技")["total"], 0)

    def test_paginate_after_filtering(self):
        result = run_query([article(str(i)) for i in range(13)], q="展期", page=2)
        self.assertEqual(result["pages"], 2)
        self.assertEqual(len(result["items"]), 1)

    def test_briefing_uses_filtered_pool_not_page_or_duplicate_mentions(self):
        rows = [article(str(i)) for i in range(14)]
        rows.extend([article("0"), article("other", title="数据日报", summary="")])
        a = run_query(rows, domain="财富管理")
        b = run_query(rows, domain="财富管理", page=2)
        self.assertEqual(a["briefing"], b["briefing"])
        self.assertEqual(b["briefing"]["wealth"], 14)
        self.assertEqual(b["briefing"]["steps"]["合约与交易"], 14)
        self.assertEqual(b["briefing"]["stages"], {"进展待核实": 14})
        picks = b["briefing"]["highlights"]
        self.assertEqual(len(set(r["id"] for r in picks)), len(picks))
        self.assertEqual(run_query(rows, q="missing")["briefing"]["highlights"], [])

    def test_briefing_prioritizes_margin_and_flags_previews(self):
        rows = [article("wealth", title="财富管理推出交易系统", businessLine="wealth",
                        category="wealth", summary="", selected=True),
                article("trial", title="两融试点展期", summary=""),
                article("plan", title="两融拟推出展期", summary="", selected=True)]
        info = run_query(rows)["briefing"]
        self.assertEqual(info["highlights"][0]["id"], "plan")
        self.assertEqual(info["highlights"][0]["stage"], "预告待核实")
        self.assertEqual(info["stages"]["试点或灰度"], 1)

    def test_votes_only_read_for_current_beijing_window(self):
        from types import SimpleNamespace
        request = SimpleNamespace(state=SimpleNamespace())
        rows = [article("now"), article("old", publishedAt="2026-01-01T15:59:59Z")]
        with patch.object(broker, "_require_aihot"), patch.object(
                broker, "_pool_all", return_value=rows), patch.object(
                broker, "_cn_today", return_value=date(2026, 1, 2)), patch.object(
                broker.broker_feedback, "research_signals", return_value={}) as votes:
            result = broker.peer_research(1, "", "", "", "", "", "", False, False, 1, request)
        votes.assert_called_once_with(rows[:1])
        self.assertEqual(result["total"], 1)
        self.assertGreaterEqual(request.state.window_ms, 0)

    def test_original_only_when_requested(self):
        with patch.object(broker, "_require_aihot"), patch.object(broker, "_pool_all", return_value=[article("a")]), \
                patch.object(broker, "get_json", return_value={"links": {"original": "https://example.org"}}):
            self.assertEqual(broker.research_evidence("a")["url"], "https://example.org")

    def test_explicit_views_and_provisional_stages(self):
        rows = [article("one", tags=["融资融券", "金融科技", "内部赋能", "客户服务"],
                        title="中信证券即将上线合约展期工作台", selected=True),
                article("two", title="例行系统维护公告", tags=["内部赋能"])]
        result = run_query(rows, view="客户服务", domain="金融科技", selected=True)
        self.assertEqual(result["matrix"]["内部赋能"]["融资融券"], 1)
        self.assertEqual(result["matrix"]["客户服务"]["财富管理"], 0)
        self.assertEqual(result["items"][0]["stage"], "预告待核实")
        self.assertEqual(run_query(rows, cases=True)["total"], 1)
        self.assertEqual(run_query([article("three")], view="内部赋能")["total"], 0)

    def test_margin_activity_across_pages_matches_drilldown(self):
        rows = [article(str(i)) for i in range(14)]
        rows.extend([rows[0], article("x", title="中信证券发布两融余额日报",summary="")])
        result = run_query(rows, page=2)
        self.assertEqual(len(result["comparison"]), 2)
        for org in result["comparison"]:
            self.assertEqual(org["total"], 14)
            for step, n in org["steps"].items():
                self.assertEqual(n, run_query(rows, org=org["org"], step=step,
                                              domain="融资融券", cases=True)["total"])
        self.assertEqual(run_query(rows, q="不存在")["comparison"], [])

    def test_bulletin_is_visible_but_not_a_case(self):
        row = article("x",title="中信证券发布个股融资净买入100万元", summary="合约数据")
        result = run_query([row])
        self.assertEqual(result["items"][0]["excluded"], "个股两融交易播报")
        self.assertEqual(result["cases"], 0)
