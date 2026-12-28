"""AIHOT 站点契约到现有券商 DTO 的纯函数适配。"""
from datetime import date, datetime, timedelta, timezone

from app.broker_relevance import routine_reason


BUSINESS_DOMAINS = {"wealth", "margin", "fintech", "cross", "industry", "insight"}
CN_TZ = timezone(timedelta(hours=8))

# AIHOT 的公开条目会隐藏 entity:* 标记；这里只保留站点主题与现有机构筛选的契约映射。
# 别名和机构识别仍由 AIHOT industry/taxonomy.ts 统一维护，不在本站复制。
ORG_TOPICS = {
    "citic": ("中信证券", "cn_broker", "CITIC"),
    "gtht": ("国泰海通", "cn_broker", "GTHT"),
    "gfsec": ("广发证券", "cn_broker", "GFSEC"),
    "htsc": ("华泰证券", "cn_broker", "HTSC"),
    "cms": ("招商证券", "cn_broker", "CMS"),
    "cicc": ("中金公司", "cn_broker", "CICC"),
    "cgs": ("中国银河", "cn_broker", "CGS"),
    "csc": ("中信建投", "cn_broker", "CSC"),
    "swhy": ("申万宏源", "cn_broker", "SWHY"),
    "gxzq": ("国信证券", "cn_broker", "GXZQ"),
    "emsec": ("东方财富证券", "cn_broker", "EMSEC"),
    "dfzq": ("东方证券", "cn_broker", "DFZQ"),
    "ztzq": ("中泰证券", "cn_broker", "ZTZQ"),
    "cjzq": ("长江证券", "cn_broker", "CJZQ"),
    "fzzq": ("方正证券", "cn_broker", "FZZQ"),
    "xyzq": ("兴业证券", "cn_broker", "XYZQ"),
    "ebscn": ("光大证券", "cn_broker", "EBSCN"),
    "dwzq": ("东吴证券", "cn_broker", "DWZQ"),
    "zszq": ("浙商证券", "cn_broker", "ZSZQ"),
    "gjzq": ("国金证券", "cn_broker", "GJZQ"),
    "hundsun": ("恒生电子", "fintech", "HUNDSUN"),
    "ths": ("同花顺", "fintech", "THS"),
    "kingdom": ("金证股份", "fintech", "KINGDOM"),
    "tdx": ("财富趋势（通达信）", "fintech", "TDX"),
    "apex": ("顶点软件", "fintech", "APEX"),
    "yss": ("赢时胜", "fintech", "YSS"),
    "rohon": ("融航信息", "fintech", "ROHON"),
    "thinktrader": ("迅投 ThinkTrader", "fintech", "THINKTRADER"),
}
ORG_BY_NAME = {name: (slug, group, entity)
               for slug, (name, group, entity) in ORG_TOPICS.items()}
ORG_GROUP_LABELS = {
    "cn_broker": "国内券商",
    "fintech": "金融科技",
}


def _optional_text(value):
    return value if isinstance(value, str) and value.strip() else None


