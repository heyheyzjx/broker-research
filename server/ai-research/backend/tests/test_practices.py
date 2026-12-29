"""用虚构新闻验证证据、授权和缓存隔离，禁止联网或调用模型。"""
from datetime import date, datetime
from unittest import TestCase
from unittest.mock import patch
from contextlib import ExitStack
import json

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import sessionmaker

from app import peer_research
from app.app_identity import catalog
from app.aihot_client import AIHOTUpstreamError
from app.broker_relevance import review_item
from app.main import app
from app.models import AppVersion
from app.practices import app_evidence, comparison, news_evidence, practice_changes, release_evidence
from app.routers import broker


TODAY = date(2026, 12, 26)


def article(i, title, **extra):
    return dict({"id": str(i), "title": title, "summary": "", "source": "证券时报",
                 "tags": [], "businessLine": "margin", "category": "margin",
                 "publishedAt": "2026-12-25T16:00:00Z"}, **extra)


def pool_of(rows):
    with patch.object(broker, "_POOL_CACHE", {}), patch.object(
            broker, "_aihot_pool_items", return_value=(None, [dict(r, source={"name": r["source"]}) for r in rows])):
        return broker._load_pool()


def news(rows, signals=None):
    items = news_evidence(rows, broker._TOPIC_META, broker._aihot_cn_date, TODAY, 30, signals or {})
    return comparison(items, TODAY, None, {})["records"]


