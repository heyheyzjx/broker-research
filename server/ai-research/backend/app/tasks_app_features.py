"""APP 功能点抽取及网关恢复任务。"""
from app.celery_app import celery_app
from app.feature_recovery import recover


@celery_app.task(name="app.tasks_app_features.extract_app_features",
                 soft_time_limit=660, time_limit=720, ignore_result=True)
def extract_app_features():
    return recover()
