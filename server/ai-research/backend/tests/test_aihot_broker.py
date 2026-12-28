import unittest
from unittest.mock import patch

import httpx

from app.aihot_broker import (map_hot_entry, map_item, map_timeline_card,
                              map_topics)
from app.aihot_client import (AIHOTSecurityError, AIHOTUpstreamError,
                              get_json)


def make_item(**overrides):
    item = {
        "id": "item-1",
        "title": "智能投顾上线",
        "summary": "摘要",
        "reason": "值得关注",
        "source": {"name": "券商公告"},
        "links": {"original": "https://example.com/news/1"},
        "publishedAt": "2026-11-02T08:00:00Z",
        "discoveredAt": "2026-11-02T08:05:00Z",
        "timelineAt": "2026-11-02T08:06:00Z",
        "category": "wealth",
        "tags": ["客户服务", "智能投顾"],
        "score": 88.5,
        "selected": True,
        "channel": "news",
    }
    item.update(overrides)
    return item


class AIHOTClientTests(unittest.TestCase):
    def test_default_base_jwt_and_query(self):
        def handler(request):
            self.assertEqual(request.url.host, "collector-api")
            self.assertEqual(request.url.port, 3001)
            self.assertEqual(request.url.path, "/api/site/timeline")
            self.assertEqual(request.url.params["limit"], "3")
            self.assertEqual(request.headers["Authorization"], "Bearer jwt-token")
            return httpx.Response(200, json={"cards": []})

        with patch.dict("os.environ", {}, clear=True):
            result = get_json("/api/site/timeline", params={"limit": 3},
                              token="jwt-token",
                              transport=httpx.MockTransport(handler))
        self.assertEqual(result, {"cards": []})

    def test_base_url_reads_environment(self):
        def handler(request):
            self.assertEqual(str(request.url), "http://aihot.internal:4000/feed/news")
            return httpx.Response(200, json={})

        with patch.dict("os.environ", {"AIHOT_BASE_URL": "http://aihot.internal:4000/"}):
            self.assertEqual(get_json("/feed/news",
                                      transport=httpx.MockTransport(handler)), {})

    def test_allowed_path_boundaries(self):
        allowed = ("/api/v1/items", "/api/site/pool", "/feed", "/feed/news",
                   "/agent", "/agent/run", "/api/mcp", "/api/mcp/tools")
        for path in allowed:
            with self.subTest(path=path):
                transport = httpx.MockTransport(lambda request: httpx.Response(200, json={}))
                self.assertEqual(get_json(path, transport=transport), {})

    def test_rejects_unsafe_paths(self):
        rejected = (
            "/admin", "/api/site/auth/login", "/api/site/Admin",
            "/api/site/../admin", "/api/site/%2e%2e/admin",
            "/api/siteevil", "https://evil.example/api/site/timeline",
            "//evil.example/api/site/timeline", "/api/site\\admin",
        )
        for path in rejected:
            with self.subTest(path=path):
                with self.assertRaises(AIHOTSecurityError):
                    get_json(path, transport=httpx.MockTransport(
                        lambda request: self.fail("不应发起网络请求")))

    def test_rejects_non_http_base(self):
        for base in ("file:///tmp/aihot", "ftp://collector-api", "not-a-url"):
            with self.subTest(base=base):
                with self.assertRaises(AIHOTSecurityError):
                    get_json("/api/site/pool", base_url=base)

    def test_preserves_upstream_status_without_returning_stack(self):
        response = httpx.Response(503, json={"stack": "secret-stack", "error": "down"})
        with self.assertRaises(AIHOTUpstreamError) as ctx:
            get_json("/api/site/hot",
                     transport=httpx.MockTransport(lambda request: response))
        self.assertEqual(ctx.exception.status_code, 503)
        self.assertIn("503", str(ctx.exception))
        self.assertNotIn("secret-stack", str(ctx.exception))
        self.assertNotIn("down", str(ctx.exception))

    def test_network_and_json_errors_are_safe(self):
        def disconnect(request):
            raise httpx.ConnectError("secret socket detail", request=request)

        with self.assertRaises(AIHOTUpstreamError) as ctx:
            get_json("/api/site/hot", transport=httpx.MockTransport(disconnect))
        self.assertIsNone(ctx.exception.status_code)
        self.assertNotIn("secret socket detail", str(ctx.exception))

        transport = httpx.MockTransport(
            lambda request: httpx.Response(200, content=b"not-json"))
        with self.assertRaises(AIHOTUpstreamError) as ctx:
            get_json("/api/site/hot", transport=transport)
        self.assertEqual(ctx.exception.status_code, 200)


