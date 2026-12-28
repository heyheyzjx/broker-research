"""AIHOT 精选投影：保留主线用途；APP 全量版本由 tasks_app_versions 独立同步。"""
import hashlib
import json
import logging
import os
import re
from datetime import datetime, timezone

from sqlalchemy.orm import load_only

from app.aihot_sync import acquire_batch, selected_pages
from app.deps import SessionLocal

from app.aihot_broker import map_item
from app.app_wechat import post_key
from app.broker_relevance import credit_update, routine_reason
from app.aihot_client import get_json
from app.celery_app import celery_app
from app.dedup import make_fingerprint
from app.models import InfoItem, AppFeature

logger = logging.getLogger(__name__)
DIRECTION_CATEGORY = {"client": "对客服务", "internal": "对内赋能", "other": "其他相关"}
_ROUTINE_DATA_RE = re.compile(
    r"数据看板|数据日报|两融聚焦|每日观察|市场概况|双融数据|数据周报|"
    r"融资融券.{0,6}(日报|周报|每日|每周)|两融.{0,4}(日报|周报|数据|余额播报)")


def _projection_datetime(value):
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return parsed.astimezone(timezone.utc).replace(tzinfo=None) if parsed.tzinfo else parsed


def projection_fingerprint(mapped):
    """公众号按文章身份，避免标题重写或多篇同名通知互相覆盖。"""
    post = post_key(mapped.get("url") or "")
    if post:
        return hashlib.sha256(json.dumps(["wechat", *post]).encode()).hexdigest()
    if "APP更新" in (mapped.get("source") or ""):
        return make_fingerprint((mapped.get("title") or "") + "|" + (mapped.get("url") or ""),
                                mapped.get("url") or "")
    return make_fingerprint(mapped.get("title"), mapped.get("url"))


def _projection_rows(db, keys):
    if not keys:
        return ()
    return db.query(InfoItem).options(load_only(
        InfoItem.fingerprint, InfoItem.url, InfoItem.pre_screen_reason, InfoItem.published_at,
        InfoItem.collected_at, InfoItem.title, InfoItem.business_domain, InfoItem.direction,
        InfoItem.source, InfoItem.summary, InfoItem.raw_text, InfoItem.category,
        InfoItem.overall_score, InfoItem.weighted_score, InfoItem.score_json, InfoItem.is_featured,
        InfoItem.status)).filter(InfoItem.fingerprint.in_(keys))


def project_aihot_page(db, items: list, *, seen=None) -> int:
    """批量读取一页指纹，只为未命中的公众号与应用查旧记录。"""
    # 每块只 flush，不提交。下一页异常仍会回滚整个快照。
    return sum(_project_chunk(db, items[start:start + 128], seen) for start in range(0, len(items), 128))


