"""低频择时（券源管理汇报方法论）·路由。
数据底座：lowfreq_daily（日更/回补见 tasks_lowfreq），段统计与行业乖离为 on-demand 计算。
"""
from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import desc

from app.deps import SessionLocal
from app.models import LowfreqDaily

router = APIRouter()


def _reading(row):
    """各指标状态判读（阈值来自方法论 PPT）。"""
    out = {}

    v = row.anchor_dev
    if v is None:
        out["anchor_dev"] = {"value": None, "label": "数据不足（MA1250 未满）"}
    elif v >= 15:
        out["anchor_dev"] = {"value": v, "label": "暂停加仓区（偏离五年均线 ≥15%）"}
    elif v >= 5:
        out["anchor_dev"] = {"value": v, "label": "偏高"}
    elif v > -5:
        out["anchor_dev"] = {"value": v, "label": "锚定区"}
    else:
        out["anchor_dev"] = {"value": v, "label": "低于五年均线（关注加仓机会）"}

    v = row.fund_3y_ann
    if v is None:
        out["fund_3y_ann"] = {"value": None, "label": "数据不足"}
    elif v >= 30:
        out["fund_3y_ann"] = {"value": v, "label": "泡沫风险区（3年滚动年化 ≥30%）"}
    elif v <= -10:
        out["fund_3y_ann"] = {"value": v, "label": "底部机会区（3年滚动年化 ≤-10%）"}
    else:
        out["fund_3y_ann"] = {"value": v, "label": "中性"}

    v = row.equity_bond_gap
    if v is None:
        out["equity_bond_gap"] = {"value": None, "label": "数据不足"}
    elif v >= 100:
        out["equity_bond_gap"] = {"value": v, "label": "顶部共振区（股债3年收益差极大）"}
    elif v >= 50:
        out["equity_bond_gap"] = {"value": v, "label": "偏高"}
    elif v <= 0:
        out["equity_bond_gap"] = {"value": v, "label": "股弱债强"}
    else:
        out["equity_bond_gap"] = {"value": v, "label": "中性"}

    if row.zz500_seg_dir is None:
        out["zz500"] = {"value": None, "label": "数据不足"}
    else:
        pct = row.zz500_seg_pct
        if pct is not None and pct >= 90:
            label = ("上涨段尾部（幅度分位 ≥90%，追高风险）" if row.zz500_seg_dir == "上涨"
                     else "下跌段深度罕见（幅度分位 ≥90%，关注见底）")
        else:
            label = "段运行中"
        out["zz500"] = {"value": row.zz500_seg_amp, "dir": row.zz500_seg_dir,
                        "pct": pct, "days": row.zz500_seg_days, "label": label}
    return out


@router.get("/lowfreq/current")
def lowfreq_current():
    """最新一行低频择时指标 + 各指标状态判读"""
    db = SessionLocal()
    try:
        row = db.query(LowfreqDaily).order_by(desc(LowfreqDaily.date)).first()
        if not row:
            raise HTTPException(status_code=404,
                                detail="暂无低频择时数据，请先触发 /lowfreq/trigger-backfill")
        result = row.to_dict()
        result["reading"] = _reading(row)
        return result
    finally:
        db.close()


@router.get("/lowfreq/history")
def lowfreq_history(days: int = Query(750, ge=1, le=5000)):
    """近 N 个交易日四指标时序（时间升序）"""
    db = SessionLocal()
    try:
        rows = db.query(LowfreqDaily)\
            .order_by(desc(LowfreqDaily.date)).limit(days).all()
        rows.reverse()
        return {
            "days": days,
            "total": len(rows),
            "items": [{"date": r.date.isoformat(),
                       "anchor_dev": r.anchor_dev,
                       "fund_3y_ann": r.fund_3y_ann,
                       "equity_bond_gap": r.equity_bond_gap,
                       "zz500_seg_dir": r.zz500_seg_dir,
                       "zz500_seg_amp": r.zz500_seg_amp,
                       "zz500_seg_pct": r.zz500_seg_pct,
                       "zz500_seg_days": r.zz500_seg_days} for r in rows],
        }
    finally:
        db.close()


@router.get("/lowfreq/zz500-segments")
def lowfreq_zz500_segments():
    """中证500 ZigZag 段统计全量（on-demand 计算，阈值 10%）。
    返回 segments（已闭合段明细）/ up_stats / down_stats / hist_bins（下跌段幅度分布）/
    current（未闭合段，不计入历史统计）。"""
    from app.lowfreq import zz500_segment_stats
    try:
        return zz500_segment_stats()
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"中证500 段统计计算失败: {str(e)[:200]}")


@router.get("/lowfreq/industry-bias")
def lowfreq_industry_bias():
    """31 个申万一级行业 bias20（close vs EMA20 乖离率 %）+ rps60（60 日涨幅横截面分位），
    按 rps60 降序。"""
    from app.lowfreq import industry_bias_rps
    db = SessionLocal()
    try:
        return industry_bias_rps(db)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"行业乖离/RPS 计算失败: {str(e)[:200]}")
    finally:
        db.close()


@router.get("/lowfreq/trigger-update")
def lowfreq_trigger_update():
    """手动触发当日低频择时更新"""
    from app.tasks_lowfreq import update_lowfreq
    result = update_lowfreq.delay()
    return {"task_id": result.id, "status": "已触发"}


@router.get("/lowfreq/trigger-backfill")
def lowfreq_trigger_backfill():
    """手动触发低频择时全历史回补（2008 年起，约 4400 个交易日，需数分钟）"""
    from app.tasks_lowfreq import backfill_lowfreq
    result = backfill_lowfreq.delay()
    return {"task_id": result.id, "status": "已触发"}
