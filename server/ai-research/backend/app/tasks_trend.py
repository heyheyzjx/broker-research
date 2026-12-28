"""多空趋势模块·Celery 任务。
  - update_trend_signals：每交易日 17:40（Asia/Shanghai）采集指数/行业/标的行情并计算多空信号
  - backfill_trend_signals：全历史回补（指数 2 + 行业 31 + 标的 118，标的回补约 30 万行）
手动触发：GET /trend/trigger-update ｜ GET /trend/trigger-backfill

注意：回补用 on_conflict_do_nothing（幂等，不覆盖已算行）；
调参重算前需先清空 trend_signal_daily（如 TRUNCATE trend_signal_daily）。
A股标的使用前复权价，除权后历史信号点可能轻微漂移（参考指标，可接受）。
"""
import os
from datetime import datetime

import pandas as pd
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import sessionmaker

from app.celery_app import celery_app
from app.industry_data import fetch_all_histories
from app.market_data import fetch_index_daily
from app.models import Base, TickerDaily, TrendSignalDaily
from app.ticker_data import fetch_ticker_hist, load_companies
from app.trend_longshort import compute_trend_df

DATABASE_URL = os.environ["DATABASE_URL"]
engine = create_engine(DATABASE_URL)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base.metadata.create_all(bind=engine)

CHUNK_SIZE = 5000          # 批量插入分块行数
DAILY_TICKER_ROWS = 10     # 日更时每标的回补 ticker_daily 的行数（表主要由全量回补填充）

INDICES = {"sh000300": "沪深300", "sh000001": "上证指数"}


def _pyfloat(v):
    """numpy 标量 → Python float（psycopg2 遇到 np.float64 会生成非法 SQL）"""
    if v is None or pd.isna(v):
        return None
    return float(v)


def _upsert_signal(db, trade_date, object_type, code, name, row):
    """幂等 upsert trend_signal_daily 单行（row 为 compute_trend_df 的一行）。"""
    rec = db.get(TrendSignalDaily, (trade_date, object_type, code))
    if rec is None:
        rec = TrendSignalDaily(date=trade_date, object_type=object_type, code=code)
        db.add(rec)
    rec.name = name
    rec.close = _pyfloat(row["close"])
    rec.var2 = _pyfloat(row["var2"])
    rec.var3_ma = _pyfloat(row["var3_ma"])
    rec.signal = row["signal"] if row["signal"] in ("多", "空") else None
    rec.updated_at = datetime.utcnow()


def _signal_rows(trend, object_type, code, name):
    """compute_trend_df 结果 → 批量插入 dict 列表"""
    rows = []
    for d, r in trend.iterrows():
        rows.append({
            "date": d, "object_type": object_type, "code": code, "name": name,
            "close": _pyfloat(r["close"]), "var2": _pyfloat(r["var2"]),
            "var3_ma": _pyfloat(r["var3_ma"]),
            "signal": r["signal"] if r["signal"] in ("多", "空") else None,
        })
    return rows


def _bulk_insert(db, model, rows):
    for i in range(0, len(rows), CHUNK_SIZE):
        stmt = insert(model).values(rows[i:i + CHUNK_SIZE])
        db.execute(stmt.on_conflict_do_nothing())


def _iter_objects(db=None):
    """全部对象迭代器：yield (object_type, code, name, hist_df)。单对象失败 print 并跳过。
    标的部分 = 标的池（A股/ETF）∪ 关注列表（market 为 A股/ETF 者；美股暂不覆盖）。"""
    for symbol, name in INDICES.items():
        df = fetch_index_daily(symbol)
        if df is not None and not df.empty:
            yield "index", symbol, name, df
        else:
            print(f"[trend] 指数 {symbol} {name} 无数据，跳过")

    histories, meta = fetch_all_histories()
    if histories:
        for code, df in histories.items():
            yield "industry", code, meta.get(code, {}).get("name", ""), df
    else:
        print("[trend] 行业历史获取失败，行业信号跳过")

    pool = load_companies(markets=("A股", "ETF", "美股"))
    pool_tickers = {t for t, _, _ in pool}
    tickers = [(t, n, m) for t, n, m in pool]
    if db is not None:
        from app.models import Watchlist
        for w in db.query(Watchlist).all():
            if w.ticker not in pool_tickers and w.market in ("A股", "ETF", "美股"):
                tickers.append((w.ticker, w.name or w.ticker, w.market))
    for ticker, name, market in tickers:
        df = fetch_ticker_hist(ticker, market)
        if df is not None and not df.empty:
            yield "ticker", ticker, name, df
        else:
            print(f"[trend] 标的 {ticker} {name} 无数据，跳过")


