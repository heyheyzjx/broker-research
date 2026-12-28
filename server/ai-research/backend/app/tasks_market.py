"""市场情绪模块·Celery 任务。
  - update_market_sentiment：每交易日 16:40（Asia/Shanghai）采集行情并计算恐贪指数/市场温度
  - backfill_market：全历史回补（akshare 历史接口）
手动触发：GET /market/trigger-update ｜ GET /market/trigger-backfill
"""
import os
from datetime import datetime, timedelta

import pandas as pd
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.celery_app import celery_app
from app.market_data import fetch_history, fetch_today
from app.market_sentiment import compute_sentiment_df
from app.models import Base, MarketDaily, MarketSentimentDaily

DATABASE_URL = os.environ["DATABASE_URL"]
engine = create_engine(DATABASE_URL)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base.metadata.create_all(bind=engine)

DAILY_COLS = ["index_close", "volume_proxy", "margin_balance", "margin_buy",
              "bond_yield_10y", "qvix", "if_basis"]


def _resolve_trade_date(df, date_str=None):
    """默认取当天（中国时间）；当天非交易日（fetch_history 最后一行 < 今天）则取最后一行日期。"""
    if date_str:
        return datetime.strptime(date_str, "%Y-%m-%d").date()
    today_cn = (datetime.utcnow() + timedelta(hours=8)).date()
    last_date = df.index[-1]
    return today_cn if today_cn in df.index else last_date


def _upsert_daily(db, trade_date, values, notes=None):
    """幂等 upsert market_daily 单行。values: {列: 值}，None 值跳过不覆盖。"""
    row = db.get(MarketDaily, trade_date)
    if row is None:
        row = MarketDaily(date=trade_date)
        db.add(row)
    for k, v in values.items():
        if v is not None and not (isinstance(v, float) and pd.isna(v)):
            setattr(row, k, v)
    if notes:
        row.raw_json = {"notes": notes}
    row.updated_at = datetime.utcnow()


def _pyfloat(v):
    """numpy 标量 → Python float（psycopg2 遇到 np.float64 会生成非法 SQL）"""
    if v is None or pd.isna(v):
        return None
    return float(v)


def _upsert_sentiment(db, trade_date, sent_row):
    """幂等 upsert market_sentiment_daily 单行（sent_row 为 compute_sentiment_df 的一行）。"""
    row = db.get(MarketSentimentDaily, trade_date)
    if row is None:
        row = MarketSentimentDaily(date=trade_date)
        db.add(row)
    row.fear_greed = _pyfloat(sent_row["fear_greed"])
    row.fg_level = sent_row["fg_level"]
    row.market_temperature = _pyfloat(sent_row["market_temperature"])
    row.indicator_scores = sent_row["indicator_scores"]
    row.updated_at = datetime.utcnow()


@celery_app.task
def update_market_sentiment(date_str=None):
    """日更：采集当日行情 → upsert market_daily → 重算全历史分位 → upsert 当日 market_sentiment_daily。
    date_str: 可选 YYYY-MM-DD 指定交易日（默认当天，非交易日自动回退到最后一个交易日）。"""
    db = SessionLocal()
    try:
        df = fetch_history()
        trade_date = _resolve_trade_date(df, date_str)

        # 当日广度/成交额（仅当日接口）
        today = fetch_today(trade_date, hist=df)
        notes = today.pop("notes", [])
        today.pop("date", None)

        # 把当日广度并入历史 DataFrame，保证 compute 用同一份数据
        for col in ["advance", "decline", "limit_up", "limit_down"]:
            if col in today:
                df.loc[trade_date, col] = today[col]

        daily_values = {c: today.get(c) for c in ["advance", "decline", "limit_up",
                                                  "limit_down", "turnover"]}
        if trade_date in df.index:
            row = df.loc[trade_date]
            for c in DAILY_COLS:
                v = row.get(c)
                daily_values[c] = float(v) if pd.notna(v) else None
        _upsert_daily(db, trade_date, daily_values, notes or None)

        sent = compute_sentiment_df(df)
        if trade_date in sent.index:
            _upsert_sentiment(db, trade_date, sent.loc[trade_date])
        db.commit()

        fg = sent.loc[trade_date]["fear_greed"] if trade_date in sent.index else None
        print(f"[market] 市场情绪更新完成 {trade_date}: 恐贪指数={fg}"
              f"{'，备注: ' + '；'.join(notes) if notes else ''}")
        return {"status": "ok", "date": trade_date.isoformat(), "fear_greed": fg,
                "notes": notes}
    except Exception as e:
        db.rollback()
        print(f"[market] 市场情绪更新失败: {str(e)[:200]}")
        raise
    finally:
        db.close()


@celery_app.task
def backfill_market():
    """全历史回补：fetch_history 全量 → 批量 upsert market_daily（仅历史字段）
    → compute_sentiment_df 全量 → 批量 upsert market_sentiment_daily。"""
    db = SessionLocal()
    try:
        df = fetch_history()
        sent = compute_sentiment_df(df)

        n_daily = 0
        for trade_date, row in df.iterrows():
            values = {}
            for c in DAILY_COLS:
                v = row.get(c)
                values[c] = float(v) if pd.notna(v) else None
            _upsert_daily(db, trade_date, values)
            n_daily += 1

        n_sent = 0
        for trade_date, row in sent.iterrows():
            _upsert_sentiment(db, trade_date, row)
            n_sent += 1

        db.commit()
        print(f"[market] 回补完成：market_daily {n_daily} 行，market_sentiment_daily {n_sent} 行")
        return {"status": "ok", "market_daily": n_daily, "market_sentiment_daily": n_sent}
    except Exception as e:
        db.rollback()
        print(f"[market] 回补失败: {str(e)[:200]}")
        raise
    finally:
        db.close()
