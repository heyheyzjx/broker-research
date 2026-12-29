"""券商动态 API：AIHOT 时间线、主题与存档，以及站点层的热点、APP 功能和简介。

/broker/timeline 与 /broker/pool 读取 AIHOT 精选、全部动态；/broker/topic-hub 与
/broker/topic-tags 提供主题视角；/broker/hot-events 从站点投影聚合热点。
/broker/events 保留旧筛选时间轴接口，供兼容调用。AIHOT 上游接口受
AIHOT_BROKER_ENABLED 控制，未启用时返回 503。
"""
from collections import Counter
from heapq import heappush, heapreplace
from itertools import chain
from typing import Annotated, Literal
from datetime import datetime, timedelta, timezone
import logging
import threading
import time
import os
import json
import re

from fastapi import APIRouter, HTTPException, Query, Request, Response

from app import broker_feedback
from app.model_config import routes
from app.broker_relevance import routine_reason, review_item
from app.peer_research import DatedItem, PublicPool
from app.aihot_broker import (ORG_BY_NAME, ORG_TOPICS, item_dates, item_direction, item_org,
                              map_hot_entry, map_item, map_timeline_card, map_topics)
from app.aihot_client import AIHOTClient, AIHOTUpstreamError, get_json

router = APIRouter()
logger = logging.getLogger(__name__)

DIRECTIONS = ("margin", "client", "internal", "other")  # margin 仅为旧数据兼容
BUSINESS_DOMAINS = ("wealth", "margin", "fintech", "cross", "industry",
                    "insight", "other")
BUSINESS_LINE_KEYS = ("margin", "wealth", "terminal", "organization", "industry")
BUSINESS_SUBTOPIC_KEYS = (
    "quota_rate", "rules_targets", "product_feature", "peer_data", "education_marketing",
    "product_shelf", "advisory_allocation", "segment_acquisition", "operating_data",
    "education", "other",
)

# 业务域多标签：wealth/margin/fintech/other 按主题标签命中（一条内容可同时命中多个业务域），
# industry/insight 仍走 AIHOT category；cross 兼容旧链接（交叉实践标签）
DOMAIN_TAGS = {"wealth": "财富管理", "margin": "融资融券", "fintech": "金融科技",
               "other": "其他业务", "cross": "交叉实践"}


def _apply_business_domain(params, domain):
    """精选/全部筛选：业务域代码 → AIHOT 查询参数（多标签命中优先于单选 category）。"""
    if not domain or domain == "all":
        return
    if domain in DOMAIN_TAGS:
        params["tag"] = DOMAIN_TAGS[domain]
    elif domain in ("industry", "insight"):
        params["category"] = domain


def _cn_today():
    return (datetime.utcnow() + timedelta(hours=8)).date()


def _aihot_enabled():
    return os.getenv("AIHOT_BROKER_ENABLED", "false").strip().lower() == "true"


def _require_aihot():
    if not _aihot_enabled():
        raise HTTPException(status_code=503,
                            detail="AIHOT 券商动态未启用（AIHOT_BROKER_ENABLED != true）")


def _aihot_list(payload, key):
    value = payload.get(key) or []
    if not isinstance(value, list):
        raise ValueError(f"AIHOT 响应字段 {key} 不是数组")
    return value


def _aihot_datetime(value):
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo:
        return parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


def _aihot_cn_date(value):
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo:
        parsed = parsed.astimezone(timezone(timedelta(hours=8)))
    return parsed.date()


def _aihot_pool_items(q="", tag=None):
    """按时间顺序逐批读公开摘要。首批元数据在迭代开始时填入，读完才发布汇总或缓存。"""
    params = {"channel": "all", "tab": "time", "scan": "research"}
    if q.strip():
        params["q"] = q.strip()
    if tag:
        params["tag"] = tag
    meta = {}
    return meta, _pool_reader(params, meta)