class NewsTests(TestCase):
    def test_equivalent_credit_steps_keep_their_own_words_on_both_channels(self):
        meta = dict(kind="app", version="1", broker=catalog()[0]["broker"], app_key="sample", stage="版本说明")
        for scene, label, left, right in [
            ("credit", "开通", "信用账户支持线上开户", "新增线上开通两融"),
            ("credit", "调额", "两融支持额度调整", "两融新增提额申请"),
            ("collateral", "转入", "两融支持担保品划入", "信用账户新增担保证券转入"),
            ("collateral", "转出", "两融支持担保品划出", "信用账户新增担保证券转出"),
            ("order", "条件单", "信用账户支持触发委托", "两融新增条件委托"),
            ("order", "批量委托", "普通账户和信用账户均支持批量委托", "信用账户、普通账户同时支持批量下单"),
            ("order", "委托拆分", "信用交易新增委托拆分", "两融新增自动拆单"),
            ("position", "持仓明细", "两融支持查询持仓", "两融新增持仓明细"),
            ("debt", "负债查询", "信用账户新增负债查询", "信用交易支持查询负债"),
            ("extension", "自助办理", "两融新增自助展期", "信用交易支持线上申请合约续期"),
            ("extension", "批量展期", "信用账户支持批量合约续约", "两融新增批量展期"),
            ("repay", "买券还券", "两融支持买券还券", "信用账户新增买入还券"),
            ("repay", "现金还款", "两融支持直接还款", "信用交易新增现金还款"),
            ("risk", "追保", "两融支持追保通知", "信用账户新增追加保证金提醒"),
            ("risk", "到期提醒", "信用账户新增到期通知", "两融新增合约到期提醒"),
        ]:
            for quote in (left, right):
                with self.subTest(quote=quote):
                    item = article(1, meta["broker"] + quote)
                    for records, original in [(news([item]), item["title"]), (release_evidence(quote, meta), quote)]:
                        matching = [r for r in records if r["scene"] == scene and label in r["mentions"]]
                        self.assertEqual([r["quote"] for r in matching], [original])
                        if "普通账户" in quote:
                            self.assertIn("普通账户", matching[0]["audience"])
                    body = dict(zhKind="original", zh="<p>" + item["title"] + "</p>")
                    self.assertIn(item["title"], peer_research.verified_quotes(item, body, practice_changes))

    def test_no_action_from_descriptions_questions_negation_or_another_account(self):
        meta = dict(kind="app", version="1", broker=catalog()[0]["broker"], app_key="sample", stage="版本说明")
        for quote in [
            "APP 介绍：新增两融批量还款", "应用简介。信用交易支持批量展期", "两融开通条件", "两融支持合约展期吗？",
            "信用账户支持批量下单？", "信用账户新增条件单，暂未开放", "两融暂缓推出合约续期",
            "信用账户不允许批量下单", "两融未计划新增自助展期", "两融曾经支持合约展期",
            "信用账户新增批量展期记录查询", "信用账户现支持批量撤单查询", "两融批量委托记录支持导出",
            "信用账户优化，普通账户新增条件委托", "普通账户新增批量下单，信用账户仅优化展示",
            "信用卡新增直接还款", "期权账户支持合约续期", "模拟两融新增批量展期", "两融公告解读：新增批量展期"
        ]:
            with self.subTest(quote=quote):
                self.assertFalse([r for r in news([article(1, meta["broker"] + quote)]) if not r["reference"]])
                self.assertFalse([r for r in release_evidence(quote, meta) if not r["reference"]])
        self.assertFalse(news([article(1, meta["broker"] + "调整交易入口", summary="产品简介。两融支持批量下单")]))
        self.assertFalse(news([article(1, meta["broker"] + "两融支持调额")], {("1", "margin"): {"suggested":"wealth"}}))

    def test_scope_reprints_and_discovery_dates_are_kept_until_after_period_selection(self):
        issuer = catalog()[0]["broker"]
        summary = "两融新增批量展期，仅限部分客户。" + "这是同题转载的合成公开摘要。" * 5
        items = [
            article(1, issuer + "试点信用交易", summary=summary, discoveredAt="2026-12-25T17:00:00Z"),
            article(2, issuer + "试点信用交易", summary=summary, publishedAt="2026-12-15T04:00:00Z"),
            article(3, issuer + "试点信用交易", summary=summary, source="公开示例"),
            article(4, issuer + "试点信用交易", summary=summary + "另有调整"),
            article(5, issuer + "两融即将上线批量下单"),
            article(6, issuer + "两融仅向白名单客户开放批量委托"),
            article(7, issuer + "两融拟向部分客户开放批量委托"),
            article(8, issuer + "信用账户新增合约续期，限于专业投资者"),
        ]
        found = {r["id"]:r for r in news(pool_of(items))}
        self.assertEqual(len(found), 8)
        self.assertEqual(found["1"]["day"], "2026-12-26")
        self.assertEqual(found["1"]["collected"], "2026-12-26")
        self.assertEqual(found["2"]["day"], "2026-12-15")
        self.assertEqual(found["2"]["collected"], "")
        self.assertEqual({found[i]["report"] for i in ("1","2","3")}, {found["1"]["report"]})
        self.assertNotEqual(found["1"]["report"], found["4"]["report"])
        self.assertEqual(found["1"]["audience"], "仅限部分客户")
        self.assertEqual(found["1"]["stage"], "试点或灰度")
        self.assertEqual(found["5"]["stage"], "预告待核实")
        self.assertEqual(found["6"]["stage"], "范围受限")
        self.assertEqual(found["7"]["stage"], "预告待核实")
        self.assertEqual(found["8"]["audience"], "限于专业投资者")

    def test_batch_orders_align_across_periods_without_promoting_other_operations(self):
        meta = dict(kind="app", version="4.9", broker="国金证券", app_key="sample", stage="版本说明")

        def operations(rows):
            return [item for row in rows if row["scene"] == "order" and not row["reference"]
                    for item in row["mentions"]]

        for phrase, expected in [
            ("两融新增批量下单功能", ["批量委托"]),
            ("信用交易新增批量委托功能", ["批量委托"]),
            ("两融交易新增批量下单入口", ["批量委托"]),
            ("信用交易批量下单功能优化", ["批量委托"]),
            ("两融新增批量撤单功能", ["批量撤单"]),
            ("信用交易新增批量买入功能", ["批量买卖"]),
            ("普通交易新增批量下单功能", []),
            ("两融优化，普通账户新增批量委托", []),
            ("两融新增普通账户批量下单功能", []),
            ("两融新增批量委托记录查询", []),
            ("信用交易新增批量委托撤销功能", []),
            ("两融尚未上线批量下单", []),
            ("信用账户不支持批量委托", []),
            ("两融批量下单操作指南", []),
        ]:
            with self.subTest(phrase=phrase):
                self.assertEqual(operations(news([article(1, "国金证券" + phrase)])), expected)
                self.assertEqual(operations(release_evidence(phrase, meta)), expected)

        planned = "两融将上线批量委托功能"
        self.assertEqual(news([article(1, "国金证券" + planned)])[0]["stage"], "预告待核实")
        self.assertFalse(operations(release_evidence(planned, meta)))

    def test_separates_same_article_scenarios_and_refuses_ambiguous_organization(self):
        rows = [
            article(1, "甬兴证券新增两融合约批量展期", summary="两融新增批量撤单功能。两融新增批量撤单功能。"),
            article(2, "中信证券和华泰证券推出两融自助展期"),
            article(3, "两融新增担保品查询", source="甬兴证券融资融券"),
            article(4, "两融新增批量展期", source="证券时报", tags=["甬兴证券"]),
            article(5, "华泰证券上线两融自助展期", source="中信证券融资融券"),
            article(6, "国泰海通证券新增两融合约批量展期"),
        ]
        result = news(rows)
        self.assertEqual([(r["id"], r["broker"], r["scene"]) for r in result],
                         [("1", "甬兴证券", "extension"), ("1", "甬兴证券", "order"),
                          ("3", "甬兴证券", "collateral"), ("6", "国泰海通", "extension")])
        self.assertTrue(all(r["day"] == "2026-12-26" for r in result))
        self.assertEqual([r["provenance"] for r in result[:2]], ["title", "summary"])
        self.assertIn("批量展期", result[0]["mentions"])
        self.assertNotIn("批量展期", result[1]["mentions"])

    def test_observed_product_requires_terminal_marker_and_distinguishes_media(self):
        from app.practices import _organization
        def issuer(title, source="证券时报", summary=""):
            return _organization(dict(title=title, source=source, evidence="", summary=summary))
        from app.observed_apps import archive_directory
        from app.app_identity import catalog
        for product in (*catalog(), *archive_directory().values()):
            self.assertEqual(issuer(product["app_name"]+" APP 新增两融合约查询"), product["broker"])
        self.assertIsNone(issuer("小方提出新增两融展期功能"))
        self.assertIsNone(issuer("小方Apple账户查询"))
        self.assertEqual(issuer("甬兴涨停宝 APP 新增信用持仓查询"), "甬兴证券")
        self.assertEqual(issuer("东海同花顺App调整两融展期入口"), "东海证券")
        self.assertEqual(issuer("国联民生证券新增两融展期功能"), "国联民生证券")
        self.assertEqual(issuer("上海证券调整两融展期功能"), "上海证券")
        self.assertIsNone(issuer("上海证券交易所调整融资融券标的范围"))
        self.assertIsNone(issuer("上海证券报披露多家两融变化"))
        self.assertIsNone(issuer("华彩人生出新篇，新增两融服务"))
        self.assertIsNone(issuer("甬兴涨停宝APP与长城炼金术上线批量展期"))
        self.assertIsNone(issuer("甬兴涨停宝APP新增信用持仓查询", source="东海证券融资融券"))
        self.assertIsNone(issuer("两融持仓查询新增字段", summary="甬兴涨停宝APP已发布"))

    def test_rule_notice_and_existing_process(self):
        # 按验收资料转述，非逐字引文。链接见同业研究设计回顾。
        rule = article(1, "红塔证券关于融资融券合约展期的通知", publishedAt="2026-12-18T02:00:00Z",
                       summary="融资融券合约展期条件调整，拟于2026年12月21日生效，新增有效风险测评为积极型或激进型。原有自动审批、短信和网上查询。")
        rows = news([rule, article(2, "红塔证券融资融券合约展期采用自动审批、短信和网上查询"),
                     article(3, "华泰证券融资融券交易指南：可申请展期"), article(4, "中信证券调整两融标的证券名单"),
                     article(5, "中信证券两融展期规则尚未生效"), article(6, "华泰证券修订债券展期条件")])
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual((row["day"], row["action"], row["stage"], row["effective"]),
                         ("2026-12-18", "调整", "拟生效待核实", "2026年12月21日"))
        self.assertEqual(row["condition"], "新增有效风险测评为积极型或激进型")
        self.assertNotIn("审批", row["quote"])
        self.assertEqual(row["provenance"], "summary")
        self.assertEqual(news([article(8, "华泰证券修订融资融券业务规则")])[0]["scene"], "rules")
        self.assertEqual(news([article(7, "华泰证券修订两融准入标准")])[0]["scene"], "credit")

    def test_discovery_date_is_not_disclosure(self):
        row = article(9, "中信证券调整两融准入规则", publishedAt=None, timelineAt="2026-12-23T03:00:00Z")
        result = news(pool_of([row]))
        self.assertFalse(result[0]["disclosed"])
        self.assertEqual(result[0]["day"], "2026-12-23")
        self.assertEqual(result[0]["collected"], "2026-12-23")

    def test_match_only_exact_public_original(self):
        item = article(1, "红塔证券新增两融批量展期")
        body = {"zh": "<p>" + item["title"] + "</p>", "zhKind": "translation"}
        self.assertEqual(peer_research.verified_quotes(item, body), [])
        body["zhKind"] = "original"
        self.assertEqual(peer_research.verified_quotes(item, body), [item["title"]])
        body["zh"] = "红塔证券新增<p>两融批量展期</p>"
        self.assertEqual(peer_research.verified_quotes(item, body), [])

    def test_excludes_guesses_negation_and_unrelated_clauses(self):
        rows = [article(i, "长城证券" + title, tags=["融资融券", "展期"], reason="已上线自助展期")
                for i, title in enumerate(["尚未上线两融合约展期", "计划未能推出两融展期", "能否推出两融自助展期？",
                                           "推出债券展期服务", "两融数据日报", "新增活动，介绍两融展期",
                                           "发布两融合约展期操作指南", "优化两融体验", "上线两融客户服务培训课程"])]
        rows.append(article(10, "中信证券上线两融自助展期", publishedAt="2026-12-26T16:00:00Z"))
        self.assertEqual(news(rows), [])

    def test_announcement_pilot_and_transfer_are_distinct(self):
        result = news([
            article(1, "中信证券将于周一推出两融自助展期", summary="两融新增批量展期"),
            article(2, "国金证券试点两融批量撤单"),
            article(3, "国金证券推出智能客服", category="wealth", businessLine="wealth"),
            article(4, "国金证券推出智能客服", category="other", businessLine="industry"),
        ])
        self.assertEqual({r["id"] for r in result}, {"1", "2", "3"})
        self.assertTrue(all(r["stage"] == "预告待核实" for r in result if r["id"] == "1"))
        self.assertEqual(next(r["stage"] for r in result if r["id"] == "2"), "试点或灰度")
        self.assertTrue(result[-1]["reference"])
        self.assertEqual(result[-1]["mentions"], [])

    def test_index_never_reuses_feedback_or_stale_records(self):
        rows = [article(1, "中信证券上线两融自助展期", source="上海稿源", summary="APP更新"),
                article(2, "中信证券发布担保品及标的证券调整提醒")]
        pool = pool_of(rows)
        self.assertEqual(pool, [review_item(r) | {k:None for k in ("priority","reason","score","subTopic")}
                                | {"selected":False} for r in rows])
        def query(signals):
            return peer_research.research(pool.window(TODAY, TODAY, broker._aihot_cn_date),
                broker._TOPIC_META, broker._aihot_cn_date, TODAY, days=1, q="ＡＰＰ 中信 上海稿源", domain="",
                step="", technology="", org="", cases=False, page=1, signals=signals)
        with patch.object(peer_research, "classify", wraps=peer_research.classify) as classify:
            self.assertEqual(query({})["cases"], 1)
            self.assertEqual(len(news(pool)), 1)
            key = ("1", "margin")
            self.assertTrue(query({key: {"consensus": "useful"}})["items"][0]["useful"])
            self.assertFalse(query({})["items"][0]["useful"])
            self.assertEqual(query({key: {"consensus": "irrelevant"}})["cases"], 0)
            self.assertEqual(classify.call_count, 1)
            self.assertEqual(news(pool, {key: {"suggested": "wealth"}}), [])
            self.assertEqual(len(news(pool)), 1)
            self.assertEqual(news(pool_of([article(1, "已更正")])), [])
            self.assertNotIn("useful", pool[0])


