"""公众号公开池后台分析。只缓存可展示线索和汇总，不复制整篇正文。"""
from datetime import datetime, timezone
import json
import logging
import os

from redis import Redis
from redis.exceptions import RedisError
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.pool import NullPool

from app.app_wechat import analyze, app_list, product_signature
from app.deps import DATABASE_URL, REDIS_URL, SessionLocal

logger = logging.getLogger(__name__)
CACHE = "briefdesk:wechat:pool:v2"
client = Redis.from_url(REDIS_URL, decode_responses=True, socket_connect_timeout=0.35,
                        socket_timeout=0.5, retry_on_timeout=False)

# 当前发布记录与原稿的修订号独立演进。遵循公开、到时、入池、原文限制和信源隔离。
PUBLIC = """
SELECT p.url, s.name AS source, p.published_at, p.discovered_at AS collected_at,
       a.title, p.summary,
       CASE WHEN p.body_mode='full' AND s.site_fulltext AND a.body_status='ok'
            THEN left(a.body_text, 24000) END AS body
FROM publications p JOIN articles a ON a.id=p.article_id
JOIN sources s ON s.id=a.source_id AND p.source_id=s.id
WHERE p.visibility='public' AND p.eligible AND (NOT p.selected OR p.visible_after<=now())
  AND NOT p.suppress_original AND s.participation_mode <> 'isolated'
  AND p.url ~* '^https?://mp[.]weixin[.]qq[.]com/s[/?]'
ORDER BY p.published_at ASC NULLS LAST, p.discovered_at, p.article_id
"""


def enabled():
    return os.getenv("AIHOT_BROKER_ENABLED", "false").lower() == "true"


def ledger_rows(statement):
    """只执行代码中固定的只读查询，逐批交付，连接在调用结束时释放。"""
    target = os.getenv("AIHOT_DATABASE_URL") or make_url(DATABASE_URL).set(database="aihot_backend")
    engine = create_engine(target, poolclass=NullPool, connect_args={"connect_timeout": 4})
    try:
        with engine.begin() as conn:
            conn.execute(text("SET TRANSACTION READ ONLY"))
            conn.execute(text("SET LOCAL statement_timeout = '10s'"))
            with conn.execution_options(yield_per=32).execute(text(statement)) as rows:
                yield from rows
    finally:
        engine.dispose()


def publications():
    yield from ledger_rows(PUBLIC)


def snapshot():
    if not enabled():
        return None
    try:
        raw = client.get(CACHE)
        if raw:
            data = json.loads(raw)
            if (isinstance(data, dict) and isinstance(data.get("rows"), list)
                    and isinstance(data.get("stats"), dict) and data.get("products")):
                return data
    except (RedisError, ValueError) as exc:
        logger.warning("公众号线索快照不可用 %s", type(exc).__name__)
    return None


def refresh():
    if not enabled():
        return {"skipped": True}
    from app.wechat_review import Review
    try:
        lock = client.lock(CACHE + ":lock", timeout=240, blocking=False)
        if not lock.acquire():
            return {"skipped": True, "reason": "busy"}
        try:
            with SessionLocal() as db:
                apps = app_list(db)
            review = Review(client)
            data = analyze(publications(), apps, review)
            data["products"] = product_signature(apps)
            data["stats"].update(review.stats(), updated=datetime.now(timezone.utc).isoformat())
            client.set(CACHE, json.dumps(data, ensure_ascii=False), ex=1800)
            return {"status": "ok", "features": len(data["rows"])}
        finally:
            lock.release()
    except Exception as exc:
        # 不把数据库连接信息、模型响应或文章写入 Celery 结果和异常日志。
        logger.warning("公众号线索刷新失败 %s", type(exc).__name__)
        return {"status": "failed"}
