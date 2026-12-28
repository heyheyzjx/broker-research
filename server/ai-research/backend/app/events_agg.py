"""事件聚合：对近期 InfoItem 做向量聚类，把同一事件的多源报道合成一条时间线。

与 AIHOT 的 story/fact 归组互补：AIHOT 负责逐对判定，本模块负责把"同一监管事件下
多家机构的各自公告"这类 AIHOT 难以自动合并的条目在展示层聚合。只读主库，不改 AIHOT。
"""
import hashlib
import json
import logging
import os
import re
from datetime import datetime, timedelta

import httpx
from sqlalchemy import or_

from app.deps import redis_client
from app.models import InfoItem

logger = logging.getLogger(__name__)

EMBEDDING_BASE_URL = os.getenv("EMBEDDING_BASE_URL", "https://api.siliconflow.cn/v1")
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "BAAI/bge-m3")
EMBEDDING_API_KEY = os.getenv("EMBEDDING_API_KEY", "")
# 聚类相似度阈值：bge-m3 对同一监管事件跨机构公告的经验阈值，可调环境变量
# 0.80 偏严（保证金事件碎成 3 组）；0.70 可把"监管新规→多机构回应"合成一条完整事件线
CLUSTER_COSINE = float(os.getenv("EVENT_CLUSTER_COSINE", "0.70"))
EMBED_CACHE_TTL = 7 * 86400
EMBED_BATCH = 64


def _embed_batch(texts):
    if not EMBEDDING_API_KEY:
        raise RuntimeError("EMBEDDING_API_KEY 未配置")
    res = httpx.post(
        EMBEDDING_BASE_URL.rstrip("/") + "/embeddings",
        headers={"Authorization": "Bearer " + EMBEDDING_API_KEY},
        json={"model": EMBEDDING_MODEL, "input": texts, "encoding_format": "float"},
        timeout=60,
    )
    res.raise_for_status()
    data = res.json()["data"]
    data.sort(key=lambda d: d["index"])
    return [d["embedding"] for d in data]


def _embeddings(texts):
    """带 Redis 缓存的向量获取；返回与 texts 等长的 list[list[float] | None]。"""
    keys = ["ev-embed:" + hashlib.sha256(t.encode()).hexdigest() for t in texts]
    cached = [redis_client.get(k) for k in keys]
    out = [json.loads(c) if c else None for c in cached]
    miss = [(i, t) for i, t in enumerate(texts) if out[i] is None]
    for start in range(0, len(miss), EMBED_BATCH):
        chunk = miss[start:start + EMBED_BATCH]
        try:
            vecs = _embed_batch([t for _, t in chunk])
            for (i, t), v in zip(chunk, vecs):
                out[i] = v
                try:
                    redis_client.setex(keys[i], EMBED_CACHE_TTL, json.dumps(v))
                except Exception:
                    pass
        except Exception as e:
            logger.warning("embedding batch failed: %s", e)
            for i, _ in chunk:
                out[i] = None
    return out


def _cosine(a, b):
    dot = na = nb = 0.0
    for x, y in zip(a, b):
        dot += x * y
        na += x * x
        nb += y * y
    return dot / ((na ** 0.5) * (nb ** 0.5)) if na and nb else 0.0


def _clean_text(text, limit=220):
    """去掉 HTML 标签/脚本噪声，压缩空白，按长度截断。"""
    if not text:
        return text
    import re
    t = re.sub(r"<script[\s\S]*?</script>", " ", text)
    t = re.sub(r"<style[\s\S]*?</style>", " ", t)
    t = re.sub(r"<[^>]+>", " ", t)
    t = re.sub(r"&nbsp;|&amp;|&lt;|&gt;|&quot;", " ", t)
    t = re.sub(r"\s+", " ", t).strip()
    if len(t) > limit:
        t = t[:limit].rstrip() + "…"
    return t


def _item_payload(item):
    return {
        "id": item.id,
        "title": _clean_text(item.title, 120),
        "url": item.url,
        "source": item.source,
        "org": item.org,
        "published_at": (item.published_at or item.collected_at).isoformat() if (item.published_at or item.collected_at) else None,
        "summary": _clean_text(item.summary, 220),
        "overall_score": item.overall_score,
    }