class AIHOTItemMappingTests(unittest.TestCase):
    def test_item_maps_info_fields_and_id_namespace(self):
        result = map_item(make_item())
        self.assertEqual(result["id"], "aihot-item-1")
        self.assertEqual(result["title"], "智能投顾上线")
        self.assertEqual(result["url"], "https://example.com/news/1")
        self.assertEqual(result["source"], "券商公告")
        self.assertIsNone(result["org"])
        self.assertIsNone(result["org_group"])
        self.assertEqual(result["raw_text"], "摘要")
        self.assertEqual(result["published_at"], "2026-11-02T08:00:00Z")
        self.assertEqual(result["collected_at"], "2026-11-02T08:05:00Z")
        self.assertEqual(result["overall_score"], 88.5)
        self.assertEqual(result["is_featured"], 1)
        self.assertEqual(result["business_domain"], "wealth")
        self.assertEqual(result["direction"], "client")

    def test_all_six_business_domains_are_preserved(self):
        for category in ("wealth", "margin", "fintech", "cross", "industry", "insight"):
            with self.subTest(category=category):
                self.assertEqual(map_item(make_item(category=category))["business_domain"],
                                 category)

    def test_cross_cutting_direction_mapping(self):
        self.assertEqual(map_item(make_item(tags=["内部赋能"]))["direction"], "internal")
        self.assertEqual(map_item(make_item(tags=["其他"]))["direction"], "other")
        self.assertEqual(map_item(make_item(tags=[]))["direction"], "other")
        self.assertEqual(map_item(make_item(category=None))["business_domain"], "other")

    def test_empty_item_values_stay_empty(self):
        result = map_item(make_item(id="", publishedAt=None, discoveredAt=None,
                                    timelineAt=None, score=None, selected=False,
                                    summary=None, links={}))
        self.assertIsNone(result["id"])
        self.assertIsNone(result["published_at"])
        self.assertIsNone(result["collected_at"])
        self.assertIsNone(result["overall_score"])
        self.assertIsNone(result["raw_text"])
        self.assertIsNone(result["url"])
        self.assertEqual(result["is_featured"], 0)

    def test_zero_score_is_not_treated_as_missing(self):
        self.assertEqual(map_item(make_item(score=0))["overall_score"], 0)

    def test_unique_topic_name_infers_org_and_group(self):
        result = map_item(make_item(title="华泰证券上线投顾工作台"))
        self.assertEqual(result["org"], "华泰证券")
        self.assertEqual(result["org_group"], "cn_broker")

    def test_multiple_topic_names_do_not_guess_org(self):
        result = map_item(make_item(title="华泰证券与招商证券签署合作"))
        self.assertIsNone(result["org"])
        self.assertIsNone(result["org_group"])


