"""记录必要任务的实际结果。无新文章与没有运行是两种状态。"""
import logging
from datetime import datetime, timedelta, timezone

from celery.signals import task_postrun
from redis.exceptions import RedisError

from app.deps import redis_client

# 秒数为告警阈值。行情在休市期间不按自然日判断延迟。
TASKS = {
    "app.tasks.health_check": ("调度心跳", 180),
    "app.tasks_aihot.project_aihot_selected": ("精选同步", 2100),
    "app.tasks_app_versions.sync_app_versions": ("APP 版本同步", 2100),
    "app.tasks_app_versions.sync_icons": ("APP 图标缓存", 2100),
    "app.tasks_aihot.refresh_wechat_clues": ("公众号功能线索", 2100),
    "app.tasks_market.update_market_sentiment": ("市场情绪", None),
    "app.tasks_industry.update_industry_sentiment": ("行业情绪", None),
    "app.tasks_mainline.update_mainline_quant": ("主线量化", None),
    "app.tasks_mainline.update_mainline_signals": ("主线信号", None),
    "app.tasks_mainline.synthesize_mainline": ("主线综合", None),
    "app.tasks_lowfreq.update_lowfreq": ("低频指标", None),
    "app.tasks_trend.update_trend_signals": ("趋势信号", None),
    "app.tasks_valuation.update_market_valuation": ("市场估值", None),
    "app.tasks_macro.update_macro_cycle": ("宏观周期", None),
    "app.tasks_app_features.extract_app_features": ("APP 功能抽取", None),
    "app.tasks_macro.update_etf_history": ("ETF 日线与分红", None),
    "app.tasks_macro.update_etf_observations": ("ETF 宏观与行业观测", None),
}
CHINA = timezone(timedelta(hours=8))
PREFIX = "briefdesk:task-status:"


@task_postrun.connect
def record_result(sender, state, retval, **kwargs):
    name = sender.name
    if name not in TASKS:
        return
    data = retval if state == "SUCCESS" and isinstance(retval, dict) else {}
    if name == "app.tasks_app_features.extract_app_features" and state == "SUCCESS" and type(retval) is int:
        data = {"status": "ok", "features": retval}
    status = "skipped" if data.get("skipped") else "failed"
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    fields = {"finished": now}
    if status == "skipped" and data.get("reason") == "busy":
        status = "busy"
    if data.get("status") in ("ok", "partial"):
        status = data["status"]
        if status == "ok":
            fields["last_ok"] = now
        for key in ("projected", "created", "updated", "total", "date", "empty", "features", "industries"):
            if key in data and data[key] is not None:
                fields[key] = str(data[key])
    fields["status"] = status
    try:
        key = PREFIX + name
        day = datetime.fromisoformat(now).astimezone(CHINA).date()
        daily = f"{key}:{day}"
        with redis_client.pipeline() as pipe:
            pipe.hset(key, mapping=fields)
            pipe.hincrby(daily, status, 1)
            pipe.expire(daily, 8 * 86400)
            pipe.execute()
    except RedisError:
        logging.getLogger(__name__).warning("任务状态记录失败 %s", name)


def report():
    now = datetime.now(timezone.utc)
    rows = []
    day = now.astimezone(CHINA).date()
    with redis_client.pipeline(transaction=False) as pipe:
        for name in TASKS:
            pipe.hgetall(PREFIX + name)
            pipe.hgetall(f"{PREFIX}{name}:{day}")
        results = iter(pipe.execute())
    for name, (label, deadline) in TASKS.items():
        data = next(results)
        today = {k: int(v) for k, v in next(results).items()}
        finished = data.get("finished")
        reference = (data.get("last_ok") or finished) if data.get("status") == "busy" else finished
        late = bool(deadline and reference and
                    (now - datetime.fromisoformat(reference)).total_seconds() > deadline)
        rows.append({"name": label, "heartbeat": name == "app.tasks.health_check",
                     "status": data.get("status", "unknown"),
                     "late": late, "today": today, **data})
    return rows
