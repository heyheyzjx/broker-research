"""宏观周期层·Celery 任务。
  - update_macro_cycle：每交易日 17:55（Asia/Shanghai，主线信号之后）
  - backfill_macro_cycle：全历史回补（月度数据 ffill 到交易日，2005 年起）
手动触发：GET /macro/trigger-update ｜ GET /macro/trigger-backfill
"""
import os
from datetime import datetime

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.celery_app import celery_app
from app.macro_cycle import compute_macro_df, row_to_dict
from app.models import Base, MacroCycleDaily

DATABASE_URL = os.environ["DATABASE_URL"]
engine = create_engine(DATABASE_URL)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base.metadata.create_all(bind=engine)


def _upsert(db, trade_date, values):
    row = db.get(MacroCycleDaily, trade_date)
    if row is None:
        row = MacroCycleDaily(date=trade_date)
        db.add(row)
    for k, v in values.items():
        setattr(row, k, v)
    row.updated_at = datetime.utcnow()


@celery_app.task
def update_macro_cycle():
    """日更：拉全量宏观月度数据算全历史（与回补共用路径），只 upsert 最新交易日。"""
    db = SessionLocal()
    try:
        df = compute_macro_df(db)
        trade_date = df.index[-1]
        _upsert(db, trade_date, row_to_dict(df.iloc[-1]))
        db.commit()
        r = df.iloc[-1]
        print(f"[macro] 宏观周期更新完成 {trade_date}: {r['cycle_phase']}"
              f"（PMI {r['pmi']}/{r['pmi_dir']}，PPI {r.get('ppi_yoy')}/{r.get('ppi_dir')}）")
        return {"status": "ok", "date": trade_date.isoformat(), "cycle_phase": r["cycle_phase"]}
    except Exception as e:
        db.rollback()
        print(f"[macro] 宏观周期更新失败: {str(e)[:200]}")
        raise
    finally:
        db.close()


@celery_app.task
def backfill_macro_cycle():
    """全历史回补：逐日 upsert（每 1000 行 commit 一次并 print 进度）。"""
    db = SessionLocal()
    try:
        df = compute_macro_df(db)
        n = 0
        for trade_date, row in df.iterrows():
            _upsert(db, trade_date, row_to_dict(row))
            n += 1
            if n % 1000 == 0:
                db.commit()
                print(f"[macro] 回补进度 {n}/{len(df)}")
        db.commit()
        print(f"[macro] 回补完成：{n} 行")
        return {"status": "ok", "rows": n}
    except Exception as e:
        db.rollback()
        print(f"[macro] 回补失败: {str(e)[:200]}")
        raise
    finally:
        db.close()


@celery_app.task(soft_time_limit=110, time_limit=135)
def update_etf_observations():
    from app.etf_observations import Observation, refresh
    Observation.__table__.create(engine, checkfirst=True)
    with SessionLocal() as db:
        return refresh(db)


@celery_app.task(soft_time_limit=285, time_limit=315)
def update_etf_history(version=None):
    from app.etf_library import refresh
    with SessionLocal() as db:
        return refresh(db, version)