class ApplicationTests(TestCase):
    def setUp(self):
        engine = create_engine("sqlite:///:memory:")
        AppVersion.__table__.create(engine)
        self.db = sessionmaker(bind=engine)()
        self.addCleanup(engine.dispose)
        self.addCleanup(self.db.close)
        self.sql = []
        event.listen(engine, "before_cursor_execute", lambda _, __, stmt, *args: self.sql.append(stmt.split()[0]))

    def add(self, version, notes, **extra):
        self.db.add(AppVersion(**dict(dict(store="app_store", platform="ios", version=version, notes=notes,
            app_key="app-cc", broker="长城证券", app_name="长城炼金术", store_app_id="801000001",
            url="https://apps.apple.com/cn/app/id801000001?signature=private", external_version_id=version,
            published_at=datetime(2026, 12, 25, 16, 0)), **extra)))

    def test_directory_checks_use_catalog_metadata_and_never_serialize_disputed_material(self):
        self.add("1.0", "两融新增在线开户", first_observed_at=datetime(2026, 12, 25, 18, 0))
        initial, = self.db.new
        product = next(p for p in catalog() if p["source_id"] == initial.app_key)
        track = str(product["trackId"])
        unknown = track + "99"
        store_url = "https://apps.apple.com/cn/app/id"
        self.add("disputed", "信用账户新增自助展期，隔离样例",
                 url=store_url + unknown + "?debug=private")
        self.add("unsourced", "两融新增持仓明细", published_at=None,
                 first_observed_at=datetime(2026, 12, 25, 16, 0))
        self.add("future", "两融新增批量展期", published_at=None,
                 first_observed_at=datetime(2026, 12, 26, 16, 0))
        self.add("wrong", "新增提现功能。应用简介：信用交易支持触发委托。两融支持自助展期。")
        self.add("preview", "两融拟向部分客户开放批量委托。两融试点自助展期，仅限白名单客户。")
        self.db.commit()
        self.sql.clear()
        audit = {}
        with patch("app.app_features.httpx.post") as post:
            payload = comparison(app_evidence(self.db, TODAY, TODAY, audit=audit), TODAY, TODAY,
                                 {"app":"ok","news":"disabled"}, audit=audit)
        post.assert_not_called()
        self.assertEqual(self.sql, ["SELECT", "SELECT"])
        self.assertEqual(payload["conflicts"], [{"app_key":product["source_id"],"provenance":"app_store","day":"2026-12-26"}])
        listed = next(p for p in payload["products"] if p["app_key"] == product["source_id"])
        self.assertEqual(set(listed), {"app_key", "broker", "app_name", "stores"})
        self.assertEqual(listed["stores"]["app_store"], track)
        self.assertTrue(listed["stores"]["xiaomi"])
        records = payload["records"]
        self.assertEqual({r["version"] for r in records}, {"1.0", "unsourced", "preview"})
        self.assertEqual(len(records), 4)
        published = next(r for r in records if r["version"] == "1.0")
        self.assertTrue(published["disclosed"])
        self.assertEqual(published["collected"], "2026-12-26")
        unsourced = next(r for r in records if not r["disclosed"])
        self.assertEqual((unsourced["version"], unsourced["day"], unsourced["collected"]),
                         ("unsourced", "2026-12-26", "2026-12-26"))
        self.assertEqual({r["stage"] for r in records if r.get("clue")}, {"试点或灰度","预告待核实"})
        self.assertTrue(all("feature_key" not in r for r in records if r.get("clue")))
        for value in [unknown, "private", "disputed", "隔离样例", "触发委托", "future"]:
            self.assertNotIn(value, json.dumps(payload, ensure_ascii=False))
        # 冲突解除后重新核对，不能沿用前次身份判断。
        self.db.query(AppVersion).filter_by(version="disputed").update({"url":store_url + track})
        self.db.commit()
        next_audit = {}
        self.assertIn("disputed", [r["version"] for r in app_evidence(self.db, TODAY, audit=next_audit)])
        self.assertFalse(next_audit["conflicts"])

    def test_lazy_notes_keep_canonical_version_and_skip_reference_only_lookups(self):
        # 规范键有非空说明但没有功能，不应回捞另一个键下的旧说法。
        self.add("1.0", "优化使用体验")
        self.add("1.0", "信用账户合约批量展期优化", app_key="legacy:cc", app_name="长城证券")
        self.add("1.1", "新增网格交易")
        self.db.commit()
        from app.practices import note_matches
        with patch("app.practices.note_matches", wraps=note_matches) as match:
            rows = list(app_evidence(self.db, TODAY))
            self.assertEqual([r["version"] for r in rows], ["1.1"])
            self.assertTrue(rows[0]["reference"])
            match.assert_not_called()
            self.add("1.2", "信用账户合约批量展期优化；新增网格交易")
            self.db.commit()
            rows = list(app_evidence(self.db, TODAY))
            self.assertEqual([r["version"] for r in rows if not r["reference"]], ["1.2"])
            self.assertEqual(match.call_count, 1)

    def test_independent_requires_issuer_and_intact_release_material(self):
        from hashlib import sha256
        from app.observed_apps import archive_directory, FORMAT, IDENTITY
        app = archive_directory()["related-801000004"]
        quote = "信用账户合约批量展期优化"
        issuer = dict({k: app[k] for k in ("track", *IDENTITY, "anchor")}, catalog=FORMAT, lookup="a"*64)
        def put(version, text, proof):
            self.add(version, text, app_key=app["source_id"], app_name=app["app_name"],
                     store_app_id=app["track"], url="https://apps.apple.com/cn/app/id801000004?v="+version,
                     raw_payload={"_store_original":{"notes":sha256(quote.encode()).hexdigest(), "issuer":proof}})
        put("3.01.032", quote, issuer)
        put("3.01.033", quote, dict(issuer, publisher="999"))
        put("3.01.034", quote+"调整", issuer)
        put("3.01.035", quote, None)
        self.add("3.01.032", quote)
        self.db.commit()
        records = list(app_evidence(self.db, TODAY, TODAY))
        self.assertEqual(sorted((r["app_name"],r["version"]) for r in records),
                         [("长城易","3.01.032"), ("长城炼金术","3.01.032")])
        self.assertNotIn("issuer", str(records))

    def test_same_release_two_stores_preserve_original_links_and_feature(self):
        from app.android_apps import FORMAT, directory
        from hashlib import sha256
        quote = "两融交易持仓增加展示内容"
        app, pair = directory()["app-cc"]
        pkg = pair["package"]
        link = "https://app.mi.com/details?id=" + pkg
        proof = dict(kind=FORMAT, package=pkg, track=pair["track"], developer=pair["xiaomi"],
                     date="2026-12-26", version="2.1", notes=sha256(quote.encode()).hexdigest(),
                     page="a"*64, peer="b"*64, batch="c"*64)
        self.add("2.1", quote)
        for store, number, sample in [("xiaomi","2.1",proof), ("xiaomi","2.2",proof), ("tencent","2.1",proof)]:
            self.add(number, quote, store=store, platform="android", package=pkg, store_app_id=pkg, url=link,
                     published_at=datetime(2026, 12, 26), raw_payload={"_store_original": sample})
        self.db.commit()
        with patch("app.app_features.httpx.post") as post:
            records = comparison(app_evidence(self.db, TODAY), TODAY, None, {"app":"ok"})["records"]
        post.assert_not_called()
        self.assertEqual({r["provenance"] for r in records}, {"app_store", "xiaomi"})
        self.assertEqual(len(records), 2)
        self.assertEqual(next(r["url"] for r in records if r["provenance"] == "xiaomi"), link)
        self.assertEqual({r["feature_key"] for r in records}, {"margin_positions"})
        self.assertEqual({r["action"] for r in records}, {"增加"})
        self.assertNotIn("proof", str(records))

    def test_exact_product_only_same_release_and_no_network(self):
        quote = "【优化】合约展期批量展期优化"
        self.add("5.22.0", quote)
        self.add("5.22.0", quote, app_key="legacy:cc", app_name="长城证券", store_app_id=None)
        self.add("5.22.1", quote, app_key="legacy:cc", app_name="长城证券", store_app_id=None)
        self.add("5.22.2", quote, broker="国金证券")
        self.add("5.22.3", quote, url="https://apps.apple.com/cn/app/id801000002")
        self.add("5.22.4", quote, platform="android")
        self.add("5.22.5", quote, published_at=datetime(2026, 12, 25, 15, 59))
        self.add("5.22.6", quote, published_at=datetime(2026, 12, 26, 16, 0))
        self.add("5.22.7", quote, published_at=None)
        self.db.commit()
        self.sql.clear()
        with patch("app.app_features.httpx.post") as post:
            rows = list(app_evidence(self.db, TODAY, TODAY))
            post.assert_not_called()
        self.assertEqual(self.sql, ["SELECT", "SELECT"])
        self.assertEqual([r["version"] for r in rows], ["5.22.0", "5.22.1"])
        for r in rows:
            self.assertEqual((r["broker"], r["app_name"], r["day"]), ("长城证券", "长城炼金术", "2026-12-26"))
            self.assertEqual(r["scene"], "extension")
            self.assertEqual((r["provenance"], r["action"]), ("app_store", "优化"))
            self.assertEqual(r["quote"], quote)
            self.assertEqual(r["mentions"], ["批量展期"])
            self.assertEqual(r["url"], "https://apps.apple.com/cn/app/id801000001")
            self.assertFalse(r["reference"])

    def test_specific_actions_are_not_inferred_from_unrelated_list_entries(self):
        self.add("1.0", "交割单优化、大宗交易优化、两融优化、会员中心升级。模拟交易新增两融批量展期。")
        self.add("2.0", "信用交易体验升级，普通交易支持修改持仓成本价。两融体验优化。")
        self.add("3.0", "【两融】新增现金还息功能；两融委托页面委托价同步显示涨跌幅，增加价格笼子提示。")
        self.add("4.0", "信用交易支持当日成交信息汇总；两融账户支持预约打新。")
        self.add("5.0", "融资融券新增指纹、人脸登录功能；信用账户新增数量步长设置。")
        self.db.commit()
        result = list(app_evidence(self.db, TODAY))
        self.assertEqual({r["version"] for r in result}, {"3.0", "4.0", "5.0"})
        self.assertEqual({r["scene"] for r in result}, {"entry", "service", "repay", "fills", "subscription"})
        self.assertIn("价格提示", {label for r in result for label in r["mentions"]})
        self.db.query(AppVersion).filter_by(version="4.0").update({"notes": "性能优化"})
        self.db.commit()
        self.assertNotIn("4.0", {r["version"] for r in app_evidence(self.db, TODAY)})

    def test_cannot_promote_cross_business_recap_or_trial(self):
        self.add("1.0", "拟上线两融批量展期。两融合约展期尚未支持。试点新增两融条件单。")
        self.add("2.0", "V2.0 新增网格交易；V1.0 新增两融批量展期")
        self.add("3.0", "优化用户体验。往期更新：新增信用交易委托批量卖出。")
        self.add("4.0", "信用持仓支持表头编辑，增加预计维保比例等信息 ·【期权行情】新增期权组合")
        self.db.commit()
        rows = list(app_evidence(self.db, TODAY))
        self.assertEqual({r["version"] for r in rows}, {"2.0", "4.0"})
        self.assertTrue(next(r for r in rows if r["version"] == "2.0")["reference"])
        self.assertEqual({r["scene"] for r in rows if not r["reference"]}, {"risk", "position"})
        self.assertNotIn("期权行情", json.dumps(rows, ensure_ascii=False))


