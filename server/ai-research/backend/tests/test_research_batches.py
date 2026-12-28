"""研究台按批读取时不能以部分数据替代上轮完整的统计。"""
from datetime import date, datetime, timezone
import unittest
from unittest.mock import patch

import httpx

from app.aihot_client import AIHOTClient
from app.routers import broker


def row(n):
    return {"id": "p"+str(n), "title": "信用交易试算"+str(n), "source": {"name":"证券机构"},
            "summary": "信用账户支持批量还款", "publishedAt":"2026-12-22T16:00:00Z",
            "businessLine":"margin", "tags":["客户服务", "华泰证券"]}


def api(handler):
    def send(req):
        assert not req.headers.get("cookie")
        assert req.url.path == "/api/site/pool"
        return httpx.Response(200, headers={"Set-Cookie":"reader=none"}, json=handler(dict(req.url.params)))
    return AIHOTClient(transport=httpx.MockTransport(send))


class ResearchBatches(unittest.TestCase):
    def test_before_second_call_first_batch_is_visible_to_consumer(self):
        calls = []

        def read(params):
            calls.append(params)
            if "cursor" not in params:
                return {"items":[row(1)],"nextBatch":"research1.p1", "todayCount":5}
            return {"items":[row(2)],"nextBatch":None}
        session = api(read)
        with patch.object(broker,"AIHOTClient",return_value=session):
            stats, lines = broker._aihot_pool_items("  信用 ", tag="客户服务")
            self.assertEqual(next(lines)["id"], "p1")
            self.assertEqual(len(calls), 1)
            self.assertEqual(stats, {"todayCount":5})
            self.assertEqual(list(lines), [row(2)])
            self.assertEqual(calls[0], {"channel":"all", "tab":"time", "scan":"research", "q":"信用", "tag":"客户服务"})
            self.assertEqual(calls[1], dict(calls[0],cursor="research1.p1"))
            self.assertIsNone(session._session)

    def test_no_cap_with_legacy_fallback_for_an_upgrade(self):
        calls = []
        def read(params):
            calls.append(params)
            n=int(params.get("cursor","research1.0").split(".")[1])
            return {"items": [row(i) for i in range(n, min(n+160,2127))],
                    "nextBatch": f"research1.{n+160}" if n+160<2127 else None}
        with patch.object(broker, "AIHOTClient", return_value=api(read)), patch.dict(broker._POOL_CACHE, {}, clear=True):
            items = broker._load_pool()
            self.assertEqual(len(calls),14)
            self.assertEqual(len(items),2127)
            self.assertEqual((items[-1]["id"],items[-1].day),("p2126",date(2026,12,23)))
            self.assertIs(items, broker._pool_all())
        def legacy(params):
            return {"items":[row(int(params.get("page","1")))],"pageCount":2}
        with patch.object(broker, "AIHOTClient",return_value=api(legacy)):
            _, lines = broker._aihot_pool_items()
            self.assertEqual(list(lines),[row(1),row(2)])

    def test_incomplete_cursor_fails_without_overwriting_the_cache(self):
        first={"items":[row(1)],"nextBatch":"research1.p1"}
        for reply in [
            first, {"items":[],"nextBatch":"research1.p2"}, {"items":[row(2)],"nextBatch":"research1.p1"},
            {"items":[row(1)],"nextBatch":None}, {"items":[row(2)],"nextBatch":[]},
            {"items":[row(2)],"pageCount":2}, {"items":{},"nextBatch":None}, {"nextBatch":None},
        ]:
            saved = {"ts":1,"items":["previous"]}
            def read(params):
                return reply if "cursor" in params else first
            session=api(read)
            with self.subTest(reply), patch.dict(broker._POOL_CACHE,saved,clear=True), \
                    patch.object(broker,"AIHOTClient",return_value=session):
                with self.assertRaises(ValueError):
                    broker._load_pool()
                self.assertEqual(broker._POOL_CACHE, saved)
                self.assertIsNone(session._session)
        def full(params):
            return {"pageCount":50,"page":int(params.get("page",1)),"items":[row(i) for i in range(40)]}
        with patch.object(broker,"AIHOTClient",return_value=api(full)):
            with self.assertRaisesRegex(ValueError, "截断"):
                list(broker._aihot_pool_items()[1])

    def test_summary_uses_timeline_total_and_one_pass_counts(self):
        today=datetime.now(timezone.utc).isoformat()
        recent=dict(row(2),discoveredAt=today,publishedAt=today)
        other=dict(recent,id="other",source={"name":"未采样"},tags=["内部赋能"])
        def send(path):
            if path=="/api/site/hot":return {"entries":[]}
            return {"sampleSources":[{"name":"证券机构"},{"name":"无更新"}]}
        batch={"items":[recent,other],"todayCount":8,"nextBatch":None}
        with patch.object(broker,"AIHOTClient",return_value=api(lambda _:batch)), \
                patch.object(broker,"get_json",side_effect=send), \
                patch.object(broker,"_cn_today",return_value=broker._aihot_cn_date(today)), \
                patch.object(broker,"map_item",side_effect=AssertionError("不应构造完整卡片")):
            summary=broker._aihot_summary()
            self.assertEqual(summary["today"],{"total":8,"margin":0,"client":1,"internal":1,"other":0})
            self.assertEqual(summary["company_top"],[{"name":"华泰证券","count":1}])
            self.assertEqual(summary["sources_health"],{"enabled":2,"ok_yesterday":1,"failed":[{"name":"无更新"}]})


    def test_archive_ranks_by_publication_then_scan_order_and_only_maps_returned_rows(self):
        def read(params):
            offset = int(params.get("cursor", "research1.0").split(".")[-1])
            rows = [dict(row(n), title="华泰证券信用交易",
                         publishedAt=f"2026-12-{n % 24 + 1:02}T00:00:00Z") for n in range(offset, offset+120)]
            return {"items":rows, "nextBatch":f"research1.{offset+120}" if offset < 240 else None}

        with patch.object(broker, "AIHOTClient", side_effect=lambda: api(read)), \
                patch.object(broker, "get_json", return_value={"links":{}}) as details, \
                patch.object(broker, "map_item", wraps=broker.map_item) as mapped:
            def page(index, **kw):
                return broker._aihot_items("信用", "client", kw.get("group", ""), "", "2026-12-22", index, 10)

            first, second = page(1), page(2, group="cn_broker")
            self.assertEqual(first["total"], 45)
            self.assertEqual(second["total"], 45)
            self.assertEqual(page(8), {"items":[], "total":45})
            self.assertEqual(page(1, group="fintech"), {"items":[], "total":0})
            self.assertEqual(details.call_count, 20)
            self.assertEqual(mapped.call_count, 20)
            expected = list(range(23, 360, 24)) + list(range(22, 120, 24))
            self.assertEqual([r["id"] for r in first["items"]+second["items"]],
                             [f"aihot-p{n}" for n in expected])