def _project_chunk(db, items, seen):
    changed = 0
    page = []
    for raw in items:
        mapped = map_item(raw)
        if not mapped["title"] or not mapped["url"]:
            continue
        fingerprint = projection_fingerprint(mapped)
        if seen is not None:
            seen.add(fingerprint)
        post = post_key(mapped["url"])
        legacy = (make_fingerprint(mapped["title"], mapped["url"])
                  if post or "APP更新" in (mapped["source"] or "") else None)
        page.append((fingerprint, legacy, post, mapped))

    keys = {key for key, *_ in page}
    current = {r.fingerprint: r for r in _projection_rows(db, keys)}
    old_keys = {old for key, old, _, _ in page if old and key not in current and old not in keys}
    old_rows = {r.fingerprint: r for r in _projection_rows(db, old_keys)
                if r.pre_screen_reason == "AIHOT 精选投影"}
    for fingerprint, legacy, post, mapped in page:
        row = current.get(fingerprint)
        if row is not None and row.pre_screen_reason != "AIHOT 精选投影":
            continue
        if row is None and legacy in old_rows:
            old = old_rows[legacy]
            same = post_key(old.url or "") == post if post else old.url == mapped["url"]
            if same:
                row = old_rows.pop(legacy)
                row.fingerprint = fingerprint
                current[fingerprint] = row
        # “两融数据”既可能是日报，也可能是查询工具。只保留明确的业务更新。
        if not mapped["is_featured"] or (_ROUTINE_DATA_RE.search(mapped["title"]) and
                not credit_update(mapped["title"], mapped["raw_text"], mapped["source"])):
            if row is not None:
                row.is_featured = 0
            continue
        if row is None:
            row = InfoItem(fingerprint=fingerprint, collected_at=datetime.utcnow())
            db.add(row)
        current[fingerprint] = row
        overall = mapped["overall_score"]
        for field in ("title", "business_domain", "direction"):
            setattr(row, field, mapped[field])
        row.url = mapped["url"]
        row.source = mapped["source"] or "AIHOT"
        row.summary = mapped["raw_text"]
        row.raw_text = mapped["raw_text"]
        published = _projection_datetime(mapped["published_at"])
        if post and row.published_at:
            published = min(row.published_at, published or row.published_at)
        row.published_at = published
        row.collected_at = _projection_datetime(mapped["collected_at"]) or row.collected_at
        row.category = DIRECTION_CATEGORY.get(mapped["direction"], "其他相关")
        row.overall_score = overall
        row.weighted_score = round((overall or 0) / 20, 2)
        row.score_json = {**(row.score_json or {}), "attentionScore": overall, "source": "aihot"}
        row.is_featured = 1
        row.status = "正常"
        row.pre_screen_reason = "AIHOT 精选投影"
        changed += 1
    db.flush()
    return changed


def _withdraw_stale(db, seen):
    """只处理当前快照之外的投影，不删除用户标记、公众号历史或已绑定版本的功能证据。"""
    stale = db.query(InfoItem).options(load_only(
        InfoItem.id, InfoItem.title, InfoItem.url, InfoItem.summary, InfoItem.is_featured,
        InfoItem.is_favorite, InfoItem.user_note, InfoItem.user_feedback)).filter(
        InfoItem.pre_screen_reason == "AIHOT 精选投影", ~InfoItem.fingerprint.in_(seen))
    pruned = 0
    last_id = 0
    while True:
        rows = stale.filter(InfoItem.id > last_id).order_by(InfoItem.id).limit(128).with_for_update().all()
        if not rows:
            return pruned
        last_id = rows[-1].id
        remove = []
        for row in rows:
            if (row.is_favorite or row.user_note or row.user_feedback or post_key(row.url or "")
                    or routine_reason({"title": row.title, "summary": row.summary})):
                row.is_featured = 0
            else:
                remove.append(row.id)
        if remove:
            features = db.query(AppFeature).filter(AppFeature.item_id.in_(remove))
            features.filter(AppFeature.app_version_id.isnot(None)).update(
                {AppFeature.item_id: None}, synchronize_session=False)
            features.filter(AppFeature.app_version_id.is_(None)).delete(synchronize_session=False)
            pruned += db.query(InfoItem).filter(InfoItem.id.in_(remove)).delete(synchronize_session=False)
        db.flush()
        if len(rows) < 128:
            return pruned


@celery_app.task
def project_aihot_selected():
    """AIHOT 开启后同步精选快照；空快照也清理失效投影并记录告警。"""
    if os.getenv("AIHOT_BROKER_ENABLED", "false").lower() != "true":
        return {"skipped": True}
    db = SessionLocal()
    total = 0
    seen = set()
    try:
        if not acquire_batch(db, "selected"):
            return {"skipped": True, "reason": "busy"}
        for items in selected_pages(get_json):
            total += project_aihot_page(db, items, seen=seen)
        if not seen:
            logger.warning("AIHOT 精选快照为空，按失效快照清理旧投影")
        pruned = _withdraw_stale(db, seen)
        db.commit()
        return {"status": "ok", "projected": total, "pruned": pruned, "empty": not seen}
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


@celery_app.task(soft_time_limit=150, time_limit=180)
def refresh_wechat_clues():
    from app.wechat_pool import refresh
    return refresh()