def _pool_reader(params, meta):
    path = "/api/site/pool"
    with AIHOTClient() as api:
        data = api.get(path, params=params)
        if not isinstance(data, dict):
            raise ValueError("资讯池响应无效")
        meta["todayCount"] = data.get("todayCount")
        if "nextBatch" not in data:
            # 主站先切换或采集端单独回退时，旧站忽略 scan，仍按每页 40 条返回。
            pages = data.get("pageCount")
            if type(pages) is not int or not 1 <= pages <= 50:
                raise ValueError("资讯池页数无效")
            for index in range(1, pages + 1):
                if index > 1:
                    data = api.get(path, params={**params, "page": index})
                if (not isinstance(data, dict) or not isinstance(data.get("items"), list)
                        or "nextBatch" in data or data.get("page", index) != index):
                    raise ValueError("资讯池分页变化")
                if index == 50 and len(data["items"]) >= 40:
                    raise ValueError("旧版资讯池可能截断，未发布不完整快照")
                yield from data["items"]
            return
        seen, cursors = set(), set()
        while True:
            if not isinstance(data, dict) or not isinstance(data.get("items"), list) or "nextBatch" not in data:
                raise ValueError("资讯池缺少续读信息")
            rows, cursor = data["items"], data["nextBatch"]
            if len(rows) > 160 or (cursor is not None and (not isinstance(cursor, str) or not rows
                    or not re.fullmatch(r"research1\.[A-Za-z0-9_-]{1,360}", cursor) or cursor in cursors)):
                raise ValueError("资讯池续读位置无效")
            for row in rows:
                ident = row.get("id") if isinstance(row, dict) else None
                if not isinstance(ident, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", ident) or ident in seen:
                    raise ValueError("资讯池文章标识缺失或变动，放弃刷新")
                seen.add(ident)
                yield row
            if cursor is None:
                return
            cursors.add(cursor)
            data = api.get(path, params={**params, "cursor": cursor})


def _aihot_with_original_url(mapped, item_id, *, verify=None):
    """FeedItemSummary 不含链接；仅对最终当前页补读详情，避免整库逐条请求。"""
    if mapped.get("url"):
        return mapped
    raw_id = (item_id or "").removeprefix("aihot-")
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", raw_id):
        raise ValueError("AIHOT 条目 ID 不合法")
    detail = get_json(f"/api/site/items/{raw_id}")
    links = detail.get("links") or {}
    mapped["url"] = links.get("original") or None
    if verify is not None:
        from app.peer_research import verified_quotes
        from app.practices import practice_changes
        mapped["verified"] = verified_quotes(verify, detail.get("body") or {}, practice_changes)
    return mapped


def _aihot_summary():
    pool, raw_items = _aihot_pool_items()
    today = _cn_today()
    week_start = today - timedelta(days=6)
    cutoff = datetime.utcnow() - timedelta(hours=24)
    today_dist, tag_counts = Counter(), Counter()
    active = set()
    for raw in raw_items:
        # 统计无需构造研究卡、匹配机构别名或判断是否为例行稿。
        reported, collected = item_dates(raw)
        day = _aihot_cn_date(reported or collected)
        tags = raw["tags"] if isinstance(raw.get("tags"), list) else ()
        if day == today:
            today_dist[item_direction(tags)] += 1
        if day and week_start <= day <= today:
            tag_counts.update(tag for tag in tags if tag in ORG_BY_NAME)
        if (_aihot_datetime(collected or reported) or datetime.min) >= cutoff:
            active.add((raw.get("source") or {}).get("name"))
    today_count = pool.get("todayCount")
    today_block = {"total": int(today_count) if today_count is not None else sum(today_dist.values())}
    for direction in DIRECTIONS:
        today_block[direction] = today_dist.get(direction, 0)
    hot = get_json("/api/site/hot")
    week_top = [map_hot_entry(entry) for entry in _aihot_list(hot, "entries")[:8]]
    company_top = [{"name": name, "count": count} for name, count in tag_counts.most_common(10)]
    stats = get_json("/api/site/stats")
    sources = {source.get("name") for source in stats.get("sampleSources") or []
               if source.get("name") and source.get("name") != "券商研究旧券商条目"}
    active.intersection_update(sources)
    sources_health = {
        "enabled": len(sources),
        "ok_yesterday": len(active),
        "failed": [{"name": name} for name in sorted(sources - active)],
    }
    return {"today": today_block, "week_top": week_top,
            "company_top": company_top, "sources_health": sources_health}


def _aihot_events(q, business_domain, direction, org_group, org, days, sort,
                  page, page_size):
    org_metadata = ORG_BY_NAME.get(org) if org else None
    if org and (not org_metadata or (org_group and org_metadata[1] != org_group)):
        return {"total": 0, "items": []}
    params = {"channel": "all", "limit": 40}
    if business_domain != "all":
        _apply_business_domain(params, business_domain)
    if org_metadata:
        params["tag"] = f"entity:{org_metadata[2]}"
    cards = []
    seen_cursors = set()
    while True:
        data = get_json("/api/site/timeline", params=params)
        for raw in _aihot_list(data, "cards"):
            if routine_reason(raw.get("item") or {}):
                continue
            card = map_timeline_card(raw)
            if org_metadata:
                card["org"] = org
                card["org_group"] = org_metadata[1]
            cards.append(card)
        cursor = data.get("nextCursor")
        if not cursor:
            break
        if cursor in seen_cursors:
            raise ValueError("AIHOT timeline 返回重复 nextCursor")
        seen_cursors.add(cursor)
        params["cursor"] = cursor

    needle = q.strip().casefold()
    cutoff = (_cn_today() - timedelta(days=days - 1)).isoformat()
    cards = [card for card in cards
             if card.get("event_date") and card["event_date"] >= cutoff
             and (not needle or needle in (card.get("title") or "").casefold()
                  or needle in (card.get("summary") or "").casefold())
             and (direction == "all" or card.get("direction") == direction)
             and (not org_group or card.get("org_group") == org_group)
             and (not org or card.get("org") == org)]
    if sort == "relevance":
        cards.sort(key=lambda card: (card.get("relevance_score") or 0,
                                     card.get("event_date") or ""), reverse=True)
    else:
        cards.sort(key=lambda card: (card.get("event_date") or "",
                                     card.get("created_at") or ""), reverse=True)
    total = len(cards)
    start = (page - 1) * page_size
    page_cards = cards[start:start + page_size]
    for card in page_cards:
        if card.get("item_ids"):
            _aihot_with_original_url(card, card["item_ids"][0])
    return {"total": total, "items": page_cards}


def _aihot_items(q, direction, org_group, org, since, page, page_size):
    org_metadata = ORG_BY_NAME.get(org) if org else None
    if org and (not org_metadata or (org_group and org_metadata[1] != org_group)):
        return {"total": 0, "items": []}
    tag = f"entity:{org_metadata[2]}" if org_metadata else None
    _, raw_items = _aihot_pool_items(q, tag=tag)
    since_dt = datetime.strptime(since, "%Y-%m-%d")
    needle = q.strip().casefold()
    # 披露时间可能不同于资讯池的排序时间。全量计数，只保留截至目标页的前若干条，
    # 同一披露时间保持上游先后顺序，最后只组装和补链接到当页。
    start, end = (page - 1) * page_size, page * page_size
    best, total = [], 0
    for raw in raw_items:
        published, collected = item_dates(raw)
        item_time = _aihot_datetime(published or collected)
        if not item_time or item_time < since_dt:
            continue
        if needle and not (needle in (raw.get("title") or "").casefold()
                           or needle in (raw.get("summary") or "").casefold()):
            continue
        if direction and direction != "all":
            tags = raw.get("tags")
            if item_direction(tags if isinstance(tags, list) else ()) != direction:
                continue
        if org_group and not org_metadata and item_org(raw)[1] != org_group:
            continue
        candidate = (item_time, -total, raw)
        total += 1
        if len(best) < end:
            heappush(best, candidate)
        elif candidate > best[0]:
            heapreplace(best, candidate)
    fields = ("id", "title", "url", "source", "org", "org_group", "direction",
              "published_at", "collected_at", "status", "overall_score")
    page_items = []
    if total > start:
        best.sort(reverse=True)
        for _, _, raw in best[start:]:
            item = map_item(raw)
            if org_metadata:
                item["org"] = org
                item["org_group"] = org_metadata[1]
            item["status"] = "正常"
            _aihot_with_original_url(item, item["id"])
            page_items.append(item)
    return {"total": total,
            "items": [{key: item.get(key) for key in fields}
                      for item in page_items]}


def _aihot_orgs():
    groups = map_topics(get_json("/api/site/topics"))
    return [{"group": group["group"], "group_label": group["group_label"],
             "orgs": [{"name": org["name"], "count": org["count30"]}
                      for org in group["orgs"]]}
            for group in groups]


# ═══════════════ 精选与主题（AIHOT 原样透传） ═══════════════

DOMAIN_TOPIC_TAGS = ("财富管理", "融资融券", "金融科技", "其他业务")
FORM_TOPIC_TAGS = ("政策/监管", "行业动态", "研究/复盘", "教程/解读", "其他")


@router.get("/broker/topic-tags")
def broker_topic_tags(view: str = Query("domain"), limit: int = Query(300, ge=50, le=800)):
    """主题-标签视角：按业务域或内容形态聚合近期文章（供主题页 tab 卡片）。"""
    if view not in ("domain", "form"):
        raise HTTPException(status_code=400, detail="view 只能是 domain/form")
    wanted = DOMAIN_TOPIC_TAGS if view == "domain" else FORM_TOPIC_TAGS
    _require_aihot()
    items = []
    try:
        cursor = None
        for _ in range(4):  # 最多 4 页，避免长时间占用
            params = {"channel": "all", "limit": 100}
            if cursor:
                params["cursor"] = cursor
            data = get_json("/api/site/pool", params=params)
            page_items = _aihot_list(data, "items")
            items.extend(page_items)
            cursor = data.get("nextCursor")
            if not cursor or not page_items or len(items) >= limit:
                break
    except AIHOTUpstreamError as e:
        logger.exception("AIHOT topic-tags 读取失败")
        raise HTTPException(status_code=502, detail=f"AIHOT 读取失败：{str(e)[:200]}")

    cards = []
    for tag in wanted:
        matched = [it for it in items if tag in (it.get("tags") or [])]
        if not matched:
            continue
        latest = max(matched, key=lambda it: it.get("publishedAt") or it.get("timelineAt") or "")
        cards.append({
            "name": tag,
            "count30": len(matched),
            "latest_title": latest.get("title"),
            "latest_at": latest.get("publishedAt") or latest.get("timelineAt"),
        })
    cards.sort(key=lambda c: -c["count30"])
    label = "按业务域" if view == "domain" else "按内容形态"
    return {"group": view, "group_label": label, "orgs": cards, "sampled": len(items)}


@router.get("/broker/apps/catalog")
def broker_apps_catalog(lite: bool = False):
    """APP 目录：静态元信息 + 全量版本台账统计，不依赖精选投影。"""
    from app.deps import SessionLocal
    from app.app_identity import catalog as app_catalog
    from app.app_icons import listing_stats
    catalog = app_catalog()
    if lite:
        from app.app_icons import listings, attach_icons
        from app.app_features import load_feature_catalog
        from app.deps import redis_client
        from redis.exceptions import RedisError
        with SessionLocal() as db:
            apps = listings(db, catalog)
        try:
            attach_icons(apps, redis_client)
        except RedisError:
            logger.warning("图标缓存不可用")
        return {"apps": apps, "total": len(apps), **load_feature_catalog()}
    with SessionLocal() as db:
        stats = {}
        for row in listing_stats(db, catalog):
            stat = stats.setdefault(row.canonical, {"total": 0, "latest_at": None})
            stat["total"] += row.total
            if row.published_at:
                stat["latest_at"] = max(stat["latest_at"] or "", row.published_at.isoformat())
    out = []
    for app in catalog:
        stat = stats.get(app["source_id"], {})
        out.append({**app, "app_key": app["source_id"],
                    "update_count": stat.get("total", 0), "latest_at": stat.get("latest_at")})
    out.sort(key=lambda a: a["latest_at"] or "", reverse=True)
    return {"total": len(out), "apps": out}


@router.get("/broker/apps/icon")
def broker_icon(ref: str = Query(..., pattern=r"^[0-9]{5,15}:[0-9a-f]{16}$")):
    import base64
    from fastapi.responses import Response
    from app.deps import redis_client
    value = redis_client.get("terminal:icon:" + ref)
    if not value:
        raise HTTPException(404)
    image = base64.b64decode(value)
    return Response(image, media_type="image/png" if image.startswith(b"\x89PNG") else "image/jpeg",
                    headers={"Cache-Control": "private, max-age=31536000, immutable",
                             "X-Content-Type-Options": "nosniff"})


@router.get("/broker/apps/vision")
def broker_apps_vision(broker: str = Query(...), version: str = Query(""),
                       store: str = Query("app_store")):
    """AI 读图：把发布方更新说明与截图识图合并为该版本的「当次更新具体说明」，逐版本持久保存。

    规则：
    1) 指定 version（默认当前目录版本）：优先读该版本 InfoItem.score_json.version_notes，
       再读 Redis（key 含版本号）；都没有才调用视觉模型。
    2) 识图结果与发布方说明（InfoItem.summary，即 App Store 更新说明）合并保存，
       写入该版本全部匹配 InfoItem.score_json.version_notes + Redis，不随版本更替丢失。
    3) 兼容旧字段 vision_summary：无 version_notes 时回退读它。"""
    if not isinstance(store, str):
        store = "app_store"  # 直接调用时不经过 FastAPI 的 Query 默认值解析
    from app.deps import SessionLocal, redis_client
    from app.models import InfoItem
    import httpx
    path = os.path.join(os.path.dirname(__file__), "..", "data", "app_catalog.json")
    with open(path, encoding="utf-8") as f:
        catalog = json.load(f)
    if store != "app_store":
        raise HTTPException(status_code=400, detail="非 App Store 版本没有可复用的 iOS 截图识图")
    app = next((a for a in catalog if a["broker"] == broker), None)
    if not app or not app.get("screenshots"):
        raise HTTPException(status_code=404, detail="该 APP 无可用截图")
    if not version:
        version = app.get("version") or "unknown"
    key = "app-vision:%s:%s" % (broker, version)  # 仅 App Store 使用；保留既有缓存键

    def note_from(sj):
        """score_json 里的当次说明：新字段优先，旧 vision_summary 兜底。"""
        if not isinstance(sj, dict):
            return None
        return sj.get("version_notes") or sj.get("vision_summary")

    cached = redis_client.get(key)
    if cached:
        return {"summary": cached, "cached": True, "app_name": app["app_name"], "version": version}

    db = SessionLocal()
    try:
        row = (db.query(InfoItem)
               .filter(InfoItem.source == broker + "APP更新",
                       InfoItem.url.like("%?v=" + version))
               .order_by(InfoItem.published_at.desc())
               .first())
        saved = note_from(row.score_json) if row else None
        if saved:
            redis_client.set(key, saved)
            return {"summary": saved, "cached": True, "app_name": app["app_name"], "version": version}
    finally:
        db.close()

    if not routes.vision.model:
        raise HTTPException(status_code=503, detail="暂未配置截图识别模型")

    content = [{"type": "text", "text": "以下是券商 APP「%s」（%s）v%s 的版本界面截图。请根据截图内容，提炼这个版本的功能重点或界面亮点，用中文简短列出，只描述截图中能确认的内容，不要臆测。"
                % (app["app_name"], broker, version)}]
    for u in app["screenshots"][:4]:
        content.append({"type": "image_url", "image_url": {"url": u}})
    try:
        res = httpx.post(routes.vision.chat_url,
                         headers=routes.vision.headers(), trust_env=not routes.unified,
                         json={"model": routes.vision.model,
                               "messages": [{"role": "user", "content": content}],
                               "max_tokens": 800},
                         timeout=120)
        res.raise_for_status()
        seen = res.json()["choices"][0]["message"]["content"]
    except Exception as e:
        logger.warning("APP 读图失败 %s", type(e).__name__)
        raise HTTPException(status_code=502, detail="截图识别失败，请稍后重试")

    # 发布方更新说明（该版本 InfoItem.summary）+ 识图要点 → 当次更新具体说明
    publisher = ""
    db = SessionLocal()
    try:
        rows = (db.query(InfoItem)
                .filter(InfoItem.source == broker + "APP更新",
                        InfoItem.url.like("%?v=" + version))
                .all())
        for r in rows:
            if r.summary and r.summary.strip():
                publisher = r.summary.strip()
                break
        summary = "【发布方说明】\n%s\n\n【界面识图要点】\n%s" % (publisher, seen) if publisher else seen
        for r in rows:
            sj = dict(r.score_json or {})
            sj["version_notes"] = summary
            r.score_json = sj
        db.commit()
        from app.app_versions import mark_version_for_reextraction
        for r in rows:
            mark_version_for_reextraction(db, url=r.url, version_notes=summary)
    except Exception as e:
        db.rollback()
        logger.warning("当次更新说明写回 InfoItem 失败: %s", e)
    finally:
        db.close()
    try:
        redis_client.set(key, summary)  # 永久缓存（key 含版本号）
    except Exception:
        pass
    return {"summary": summary, "cached": False, "app_name": app["app_name"], "version": version}


@router.get("/broker/apps/features/matrix")
def broker_feature_matrix(days: int = Query(365, ge=0, le=3650), brokers: str = Query(""),
                          appKeys: str = Query(""), compact: bool = False):
    """具体功能 × APP 三态矩阵；appKeys 可筛选最多四家进行对比。"""
    from app.app_features import feature_matrix
    from app.deps import SessionLocal
    blist = [b.strip() for b in brokers.split(",") if b.strip()] or None
    keys = [k.strip() for k in appKeys.split(",") if k.strip()] or None
    if keys and len(keys) > 4:
        raise HTTPException(status_code=400, detail="功能对比最多选择 4 家 APP")
    db = SessionLocal()
    try:
        return feature_matrix(db, days=days, brokers=blist, app_keys=keys, compact=compact)
    finally:
        db.close()


@router.get("/broker/apps/features/timeline")
def broker_feature_timeline(domain: str = Query(""), featureKey: str = Query(""),
                            days: int = Query(365, ge=0, le=3650),
                            limit: int = Query(200, ge=10, le=500), appKey: str = "",
                            offset: Annotated[int, Query(ge=0, le=2147483647)] = 0):
    """按具体功能或功能域查看跨 APP 演进；days=0 表示全部历史。"""
    from app.app_features import feature_timeline, feature_catalog_map, DOMAIN_LABELS
    from app.deps import SessionLocal
    if not domain and not featureKey:
        raise HTTPException(status_code=400, detail="domain 或 featureKey 必须提供一个")
    if domain and domain not in DOMAIN_LABELS:
        raise HTTPException(status_code=400, detail="未知功能域")
    if featureKey and featureKey not in feature_catalog_map():
        raise HTTPException(status_code=400, detail="未知 featureKey")
    db = SessionLocal()
    try:
        return feature_timeline(db, domain=domain or None, feature_key=featureKey or None,
                                days=days, limit=limit, app_key=appKey or None, offset=offset)
    finally:
        db.close()


@router.get("/broker/about")
def broker_about():
    """简介页统计：信源/文章/精选/APP 数量（AIHOT stats + APP 目录）。"""
    _require_aihot()
    try:
        stats = get_json("/api/site/stats")
    except AIHOTUpstreamError as e:
        raise HTTPException(status_code=502, detail=f"AIHOT 读取失败：{str(e)[:200]}")
    from app.app_features import load_catalog
    return {"sources": stats.get("sources"), "items": stats.get("items"),
            "selected": stats.get("selected"), "sourceKinds": stats.get("sourceKinds"),
            "apps": len(load_catalog())}


@router.get("/broker/about-flow")
def broker_about_flow():
    """简介页桑基图数据：具体信源清单（AIHOT admin sources，失败回退 sampleSources）。"""
    _require_aihot()
    sources = []
    try:
        from app.aihot_admin import request as aihot_request
        d = aihot_request("GET", "/api/admin/sources", params={"limit": 500})
        if isinstance(d, tuple):
            d = d[1] if len(d) > 1 else {}
        raw = d.get("sources") or d.get("items") or d.get("rows") or []
        sources = [{"name": s.get("name"), "kind": s.get("kind")} for s in raw if s.get("name")]
    except Exception as e:
        logger.warning("AIHOT 信源清单读取失败: %s", e)
        stats = get_json("/api/site/stats")
        sources = [{"name": s.get("name"), "kind": s.get("kind")}
                   for s in stats.get("sampleSources") or [] if s.get("name")]
    # sankey 节点名必须唯一：同名信源去重
    seen = set()
    sources = [s for s in sources if not (s["name"] in seen or seen.add(s["name"]))]
    return {"sources": sources}


@router.get("/broker/apps/channels")
def broker_app_channels(appKey: Annotated[str, Query(min_length=1, max_length=120)]):
    """同一 APP 各商店最新收录及 iOS 原文对照。"""
    from app.app_ledger import channel_snapshot
    from app.deps import SessionLocal
    if not appKey.strip() or "\x00" in appKey:
        raise HTTPException(status_code=400, detail="无效的 APP 标识")
    with SessionLocal() as db:
        return channel_snapshot(db, appKey.strip())


@router.get("/broker/apps")
def broker_apps(days: int = Query(30, ge=0, le=3650),
                broker: str = Query(""), appKey: str = Query(""),
                store: str = Query(""), limit: int = Query(500, ge=10, le=2000),
                offset: Annotated[int, Query(ge=0, le=2147483647)] = 0,
                q: Annotated[str, Query(max_length=100)] = "",
                quality: Literal["", "valid", "vague", "duplicate", "undisclosed"] = "",
                collapse: bool = False, featureKey: str = "", adjacent: bool = False):
    """版本演进，先筛选再分页。各项统计覆盖全部匹配版本。"""
    from app.app_features import feature_catalog_map
    from app.app_ledger import version_page
    from app.deps import SessionLocal
    if featureKey and featureKey not in feature_catalog_map():
        raise HTTPException(status_code=400, detail="未知 featureKey")
    if "\x00" in q:
        raise HTTPException(status_code=400, detail="无效搜索词")
    with SessionLocal() as db:
        return version_page(db, days=days, broker=broker.strip(), app_key=appKey.strip(), store=store.strip(),
                            limit=limit, offset=offset, q=q, quality=quality, collapse=collapse,
                            feature_key=featureKey, adjacent=adjacent)


@router.get("/broker/apps/versions.csv")
def broker_app_versions_csv(
    broker: Annotated[str, Query(max_length=100)] = "",
    appKey: Annotated[str, Query(max_length=120)] = "",
    store: Literal["app_store", "xiaomi", "tencent", "tracked"] = "tracked",
    q: Annotated[str, Query(max_length=100)] = "",
    quality: Literal["", "valid", "vague", "duplicate", "undisclosed"] = "",
    featureKey: Annotated[str, Query(max_length=100)] = "",
):
    """导出筛选范围内的全部逐版记录。同文不折叠，仅使用公开版本字段和对应的功能证据。"""
    from app.app_features import feature_catalog_map
    from app.app_ledger_csv import download
    if featureKey and featureKey not in feature_catalog_map():
        raise HTTPException(status_code=400, detail="未知 featureKey")
    if any("\x00" in s for s in (q, appKey, broker)):
        raise HTTPException(status_code=400, detail="无效筛选词")
    return download(broker=broker.strip(), app_key=appKey.strip(), store=store, q=q,
                    quality=quality, feature_key=featureKey)


@router.get("/broker/hot-events")
def broker_hot_events(days: int = Query(30, ge=1, le=90),
                      top: int = Query(8, ge=3, le=20)):
    """事件追踪：基于 AIHOT story 的行业级事件（后验聚合：有多源后续才成事件）。"""
    from app.story_events import build_events
    _require_aihot()
    try:
        return build_events(days=days, top=top)
    except AIHOTUpstreamError as e:
        logger.exception("事件追踪读取失败")
        raise HTTPException(status_code=502, detail=f"AIHOT 读取失败：{str(e)[:200]}")


STORY_PUBLIC_ID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


@router.get("/broker/stories/{public_id}")
def broker_story(public_id: str):
    """事件详情：AIHOT story 摘要 + 进展时间线（精选/全部页展开事件脉络用）。"""
    if not STORY_PUBLIC_ID_RE.fullmatch(public_id or ""):
        raise HTTPException(status_code=400, detail="story id 不合法")
    _require_aihot()
    try:
        return get_json(f"/api/site/stories/{public_id}")
    except AIHOTUpstreamError as e:
        logger.exception("AIHOT story 读取失败")
        raise HTTPException(status_code=502, detail=f"AIHOT 读取失败：{str(e)[:200]}")


@router.get("/broker/timeline")
def broker_timeline(channel: str = Query("all"),
                    category: str = Query(""),
                    tag: str = Query(""),
                    businessLine: str = Query(""),
                    subTopic: str = Query(""),
                    sort: str = Query("time"),
                    limit: int = Query(40, ge=1, le=100),
                    cursor: str = Query(""), request: Request = None):
    """精选时间线：支持旧业务域以及结构化主归属、子类和优先级筛选。"""
    if channel not in ("all", "firstParty"):
        raise HTTPException(status_code=400, detail="channel 只能是 all/firstParty")
    if category and category != "all" and category not in BUSINESS_DOMAINS:
        raise HTTPException(
            status_code=400,
            detail="category 只能是 wealth/margin/fintech/cross/industry/insight")
    if businessLine and businessLine not in BUSINESS_LINE_KEYS:
        raise HTTPException(status_code=400, detail="无效 businessLine")
    if subTopic and subTopic not in BUSINESS_SUBTOPIC_KEYS:
        raise HTTPException(status_code=400, detail="无效 subTopic")
    if sort not in ("time", "priority"):
        raise HTTPException(status_code=400, detail="sort 只能是 time/priority")
    _require_aihot()
    params = {"channel": channel, "limit": limit, "sort": sort}
    if category and category != "all":
        _apply_business_domain(params, category)
    if tag.strip():
        params["tag"] = tag.strip()
    if businessLine:
        params["businessLine"] = businessLine
    if subTopic:
        params["subTopic"] = subTopic
    if cursor.strip():
        params["cursor"] = cursor.strip()
    try:
        # 若整页都被过滤，有限地向后取页，保留上游游标供继续加载。
        seen = {params.get("cursor")}
        for _ in range(3):
            data = get_json("/api/site/timeline", params=params)
            cards = [card for card in _aihot_list(data, "cards")
                     if not routine_reason(card.get("item") or {})]
            cursor = data.get("nextCursor")
            if not cursor or cards:
                break
            if cursor in seen:
                raise HTTPException(502, "精选分页游标重复")
            seen.add(cursor)
            params["cursor"] = cursor
        if request:
            items = [card["item"] for card in cards if isinstance(card.get("item"), dict)]
            broker_feedback.attach(items, request.state.user["id"])
        return {**data, "cards": cards}
    except AIHOTUpstreamError as e:
        logger.exception("AIHOT timeline 读取失败")
        raise HTTPException(status_code=502, detail=f"AIHOT 读取失败：{str(e)[:200]}")



# ═══════════════ 工作台聚合 ═══════════════

@router.get("/broker/summary")
def broker_summary():
    """券商动态工作台：今日新增与方向分布 / 近7日热度 top8 / 活跃公司榜 top10 / 信源健康。
    全规则化聚合、零 LLM；AIHOT 未启用或读取失败时抛错（不再回退旧库管线）。"""
    _require_aihot()
    try:
        return _aihot_summary()
    except (ValueError, AIHOTUpstreamError) as e:
        logger.exception("AIHOT summary 读取失败")
        raise HTTPException(status_code=502, detail=f"AIHOT 读取失败：{str(e)[:200]}")


# ═══════════════ 机构维度 ═══════════════

@router.get("/broker/orgs")
def broker_orgs():
    """近 30 天机构事件榜：只列有事件的机构，组内按事件数倒序；空组不返回。"""
    _require_aihot()
    try:
        return _aihot_orgs()
    except (ValueError, AIHOTUpstreamError) as e:
        logger.exception("AIHOT topics 机构列表读取失败")
        raise HTTPException(status_code=502, detail=f"AIHOT 读取失败：{str(e)[:200]}")


@router.get("/broker/topics")
def broker_topics():
    """机构主题总览：正常条目按 org/org_group 聚合。
    count30 只计近 30 天；latest_title/latest_at 取该机构全部正常条目的最新一条。"""
    _require_aihot()
    try:
        return map_topics(get_json("/api/site/topics"))
    except (ValueError, AIHOTUpstreamError) as e:
        logger.exception("AIHOT topics 读取失败")
        raise HTTPException(status_code=502, detail=f"AIHOT 读取失败：{str(e)[:200]}")


# ═══════════════ 动态流与存档检索 ═══════════════

@router.get("/broker/events")
def broker_events(q: str = Query(""),
                  business_domain: str = Query("all"),
                  direction: str = Query("all"),
                  org_group: str = Query(""),
                  org: str = Query(""),
                  days: int = Query(7, ge=1, le=365),
                  sort: str = Query("date"),
                  page: int = Query(1, ge=1),
                  page_size: int = Query(20, ge=1, le=100)):
    """事件时间轴：支持业务域、应用方向、机构筛选及按契合度排序。"""
    if direction != "all" and direction not in DIRECTIONS:
        raise HTTPException(status_code=400,
                            detail="direction 只能是 all/margin/client/internal/other")
    if business_domain != "all" and business_domain not in BUSINESS_DOMAINS:
        raise HTTPException(
            status_code=400,
            detail="business_domain 只能是 all/wealth/margin/fintech/cross/industry/insight/other")
    if sort not in ("date", "relevance"):
        raise HTTPException(status_code=400, detail="sort 只能是 date/relevance")
    _require_aihot()
    try:
        return _aihot_events(q, business_domain, direction, org_group, org,
                             days, sort, page, page_size)
    except (ValueError, AIHOTUpstreamError) as e:
        logger.exception("AIHOT timeline 读取失败")
        raise HTTPException(status_code=502, detail=f"AIHOT 读取失败：{str(e)[:200]}")


@router.get("/broker/items")
def broker_items(q: str = Query(""),
                 direction: str = Query(""),
                 org_group: str = Query(""),
                 org: str = Query(""),
                 since: str = Query("2026-01-01"),
                 page: int = Query(1, ge=1),
                 page_size: int = Query(20, ge=1, le=100)):
    """存档检索：AIHOT pool 条目列表。日期以 published_at 优先、collected_at 兜底。"""
    try:
        since_dt = datetime.strptime(since, "%Y-%m-%d")
    except ValueError:
        raise HTTPException(status_code=400, detail="since 格式应为 YYYY-MM-DD")
    if direction and direction != "all" and direction not in DIRECTIONS:
        raise HTTPException(status_code=400,
                            detail="direction 只能是 all/margin/client/internal/other")
    _require_aihot()
    try:
        return _aihot_items(q, direction, org_group, org, since, page, page_size)
    except (ValueError, AIHOTUpstreamError) as e:
        logger.exception("AIHOT pool 读取失败")
        raise HTTPException(status_code=502, detail=f"AIHOT 读取失败：{str(e)[:200]}")




# ═══════════════ 全部动态（AIHOT pool：含未精选但可浏览内容） ═══════════════

# Only public upstream data is shared. Sign links and attach feedback after each read.
_HOME_LOCKS = {line: threading.Lock() for line in ("", "margin", "wealth")}
_HOME_PAGES = {}


def _home_page(params):
    line = params.get("businessLine", "")
    default = {"channel": "all", "tab": "time", "page": 1, "sort": "time"}
    if line:
        default["businessLine"] = line
    if line not in _HOME_LOCKS or params != default:
        return get_json("/api/site/pool", params=params)
    with _HOME_LOCKS[line]:
        expires, data = _HOME_PAGES.get(line, (0, None))
        if data is not None and time.monotonic() < expires:
            return data
        data = get_json("/api/site/pool", params=params)
        if isinstance(data.get("items"), list) and all(isinstance(i, dict) for i in data["items"]):
            _HOME_PAGES[line] = (time.monotonic() + 45, data)
        return data


@router.get("/broker/margin-contracts")
def margin_contracts(response: Response):
    """已核对的官网合同和修订材料，只合并有权查看的公开动态。"""
    from app.margin_contracts import index

    response.headers["Cache-Control"] = "private, no-store"
    try:
        return index()
    except (KeyError, OSError, TypeError, ValueError) as exc:
        logger.warning("合同目录未通过校验 (%s)", type(exc).__name__)
        raise HTTPException(503, detail="两融合同目录暂不可用，请稍后重试") from exc


def _contract_read(response, uid=None, download=False, *, amendments=False, search=None, subject=None, conditions=False):
    from urllib.parse import quote

    from sqlalchemy.exc import SQLAlchemyError

    from app import contract_store, contract_search
    from app.deps import engine

    headers = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
    response.headers.update(headers)
    if uid is not None and not contract_store.ID.fullmatch(uid):
        raise HTTPException(404, "未找到可查看的合同存档", headers=headers)
    try:
        if conditions and (uid is not None or amendments or subject is not None or search is not None):
            raise HTTPException(422, "条件对读应单独查询", headers=headers)
        scope = contract_store.active()
        if uid is None and not scope.records and search is None and subject is None:
            return {"checked": scope.day, "documents": []}
        with engine.connect() as con:
            if conditions:
                return contract_store.condition_report(con, scope)
            if search is not None or subject is not None:
                if amendments or uid is not None:
                    raise contract_search.NarrowQuery()
                return contract_search.search(con, scope, search, subject=subject)
            if uid is None:
                return contract_store.library(con, scope, amendments=amendments)
            result = contract_store.read(con, scope, uid, file=download)
        if result is None:
            raise HTTPException(404, "未找到可查看的合同存档", headers=headers)
        if not download:
            return result
        row, blob = result
        clean = re.sub(r"[^\w（）《》-]", "_", row["title"])[:54]
        filename = f"{clean}-{uid[:8]}.{row['fileType']}"
        headers["Content-Disposition"] = "attachment; filename*=UTF-8''" + quote(filename, safe="")
        headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
        headers["Cross-Origin-Resource-Policy"] = "same-origin"
        return Response(content=blob, media_type="application/octet-stream", headers=headers)
    except contract_search.NarrowQuery as exc:
        if subject is not None:
            raise HTTPException(422, "专题不可用或结果过多，请改用关键词检索", headers=headers) from exc
        raise HTTPException(422, "请用 1 至 4 个关键词缩小检索范围，合计不超过 48 字", headers=headers) from exc
    except (OSError, LookupError, TypeError, ValueError, SQLAlchemyError) as exc:
        logger.warning("合同存档读取未完成 (%s)", type(exc).__name__)
        raise HTTPException(503, "合同存档暂不可用，可先查阅官网原件", headers=headers) from exc


@router.get("/broker/margin-contracts/library")
def contract_library(response: Response, amendments: bool = False, search: str | None = None,
                     subject: str | None = None, conditions: bool = False):
    return _contract_read(response, amendments=amendments, search=search, subject=subject, conditions=conditions)


@router.get("/broker/margin-contracts/library/{uid}")
def contract_clauses(uid: str, response: Response):
    return _contract_read(response, uid)


@router.get("/broker/margin-contracts/library/{uid}/file")
def contract_original(uid: str, response: Response):
    return _contract_read(response, uid, download=True)


@router.get("/broker/margin-series")
def margin_series(request: Request):
    """只按公开标题识别期号，不要求精选，也不推断缺期。"""
    from app.margin_series import broker_name, category, identify, topics

    _require_aihot()
    try:
        # 沿用原专题搜索，覆盖低于浏览分数门槛的百问旧稿。其他栏目共享公开池缓存，
        # 避免按券商或栏目逐个查询。仅在本次请求内组装账号专属原文地址。
        _, search = _aihot_pool_items(q="百问")
        raw = list(search)
        recent = _pool_all()
    except (ValueError, AIHOTUpstreamError) as exc:
        raise HTTPException(502, "专题暂不可用，请稍后重试") from exc
    groups, seen = {}, set()
    for item in chain(raw, recent):
        source = item.get("source")
        if isinstance(source, dict):
            source = source.get("name")
        title = item.get("title")
        ident = item.get("id")
        if not source or not title or not ident or ident in seen:
            continue
        match = identify(title, source)
        if not match:
            continue
        column, number = match
        seen.add(ident)
        day = _aihot_cn_date(item.get("publishedAt"))
        groups.setdefault((source, column), []).append({
            "id": ident, "businessLine": item.get("businessLine"),
            "issue": number, "title": title, "summary": item.get("summary") or "",
            "topics": topics(title, item.get("summary"), column),
            "day": day.isoformat() if day else None,
        })
    result = []
    for (source, column), rows in sorted(groups.items()):
        rows.sort(key=lambda r: (r["issue"], r["day"] or "", r["id"]))
        broker_feedback.attach_links(rows, request.state.user["id"])
        for row in rows:
            for key in ("key", "businessLine", "id"):
                row.pop(key, None)
        result.append({"source": source, "broker": broker_name(source), "column": column, "category": category(column),
                       "issues": len({r["issue"] for r in rows}), "items": rows})
    return {"series": result}


@router.get("/broker/pool")
def broker_pool(channel: str = Query("all"),
                category: str = Query(""),
                tag: str = Query(""),
                businessLine: str = Query(""),
                subTopic: str = Query(""),
                sort: str = Query("time"),
                tab: str = Query("time"),
                q: str = Query(""),
                page: int = Query(1, ge=1), request: Request = None):
    """全部动态：透传结构化筛选，原文在点击时按需读取。"""
    if channel not in ("all", "firstParty"):
        raise HTTPException(status_code=400, detail="channel 只能是 all/firstParty")
    if tab not in ("time", "relevance"):
        raise HTTPException(status_code=400, detail="tab 只能是 time/relevance")
    if category and category != "all" and category not in BUSINESS_DOMAINS:
        raise HTTPException(
            status_code=400,
            detail="category 只能是 wealth/margin/fintech/cross/industry/insight")
    if businessLine and businessLine not in BUSINESS_LINE_KEYS:
        raise HTTPException(status_code=400, detail="无效 businessLine")
    if subTopic and subTopic not in BUSINESS_SUBTOPIC_KEYS:
        raise HTTPException(status_code=400, detail="无效 subTopic")
    if sort not in ("time", "priority"):
        raise HTTPException(status_code=400, detail="sort 只能是 time/priority")
    _require_aihot()
    params = {"channel": channel, "tab": tab, "page": page, "sort": sort}
    if category and category != "all":
        _apply_business_domain(params, category)
    if tag.strip():
        params["tag"] = tag.strip()
    if businessLine:
        params["businessLine"] = businessLine
    if subTopic:
        params["subTopic"] = subTopic
    if q.strip():
        params["q"] = q.strip()
    try:
        started = time.perf_counter()
        data = _home_page(params)
        if request:
            request.state.pool_ms = (time.perf_counter() - started) * 1000
    except AIHOTUpstreamError as e:
        logger.exception("AIHOT pool 读取失败")
        raise HTTPException(status_code=502, detail=f"AIHOT 读取失败：{str(e)[:200]}")
    items = []
    for raw in _aihot_list(data, "items"):
        item = {
            "id": raw.get("id"),
            "title": raw.get("title"),
            "summary": raw.get("summary"),
            "category": raw.get("category"),
            "businessLine": raw.get("businessLine"),
            "subTopic": raw.get("subTopic"),
            "priority": raw.get("priority"),
            "tags": raw.get("tags") or [],
            "score": raw.get("score"),
            "selected": bool(raw.get("selected")),
            "source": raw.get("source") or {},
            "publishedAt": raw.get("publishedAt") or raw.get("timelineAt"),
        }
        items.append(review_item(item))
    if request:
        broker_feedback.attach(items, request.state.user["id"])
    return {"items": items, "pageCount": data.get("pageCount"),
            "total": data.get("total"), "page": page}


# ═══════════════ 主题聚合 v2（一篇文章可归属多个主题） ═══════════════
# AIHOT 原生主题是一文一组；这里基于文章池自建多归属聚合：
#   机构主题：标题/摘要命中主题名或别名即归属（可同时命中多家）
#   媒体主题：按信源名归属（示例刊物甲、示例刊物乙等）
#   方向主题：按 category / 标签归属（财富管理、融资融券等）

_TOPIC_META = {
    # slug: (别名列表)。未列出的主题用 AIHOT 主题名本身做关键词。
    "cicc": ["中金", "CICC"],
    "gtht": ["国泰君安", "海通证券"],
    "cgs": ["银河证券"],
    "htsc": ["华泰", "涨乐财富通"],
    "emsec": ["东方财富"],
    "cms": ["招商证券", "招证"],
    "tdx": ["通达信", "财富趋势"],
    "thinktrader": ["迅投", "ThinkTrader"],
    "rohon": ["融航"],
}
_MEDIA_TOPICS = [
    {"slug": "media-demo-a", "name": "示例刊物甲", "sources": ["示例刊物甲"]},
    {"slug": "media-demo-b", "name": "示例刊物乙", "sources": ["示例刊物乙"]},
    {"slug": "media-demo-c", "name": "示例刊物丙", "sources": ["示例刊物丙"]},
    {"slug": "media-demo-d", "name": "示例刊物丁", "sources": ["示例刊物丁"]},
    {"slug": "media-demo-e", "name": "示例刊物戊", "sources": ["示例刊物戊"]},
]
_FIELD_TAG_MAP = {
    "client-service": ["客户服务"],
    "internal-enablement": ["内部赋能"],
    "system-building": ["系统建设"],
    "app-features": ["APP功能", "APP新功能", "APP 功能"],
}

_POOL_LOCK = threading.Lock()
_POOL_CACHE = {"ts": 0.0, "items": []}
_TOPICS_CACHE = {"ts": 0.0, "topics": []}


def _pool_all():
    """四分钟后由首个读者触发预刷新，五分钟后仍按原来的硬期限同步更新。"""
    now = time.monotonic()
    ts = _POOL_CACHE["ts"]
    if ts and now - ts <= 300:
        items = _POOL_CACHE["items"]
        if now - ts >= 240 and now >= _POOL_CACHE.get("retry", 0) and _POOL_LOCK.acquire(False):
            try:
                threading.Thread(target=_refresh_pool, daemon=True, name="broker-pool").start()
            except RuntimeError:
                _POOL_LOCK.release()
                logger.warning("资讯池预刷新未启动")
        return items
    with _POOL_LOCK:
        if not _POOL_CACHE["ts"] or time.monotonic() - _POOL_CACHE["ts"] > 300:
            _load_pool()
        return _POOL_CACHE["items"]


def _refresh_pool():
    try:
        if time.monotonic() - _POOL_CACHE["ts"] >= 240:
            _load_pool()
    except Exception:
        _POOL_CACHE["retry"] = time.monotonic() + 30
        logger.warning("资讯池预刷新失败", exc_info=True)
    finally:
        _POOL_LOCK.release()


def _load_pool():
    _, raw = _aihot_pool_items()
    recs = PublicPool()
    for r in raw:
        published = r.get("publishedAt") or r.get("timelineAt") or ""
        recs.append(DatedItem(review_item({
            "id": r.get("id"),
            "title": r.get("title") or "",
            "summary": r.get("summary") or "",
            "category": r.get("category") or "",
            "businessLine": r.get("businessLine"),
            "priority": r.get("priority"),
            "reason": r.get("reason") if r.get("selected") else None,
            "subTopic": r.get("subTopic"),
            "tags": r.get("tags") or [],
            "score": r.get("score"),
            "selected": bool(r.get("selected")),
            "source": ((r.get("source") or {}).get("name")) or "",
            "publishedAt": published,
        }), _aihot_cn_date(published), disclosed=bool(r.get("publishedAt")),
            collected=_aihot_cn_date(r.get("discoveredAt"))))
    _POOL_CACHE["items"] = recs
    _POOL_CACHE["ts"] = time.monotonic()
    return recs


def _aihot_topics_all():
    """AIHOT 主题清单（机构 + 方向），缓存 10 分钟。"""
    import time as _time
    now = _time.time()
    if now - _TOPICS_CACHE["ts"] > 600 or not _TOPICS_CACHE["topics"]:
        data = get_json("/api/site/topics")
        _TOPICS_CACHE["topics"] = data.get("topics") or []
        _TOPICS_CACHE["ts"] = now
    return _TOPICS_CACHE["topics"]


def _topic_keywords(topic):
    name = topic.get("name") or ""
    return [key.casefold() for key in [name] + _TOPIC_META.get(topic.get("slug") or "", []) if key.strip()]


def _match_company(rec, topic):
    hay = (rec["title"] + " " + rec["summary"]).casefold()
    return any(k in hay for k in _topic_keywords(topic))


def _match_media(rec, mt):
    return any(src and src in rec["source"] for src in mt["sources"])


def _match_field(rec, topic):
    slug = topic.get("slug") or ""
    cat_map = {"wealth": "wealth", "margin": "margin", "fintech": "fintech",
               "cross": "cross", "industry": "industry", "insight": "insight"}
    if slug in cat_map and rec["category"] == cat_map[slug]:
        return True
    for tag in _FIELD_TAG_MAP.get(slug, []):
        if tag in rec["tags"]:
            return True
    return False


def _topic_items(matcher):
    return sorted([r for r in _pool_all() if matcher(r)],
                  key=lambda r: r["publishedAt"] or "", reverse=True)


_COMPANY_SUB_NAMES = {
    "cn_broker": ["中信证券", "国泰海通", "广发证券", "华泰证券", "招商证券", "中金公司",
                  "中国银河", "中信建投", "申万宏源", "国信证券", "东方财富证券", "东方证券",
                  "中泰证券", "长江证券", "方正证券", "兴业证券", "光大证券", "东吴证券",
                  "浙商证券", "国金证券", "南京证券", "华安证券", "国都证券", "国联民生"],
    "fintech": ["恒生电子", "同花顺", "金证股份", "财富趋势", "顶点软件", "赢时胜",
                "融航信息", "迅投"],
}
_GROUP_NAMES = {"cn_broker": "国内券商", "fintech": "金融科技",
                "media": "财经媒体", "field": "业务与技术方向"}


def _company_sub(topic):
    name = (topic.get("name") or "").casefold()
    for key, names in _COMPANY_SUB_NAMES.items():
        if any(n.casefold() in name for n in names):
            return key
    return "cn_broker"  # 兜底：未识别的机构主题默认归国内券商


def _count_topic(summary, row, recent):
    summary["total"] += 1
    summary["recent"] += int(recent)
    at = row["publishedAt"] or ""
    latest = summary["latest"]
    if not latest or at > (latest["at"] or ""):
        summary["latest"] = {"title": row["title"], "at": at or None}


def _topic_summary(slug, name, group, definition, items=(), sub=None):
    summary = {"slug": slug, "name": name, "group": group,
               "subGroup": sub or group, "groupName": _GROUP_NAMES.get(sub or group, group),
               "definition": definition, "total": 0, "recent": 0, "latest": None}
    if items:
        today = _cn_today()
        for row in items:
            day = _aihot_cn_date(row["publishedAt"])
            _count_topic(summary, row, day is not None and 0 <= (today - day).days < 30)
    return summary


@router.get("/broker/topic-hub")
def broker_topic_hub():
    """主题聚合总览（按机构）：国内券商 / 金融科技 / 国内财经媒体。

    业务与技术方向不再混入机构视角（主题页由“按业务域”tab 承载）。
    每个主题的计数基于文章池的多归属匹配（一文可入多主题）。"""
    _require_aihot()
    try:
        pool = _pool_all()
        topics = _aihot_topics_all()
    except (ValueError, AIHOTUpstreamError) as e:
        logger.exception("主题聚合读取失败")
        raise HTTPException(status_code=502, detail=f"AIHOT 读取失败：{str(e)[:200]}")
    company = [t for t in topics if t.get("group") == "company"
               and t.get("slug") in ORG_TOPICS
               and ORG_TOPICS[t["slug"]][1] != "intl_broker"]

    # 全部机构共享同一次快照，避免刷新期间各主题跨批次。列表只需计数和最新一条。
    company_s = [_topic_summary(t["slug"], t["name"], "company", t.get("definition") or "",
                                sub=_company_sub(t)) for t in company]
    media_s = [_topic_summary(t["slug"], t["name"], "media", f"{t['name']} 关于券商与金融科技的报道。",
                              sub="media") for t in _MEDIA_TOPICS]
    terms = [(key, i) for i, t in enumerate(company) for key in _topic_keywords(t)]
    today = _cn_today()
    for row in pool:
        text = (row["title"] + " " + row["summary"]).casefold()
        hits = [company_s[i] for i in {i for key, i in terms if key in text}]
        hits.extend(media_s[i] for i, mt in enumerate(_MEDIA_TOPICS) if _match_media(row, mt))
        if not hits:
            continue
        day = _aihot_cn_date(row["publishedAt"])
        recent = day is not None and 0 <= (today - day).days < 30
        for summary in hits:
            _count_topic(summary, row, recent)

    return {"groups": [
        {"key": "cn_broker", "name": "国内券商", "blurb": "按国内券商主体追踪新做法、新产品与系统建设"},
        {"key": "fintech", "name": "金融科技", "blurb": "按金融科技服务商与系统厂商追踪"},
        {"key": "media", "name": "财经媒体", "blurb": "按国内财经媒体报道机构追踪"},
    ], "topics": company_s + media_s}


@router.get("/broker/topic-hub/{slug}")
def broker_topic_hub_detail(slug: str, request: Request, page: int = Query(1, ge=1),
                            scope: Literal["all", "recent", "margin", "cases", "review"] = "all"):
    """机构详情只匹配当前机构。统计和研究提纲基于分页前的公开材料。"""
    from app.peer_research import institution_profile
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,59}", slug):
        raise HTTPException(status_code=400, detail="slug 不合法")
    _require_aihot()
    media = next((m for m in _MEDIA_TOPICS if m["slug"] == slug), None)
    try:
        if media:
            name = media["name"]
            items = _topic_items(lambda r: _match_media(r, media))
            topic = _topic_summary(slug, name, "media", f"{name} 关于券商与金融科技的报道。", items, sub="media")
        else:
            if slug not in ORG_TOPICS or ORG_TOPICS[slug][1] == "intl_broker":
                raise HTTPException(404, "机构不存在")
            company = next((t for t in _aihot_topics_all()
                            if t.get("slug") == slug and t.get("group") == "company"), None)
            if not company:
                raise HTTPException(404, "机构不存在")
            items = _topic_items(lambda r: _match_company(r, company))
            topic = _topic_summary(slug, company["name"], "company", company.get("definition") or "",
                                   items, sub=_company_sub(company))
    except (ValueError, AIHOTUpstreamError):
        logger.exception("读取机构档案失败")
        raise HTTPException(502, "读取机构档案失败，请稍后重试")
    profile, items = institution_profile(items, _TOPIC_META, _aihot_cn_date, _cn_today(), scope,
                                         signals=broker_feedback.research_signals(items))
    page_size = 20
    page = min(page, max(1, -(-len(items) // page_size)))
    start = (page - 1) * page_size
    page_items = items[start:start + page_size]
    out = [dict(r) for r in page_items]
    broker_feedback.attach(out, request.state.user["id"])
    return {"profile": profile, "scope": scope, "topic": {k: topic[k] for k in ("slug", "name", "group", "subGroup",
                                            "groupName", "definition", "total", "recent", "latest")},
            "items": out, "page": page, "pageCount": max(1, -(-len(items) // page_size)),
            "pageSize": page_size}


@router.get("/broker/research")
def peer_research(days: int = Query(7, ge=1, le=90), q: str = Query("", max_length=80),
                  domain: str = Query("", max_length=20), technology: str = Query("", max_length=20),
                  step: str = Query("", max_length=20), org: str = Query("", max_length=60),
                  view: str = Query("", max_length=12), selected: bool = False,
                  cases: bool = False, page: int = Query(1, ge=1), request: Request = None):
    from app.peer_research import research

    _require_aihot()
    try:
        started = time.perf_counter()
        pool = _pool_all()
        loaded = time.perf_counter()
        today = _cn_today()
        start = today - timedelta(days=days - 1)
        window = (pool if isinstance(pool, PublicPool) else PublicPool(pool)).window(start, today, _aihot_cn_date)
        signals = broker_feedback.research_signals(window)
        if request:
            request.state.pool_ms = (loaded - started) * 1000
            request.state.window_ms = (time.perf_counter() - loaded) * 1000
        return research(window, _TOPIC_META, _aihot_cn_date, today, days=days,
                        signals=signals,
                        q=q, domain=domain, technology=technology, step=step, org=org,
                        cases=cases, page=page, view=view, selected=selected)
    except (ValueError, AIHOTUpstreamError) as exc:
        raise HTTPException(status_code=502, detail="资讯池暂不可用，请稍后重试") from exc


@router.get("/broker/practices")
def practices(request: Request, response: Response, days: int = Query(365, ge=0, le=3660)):
    """只读对照。两类材料独立授权，取数失败时清楚标识缺失范围。"""
    from sqlalchemy.exc import SQLAlchemyError
    from app import deps
    from app.access import visible_menus
    from app.practices import app_evidence, comparison, news_evidence

    user = request.state.user
    today = _cn_today()
    start = today - timedelta(days=days - 1) if days else None
    rows = []
    response.headers["Cache-Control"] = "private, no-store"
    sources = {"news": "disabled", "app": "restricted"}
    audit = {}
    if _aihot_enabled():
        try:
            pool = _pool_all()
            if start:
                pool = (pool if isinstance(pool, PublicPool) else PublicPool(pool)).window(
                    start, today, _aihot_cn_date, include_collected=True)
            signals = broker_feedback.research_signals(pool)
            rows = list(news_evidence(pool, _TOPIC_META, _aihot_cn_date, today, days, signals))
            sources["news"] = "ok"
        except (ValueError, AIHOTUpstreamError):
            sources["news"] = "unavailable"
    if user["is_admin"] or any(m["code"] == "broker-terminal" for m in visible_menus(user)):
        try:
            with deps.SessionLocal() as db:
                apps = list(app_evidence(db, today, start, audit=audit))
            rows.extend(apps)
            sources["app"] = "ok"
        except (SQLAlchemyError, ValueError):
            sources["app"] = "unavailable"
    if "ok" not in sources.values():
        raise HTTPException(status_code=503, detail="当前没有可读取的公开材料，请稍后重试")
    return comparison(rows, today, start, sources, audit=audit)


@router.get("/broker/research/{item_id}")
def research_evidence(item_id: str):
    """只在用户查看证据时读取公开原文链接。"""
    from urllib.parse import urlsplit

    _require_aihot()
    try:
        item = next((r for r in _pool_all() if r["id"] == item_id), None)
        if not item:
            raise HTTPException(status_code=404, detail="资讯已不在公开池中")
        detail = _aihot_with_original_url({}, item_id, verify=item)
        url = detail["url"]
        parsed = urlsplit(url or "")
        if parsed.scheme not in ("https", "http") or not parsed.hostname or parsed.username:
            return {"url": None}
        return detail
    except (ValueError, AIHOTUpstreamError) as exc:
        raise HTTPException(status_code=502, detail="暂时无法核对原文") from exc


@router.get("/broker/original/{item_id}")
def broker_original(item_id: str, key: str, request: Request):
    from fastapi.responses import RedirectResponse
    from urllib.parse import urlsplit

    _require_aihot()
    broker_feedback.verify(item_id, key, request.state.user["id"])
    try:
        url = _aihot_with_original_url({}, item_id)["url"]
        parsed = urlsplit(url or "")
        if (parsed.scheme not in ("http", "https") or not parsed.hostname
                or parsed.username is not None or "\\" in url):
            raise HTTPException(404, "该条动态暂无可用原文")
        return RedirectResponse(url, headers={"Referrer-Policy": "no-referrer", "Cache-Control": "no-store"})
    except (AIHOTUpstreamError, ValueError) as exc:
        raise HTTPException(502, "原文暂不可用") from exc


@router.post("/broker/feedback/{item_id}")
def broker_vote(item_id: str, key: str, vote: broker_feedback.Vote, request: Request):
    _require_aihot()
    if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
        raise HTTPException(415, "需要 JSON")
    uid = request.state.user["id"]
    line = broker_feedback.verify(item_id, key, uid)
    return broker_feedback.save(item_id, line, uid, vote.choice)
