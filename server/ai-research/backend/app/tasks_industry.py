"""行业轮动模块·Celery 任务。
  - update_industry_sentiment：每交易日 17:00（Asia/Shanghai）采集申万一级行业行情并计算情绪/阶段
  - backfill_industry：全历史回补（31 行业 × 约 6400 天 ≈ 20 万行/表，PostgreSQL 批量插入）
手动触发：GET /industry/trigger-update ｜ GET /industry/trigger-backfill
"""
import os
from datetime import datetime

import pandas as pd
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import sessionmaker

from app.celery_app import celery_app
from app.industry_data import fetch_all_histories
from app.industry_rotation import compute_industry_df
from app.market_data import fetch_index_daily
from app.models import Base, IndustryDaily, IndustrySentimentDaily

DATABASE_URL = os.environ["DATABASE_URL"]
engine = create_engine(DATABASE_URL)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base.metadata.create_all(bind=engine)

CHUNK_SIZE = 5000     # 批量插入分块行数


def _pyfloat(v):
    """numpy 标量 → Python float（psycopg2 遇到 np.float64 会生成非法 SQL）"""
    if v is None or pd.isna(v):
        return None
    return float(v)


def _fetch_all():
    """公共取数：全部行业历史 + 沪深300 close Series。失败抛 RuntimeError。"""
    histories, meta = fetch_all_histories()
    if not histories:
        raise RuntimeError("行业历史数据获取失败")
    hs300 = fetch_index_daily("sh000300")
    if hs300 is None:
        raise RuntimeError("沪深300指数日线获取失败")
    return histories, meta, hs300["close"]


def _upsert_daily(db, trade_date, code, name, hist_df, info):
    """幂等 upsert industry_daily 单行（最新交易日，含 pe_ttm/pb）。"""
    row = db.get(IndustryDaily, (trade_date, code))
    if row is None:
        row = IndustryDaily(date=trade_date, code=code)
        db.add(row)
    hrow = hist_df.loc[trade_date]
    row.name = name
    row.close = _pyfloat(hrow.get("close"))
    row.pct_chg = _pyfloat(hist_df["close"].pct_change().iloc[-1] * 100)
    row.volume = _pyfloat(hrow.get("volume"))
    row.turnover = _pyfloat(hrow.get("turnover"))
    row.pe_ttm = _pyfloat(info.get("pe_ttm"))
    row.pb = _pyfloat(info.get("pb"))
    row.updated_at = datetime.utcnow()


def _upsert_sentiment(db, trade_date, code, name, sent_row):
    """幂等 upsert industry_sentiment_daily 单行（sent_row 为 compute_industry_df 的一行）。"""
    row = db.get(IndustrySentimentDaily, (trade_date, code))
    if row is None:
        row = IndustrySentimentDaily(date=trade_date, code=code)
        db.add(row)
    row.name = name
    row.sentiment = _pyfloat(sent_row["sentiment"])
    row.delta5 = _pyfloat(sent_row["delta5"])
    row.stage = sent_row["stage"]
    row.components = sent_row["components"]
    row.updated_at = datetime.utcnow()


@celery_app.task
def update_industry_sentiment():
    """日更：采集 31 行业行情 → 重算全历史分位 → 只 upsert 最新交易日的
    industry_daily（31 行，含 pe_ttm/pb）和 industry_sentiment_daily（31 行）。"""
    db = SessionLocal()
    try:
        histories, meta, hs300_close = _fetch_all()

        n = 0
        for code, hist_df in histories.items():
            info = meta.get(code, {})
            name = info.get("name", "")
            sent = compute_industry_df(hist_df, hs300_close)
            trade_date = hist_df.index[-1]
            if trade_date not in sent.index:
                continue
            _upsert_daily(db, trade_date, code, name, hist_df, info)
            _upsert_sentiment(db, trade_date, code, name, sent.loc[trade_date])
            n += 1
        db.commit()

        print(f"[industry] 行业情绪更新完成：{n} 个行业")
        return {"status": "ok", "industries": n}
    except Exception as e:
        db.rollback()
        print(f"[industry] 行业情绪更新失败: {str(e)[:200]}")
        raise
    finally:
        db.close()


@celery_app.task
def backfill_industry():
    """全历史回补：fetch_all_histories 全量 → 每行业 compute_industry_df →
    分块（每 5000 行）insert ... on_conflict_do_nothing 批量入库（幂等）。
    每个行业 commit 一次并 print 进度。历史行 pe_ttm/pb 记 None（估值仅当日更新）。"""
    db = SessionLocal()
    try:
        histories, meta, hs300_close = _fetch_all()

        total_daily = total_sent = 0
        for idx, (code, hist_df) in enumerate(histories.items(), 1):
            info = meta.get(code, {})
            name = info.get("name", "")
            sent = compute_industry_df(hist_df, hs300_close)
            pct_chg = hist_df["close"].pct_change() * 100

            daily_rows, sent_rows = [], []
            for i, d in enumerate(hist_df.index):
                hrow = hist_df.iloc[i]
                daily_rows.append({
                    "date": d, "code": code, "name": name,
                    "close": _pyfloat(hrow.get("close")),
                    "pct_chg": _pyfloat(pct_chg.iloc[i]),
                    "volume": _pyfloat(hrow.get("volume")),
                    "turnover": _pyfloat(hrow.get("turnover")),
                    "pe_ttm": None, "pb": None,
                })
                srow = sent.iloc[i]
                sent_rows.append({
                    "date": d, "code": code, "name": name,
                    "sentiment": _pyfloat(srow["sentiment"]),
                    "delta5": _pyfloat(srow["delta5"]),
                    "stage": srow["stage"],
                    "components": srow["components"],
                })

            for i in range(0, len(daily_rows), CHUNK_SIZE):
                stmt = insert(IndustryDaily).values(daily_rows[i:i + CHUNK_SIZE])
                db.execute(stmt.on_conflict_do_nothing())
            for i in range(0, len(sent_rows), CHUNK_SIZE):
                stmt = insert(IndustrySentimentDaily).values(sent_rows[i:i + CHUNK_SIZE])
                db.execute(stmt.on_conflict_do_nothing())
            db.commit()

            total_daily += len(daily_rows)
            total_sent += len(sent_rows)
            print(f"[industry] 回补进度 {idx}/{len(histories)}：{code} {name} {len(daily_rows)} 行")

        print(f"[industry] 回补完成：industry_daily {total_daily} 行，"
              f"industry_sentiment_daily {total_sent} 行")
        return {"status": "ok", "industry_daily": total_daily,
                "industry_sentiment_daily": total_sent}
    except Exception as e:
        db.rollback()
        print(f"[industry] 回补失败: {str(e)[:200]}")
        raise
    finally:
        db.close()