def aggregate_events(db, days=14, min_size=2, limit=300):
    """近 N 天文章按向量相似度聚成事件，返回 {events, total}。events 按最新进展倒序。"""
    since = datetime.utcnow() - timedelta(days=days)
    items = (
        db.query(InfoItem)
        .filter(or_(InfoItem.pre_screen_reason.is_distinct_from("AIHOT 精选投影"),
                    InfoItem.is_featured == 1))
        .filter(or_(InfoItem.published_at >= since,
                    InfoItem.published_at.is_(None) & (InfoItem.collected_at >= since)))
        .order_by(InfoItem.published_at.desc().nullslast(), InfoItem.id.desc())
        .limit(limit)
        .all()
    )
    texts = [(i.title or "") + "\n" + (i.summary or "")[:400] for i in items]
    vectors = _embeddings(texts)

    # 贪心聚类：新文章与现有事件的代表向量（首个成员）比对，过阈值即并入
    clusters = []  # [{vector, indices: [..], latest: datetime}]
    for idx, (item, vec) in enumerate(zip(items, vectors)):
        if not vec:
            continue
        at = item.published_at or item.collected_at or datetime.utcnow()
        best, best_score = None, 0.0
        for c in clusters:
            score = _cosine(vec, c["vector"])
            if score > best_score:
                best, best_score = c, score
        if best is not None and best_score >= CLUSTER_COSINE:
            best["indices"].append(idx)
            if at > best["latest"]:
                best["latest"] = at
        else:
            clusters.append({"vector": vec, "indices": [idx], "latest": at})

    events = []
    for c in clusters:
        if len(c["indices"]) < min_size:
            continue
        members = sorted((items[i] for i in c["indices"]),
                         key=lambda x: x.published_at or x.collected_at or datetime.utcnow())
        rep = max(members, key=lambda x: x.overall_score or 0)
        events.append({
            "title": rep.title,
            "count": len(members),
            "sources": sorted({m.source for m in members if m.source}),
            "orgs": sorted({m.org for m in members if m.org}),
            "first_at": (members[0].published_at or members[0].collected_at).isoformat(),
            "latest_at": c["latest"].isoformat(),
            "items": [_item_payload(m) for m in members],
        })
    events.sort(key=lambda e: e["latest_at"], reverse=True)
    return {"days": days, "total": len(events), "events": events}


def hot_events(db, days=7, min_size=2, limit=300, top=5):
    """热点事件榜：聚类事件按热度排序，过滤单源/机构内部事件，凸显监管与全市场事件。

    二次合并：同一事件被拆成多簇时（如"交易所通知"与"保证金比例下调"），按标题向量再并一次。
    """
    import math
    d = aggregate_events(db, days=days, min_size=min_size, limit=limit)
    # 二次合并：对事件标题做向量聚类，同主题不同表述的簇合并
    titles = [ev["title"] for ev in d["events"]]
    vecs = _embeddings(titles)
    merged = []
    for ev, vec in zip(d["events"], vecs):
        hit = None
        if vec:
            for m in merged:
                if m["vec"] and _cosine(vec, m["vec"]) >= 0.70:
                    hit = m
                    break
        if hit is None:
            merged.append({"vec": vec, "ev": ev})
        else:
            base = hit["ev"]
            seen = {it["url"] for it in base["items"]}
            base["items"].extend([it for it in ev["items"] if it["url"] not in seen])
            base["count"] = len(base["items"])
            base["sources"] = sorted(set(base["sources"]) | set(ev["sources"]))
            base["orgs"] = sorted(set(base["orgs"]) | set(ev["orgs"]))
            base["items"].sort(key=lambda x: x["published_at"] or "")
            base["latest_at"] = max(base["latest_at"], ev["latest_at"])
            base["first_at"] = min(base["first_at"], ev["first_at"])
    events = [m["ev"] for m in merged]

    out = []
    for ev in events:
        nsrc, norg, cnt = len(ev["sources"]), len(ev["orgs"]), ev["count"]
        regulatory = any(k in ev["title"] for k in ("监管", "证监会", "交易所", "政策", "规则", "保证金", "通知", "国常会", "央行", "财政部"))
        # 单源且非监管 = 机构内部事件，不上榜
        if nsrc < 2 and norg < 2 and not regulatory:
            continue
        # 页脚/备案号等噪声文本不成事件
        if re.search(r"ICP备|公网安备|备案|增值电信业务", ev["title"] or ""):
            continue
        heat = round(3 * nsrc + 2 * norg + 2 * math.log1p(cnt) + (12 if regulatory else 0), 1)
        ev["heat"] = heat
        ev["regulatory"] = regulatory
        out.append(ev)
    out.sort(key=lambda e: (-e["heat"], -e["count"]))
    return {"days": days, "total": len(out), "events": out[:top]}