class AccessTests(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.user = dict(id=3, is_admin=False, username="demo", menus=[])
        self.client = TestClient(app)
        stack.enter_context(patch("app.main.current_user", return_value=self.user))
        stack.enter_context(patch.object(broker, "_cn_today", return_value=TODAY))
        stack.enter_context(patch.object(broker, "_aihot_enabled", return_value=True))
        row = article(1, "长城证券上线两融自助展期", reason="不可外发", url="https://test.invalid/?secret")
        self.pool = stack.enter_context(patch.object(broker, "_pool_all", return_value=[row]))
        self.read = stack.enter_context(patch("app.practices.app_evidence", return_value=[]))
        stack.enter_context(patch("app.broker_feedback.research_signals", return_value={}))
        stack.enter_context(patch("app.deps.SessionLocal"))

    def menu(self, *items):
        self.user["menus"] = [{"code":"broker-" + x, "path":"/broker-" + x + ".html"} for x in items]

    def test_capability_check_and_no_private_fields(self):
        self.menu("terminal")
        self.assertEqual(self.client.get("/broker/practices").status_code, 403)
        self.menu("feed", "terminal")
        self.user["menus"][1]["path"] = "/other.html"
        result = self.client.get("/broker/practices?days=1")
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.headers["cache-control"], "private, no-store")
        self.assertEqual(result.json()["sources"], {"news":"ok", "app":"restricted"})
        self.assertIn("红塔证券", result.json()["brokers"])
        self.assertIsNone(result.json()["appBrokers"])
        self.assertNotIn("products", result.json())
        self.assertNotIn("conflicts", result.json())
        self.assertNotIn("不可外发", result.text)
        self.assertNotIn("secret", result.text)
        self.assertEqual(result.json()["records"][0]["broker"], "长城证券")
        self.read.assert_not_called()
        self.menu("feed", "terminal")
        result = self.client.get("/broker/practices?days=0")
        self.read.assert_called_once()
        self.assertIsNone(result.json()["since"])
        self.assertEqual(result.json()["sources"]["app"], "ok")
        self.assertEqual(self.client.get("/broker/practices?days=-1").status_code, 422)

    def test_partial_upstream_failures_never_appear_as_missing_evidence(self):
        self.user["is_admin"] = True
        self.pool.side_effect = AIHOTUpstreamError("private error")
        self.assertEqual(self.client.get("/broker/practices").json()["sources"],
                         {"news":"unavailable", "app":"ok"})
        self.read.side_effect = SQLAlchemyError("private error")
        response = self.client.get("/broker/practices")
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("private", response.text)
        self.pool.side_effect = None
        self.assertEqual(self.client.get("/broker/practices").json()["sources"],
                         {"news":"ok", "app":"unavailable"})

    def test_failed_store_read_discards_even_partially_completed_audit(self):
        self.menu("feed","terminal")
        def interrupted(*args, audit):
            audit.update(products=[{"broker":"private"}], conflicts=[{"app_key":"private"}])
            yield {"kind":"app", "quote":"private"}
            raise SQLAlchemyError("private")
        self.read.side_effect = interrupted
        data = self.client.get("/broker/practices").json()
        self.assertEqual(data["sources"], {"news":"ok", "app":"unavailable"})
        self.assertNotIn("private", str(data))
        self.assertNotIn("products", data)
        self.assertNotIn("conflicts", data)

    def test_collection_only_dates_in_practices_do_not_change_the_shared_timeline(self):
        self.menu("feed")
        title = catalog()[0]["broker"] + "新增两融批量展期"
        receipt = "2026-12-25T17:00:00Z"
        old = "2026-12-20T01:00:00Z"
        pool = self.pool.return_value = pool_of([
            article(1, title, publishedAt=None, discoveredAt=receipt),
            article(2, title, publishedAt=None, discoveredAt=receipt, timelineAt=old),
            article(3, title, publishedAt=old, discoveredAt=receipt),
            article(4, title, publishedAt=None, discoveredAt="2026-12-27T00:00:00Z", timelineAt=old),
        ])
        def ordinary():
            return {r["id"]: r["day"] for r in peer_research.research_rows(
                pool, broker._TOPIC_META, broker._aihot_cn_date, TODAY, days=30, signals={})}
        expected = {"2":"2026-12-20", "3":"2026-12-20", "4":"2026-12-20"}
        for _ in range(2):
            records = self.client.get("/broker/practices?days=1").json()["records"]
            self.assertEqual({r["id"] for r in records}, {"1", "2"})
            for r in records:
                self.assertEqual((r["day"], r["collected"], r["disclosed"]), ("2026-12-26", "2026-12-26", False))
            self.assertEqual(ordinary(), expected)
            self.assertFalse(pool.window(TODAY, TODAY, broker._aihot_cn_date))