class AIHOTEventMappingTests(unittest.TestCase):
    def test_timeline_group_maps_event_fields(self):
        card = {
            "key": "fact-card",
            "anchorAt": "2026-11-02T16:30:00Z",
            "item": make_item(publishedAt="2026-11-02T15:04:00Z"),
            "group": {"factId": "fact-9", "reportCount": 3,
                      "memberIds": ["item-1", "item-2"]},
        }
        result = map_timeline_card(card)
        self.assertEqual(result["id"], "aihot-fact-9")
        self.assertEqual(result["title"], "智能投顾上线")
        self.assertEqual(result["summary"], "摘要")
        self.assertEqual(result["recommend_reason"], "值得关注")
        self.assertEqual(result["hot_score"], 88.5)
        self.assertEqual(result["event_date"], "2026-11-03")
        self.assertEqual(result["item_ids"], ["aihot-item-1", "aihot-item-2"])
        self.assertEqual(result["sources"], ["券商公告"])
        self.assertEqual(result["tags"], ["客户服务", "智能投顾"])
        self.assertEqual(result["business_domain"], "wealth")
        self.assertEqual(result["direction"], "client")
        self.assertEqual(result["item_count"], 3)
        self.assertEqual(result["source_count"], 1)
        self.assertEqual(result["created_at"], "2026-11-02T08:06:00Z")
        self.assertEqual(result["updated_at"], "2026-11-02T16:30:00Z")
        self.assertEqual(result["url"], "https://example.com/news/1")
        self.assertEqual(result["time"], "23:04")
        self.assertEqual(result["relevance_score"], 88.5)

    def test_timeline_without_group_uses_item_id(self):
        result = map_timeline_card({"key": "card-key", "anchorAt": "",
                                    "item": make_item(reason=None, score=None, publishedAt=None),
                                    "group": None})
        self.assertEqual(result["id"], "aihot-item-1")
        self.assertEqual(result["item_ids"], ["aihot-item-1"])
        self.assertEqual(result["item_count"], 1)
        self.assertEqual(result["recommend_reason"], "")
        self.assertIsNone(result["event_date"])
        self.assertIsNone(result["hot_score"])
        self.assertIsNone(result["relevance_score"])

    def test_hot_entry_maps_available_values_only(self):
        entry = {
            "rank": 1,
            "story": {"publicId": "story-7", "title": "券商 AI 新进展"},
            "heat": 96,
            "participantCount": 8,
            "sourceCount": 4,
            "sourceNames": ["一", "二", "三", "四"],
            "summary": "热榜摘要",
            "latest": "最新进展",
        }
        result = map_hot_entry(entry)
        self.assertEqual(result["id"], "aihot-story-7")
        self.assertEqual(result["title"], "券商 AI 新进展")
        self.assertEqual(result["summary"], "热榜摘要")
        self.assertEqual(result["recommend_reason"], "")
        self.assertEqual(result["hot_score"], 96)
        self.assertEqual(result["sources"], ["一", "二", "三", "四"])
        self.assertEqual(result["source_count"], 4)
        self.assertEqual(result["item_ids"], [])
        self.assertEqual(result["item_count"], 0)
        self.assertIsNone(result["event_date"])
        self.assertIsNone(result["relevance_score"])

    def test_hot_empty_score_and_source_count(self):
        result = map_hot_entry({"story": {"publicId": "s", "title": "t"},
                                "heat": None, "sourceNames": []})
        self.assertIsNone(result["hot_score"])
        self.assertEqual(result["source_count"], 0)
        self.assertIsNone(result["time"])


class AIHOTTopicMappingTests(unittest.TestCase):
    def test_topics_only_include_known_companies_with_content(self):
        payload = {
            "groups": [
                {"key": "company", "name": "机构"},
                {"key": "field", "name": "领域"},
                {"key": "genre", "name": "形式"},
            ],
            "topics": [
                {"slug": "hundsun", "name": "恒生电子", "group": "company",
                 "total": 9, "recent": 1, "latest": None},
                {"slug": "htsc", "name": "华泰证券", "group": "company",
                 "total": 20, "recent": 5,
                 "latest": {"title": "最新公告", "at": "2026-11-02T08:00:00Z"}},
                {"slug": "wealth", "name": "财富管理", "group": "field",
                 "total": 50, "recent": 10, "latest": None},
                {"slug": "citic", "name": "中信证券", "group": "company",
                 "total": 0, "recent": 0, "latest": None},
            ],
        }
        result = map_topics(payload)
        self.assertEqual(result, [
            {"group": "cn_broker", "group_label": "国内券商",
             "orgs": [{"name": "华泰证券", "count30": 5,
                       "latest_title": "最新公告",
                       "latest_at": "2026-11-02T08:00:00Z"}]},
            {"group": "fintech", "group_label": "金融科技",
             "orgs": [{"name": "恒生电子", "count30": 1,
                       "latest_title": None, "latest_at": None}]},
        ])

    def test_empty_topics_return_no_groups(self):
        self.assertEqual(map_topics({"groups": [{"key": "company", "name": "机构"}],
                                     "topics": []}), [])
        self.assertEqual(map_topics({}), [])


if __name__ == "__main__":
    unittest.main()
