"""信息去重工具：内容指纹 + 48 小时同源标题判重。

指纹用于完全同稿的快速拦截；同源判重再在发布时间前后 48 小时内，
用归一化标题前 6 字粗筛，并以 64 位 simhash（字符 bigram）识别近似转载。
"""
import hashlib
import re
from datetime import datetime, timedelta

from sqlalchemy import func

from app.models import InfoItem

_PUNCT = re.compile(r"[\s【】\[\]()（）<>《》:：,，。.!！?？'\"'“”‘’、·\-—_+|/\\~～…;；*#&%$@^=]+")
DEDUP_WINDOW = timedelta(hours=48)
SIMHASH_MAX_DISTANCE = 3
TIER_RANK = {"T3": 0, "T2": 1, "T1.5": 2, "T1": 3}


def normalize_title(title: str) -> str:
    return _PUNCT.sub("", title or "").lower()


def make_fingerprint(title: str, url: str = "") -> str:
    base = normalize_title(title)
    if not base:
        base = (url or "").split("?")[0].split("#")[0].rstrip("/").lower()
    return hashlib.sha256(base.encode("utf-8")).hexdigest()


def _bigrams(normalized_title: str) -> list:
    if not normalized_title:
        return []
    if len(normalized_title) == 1:
        return [normalized_title]
    return [normalized_title[i:i + 2] for i in range(len(normalized_title) - 1)]


def _simhash_normalized(normalized_title: str) -> int:
    """不依赖第三方库的 64 位 simhash；token 为归一化标题的字符 bigram。"""
    tokens = _bigrams(normalized_title)
    if not tokens:
        return 0
    weights = [0] * 64
    for token in tokens:
        digest = hashlib.blake2b(token.encode("utf-8"), digest_size=8).digest()
        value = int.from_bytes(digest, byteorder="big", signed=False)
        for bit in range(64):
            weights[bit] += 1 if value & (1 << bit) else -1
    result = 0
    for bit, weight in enumerate(weights):
        if weight > 0:
            result |= 1 << bit
    return result


def title_simhash(title: str) -> int:
    return _simhash_normalized(normalize_title(title))


def simhash_distance(left: int, right: int) -> int:
    return bin((left ^ right) & 0xFFFFFFFFFFFFFFFF).count("1")


def _representative_key(item):
    """同稿代表优先级：先信源 tier，再综合分，最后以 id 保证结果稳定。"""
    return (TIER_RANK.get(item.source_tier or "T2", 1),
            item.overall_score or 0, item.id or 0)


def skip_exact_before_scoring(existing, source_name, incoming_tier, reference) -> bool:
    """完全同题的低成本拦截：同源、超窗或新稿 tier 更低时无需再调用 AI。"""
    if existing is None:
        return False
    if existing.source == source_name:
        return True
    item_time = existing.published_at or existing.collected_at
    if item_time is None or abs(item_time - reference) > DEDUP_WINDOW:
        return True
    return (TIER_RANK.get(existing.source_tier or "T2", 1)
            > TIER_RANK.get(incoming_tier or "T2", 1))


def find_duplicate(db, title: str, published_at=None, collected_at=None,
                   exclude_id=None):
    """返回 48h 窗内同稿的库内代表；无同稿返回 None。

    候选先用 coalesce(published_at, collected_at) 做时间窗查询，再在 Python 侧
    比较归一化标题前 6 字，避免全量两两比较。完全同标题直接判重；近似标题要求
    simhash 汉明距离 <=3。发布时间未知的新稿用 collected_at/当前时间参与窗口。
    """
    normalized = normalize_title(title)
    if not normalized:
        return None
    prefix = normalized[:6]
    reference = published_at or collected_at or datetime.utcnow()
    item_time = func.coalesce(InfoItem.published_at, InfoItem.collected_at)
    query = db.query(InfoItem).filter(
        InfoItem.status == "正常",
        item_time.isnot(None),
        item_time >= reference - DEDUP_WINDOW,
        item_time <= reference + DEDUP_WINDOW,
    )
    if exclude_id is not None:
        query = query.filter(InfoItem.id != exclude_id)

    duplicates = []
    for item in query.all():
        other = normalize_title(item.title)
        if not other or other[:6] != prefix:
            continue
        if other == normalized:
            duplicates.append(item)
            continue
        distance = simhash_distance(_simhash_normalized(normalized),
                                    _simhash_normalized(other))
        if distance <= SIMHASH_MAX_DISTANCE:
            duplicates.append(item)
    return max(duplicates, key=_representative_key, default=None)


def prefer_incoming(incoming, existing) -> bool:
    """新稿 tier 更高，或同 tier 评分更高时，替换库内代表。"""
    incoming_key = (TIER_RANK.get(incoming.source_tier or "T2", 1),
                    incoming.overall_score or 0, 0)
    return incoming_key > _representative_key(existing)


# 只覆盖采集/AI 字段；id、用户反馈、收藏、备注与最早 collected_at 保留。
REPRESENTATIVE_FIELDS = (
    "source", "title", "url", "summary", "raw_text", "fingerprint",
    "category", "business_domain", "direction", "org", "org_group", "tech_tags", "pre_screen_reason",
    "score_json", "tech_impact", "business_impact", "competition_impact",
    "policy_impact", "sentiment_impact", "overall_score", "investment_signal",
    "score_logic", "related_tickers", "confidence", "published_at", "source_tier",
    "tier_weight", "weighted_score", "is_featured", "credibility",
    "credibility_detail", "status",
)


def merge_representative(existing, incoming):
    """用更优新稿更新既有行，保留原 id，避免 events.item_ids 悬空。"""
    for field in REPRESENTATIVE_FIELDS:
        setattr(existing, field, getattr(incoming, field))
    if existing.collected_at is None:
        existing.collected_at = incoming.collected_at
    elif incoming.collected_at and incoming.collected_at < existing.collected_at:
        existing.collected_at = incoming.collected_at
    return existing
