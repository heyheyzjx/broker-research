from datetime import date
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from fastapi import HTTPException
from app.routers import broker
from app.peer_research import institution_profile


def item(i, published="2026-03-01T00:01:00+08:00", title="中信证券新增两融合约展期"):
    return dict(id=str(i), title=title, summary="", tags=[], source="公开测试", publishedAt=published,
                url="sensitive", feedback={"mine":"useful"}, key="secret")


class InstitutionTests(TestCase):
    def test_overview_uses_one_snapshot_counts_alias_once_and_matches_detail(self):
        topics = [dict(slug="htsc", name="华泰证券", group="company"),
                  dict(slug="citic", name="中信证券", group="company")]
        rows = [item(1, "2026-01-30T15:59:59Z", "华泰证券、涨乐财富通与中信证券"),
                item(2, "2026-01-30T16:00:00Z", "华泰证券与涨乐财富通"),
                item(3, "2026-02-28T23:00:00Z", "涨乐财富通新增还款功能"),
                item(4, "", "华泰证券")]
        for row in rows:
            row["source"] = "来源为示例刊物甲"
        with patch.object(broker, "_require_aihot"), patch.object(broker, "_pool_all", return_value=rows) as pool, \
                patch.object(broker, "_aihot_topics_all", return_value=topics), \
                patch.object(broker, "_cn_today", return_value=date(2026, 3, 1)), \
                patch.object(broker.broker_feedback, "research_signals", return_value={}), \
                patch.object(broker.broker_feedback, "attach"):
            data = broker.broker_topic_hub()
            pool.assert_called_once_with()
            indexed = {t["slug"]: t for t in data["topics"]}
            for slug, count, recent in [("htsc", 4, 2), ("citic", 1, 0), ("media-demo-a", 4, 2)]:
                detail = broker.broker_topic_hub_detail(slug, SimpleNamespace(state=SimpleNamespace(user={"id": 1})), 1)
                topic = indexed[slug]
                self.assertEqual((topic["total"], topic["recent"]), (count, recent))
                self.assertEqual(topic["total"], len(detail["items"]))
                self.assertEqual(topic["latest"]["title"], detail["items"][0]["title"])
                self.assertEqual(topic["recent"], detail["profile"]["counts"]["recent"])

    def test_window_and_export_fields(self):
        rows = [item(0), item(1,"2026-01-30T16:00:00Z"), item(2,"2026-01-30T15:59:59Z"),
                item(3,"2026-03-02T00:00:00+08:00"), item(4,""), item(5,title="中信证券今日收盘速递")]
        profile, hits = institution_profile(rows, {}, broker._aihot_cn_date, date(2026,3,1), "review")
        self.assertEqual(profile["counts"], dict(all=6, recent=3, margin=2, cases=2, review=1))
        self.assertEqual(hits[0]["reviewReason"], "行情播报")
        self.assertNotIn("reviewReason", rows[-1])
        for row in profile["highlights"]:
            self.assertFalse({"url","key","feedback"}.intersection(row))

    @patch.object(broker,"_require_aihot")
    @patch.object(broker,"_cn_today",return_value=date(2026,3,1))
    @patch.object(broker,"_aihot_topics_all",return_value=[dict(slug="citic",name="中信证券",group="company")])
    @patch.object(broker,"_pool_all",return_value=[item(i) for i in range(26)]+[item(40,title="其他机构")])
    @patch.object(broker.broker_feedback,"attach")
    def test_filtered_pagination_and_visibility(self, attach, pool, *_):
        req = SimpleNamespace(state=SimpleNamespace(user={"id":9}))
        with patch.object(broker, "_topic_keywords", wraps=broker._topic_keywords) as keys:
            result = broker.broker_topic_hub_detail("citic",req,2,"cases")
            keys.assert_called_once()
        self.assertEqual(len(result["items"]),6)
        self.assertEqual(result["profile"]["counts"]["cases"],26)
        self.assertEqual(len(result["profile"]["highlights"]),20)
        attach.assert_called_once_with(result["items"],9)
        pool.assert_called_once()
        for name in ("schwab", "unlisted", "margin", "app-features"):
            with self.assertRaises(HTTPException) as err:
                broker.broker_topic_hub_detail(name,req,1)
            self.assertEqual(err.exception.status_code,404)
