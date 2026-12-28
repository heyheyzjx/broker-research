"""管理员运行概览。数据源独立降级，仅返回状态、计数和时间。"""
import logging
import os
import re
from datetime import datetime, timezone

from redis.exceptions import RedisError
from sqlalchemy import case, func, text
from sqlalchemy.exc import SQLAlchemyError

from app import task_status, feature_recovery
from app.app_versions import held_predicate
from app.deps import SessionLocal, redis_client
from app.models import (AppVersion, InfoItem, MarketDaily, MarketSentimentDaily,
                        MarketValuationDaily, LowfreqDaily, MainlineSignalDaily,
                        MacroCycleDaily, IndustrySentimentDaily, TrendSignalDaily)

BACKUP_KEY = "briefdesk:ops:main-backup"
SOURCES = (("市场行情", MarketDaily), ("市场情绪", MarketSentimentDaily),
           ("市场估值", MarketValuationDaily), ("低频择时", LowfreqDaily),
           ("市场主线", MainlineSignalDaily), ("宏观周期", MacroCycleDaily),
           ("行业情绪", IndustrySentimentDaily), ("趋势信号", TrendSignalDaily))


def utc(value):
    return value.replace(tzinfo=timezone.utc).isoformat() if value else None


def failure_category(error):
    """只保留整条状态码或固定枚举。历史错误有可能包含密钥、地址或原文。"""
    value = (error or "").strip().lower()
    if not value:
        return "unrecorded"
    if value in ("connection", "timeout", "auth", "quota", "format", "upstream", "internal"):
        return value
    status = re.fullmatch(r"http[_ ]([345][0-9]{2})", value)
    if status:
        return "http_" + status[1]
    if any(x in value for x in ("refused", "connect", "resolve", "network", "name or service")):
        return "connection"
    if "timeout" in value or "timed out" in value:
        return "timeout"
    return "other"


def app_stats(db):
    phase = case(((AppVersion.store == "xiaomi") & (AppVersion.features_status == "done"), "android"),
                 (held_predicate(), "archived"), else_=AppVersion.features_status)
    rows = db.query(phase, func.count(AppVersion.id),
                    func.max(AppVersion.last_observed_at),
                    func.max(AppVersion.extracted_at)).group_by(phase).all()
    counts = {state: 0 for state in ("done", "pending", "processing", "failed", "archived")}
    for state, count, _, _ in rows:
        counts[state] = count
    reasons = {}
    if counts["failed"]:
        for error, n in db.query(AppVersion.extraction_error, func.count(AppVersion.id)).filter(
                AppVersion.features_status == "failed", ~held_predicate()).group_by(AppVersion.extraction_error):
            kind = failure_category(error)
            reasons[kind] = reasons.get(kind, 0) + n
    return dict(counts, reasons=reasons, total=sum(counts.values()),
                observed=utc(max((r[2] for r in rows if r[2]), default=None)),
                extracted=utc(max((r[3] for r in rows if r[3]), default=None)))


def selected_stats(db):
    count, published, collected = db.query(
        func.count(InfoItem.id), func.max(InfoItem.published_at),
        func.max(InfoItem.collected_at)).filter(
            InfoItem.pre_screen_reason == "AIHOT 精选投影", InfoItem.is_featured == 1).one()
    return {"count": count, "published": utc(published), "collected": utc(collected)}


def backup_status():
    data = redis_client.hgetall(BACKUP_KEY)
    last = data.get("last_ok")
    return {"status": data.get("status", "unknown"), "last_ok": last,
            "late": bool(last and (datetime.now(timezone.utc) -
                                   datetime.fromisoformat(last)).total_seconds() > 36 * 3600)}


def overview():
    errors = []

    def read(name, fn):
        try:
            return fn()
        except (SQLAlchemyError, RedisError, ValueError, OSError) as exc:
            logging.getLogger(__name__).warning("运行概览 %s %s", name, type(exc).__name__)
            errors.append(name)
            return None

    with SessionLocal() as db:
        def query(name, fn):
            try:
                return fn(db)
            except SQLAlchemyError:
                db.rollback()
                raise

        def section(name, fn):
            return read(name, lambda: query(name, fn))

        database = bool(section("数据库", lambda s: s.scalar(text("SELECT 1"))))
        dates = {}
        if database:
            for label, model in SOURCES:
                latest = section(label, lambda s: s.query(func.max(model.date)).scalar())
                dates[label] = latest.isoformat() if latest else None
        apps = section("APP 版本", app_stats) if database else None
        selected = section("精选资讯", selected_stats) if database else None

    cache = bool(read("Redis", redis_client.ping))
    from app.wechat_pool import enabled, snapshot
    from app.android_sync import snapshot as android_snapshot
    wechat = (snapshot() or {}).get("stats") if cache else None
    return {"checked_at": datetime.now(timezone.utc).isoformat(),
            "release": os.getenv("APP_RELEASE") or None,
            "database": database, "redis": cache, "dates": dates,
            "apps": apps, "selected": selected, "errors": errors,
            "wechat": wechat, "wechat_enabled": enabled(),
            "android": read("安卓版本", android_snapshot) if cache else None,
            "model": read("模型状态", feature_recovery.snapshot) if cache else None,
            "tasks": read("任务状态", task_status.report) if cache else None,
            "backup": read("主站备份", backup_status) if cache else None}


def record_backup(status):
    """仅由备份脚本在本机通过容器命令调用，不开放写入 API。"""
    if status not in ("ok", "failed"):
        raise ValueError("无效备份状态")
    fields = {"status": status}
    if status == "ok":
        fields["last_ok"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    redis_client.hset(BACKUP_KEY, mapping=fields)


if __name__ == "__main__":
    import sys

    record_backup(sys.argv[1])