def _number(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _count(value, default=0):
    number = _number(value)
    return int(number) if number is not None else default


def _namespaced_id(value):
    value = _optional_text(value)
    if value is None:
        return None
    return value if value.startswith("aihot-") else f"aihot-{value}"


def _business_domain(item):
    category = item.get("category")
    return category if category in BUSINESS_DOMAINS else "other"


def item_direction(tags):
    if "客户服务" in tags:
        return "client"
    if "内部赋能" in tags:
        return "internal"
    return "other"


def _local_datetime(value):
    value = _optional_text(value)
    if value is None:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed.astimezone(CN_TZ) if parsed.tzinfo else parsed


def _event_date(*values):
    for value in values:
        text = _optional_text(value)
        if text is None:
            continue
        try:
            return date.fromisoformat(text).isoformat()
        except ValueError:
            parsed = _local_datetime(text)
            if parsed:
                return parsed.date().isoformat()
    return None


def _time(*values):
    for value in values:
        parsed = _local_datetime(value)
        if parsed:
            return parsed.strftime("%H:%M")
    return None


def _variants(name):
    result = {name}
    if "（" in name:
        result.add(name.split("（", 1)[0])
    if " " in name and any("\u4e00" <= char <= "\u9fff" for char in name):
        result.add(name.split(" ", 1)[0])
    return tuple(result)


_ORG_WORDS = tuple((name, group, _variants(name)) for name, group, _ in ORG_TOPICS.values())


def item_org(item):
    explicit_org = _optional_text(item.get("org"))
    explicit_group = _optional_text(item.get("org_group"))
    if explicit_org:
        return explicit_org, explicit_group
    source = item.get("source") or {}
    text = f"{item.get('title') or ''}\n{source.get('name') or ''}"
    matched = None
    for name, group, variants in _ORG_WORDS:
        if any(variant in text for variant in variants):
            if matched is not None:
                return None, explicit_group
            matched = (name, group)
    return matched or (None, explicit_group)


def item_dates(item):
    return (_optional_text(item.get("publishedAt")),
            _optional_text(item.get("discoveredAt")) or _optional_text(item.get("timelineAt")))


def map_item(item):
    """AIHOT ItemSummary → 券商 InfoItem 字典；机构可由唯一明确的主题名识别。"""
    source = item.get("source") or {}
    links = item.get("links") or {}
    tags = item.get("tags") if isinstance(item.get("tags"), list) else []
    org, org_group = item_org(item)
    published, collected = item_dates(item)
    return {
        "id": _namespaced_id(item.get("id")),
        "title": item.get("title"),
        "url": _optional_text(links.get("original")),
        "source": _optional_text(source.get("name")),
        "org": org,
        "org_group": org_group,
        "raw_text": item.get("summary"),
        "published_at": published,
        "collected_at": collected,
        "overall_score": _number(item.get("score")),
        "is_featured": 1 if item.get("selected") and not routine_reason(item) else 0,
        "business_domain": _business_domain(item),
        "direction": item_direction(tags),
    }


def map_timeline_card(card):
    """AIHOT TimelineCard → 券商 Event 字典。"""
    item = card.get("item") or {}
    group = card.get("group") or {}
    mapped_item = map_item(item)
    member_ids = group.get("memberIds")
    if not isinstance(member_ids, list) or not member_ids:
        member_ids = [item.get("id")]
    item_ids = [_namespaced_id(value) for value in member_ids]
    item_ids = [value for value in item_ids if value is not None]
    sources = [mapped_item["source"]] if mapped_item["source"] else []
    score = _number(item.get("score"))
    return {
        "id": _namespaced_id(group.get("factId") or item.get("id") or card.get("key")),
        "title": item.get("title"),
        "summary": item.get("summary"),
        "recommend_reason": item.get("reason") or "",
        "hot_score": score,
        "event_date": _event_date(card.get("anchorAt"), item.get("publishedAt")),
        "item_ids": item_ids,
        "sources": sources,
        "tags": list(item.get("tags") or []),
        "business_domain": mapped_item["business_domain"],
        "direction": mapped_item["direction"],
        "org": mapped_item["org"],
        "org_group": mapped_item["org_group"],
        "tech_tags": [],
        "item_count": _count(group.get("reportCount"), len(item_ids)),
        "source_count": len(sources),
        "created_at": _optional_text(item.get("timelineAt")),
        "updated_at": _optional_text(card.get("anchorAt")),
        "url": mapped_item["url"],
        "time": _time(item.get("publishedAt"), card.get("anchorAt")),
        "relevance_score": score,
    }


def map_hot_entry(entry):
    """AIHOT HotEntryView → 券商 Event 字典；无热榜日期时不虚构日期。"""
    story = entry.get("story") or {}
    source_names = entry.get("sourceNames")
    sources = list(source_names) if isinstance(source_names, list) else []
    return {
        "id": _namespaced_id(story.get("publicId")),
        "title": story.get("title"),
        "summary": entry.get("summary"),
        "recommend_reason": "",
        "hot_score": _number(entry.get("heat")),
        "event_date": None,
        "item_ids": [],
        "sources": sources,
        "tags": [],
        "business_domain": None,
        "direction": "other",
        "org": None,
        "org_group": None,
        "tech_tags": [],
        "item_count": 0,
        "source_count": _count(entry.get("sourceCount"), len(sources)),
        "created_at": None,
        "updated_at": None,
        "url": None,
        "time": None,
        "relevance_score": None,
    }


def map_topics(payload):
    """只投影有真实内容的机构主题，并映射为现有国内/国外/金融科技分组。"""
    topics = payload.get("topics") if isinstance(payload.get("topics"), list) else []
    grouped = {key: [] for key in ORG_GROUP_LABELS}
    for topic in topics:
        if not isinstance(topic, dict) or topic.get("group") != "company":
            continue
        metadata = ORG_TOPICS.get(topic.get("slug"))
        if not metadata or (_count(topic.get("total")) == 0 and not topic.get("latest")):
            continue
        name, group, _ = metadata
        latest = topic.get("latest") or {}
        grouped[group].append({
            "name": name,
            "count30": _count(topic.get("recent")),
            "latest_title": latest.get("title"),
            "latest_at": _optional_text(latest.get("at")),
        })
    result = []
    for group, label in ORG_GROUP_LABELS.items():
        orgs = sorted(grouped[group], key=lambda org: (-org["count30"], org["name"]))
        if orgs:
            result.append({"group": group, "group_label": label, "orgs": orgs})
    return result
