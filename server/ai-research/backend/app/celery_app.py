from celery import Celery
from app import task_status  # 注册任务完成信号
from celery.schedules import crontab
import os

redis_url = os.getenv("REDIS_URL", "redis://redis:6379/0")

# 2026-11 券商研究改建：下线 score_tickers（tracker 模块）/ generate_reports /
# tasks_graph / tasks_aimainline / tasks_stance / tasks_alert（含 event_impact/impact_review），
# 对应文件保留在 app/ 下以便恢复。
celery_app = Celery(
    "ai_research",
    broker=redis_url,
    backend=redis_url,
    include=["app.tasks", "app.tasks_market",
             "app.tasks_industry", "app.tasks_mainline",
             "app.tasks_trend", "app.tasks_aihot",
             "app.tasks_valuation",
             "app.tasks_macro", "app.tasks_lowfreq", "app.tasks_app_features",
             "app.tasks_app_versions"]
)

celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="Asia/Shanghai",
    enable_utc=True,
    beat_schedule={
        "etf-history": {
            "task": "app.tasks_macro.update_etf_history",
            "schedule": crontab(hour="18,21", minute=20),
            "options": {"expires": 900},
        },
        "etf-observations": {
            "task": "app.tasks_macro.update_etf_observations",
            "schedule": crontab(hour="17,20", minute=40),
            "options": {"expires": 900},
        },
        "health-check-every-minute": {
            "task": "app.tasks.health_check",
            "schedule": 60.0,
        },
        # AIHOT 精选投影：每 15 分钟同步；开关关闭时任务直接跳过
        "project-aihot-selected-every-15-minutes": {
            "task": "app.tasks_aihot.project_aihot_selected",
            "schedule": 900.0,
        },
        "wechat-clues": {
            "task": "app.tasks_aihot.refresh_wechat_clues",
            "schedule": crontab(minute="7,22,37,52"),
            "options": {"expires": 600},
        },
        # 市场判断：每交易日 16:40（Asia/Shanghai）采集行情并计算市场情绪
        "market-sentiment-daily": {
            "task": "app.tasks_market.update_market_sentiment",
            "schedule": crontab(hour=16, minute=40, day_of_week="1-5"),
        },
        # 市场判断：每交易日 17:00（Asia/Shanghai）计算行业情绪与轮动阶段
        "industry-sentiment-daily": {
            "task": "app.tasks_industry.update_industry_sentiment",
            "schedule": crontab(hour=17, minute=0, day_of_week="1-5"),
        },
        # 市场判断：每交易日 17:10 主线判断量化信号（增量资金/风格切换/高切低）
        "mainline-quant-daily": {
            "task": "app.tasks_mainline.update_mainline_quant",
            "schedule": crontab(hour=17, minute=10, day_of_week="1-5"),
        },
        # 市场判断：每交易日 17:20 主线信号 v2（抱团三要素/高切低指数/风格信号）
        "mainline-signals-daily": {
            "task": "app.tasks_mainline.update_mainline_signals",
            "schedule": crontab(hour=17, minute=20, day_of_week="1-5"),
        },
        # 低频择时：每交易日 17:25（主线信号 17:20 之后）
        "lowfreq-daily": {
            "task": "app.tasks_lowfreq.update_lowfreq",
            "schedule": crontab(hour=17, minute=25, day_of_week="1-5"),
        },
        # 市场判断：每周五 17:30 DeepSeek 综合主线判断
        "mainline-synthesis-friday": {
            "task": "app.tasks_mainline.synthesize_mainline",
            "schedule": crontab(hour=17, minute=30, day_of_week=5),
        },
        # 市场判断：每交易日 17:40 多空趋势信号（指数/行业，在主线信号之后）
        "trend-signals-daily": {
            "task": "app.tasks_trend.update_trend_signals",
            "schedule": crontab(hour=17, minute=40, day_of_week="1-5"),
        },
        # 市场判断：每交易日 16:50 全市场估值与位置（乐咕源，市场情绪之后）
        "market-valuation-daily": {
            "task": "app.tasks_valuation.update_market_valuation",
            "schedule": crontab(hour=16, minute=50, day_of_week="1-5"),
        },
        # 宏观周期层：每交易日 17:55（普林格四象限，主线信号之后）
        "macro-cycle-daily": {
            "task": "app.tasks_macro.update_macro_cycle",
            "schedule": crontab(hour=17, minute=55, day_of_week="1-5"),
        },
        "app-icons": {"task": "app.tasks_app_versions.sync_icons", "schedule": 900.0},
        # APP 全量版本：独立台账，每 15 分钟同步，不依赖精选投影
        "app-versions-sync-every-15-minutes": {
            "task": "app.tasks_app_versions.sync_app_versions",
            "schedule": 900.0,
        },
        # APP 功能点抽取：每五分钟检查网关，过期探测不积压
        "app-features-recovery": {
            "task": "app.tasks_app_features.extract_app_features",
            "schedule": crontab(minute="*/5"),
            "options": {"expires": 240},
        },
    },
)
