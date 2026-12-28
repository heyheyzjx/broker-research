import unittest
from datetime import timedelta
from unittest.mock import patch

from app.routers import broker


def make_item(item_id, title, published_at, tags=None):
    return {
        "id": item_id,
        "title": title,
        "summary": f"{title}摘要",
        "reason": "可借鉴",
        "source": {"name": "测试信源"},
        "publishedAt": published_at,
        "timelineAt": published_at,
        "category": "wealth",
        "tags": tags or ["客户服务"],
        "score": 80,
        "selected": True,
        "channel": "news",
    }


def make_card(item_id, title, anchor_at):
    return {
        "key": f"a{item_id}",
        "anchorAt": anchor_at,
        "item": make_item(item_id, title, anchor_at),
        "group": None,
    }


class AIHOTRouteHelperTests(unittest.TestCase):
    def test_topic_hub_excludes_overseas_institutions_and_media(self):
        topics = [
            {"slug": "citic", "name": "中信证券", "group": "company", "definition": ""},
            {"slug": "schwab", "name": "Charles Schwab", "group": "company", "definition": ""},
            {"slug": "hundsun", "name": "恒生电子", "group": "company", "definition": ""},
        ]
        pool = [{"id": "1", "title": "中信证券两融公告", "summary": "", "category": "margin",
                 "tags": [], "score": 80, "selected": True, "source": "中信证券",
                 "publishedAt": "2026-11-01T08:00:00Z"}]

        with patch("app.routers.broker._aihot_topics_all", return_value=topics), \
                patch("app.routers.broker._pool_all", return_value=pool), \
                patch.dict("os.environ", {"AIHOT_BROKER_ENABLED": "true"}):
            hub = broker.broker_topic_hub()

        names = {t["name"] for t in hub["topics"]}
        self.assertIn("中信证券", names)
        self.assertNotIn("Charles Schwab", names)
        self.assertNotIn("intl_fin", {g["key"] for g in hub["groups"]})
        media_names = {m["name"] for m in broker._MEDIA_TOPICS}
        self.assertFalse({"CNBC", "FinTech Futures", "TechCrunch"} & media_names)

    def test_events_follow_all_cursors_before_filtering_and_paging(self):
        today = broker._cn_today()
        first_at = f"{today.isoformat()}T09:00:00+08:00"
        second_at = f"{(today - timedelta(days=1)).isoformat()}T09:00:00+08:00"
        calls = []

        def response(path, params=None):
            if path == "/api/site/items/2":
                return {"links": {"original": "https://example.com/2"}}
            calls.append(dict(params or {}))
            if not params.get("cursor"):
                return {"cards": [make_card("1", "华泰证券投顾一", first_at)],
                        "nextCursor": "cursor-1"}
            return {"cards": [make_card("2", "华泰证券投顾二", second_at)],
                    "nextCursor": None}

        with patch("app.routers.broker.get_json", side_effect=response):
            result = broker._aihot_events(
                q="投顾", business_domain="all", direction="client",
                org_group="cn_broker", org="华泰证券", days=30,
                sort="date", page=2, page_size=1)

        self.assertEqual(result["total"], 2)
        self.assertEqual([item["title"] for item in result["items"]], ["华泰证券投顾二"])
        self.assertEqual(result["items"][0]["org_group"], "cn_broker")
        self.assertEqual(result["items"][0]["url"], "https://example.com/2")
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0]["tag"], "entity:HTSC")
        self.assertEqual(calls[1]["cursor"], "cursor-1")

    def test_events_reject_repeating_cursor(self):
        response = {"cards": [], "nextCursor": "same"}
        with patch("app.routers.broker.get_json", return_value=response):
            with self.assertRaises(ValueError):
                broker._aihot_events("", "all", "all", "", "", 30,
                                     "date", 1, 20)

    def test_unknown_or_mismatched_org_returns_empty_without_upstream(self):
        with patch("app.routers.broker.get_json") as upstream:
            unknown = broker._aihot_events("", "all", "all", "", "不存在",
                                           30, "date", 1, 20)
            mismatch = broker._aihot_items("", "", "fintech", "华泰证券",
                                           "2026-01-01", 1, 20)
        self.assertEqual(unknown, {"total": 0, "items": []})
        self.assertEqual(mismatch, {"total": 0, "items": []})
        upstream.assert_not_called()

    def test_items_read_all_pages_and_apply_entity_direction_and_paging(self):
        calls = []

        def response(path, params=None):
            if path == "/api/site/items/2":
                return {"links": {"original": "https://example.com/2"}}
            calls.append(dict(params or {}))
            page = params.get("page", 1)
            if page == 1:
                return {"items": [make_item("1", "恒生电子工作台一",
                                             "2026-11-01T08:00:00Z", ["内部赋能"])],
                        "pageCount": 2, "todayCount": 0}
            return {"items": [make_item("2", "恒生电子工作台二",
                                         "2026-10-01T08:00:00Z", ["内部赋能"])],
                    "pageCount": 2, "todayCount": 0}

        with patch("app.routers.broker.get_json", side_effect=response), patch.object(
                broker.AIHOTClient, "get", side_effect=response):
            result = broker._aihot_items(
                q="", direction="internal", org_group="fintech", org="恒生电子",
                since="2026-01-01", page=2, page_size=1)

        self.assertEqual(result["total"], 2)
        self.assertEqual([item["title"] for item in result["items"]], ["恒生电子工作台二"])
        self.assertEqual(result["items"][0]["status"], "正常")
        self.assertEqual(result["items"][0]["org_group"], "fintech")
        self.assertEqual(result["items"][0]["url"], "https://example.com/2")
        self.assertEqual(calls[0]["scan"], "research")
        self.assertEqual([call.get("page", 1) for call in calls], [1, 2])
        self.assertTrue(all(call["tag"] == "entity:HUNDSUN" for call in calls))

    def test_event_paths_have_one_handler_each(self):
        paths = [route.path for route in broker.router.routes if "GET" in route.methods]
        self.assertEqual(paths.count("/broker/events"), 1)
        self.assertEqual(paths.count("/broker/hot-events"), 1)

    def test_summary_uses_only_company_tags_and_enabled_source_stats(self):
        from datetime import datetime

        at = datetime.utcnow().isoformat() + "Z"
        raw = make_item("1", "华泰证券投顾工作台", at,
                        ["华泰证券", "金融科技", "客户服务"])
        raw["source"] = {"name": "华泰证券官网"}

        def response(path, params=None):
            if path == "/api/site/hot":
                return {"entries": []}
            if path == "/api/site/stats":
                return {"sources": 4, "sampleSources": [
                    {"name": "华泰证券官网"}, {"name": "Alpaca 产品与工程博客"},
                    {"name": "TechCrunch 金融科技"}, {"name": "券商研究旧券商条目"},
                ]}
            raise AssertionError(path)

        with patch("app.routers.broker._aihot_pool_items",
                   return_value=({"todayCount": 1}, [raw])), \
                patch("app.routers.broker.get_json", side_effect=response):
            result = broker._aihot_summary()
        self.assertEqual(result["company_top"], [{"name": "华泰证券", "count": 1}])
        self.assertEqual(result["sources_health"]["enabled"], 3)
        self.assertEqual(result["sources_health"]["ok_yesterday"], 1)
        self.assertEqual(len(result["sources_health"]["failed"]), 2)


