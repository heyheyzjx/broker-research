from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import desc, func

from app.deps import SessionLocal
from app.models import IndustryDaily, IndustrySentimentDaily, MarketDaily
from app.routers.market import (_validate_backtest_params,
                                _validate_strategy_ops, _strategy_benchmarks)

router = APIRouter()


# ═══════════════ 市场判断：行业轮动（申万一级行业情绪 + 阶段判断） ═══════════════

@router.get("/industry/list")
def industry_list():
    """最新日期 31 行业一览：行情 + 估值 + 情绪 + 阶段。items 按 sentiment 降序（None 排最后）。"""
    from app.industry_rotation import STAGES
    db = SessionLocal()
    try:
        latest = db.query(func.max(IndustrySentimentDaily.date)).scalar()
        if not latest:
            raise HTTPException(status_code=404,
                                detail="暂无行业数据，请先触发 /industry/trigger-backfill")
        rows = db.query(IndustryDaily, IndustrySentimentDaily)\
            .join(IndustrySentimentDaily,
                  (IndustrySentimentDaily.date == IndustryDaily.date) &
                  (IndustrySentimentDaily.code == IndustryDaily.code))\
            .filter(IndustryDaily.date == latest).all()
        stage_counts = {s: 0 for s in STAGES}
        # 近 60 个交易日情绪分序列（前端卡片 sparkline 用，一次查询按 code 分组）
        spark_dates = [r[0] for r in db.query(IndustrySentimentDaily.date).distinct()
                       .order_by(desc(IndustrySentimentDaily.date)).limit(60).all()]
        spark_map = {}
        if spark_dates:
            for c, dt, v in db.query(IndustrySentimentDaily.code,
                                     IndustrySentimentDaily.date,
                                     IndustrySentimentDaily.sentiment)\
                    .filter(IndustrySentimentDaily.date.in_(spark_dates)).all():
                spark_map.setdefault(c, {})[dt] = v
        spark_dates.sort()
        items = []
        for d, s in rows:
            if s.stage in stage_counts:
                stage_counts[s.stage] += 1
            items.append({
                "code": d.code, "name": d.name, "close": d.close,
                "pct_chg": d.pct_chg, "turnover": d.turnover,
                "pe_ttm": d.pe_ttm, "pb": d.pb,
                "sentiment": s.sentiment, "delta5": s.delta5, "stage": s.stage,
                "spark": [spark_map.get(d.code, {}).get(dt) for dt in spark_dates],
            })
        items.sort(key=lambda x: (x["sentiment"] is None, -(x["sentiment"] or 0)))
        return {"date": latest.isoformat(), "stage_counts": stage_counts, "items": items}
    finally:
        db.close()


@router.get("/industry/rotation-map")
def industry_rotation_map():
    """象限图数据：ret20（近 20 交易日涨跌幅，Python 侧由 industry_daily close 计算）× sentiment"""
    db = SessionLocal()
    try:
        latest = db.query(func.max(IndustrySentimentDaily.date)).scalar()
        if not latest:
            raise HTTPException(status_code=404,
                                detail="暂无行业数据，请先触发 /industry/trigger-backfill")
        sent_rows = db.query(IndustrySentimentDaily)\
            .filter(IndustrySentimentDaily.date == latest).all()
        items = []
        for s in sent_rows:
            closes = [c for (c,) in db.query(IndustryDaily.close)
                      .filter(IndustryDaily.code == s.code,
                              IndustryDaily.date <= latest)
                      .order_by(desc(IndustryDaily.date)).limit(21).all()]
            closes.reverse()
            ret20 = None
            if len(closes) >= 21 and closes[0]:
                ret20 = round((closes[-1] / closes[0] - 1) * 100, 2)
            daily = db.get(IndustryDaily, (latest, s.code))
            items.append({
                "code": s.code, "name": s.name, "ret20": ret20,
                "sentiment": s.sentiment,
                "turnover": daily.turnover if daily else None,
                "stage": s.stage,
            })
        return {"date": latest.isoformat(), "items": items}
    finally:
        db.close()


