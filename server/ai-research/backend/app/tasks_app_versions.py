"""定期同步 AIHOT 全部公开 APP 版本到独立台账，不经过精选投影。"""
import logging
import os

from app.aihot_client import get_json
from app.aihot_sync import acquire_batch, version_pages
from app.app_versions import sync_app_versions as sync_items
from app.celery_app import celery_app
from app.deps import SessionLocal

logger = logging.getLogger(__name__)


@celery_app.task(name="app.tasks_app_versions.sync_app_versions")
def sync_app_versions():
    if os.getenv("AIHOT_BROKER_ENABLED", "false").strip().lower() != "true":
        return {"skipped": True}
    db = SessionLocal()
    result = {"total": 0, "created": 0, "updated": 0, "pages": 0}
    try:
        if not acquire_batch(db, "versions"):
            return {"skipped": True, "reason": "busy"}
        for items in version_pages(get_json):
            page = sync_items(db, items)
            result["total"] += page["total"]
            result["created"] += page["created"]
            result["updated"] += page["updated"]
            result["pages"] += 1
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.exception("APP 全量版本同步失败")
        return {"status": "failed", "pages_rolled_back": result["pages"]}
    finally:
        db.close()

    # 现有任务每 15 分钟运行一次。安卓核对独立提交，外部商店故障不回滚已同步的版本。
    if os.getenv("APP_ANDROID_RELEASES") == "1":
        try:
            from app.android_sync import tick
            result["android"] = tick()
        except Exception as exc:
            result["android"] = {"status": "error"}
            logger.warning("安卓版本核对未完成 %s", type(exc).__name__)
    return {"status": "ok", **result}


@celery_app.task(name="app.tasks_app_versions.sync_icons", soft_time_limit=45, time_limit=55)
def sync_icons():
    if os.getenv("AIHOT_BROKER_ENABLED", "false").strip().lower() != "true":
        return {"skipped": True}
    import httpx
    from app.app_features import load_catalog
    from app.app_icons import listings, refresh_icons
    from app.deps import redis_client
    with SessionLocal() as db:
        apps = listings(db, load_catalog())
    with httpx.Client(timeout=4, follow_redirects=False) as client:
        return {"status": "ok", "updated": refresh_icons(apps, redis_client, client)}