@celery_app.task
def update_trend_signals():
    """日更：采集全部对象行情 → 重算全历史 → 只 upsert 最新交易日的信号行。
    标的顺带增量 upsert ticker_daily 最近若干行。单对象失败不影响其他对象。"""
    db = SessionLocal()
    try:
        n_ok = n_fail = 0
        last_date = None
        for object_type, code, name, hist_df in _iter_objects(db):
            try:
                trend = compute_trend_df(hist_df)
                trade_date = trend.index[-1]
                last_date = trade_date
                _upsert_signal(db, trade_date, object_type, code, name, trend.iloc[-1])
                if object_type == "ticker":
                    for d, r in hist_df.tail(DAILY_TICKER_ROWS).iterrows():
                        rec = db.get(TickerDaily, (d, code))
                        if rec is None:
                            rec = TickerDaily(date=d, ticker=code)
                            db.add(rec)
                        rec.name = name
                        rec.open = _pyfloat(r["open"])
                        rec.high = _pyfloat(r["high"])
                        rec.low = _pyfloat(r["low"])
                        rec.close = _pyfloat(r["close"])
                        rec.volume = _pyfloat(r["volume"])
                        rec.updated_at = datetime.utcnow()
                n_ok += 1
            except Exception as e:
                n_fail += 1
                print(f"[trend] {object_type} {code} {name} 计算失败: {str(e)[:150]}")
        db.commit()

        print(f"[trend] 多空趋势更新完成 {last_date}: 成功 {n_ok} 个对象，失败 {n_fail}")
        return {"status": "ok", "date": last_date.isoformat() if last_date else None,
                "objects": n_ok, "failed": n_fail}
    except Exception as e:
        db.rollback()
        print(f"[trend] 多空趋势更新失败: {str(e)[:200]}")
        raise
    finally:
        db.close()


@celery_app.task
def backfill_trend_signals():
    """全历史回补：全量计算 → 分块 on_conflict_do_nothing 批量入库（幂等，不覆盖已算行）。
    标的同时回补 ticker_daily 全量。每个对象 commit 一次并 print 进度。"""
    db = SessionLocal()
    try:
        total = n_obj = 0
        objects = list(_iter_objects(db))
        for idx, (object_type, code, name, hist_df) in enumerate(objects, 1):
            try:
                trend = compute_trend_df(hist_df)
                _bulk_insert(db, TrendSignalDaily,
                             _signal_rows(trend, object_type, code, name))
                if object_type == "ticker":
                    rows = [{
                        "date": d, "ticker": code, "name": name,
                        "open": _pyfloat(r["open"]), "high": _pyfloat(r["high"]),
                        "low": _pyfloat(r["low"]), "close": _pyfloat(r["close"]),
                        "volume": _pyfloat(r["volume"]),
                    } for d, r in hist_df.iterrows()]
                    _bulk_insert(db, TickerDaily, rows)
                db.commit()
                total += len(trend)
                n_obj += 1
                print(f"[trend] 回补进度 {idx}/{len(objects)}：{object_type} {code} {name} "
                      f"{len(trend)} 行")
            except Exception as e:
                db.rollback()
                print(f"[trend] {object_type} {code} {name} 回补失败: {str(e)[:150]}")

        print(f"[trend] 回补完成：{n_obj} 个对象，trend_signal_daily 共 {total} 行")
        return {"status": "ok", "objects": n_obj, "trend_signal_daily": total}
    except Exception as e:
        db.rollback()
        print(f"[trend] 回补失败: {str(e)[:200]}")
        raise
    finally:
        db.close()
