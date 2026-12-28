"""低频择时模块·Celery 任务。
  - update_lowfreq：每交易日 17:25（Asia/Shanghai，主线信号 17:20 之后、stance 18:00 之前）
  - backfill_lowfreq：全历史回补（2008 年起，约 4400 个交易日，分批 commit）
手动触发：GET /lowfreq/trigger-update ｜ GET /lowfreq/trigger-backfill
"""
import os
from datetime import datetime

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.celery_app import celery_app
from app.lowfreq import compute_lowfreq_rows
from app.models import Base, LowfreqDaily

DATABASE_URL = os.environ["DATABASE_URL"]
engine = create_engine(DATABASE_URL)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base.metadata.create_all(bind=engine)


def _upsert(db, trade_date, values):
    """幂等 upsert lowfreq_daily 单行（按 date）。"""
    row = db.get(LowfreqDaily, trade_date)
    if row is None:
        row = LowfreqDaily(date=trade_date)
        db.add(row)
    for k, v in values.items():
        setattr(row, k, v)
    row.updated_at = datetime.utcnow()


@celery_app.task
def update_lowfreq():
    """日更：增量刷新基金指数缓存 → 重算指标 → upsert 最新交易日。"""
    db = SessionLocal()
    try:
        rows = compute_lowfreq_rows(db, full=False)
        trade_date, values = rows[-1]
        _upsert(db, trade_date, values)
        db.commit()
        print(f"[lowfreq] 低频择时更新完成 {trade_date}: "
              f"anchor_dev={values['anchor_dev']}, fund_3y_ann={values['fund_3y_ann']}, "
              f"zz500={values['zz500_seg_dir']}{values['zz500_seg_amp']}%")
        return {"status": "ok", "date": trade_date.isoformat(), **values}
    except Exception as e:
        db.rollback()
        print(f"[lowfreq] 低频择时更新失败: {str(e)[:200]}")
        raise
    finally:
        db.close()


@celery_app.task
def backfill_lowfreq():
    """全历史回补（2008 年起，幂等按 date upsert，每 200 行 commit 一次）。"""
    db = SessionLocal()
    try:
        rows = compute_lowfreq_rows(db, full=True)
        n = 0
        for trade_date, values in rows:
            _upsert(db, trade_date, values)
            n += 1
            if n % 200 == 0:
                db.commit()
                print(f"[lowfreq] 回补进度 {n}/{len(rows)}")
        db.commit()
        print(f"[lowfreq] 回补完成：{n} 行")
        return {"status": "ok", "rows": n}
    except Exception as e:
        db.rollback()
        print(f"[lowfreq] 回补失败: {str(e)[:200]}")
        raise
    finally:
        db.close()