class StructuredBusinessRouteTests(unittest.TestCase):
    def test_pool_forwards_business_filters_and_returns_labels(self):
        raw = make_item("1", "两融其他", "2026-12-01T08:00:00Z")
        raw.update({"businessLine": "margin", "subTopic": "other", "priority": "P2"})
        calls = []

        def response(path, params=None):
            calls.append((path, dict(params or {})))
            if path == "/api/site/pool":
                return {"items": [raw], "pageCount": 1, "total": 1}
            if path == "/api/site/items/1":
                return {"links": {"original": "https://example.com/1"}}
            raise AssertionError(path)

        with patch("app.routers.broker.get_json", side_effect=response), \
                patch.dict("os.environ", {"AIHOT_BROKER_ENABLED": "true"}):
            result = broker.broker_pool(
                channel="all", category="", tag="", businessLine="margin",
                subTopic="other", sort="priority", tab="time", q="", page=1)

        params = calls[0][1]
        self.assertEqual(params["businessLine"], "margin")
        self.assertEqual(params["subTopic"], "other")
        self.assertEqual(params["sort"], "priority")
        self.assertEqual(result["items"][0]["businessLine"], "margin")
        self.assertEqual(result["items"][0]["subTopic"], "other")
        self.assertEqual(result["items"][0]["priority"], "P2")

    @patch.dict(broker._HOME_PAGES, clear=True)
    @patch.object(broker, "get_json", return_value={"items": []})
    def test_home_page_cache_limits(self, fetch):
        params = dict(channel="all", tab="time", page=1, sort="time")
        with patch.object(broker.time, "monotonic", return_value=100):
            for line in ("", "margin", "wealth"):
                query = dict(params, businessLine=line) if line else params
                broker._home_page(query)
                broker._home_page(query)
            self.assertEqual(fetch.call_count, 3)
            for change in ({"q":"query"}, {"page":2}, {"sort":"priority"}, {"subTopic":"other"}):
                broker._home_page({**params, **change})
                broker._home_page({**params, **change})
            self.assertEqual(fetch.call_count, 11)
        with patch.object(broker.time, "monotonic", return_value=145):
            broker._home_page(params)
            self.assertEqual(fetch.call_count, 12)

    def test_timeline_forwards_business_filters(self):
        calls = []

        def response(path, params=None):
            calls.append(dict(params or {}))
            return {"cards": [], "nextCursor": None}

        with patch("app.routers.broker.get_json", side_effect=response), \
                patch.dict("os.environ", {"AIHOT_BROKER_ENABLED": "true"}):
            broker.broker_timeline(
                channel="all", category="", tag="", businessLine="wealth",
                subTopic="product_shelf", sort="time", limit=40, cursor="")

        self.assertEqual(calls[0]["businessLine"], "wealth")
        self.assertEqual(calls[0]["subTopic"], "product_shelf")
        self.assertEqual(calls[0]["sort"], "time")

    def test_structured_filters_reject_invalid_values(self):
        with self.assertRaises(broker.HTTPException):
            broker.broker_pool(
                channel="all", category="", tag="", businessLine="invalid",
                subTopic="", sort="time", tab="time", q="", page=1)
        with self.assertRaises(broker.HTTPException):
            broker.broker_timeline(
                channel="all", category="", tag="", businessLine="margin",
                subTopic="invalid", sort="time", limit=40, cursor="")


if __name__ == "__main__":
    unittest.main()
