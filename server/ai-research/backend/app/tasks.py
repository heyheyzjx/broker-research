"""2026-11-25 旧券商 RSS/DeepSeek 评分管线下线：tasks.py 只保留 health_check 心跳。

采集与评分已由外部 AIHOT 服务承担（app/tasks_aihot.py 每 15 分钟把精选投影到 InfoItem）。
"""
import logging

from app.celery_app import celery_app

logger = logging.getLogger(__name__)


@celery_app.task
def health_check():
    logger.info("Celery 定时任务运行正常")
    return {"status": "ok", "task": "health_check"}