@router.get("/industry/{code}/history")
def industry_history(code: str, days: int = Query(250, ge=1, le=1500)):
    """单行业近 N 个交易日 close / pct_chg / sentiment / stage 时序（时间升序）"""
    db = SessionLocal()
    try:
        exists = db.query(IndustryDaily.code)\
            .filter(IndustryDaily.code == code).first()
        if not exists:
            raise HTTPException(status_code=404, detail=f"行业 {code} 不存在")
        rows = db.query(IndustryDaily, IndustrySentimentDaily)\
            .outerjoin(IndustrySentimentDaily,
                       (IndustrySentimentDaily.date == IndustryDaily.date) &
                       (IndustrySentimentDaily.code == IndustryDaily.code))\
            .filter(IndustryDaily.code == code)\
            .order_by(desc(IndustryDaily.date)).limit(days).all()
        rows.reverse()
        return {
            "code": code,
            "name": rows[0][0].name if rows else None,
            "items": [{
                "date": d.date.isoformat(), "close": d.close, "pct_chg": d.pct_chg,
                "sentiment": s.sentiment if s else None,
                "stage": s.stage if s else None,
            } for d, s in rows],
        }
    finally:
        db.close()


@router.get("/industry/trigger-update")
def industry_trigger_update():
    """手动触发当日行业情绪采集与计算"""
    from app.tasks_industry import update_industry_sentiment
    result = update_industry_sentiment.delay()
    return {"task_id": result.id, "status": "已触发"}


@router.get("/industry/trigger-backfill")
def industry_trigger_backfill():
    """手动触发行业情绪全历史回补（31 行业 × 约 6400 个交易日，需数分钟）"""
    from app.tasks_industry import backfill_industry
    result = backfill_industry.delay()
    return {"task_id": result.id, "status": "已触发"}


# ═══════════════ 市场判断：行业阈值回测（回测共享助手在 routers/market.py） ═══════════════

@router.get("/industry/{code}/backtest")
def industry_backtest(code: str, indicator: str = Query("sentiment"),
                      op: str = Query("gt"),
                      threshold: float = Query(80.0),
                      hold: int = Query(20),
                      first_only: int = Query(1)):
    """行业情绪阈值回测：情绪分满足条件时收盘买入该行业指数，持有 N 个交易日，
    并以沪深300为基准计算超额收益。指标无数据时 stats=null。"""
    if indicator != "sentiment":
        raise HTTPException(status_code=400, detail="indicator 目前只支持 sentiment")
    _validate_backtest_params(op, hold)
    import pandas as pd
    from app.backtest import threshold_backtest
    db = SessionLocal()
    try:
        exists = db.query(IndustryDaily.code)\
            .filter(IndustryDaily.code == code).first()
        if not exists:
            raise HTTPException(status_code=404, detail=f"行业 {code} 不存在")
        sent_rows = db.query(IndustrySentimentDaily.date, IndustrySentimentDaily.sentiment)\
            .filter(IndustrySentimentDaily.code == code)\
            .order_by(IndustrySentimentDaily.date).all()
        series = pd.Series({d: v for d, v in sent_rows if v is not None}, dtype=float)
        price_rows = db.query(IndustryDaily.date, IndustryDaily.close)\
            .filter(IndustryDaily.code == code)\
            .order_by(IndustryDaily.date).all()
        prices = pd.Series({d: c for d, c in price_rows if c is not None}, dtype=float)
        bench_rows = db.query(MarketDaily.date, MarketDaily.index_close)\
            .order_by(MarketDaily.date).all()
        benchmark = pd.Series({d: c for d, c in bench_rows if c is not None}, dtype=float)
        name = db.query(IndustryDaily.name)\
            .filter(IndustryDaily.code == code).first()

        result = threshold_backtest(series, prices, op=op, threshold=threshold,
                                    hold_days=hold, first_only=bool(first_only),
                                    since="2020-01-01", benchmark=benchmark)
        return {
            "code": code, "name": name[0] if name else None,
            "indicator": indicator, "op": op, "threshold": threshold, "hold": hold,
            **result,
        }
    finally:
        db.close()


