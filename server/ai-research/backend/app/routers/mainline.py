from datetime import datetime, timedelta

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import desc

from app.deps import SessionLocal
from app.models import (GraphNode, MainlineJudgment, AiMainline,
                        AiMainlineScore, MainlineSignalDaily, MacroCycleDaily)

router = APIRouter()


# ═══════════════ 市场判断：主线判断（林荣雄「抓主线」四工具） ═══════════════

@router.get("/mainline/latest")
def mainline_latest():
    """最新主线判断：三个量化工具各取最新一行 + 最新模型综合（无则 null）。"""
    db = SessionLocal()
    try:
        quant = {}
        for tool in ("incremental_capital", "style_switch", "high_low_switch"):
            row = db.query(MainlineJudgment).filter(MainlineJudgment.tool == tool)\
                .order_by(desc(MainlineJudgment.date)).first()
            if row:
                quant[tool] = {"date": row.date.isoformat(),
                               **(row.conclusion_json or {}),
                               "narrative": row.narrative_md}
        syn = db.query(MainlineJudgment).filter(MainlineJudgment.tool == "synthesis")\
            .order_by(desc(MainlineJudgment.date)).first()
        synthesis = None
        if syn:
            synthesis = {"date": syn.date.isoformat(),
                         **(syn.conclusion_json or {}),
                         "narrative_md": syn.narrative_md}
        if not quant and synthesis is None:
            raise HTTPException(status_code=404,
                                detail="暂无主线判断数据，请先触发 /mainline/trigger-quant")
        return {"quant": quant, "synthesis": synthesis}
    finally:
        db.close()


@router.get("/mainline/history")
def mainline_history(tool: str = Query("synthesis"),
                     limit: int = Query(30, ge=1, le=100)):
    """指定工具的历史判断列表（时间倒序），tool 默认 synthesis。"""
    db = SessionLocal()
    try:
        rows = db.query(MainlineJudgment).filter(MainlineJudgment.tool == tool)\
            .order_by(desc(MainlineJudgment.date)).limit(limit).all()
        return {"tool": tool, "items": [{
            "date": r.date.isoformat(),
            **(r.conclusion_json or {}),
            "narrative_md": r.narrative_md,
        } for r in rows]}
    finally:
        db.close()


@router.get("/mainline/trigger-quant")
def mainline_trigger_quant():
    """手动触发主线判断量化信号（增量资金/风格切换/高切低）"""
    from app.tasks_mainline import update_mainline_quant
    result = update_mainline_quant.delay()
    return {"task_id": result.id, "status": "已触发"}


@router.get("/mainline/trigger-synthesis")
def mainline_trigger_synthesis():
    """手动触发模型综合主线判断"""
    from app.tasks_mainline import synthesize_mainline
    result = synthesize_mainline.delay()
    return {"task_id": result.id, "status": "已触发"}


# ═══════════════ 投资信号：月度 AI 主线（产业图谱环节级） ═══════════════

@router.get("/mainlines/current-month")
def mainlines_current_month():
    """当月 AI 投资主线：按 rank 升序，附今日快照的 delta/note。无数据时返回 hint。"""
    db = SessionLocal()
    try:
        now_cn = datetime.utcnow() + timedelta(hours=8)
        month = now_cn.strftime("%Y-%m")
        today = now_cn.date()
        rows = db.query(AiMainline).filter(AiMainline.month == month)\
            .order_by(AiMainline.rank).all()
        if not rows:
            return {"month": month, "date": today.isoformat(), "items": [],
                    "hint": "月度 AI 主线生成任务已于 2026-11 下线，仅保留历史数据查询"}
        snaps = db.query(AiMainlineScore).filter(AiMainlineScore.date == today).all()
        snap_map = {s.segment_id: s for s in snaps}
        items = []
        for r in rows:
            s = snap_map.get(r.segment_id)
            items.append({
                "segment_id": r.segment_id,
                "segment_name": r.segment_name,
                "rank": r.rank,
                "score": r.score,
                "delta": s.delta if s else None,
                "logic_md": r.logic_md,
                "note": s.note if s else None,
            })
        return {"month": month, "date": today.isoformat(), "items": items}
    finally:
        db.close()


@router.get("/mainlines/{segment_id}/history")
def mainlines_segment_history(segment_id: str, month: str = Query(""),
                              days: int = Query(31, ge=1, le=92)):
    """指定主线近 N 天得分快照（升序）+ 该环节下的企业节点（有 ticker，最多 10 个）。"""
    db = SessionLocal()
    try:
        now_cn = datetime.utcnow() + timedelta(hours=8)
        month = month or now_cn.strftime("%Y-%m")
        cutoff = now_cn.date() - timedelta(days=days - 1)
        snaps = db.query(AiMainlineScore)\
            .filter(AiMainlineScore.segment_id == segment_id,
                    AiMainlineScore.date >= cutoff)\
            .order_by(AiMainlineScore.date).all()
        companies = db.query(GraphNode)\
            .filter(GraphNode.parent_id == segment_id,
                    GraphNode.ticker.isnot(None))\
            .limit(10).all()
        return {
            "segment_id": segment_id,
            "month": month,
            "items": [{"date": s.date.isoformat(), "score": s.score, "rank": s.rank,
                       "delta": s.delta, "note": s.note} for s in snaps],
            "companies": [{"name": c.name, "ticker": c.ticker, "market": c.market}
                          for c in companies],
        }
    finally:
        db.close()


