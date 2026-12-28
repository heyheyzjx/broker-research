"""全市场估值与位置（顶层仪表盘）·Celery 任务。
  - update_market_valuation：每交易日 16:50（Asia/Shanghai，市场情绪 16:40 之后）
  - backfill_market_valuation：全历史回补（约 5000 个交易日）
手动触发：GET /market/trigger-valuation ｜ GET /market/trigger-valuation-backfill
"""
import os
from datetime import datetime

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.celery_app import celery_app
from app.market_valuation import compute_valuation_df, row_to_dict
from app.models import Base, MarketValuationDaily

DATABASE_URL = os.environ["DATABASE_URL"]
engine = create_engine(DATABASE_URL)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base.metadata.create_all(bind=engine)


def _upsert(db, trade_date, values):
    row = db.get(MarketValuationDaily, trade_date)
    if row is None:
        row = MarketValuationDaily(date=trade_date)
        db.add(row)
    for k, v in values.items():
        setattr(row, k, v)
    row.updated_at = datetime.utcnow()


@celery_app.task
def update_market_valuation():
    """日更：拉全历史算分位（与回补共用路径），只 upsert 最新交易日。"""
    db = SessionLocal()
    try:
        val = compute_valuation_df(db)
        trade_date = val.index[-1]
        _upsert(db, trade_date, row_to_dict(val.iloc[-1]))
        db.commit()
        score = val.iloc[-1]["position_score"]
        print(f"[valuation] 估值与位置更新完成 {trade_date}: 位置分={score:.1f}")
        return {"status": "ok", "date": trade_date.isoformat(),
                "position_score": round(float(score), 2)}
    except Exception as e:
        db.rollback()
        print(f"[valuation] 估值与位置更新失败: {str(e)[:200]}")
        raise
    finally:
        db.close()


@celery_app.task
def backfill_market_valuation():
    """全历史回补：全量 upsert（分位随窗口完整自然修正）。"""
    db = SessionLocal()
    try:
        val = compute_valuation_df(db)
        n = 0
        for trade_date, row in val.iterrows():
            _upsert(db, trade_date, row_to_dict(row))
            n += 1
            if n % 1000 == 0:
                db.commit()
                print(f"[valuation] 回补进度 {n}/{len(val)}")
        db.commit()
        print(f"[valuation] 回补完成：{n} 行")
        return {"status": "ok", "rows": n}
    except Exception as e:
        db.rollback()
        print(f"[valuation] 回补失败: {str(e)[:200]}")
        raise
    finally:
        db.close()
