from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import desc, func, and_

from app.deps import SessionLocal
from app.models import TrendSignalDaily

router = APIRouter()


# ═══════════════ 市场判断：多空趋势（同花顺 K线多空信号点复现，参考指标） ═══════════════

@router.get("/trend/current")
def trend_current():
    """全部对象最新一行 + 最近一次多/空信号（按 object_type 分组：index/industry/ticker）"""
    db = SessionLocal()
    try:
        latest = db.query(
            TrendSignalDaily.object_type, TrendSignalDaily.code,
            func.max(TrendSignalDaily.date).label("md"),
        ).group_by(TrendSignalDaily.object_type, TrendSignalDaily.code).subquery()
        rows = db.query(TrendSignalDaily).join(
            latest, and_(TrendSignalDaily.object_type == latest.c.object_type,
                         TrendSignalDaily.code == latest.c.code,
                         TrendSignalDaily.date == latest.c.md)).all()
        if not rows:
            raise HTTPException(status_code=404,
                                detail="暂无多空趋势数据，请先触发 /trend/trigger-backfill")

        last_sig = db.query(
            TrendSignalDaily.object_type, TrendSignalDaily.code,
            func.max(TrendSignalDaily.date).label("md"),
        ).filter(TrendSignalDaily.signal.isnot(None))\
         .group_by(TrendSignalDaily.object_type, TrendSignalDaily.code).subquery()
        sig_rows = db.query(TrendSignalDaily).join(
            last_sig, and_(TrendSignalDaily.object_type == last_sig.c.object_type,
                           TrendSignalDaily.code == last_sig.c.code,
                           TrendSignalDaily.date == last_sig.c.md)).all()
        sig_map = {(r.object_type, r.code): {"signal": r.signal,
                                             "date": r.date.isoformat()} for r in sig_rows}

        result = {"index": [], "industry": [], "ticker": []}
        for r in rows:
            d = r.to_dict()
            sig = sig_map.get((r.object_type, r.code))
            d["last_signal"] = sig["signal"] if sig else None
            d["last_signal_date"] = sig["date"] if sig else None
            d.pop("updated_at", None)
            result.setdefault(r.object_type, []).append(d)
        for group in result.values():
            group.sort(key=lambda x: x["code"])
        result["date"] = max(r.date.isoformat() for r in rows)
        return result
    finally:
        db.close()


@router.get("/trend/history")
def trend_history(object_type: str = Query(..., pattern="^(index|industry|ticker)$"),
                  code: str = Query(...),
                  days: int = Query(250, ge=1, le=1500)):
    """单对象近 N 个交易日的 close / var2 / var3_ma / signal 时序（时间升序）"""
    db = SessionLocal()
    try:
        rows = db.query(TrendSignalDaily)\
            .filter(TrendSignalDaily.object_type == object_type,
                    TrendSignalDaily.code == code)\
            .order_by(desc(TrendSignalDaily.date)).limit(days).all()
        if not rows:
            raise HTTPException(status_code=404,
                                detail=f"暂无 {object_type} {code} 的多空趋势数据")
        rows.reverse()
        return {
            "object_type": object_type,
            "code": code,
            "name": rows[-1].name,
            "days": days,
            "total": len(rows),
            "items": [{"date": r.date.isoformat(), "close": r.close,
                       "var2": r.var2, "var3_ma": r.var3_ma,
                       "signal": r.signal} for r in rows],
        }
    finally:
        db.close()


@router.get("/trend/objects")
def trend_objects():
    """可选对象清单（code + name，按 object_type 分组，供前端下拉）"""
    db = SessionLocal()
    try:
        rows = db.query(TrendSignalDaily.object_type, TrendSignalDaily.code,
                        TrendSignalDaily.name)\
            .group_by(TrendSignalDaily.object_type, TrendSignalDaily.code,
                      TrendSignalDaily.name)\
            .order_by(TrendSignalDaily.object_type, TrendSignalDaily.code).all()
        result = {"index": [], "industry": [], "ticker": []}
        for object_type, code, name in rows:
            result.setdefault(object_type, []).append({"code": code, "name": name})
        return result
    finally:
        db.close()


@router.get("/trend/trigger-update")
def trend_trigger_update():
    """手动触发当日多空趋势信号采集与计算（约 150 个对象，需数分钟）"""
    from app.tasks_trend import update_trend_signals
    result = update_trend_signals.delay()
    return {"task_id": result.id, "status": "已触发"}


@router.get("/trend/trigger-backfill")
def trend_trigger_backfill():
    """手动触发多空趋势全历史回补（指数+31 行业+118 标的，标的约 30 万行，需较长时间）"""
    from app.tasks_trend import backfill_trend_signals
    result = backfill_trend_signals.delay()
    return {"task_id": result.id, "status": "已触发"}