# ═══════════════ 市场判断：主线判断 v2（抱团三要素 / 高切低指数 / 风格信号） ═══════════════

SELL_SIGNAL_DESC = {
    "无": "三要素未见顶序列，抱团趋势延续",
    "A卖": "超额收益率先见顶：第一卖点，可卖可不卖；估值分化/增量资金确认中",
    "B卖": "三要素均确认见顶：M顶第二卖点，必须卖",
}


@router.get("/mainline/signals/latest")
def mainline_signals_latest():
    """最新一行 mainline_signals_daily（抱团三要素 + 高切低 + 风格信号）+ 信号灯解释。"""
    db = SessionLocal()
    try:
        row = db.query(MainlineSignalDaily)\
            .order_by(desc(MainlineSignalDaily.date)).first()
        if not row:
            raise HTTPException(status_code=404,
                                detail="暂无主线信号数据，请先触发 /mainline/trigger-signals")
        result = row.to_dict()
        result["sell_signal_desc"] = SELL_SIGNAL_DESC.get(row.sell_signal, "")
        result["signal_rules"] = {
            "peak_rule": "见顶判定：当前值从近20日最大值回落超10%",
            "hl_zone": "高切低指数 ≥60 高位（切低有超额）/ ≤30 低位（新主线酝酿期）",
            "barbell": "10Y国债20日变动：下行→杠铃，震荡→反杠铃（回流大盘成长），上行→中性",
            "ai_proxy": "AI主线代理=电子/计算机/通信/传媒四行业等权（2020-01-02=1000）",
        }
        return result
    finally:
        db.close()


@router.get("/mainline/signals/history")
def mainline_signals_history(days: int = Query(250, ge=1, le=1500)):
    """近 N 个交易日三要素 / 高切低指数时序（时间升序）。"""
    db = SessionLocal()
    try:
        rows = db.query(MainlineSignalDaily)\
            .order_by(desc(MainlineSignalDaily.date)).limit(days).all()
        rows.reverse()
        return {"days": days, "total": len(rows), "items": [{
            "date": r.date.isoformat(),
            "excess_ret": r.excess_ret,
            "excess_peak": r.excess_peak,
            "val_dispersion": r.val_dispersion,
            "dispersion_peak": r.dispersion_peak,
            "margin_chg20": r.margin_chg20,
            "margin_peak": r.margin_peak,
            "sell_signal": r.sell_signal,
            "hl_index": r.hl_index,
            "hl_zone": r.hl_zone,
            "ppi_yoy": r.ppi_yoy,
        } for r in rows]}
    finally:
        db.close()


@router.get("/mainline/backtests")
def mainline_backtests():
    """信号回测（实时统计）：高切低高位/低位、A卖/B卖 前瞻收益。"""
    from app.mainline_adv import run_backtests
    db = SessionLocal()
    try:
        return run_backtests(db)
    finally:
        db.close()


@router.get("/mainline/trigger-signals")
def mainline_trigger_signals():
    """手动触发主线信号 v2 计算（全历史向量化，首次触发即全量回补）"""
    from app.tasks_mainline import update_mainline_signals
    result = update_mainline_signals.delay()
    return {"task_id": result.id, "status": "已触发"}


# ═══════════════ 宏观周期层（普林格四象限） ═══════════════

@router.get("/macro/current")
def macro_current():
    """最新一行宏观周期（PMI/PPI 方向、信用脉冲、M1M2 剪刀差、周期相位）"""
    db = SessionLocal()
    try:
        row = db.query(MacroCycleDaily).order_by(desc(MacroCycleDaily.date)).first()
        if not row:
            raise HTTPException(status_code=404,
                                detail="暂无宏观周期数据，请先触发 /macro/trigger-backfill")
        return row.to_dict()
    finally:
        db.close()


@router.get("/macro/history")
def macro_history(days: int = Query(750, ge=1, le=6000)):
    """近 N 个交易日宏观指标时序（时间升序）"""
    db = SessionLocal()
    try:
        rows = db.query(MacroCycleDaily).order_by(desc(MacroCycleDaily.date))\
            .limit(days).all()
        rows.reverse()
        return {"days": days, "total": len(rows), "items": [
            {"date": r.date.isoformat(), "pmi": r.pmi, "pmi_dir": r.pmi_dir,
             "ppi_yoy": r.ppi_yoy, "ppi_dir": r.ppi_dir,
             "m1_yoy": r.m1_yoy, "m2_yoy": r.m2_yoy, "m1_m2_gap": r.m1_m2_gap,
             "gap_dir": r.gap_dir, "credit_impulse": r.credit_impulse,
             "credit_dir": r.credit_dir, "iav_yoy": r.iav_yoy,
             "cycle_phase": r.cycle_phase} for r in rows]}
    finally:
        db.close()


@router.get("/macro/trigger-update")
def macro_trigger_update():
    """手动触发当日宏观周期更新"""
    from app.tasks_macro import update_macro_cycle
    result = update_macro_cycle.delay()
    return {"task_id": result.id, "status": "已触发"}


@router.get("/macro/trigger-backfill")
def macro_trigger_backfill():
    """手动触发宏观周期全历史回补（2005 年起，月度 ffill 到交易日）"""
    from app.tasks_macro import backfill_macro_cycle
    result = backfill_macro_cycle.delay()
    return {"task_id": result.id, "status": "已触发"}