@router.get("/industry/{code}/strategy-bt")
def industry_strategy_bt(code: str,
                         buy_op: str = Query("gt"), buy_th: float = Query(55.0),
                         sell_op: str = Query("lt"), sell_th: float = Query(30.0)):
    """行业情绪双阈值策略回测：情绪分触发买入条件收盘建仓该行业指数，
    触发卖出条件收盘清仓；基准为沪深300/上证指数/中证500（后两者失败缺省）。"""
    _validate_strategy_ops(buy_op, sell_op)
    import pandas as pd
    from app.backtest import strategy_backtest
    db = SessionLocal()
    try:
        exists = db.query(IndustryDaily.code)\
            .filter(IndustryDaily.code == code).first()
        if not exists:
            raise HTTPException(status_code=404, detail=f"行业 {code} 不存在")
        sent_rows = db.query(IndustrySentimentDaily.date, IndustrySentimentDaily.sentiment)\
            .filter(IndustrySentimentDaily.code == code)\
            .order_by(IndustrySentimentDaily.date).all()
        series = pd.Series({d: v for d, v in sent_rows if v is not None}, dtype=float)
        price_rows = db.query(IndustryDaily.date, IndustryDaily.close)\
            .filter(IndustryDaily.code == code)\
            .order_by(IndustryDaily.date).all()
        prices = pd.Series({d: c for d, c in price_rows if c is not None}, dtype=float)
        name = db.query(IndustryDaily.name)\
            .filter(IndustryDaily.code == code).first()

        result = strategy_backtest(series, prices, buy_op, buy_th, sell_op, sell_th,
                                   since="2020-01-01",
                                   benchmarks=_strategy_benchmarks(db))
        return {
            "code": code, "name": name[0] if name else None,
            "buy_op": buy_op, "buy_th": buy_th,
            "sell_op": sell_op, "sell_th": sell_th,
            **result,
        }
    finally:
        db.close()


# ═══════════════ 行业 stance（S4：行业层 可参与/谨慎/回避 合成结论） ═══════════════

@router.get("/industry/stance")
def industry_stance():
    """31 行业 stance：0.5×情绪 + 0.3×多空VAR2 + 0.2×阶段 → 可参与/谨慎/回避。
    附 PE 分位（数据自 2026-07-25 积累，样本不足时为 None）。"""
    from app.industry_rotation import compute_industry_stance
    from app.models import TrendSignalDaily
    db = SessionLocal()
    try:
        sents = db.query(IndustrySentimentDaily)\
            .filter(IndustrySentimentDaily.date ==
                    db.query(func.max(IndustrySentimentDaily.date)).scalar_subquery()).all()
        trends = {t.code: t for t in db.query(TrendSignalDaily)
                  .filter(TrendSignalDaily.object_type == "industry",
                          TrendSignalDaily.date ==
                          db.query(func.max(TrendSignalDaily.date)).scalar_subquery()).all()}
        items = []
        for s in sents:
            t = trends.get(s.code)
            score, stance = compute_industry_stance(
                s.sentiment, s.stage, t.var2 if t else None)
            items.append({"code": s.code, "name": s.name,
                          "sentiment": s.sentiment, "stage": s.stage,
                          "trend_var2": t.var2 if t else None,
                          "trend_signal": None,
                          "stance_score": score, "stance": stance})
        # 附最近多空信号
        sig_dates = {r.code: (r.signal, r.date.isoformat())
                     for r in db.query(TrendSignalDaily)
                     .filter(TrendSignalDaily.object_type == "industry",
                             TrendSignalDaily.signal.isnot(None))
                     .order_by(desc(TrendSignalDaily.date)).limit(200).all()}
        seen = set()
        for it in items:
            for code, (sig, d) in sig_dates.items():
                if code == it["code"] and code not in seen:
                    it["trend_signal"] = {"signal": sig, "date": d}
                    seen.add(code)
        order = {"可参与": 0, "谨慎": 1, "回避": 2}
        items.sort(key=lambda x: (order.get(x["stance"], 3),
                                  -(x["stance_score"] or -1)))
        return {"total": len(items), "items": items}
    finally:
        db.close()
