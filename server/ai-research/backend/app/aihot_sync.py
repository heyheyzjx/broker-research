"""主站与 AIHOT 之间的批次边界。每批在调用者的同一事务中完成。"""
from sqlalchemy import text

# PostgreSQL 两整数 advisory lock，共享命名空间但不同同步任务可并行。
LOCK_IDS = {"selected": 1, "versions": 2}


def acquire_batch(db, kind):
    if db.get_bind().dialect.name != "postgresql":
        return True  # 本地 SQLite 单进程测试
    return db.scalar(text("SELECT pg_try_advisory_xact_lock(1480807240, :job)"),
                     {"job": LOCK_IDS[kind]})


def page_items(data):
    if not isinstance(data, dict) or not isinstance(data.get("items"), list):
        raise ValueError("AIHOT 响应缺少有效 items 数组")
    items = data["items"]
    if any(not isinstance(item, dict) or not item for item in items):
        raise ValueError("AIHOT 返回无效条目")
    return items


def selected_pages(fetch):
    params = {"fields": "default", "limit": 1000}
    tokens = set()
    cursor = None
    while True:
        data = fetch("/api/v1/selected/snapshot", params=params)
        items = page_items(data)
        if any(not isinstance(item.get("title"), str) or not item["title"].strip() for item in items):
            raise ValueError("AIHOT 精选内容缺少标题")
        # 默认快照必须能还原原文。不能把上游字段缺失当作撤选并清理旧记录。
        for item in items:
            links = item.get("links")
            url = links.get("original") if isinstance(links, dict) else None
            if item.get("selected") is not True or not isinstance(url, str) or not url.strip():
                raise ValueError("AIHOT 精选快照缺少原文或精选状态无效")
        if not tokens:
            cursor = data.get("cursor")
        if data.get("cursor") != cursor or data.get("count", len(items)) != len(items):
            raise ValueError("AIHOT 精选快照游标或页内数量不一致")
        more = data.get("hasMore")
        token = data.get("nextPage")
        if not isinstance(more, bool) or (not more and token is not None):
            raise ValueError("AIHOT 精选分页状态无效")
        if more and (not items or not isinstance(token, str) or not token or token in tokens):
            raise ValueError("AIHOT 精选分页未前进")
        yield items
        if not more:
            return
        tokens.add(token)
        params = {**params, "page": token}


def version_pages(fetch):
    page = 1
    total = None
    received = 0
    seen_ids = set()
    while True:
        data = fetch("/api/site/apps", params={"page": page, "limit": 1000})
        items = page_items(data)
        if page == 1:
            total = data.get("total")
        if data.get("page", page) != page or data.get("total") != total or "nextPage" not in data:
            raise ValueError("AIHOT 版本分页信息不一致")
        for item in items:
            if item.get("id") is not None:
                if item["id"] in seen_ids:
                    raise ValueError("AIHOT 版本分页条目重复")
                seen_ids.add(item["id"])
        received += len(items)
        nxt = data["nextPage"]
        if nxt is None:
            if total is not None and received != total:
                raise ValueError("AIHOT 版本总数与实际条数不符")
            yield items
            return
        if not items or nxt != page + 1:
            raise ValueError("AIHOT 版本分页未连续前进")
        yield items
        page += 1
