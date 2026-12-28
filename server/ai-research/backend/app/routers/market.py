from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import desc

from app.deps import SessionLocal
from app.models import MarketDaily, MarketSentimentDaily, MarketValuationDaily

router = APIRouter()


# ═══════════════ 市场判断：市场情绪（恐贪指数 / 市场温度） ═══════════════

@router.get("/market/sentiment/current")
def market_sentiment_current():
    """最新恐贪指数 + 对应 market_daily 原始值 + 对比值（1/5/20/250 交易日前的 fear_greed）"""
    db = SessionLocal()
    try:
        row = db.query(MarketSentimentDaily)\
            .order_by(desc(MarketSentimentDaily.date)).first()
        if not row:
            raise HTTPException(status_code=404,
                                detail="暂无市场情绪数据，请先触发 /market/trigger-backfill")
        result = row.to_dict()
        daily = db.get(MarketDaily, row.date)
        result["market_daily"] = daily.to_dict() if daily else None
        rows = db.query(MarketSentimentDaily.date, MarketSentimentDaily.fear_greed)\
            .order_by(desc(MarketSentimentDaily.date)).limit(251).all()
        compare = {}
        for label, n in [("1日前", 1), ("1周前", 5), ("1月前", 20), ("1年前", 250)]:
            compare[label] = rows[n][1] if len(rows) > n else None
        result["compare"] = compare
        return result
    finally:
        db.close()


@router.get("/market/sentiment/history")
def market_sentiment_history(days: int = Query(365, ge=1, le=1500)):
    """近 N 个交易日的 date / fear_greed / market_temperature 时序（时间升序）"""
    db = SessionLocal()
    try:
        rows = db.query(MarketSentimentDaily)\
            .order_by(desc(MarketSentimentDaily.date)).limit(days).all()
        rows.reverse()
        return {
            "days": days,
            "total": len(rows),
            "items": [{"date": r.date.isoformat(),
                       "fear_greed": r.fear_greed,
                       "market_temperature": r.market_temperature} for r in rows],
        }
    finally:
        db.close()


@router.get("/market/sentiment/indicators")
def market_sentiment_indicators():
    """最新一天的 indicator_scores 明细 + 每个指标近 250 日的原始值时序（sparkline 用）。
    原始值与 market_daily 列映射：
      volatility→qvix / volume→volume_proxy / margin→margin_balance /
      breadth→上涨家数占比(advance/(advance+decline)*100) /
      stock_bond→沪深300近20日收益率(%)−10年国债收益率20日变动(百分点)（由 index_close/bond_yield_10y 推算）/
      if_basis→if_basis"""
    db = SessionLocal()
    try:
        row = db.query(MarketSentimentDaily)\
            .order_by(desc(MarketSentimentDaily.date)).first()
        if not row:
            raise HTTPException(status_code=404,
                                detail="暂无市场情绪数据，请先触发 /market/trigger-backfill")
        scores = row.indicator_scores or {}

        # 近 280 个交易日原始数据（多取 20 日供 stock_bond 计算 20 日差分）
        hist = db.query(MarketDaily).order_by(desc(MarketDaily.date)).limit(280).all()
        hist.reverse()
        dates = [r.date.isoformat() for r in hist]

        def direct_series(col):
            return [[d, getattr(r, col)] for d, r in zip(dates, hist)
                    if getattr(r, col) is not None][-250:]

        def breadth_series():
            out = []
            for d, r in zip(dates, hist):
                if r.advance is not None and r.decline is not None and (r.advance + r.decline) > 0:
                    out.append([d, round(r.advance / (r.advance + r.decline) * 100, 2)])
            return out[-250:]

        def stock_bond_series():
            closes = [r.index_close for r in hist]
            yields_ = [r.bond_yield_10y for r in hist]
            out = []
            for i in range(20, len(hist)):
                c0, c1 = closes[i - 20], closes[i]
                b0, b1 = yields_[i - 20], yields_[i]
                if None in (c0, c1, b0, b1) or not c0:
                    continue
                ret20 = (c1 / c0 - 1) * 100
                out.append([dates[i], round(ret20 - (b1 - b0), 2)])
            return out[-250:]

        spark = {
            "volatility": direct_series("qvix"),
            "volume": direct_series("volume_proxy"),
            "margin": direct_series("margin_balance"),
            "breadth": breadth_series(),
            "stock_bond": stock_bond_series(),
            "if_basis": direct_series("if_basis"),
        }
        items = []
        for key in ["volatility", "volume", "margin", "breadth", "stock_bond", "if_basis"]:
            detail = dict(scores.get(key) or {})
            detail["key"] = key
            detail["spark"] = spark.get(key, [])
            items.append(detail)
        return {"date": row.date.isoformat(), "items": items}
    finally:
        db.close()


@router.get("/market/trigger-update")
def market_trigger_update():
    """手动触发当日市场情绪采集与计算"""
    from app.tasks_market import update_market_sentiment
    result = update_market_sentiment.delay()
    return {"task_id": result.id, "status": "已触发"}


@router.get("/market/trigger-backfill")
def market_trigger_backfill():
    """手动触发市场情绪全历史回补（约 2700 个交易日，需数分钟）"""
    from app.tasks_market import backfill_market
    result = backfill_market.delay()
    return {"task_id": result.id, "status": "已触发"}


# ═══════════════ 市场判断：指标阈值回测 ═══════════════

BACKTEST_INDICATORS = {
    "fear_greed": "恐贪指数",
    "market_temperature": "市场温度",
    "volatility": "指数波动率分位",
    "volume": "量能分位",
    "margin": "杠杆水平分位",
    "breadth": "市场广度分位",
    "stock_bond": "股债回报差分位",
    "if_basis": "期指升贴水分位",
}
BACKTEST_HOLDS = {5, 10, 20, 60}
BACKTEST_OPS = {"lt", "le", "gt", "ge"}


def _validate_backtest_params(op, hold):
    if op not in BACKTEST_OPS:
        raise HTTPException(status_code=400, detail="op 只能是 lt/le/gt/ge")
    if hold not in BACKTEST_HOLDS:
        raise HTTPException(status_code=400, detail="hold 只能是 5/10/20/60")


@router.get("/market/backtest")
def market_backtest(indicator: str = Query("fear_greed"),
                    op: str = Query("lt"),
                    threshold: float = Query(20.0),
                    hold: int = Query(20),
                    first_only: int = Query(1)):
    """情绪指标阈值回测：指标满足条件时收盘买入沪深300，持有 N 个交易日的历史表现。
    indicator=fear_greed/market_temperature 取列值；volatility/volume/margin/breadth/
    stock_bond/if_basis 取 indicator_scores JSON 中对应 key 的 percentile。
    series 为近 750 个交易日指标值（前端画曲线用）；指标无数据时 stats=null。"""
    if indicator not in BACKTEST_INDICATORS:
        raise HTTPException(status_code=400,
                            detail=f"indicator 只能是 {'/'.join(BACKTEST_INDICATORS)}")
    _validate_backtest_params(op, hold)
    import pandas as pd
    from app.backtest import threshold_backtest
    db = SessionLocal()
    try:
        rows = db.query(MarketSentimentDaily).order_by(MarketSentimentDaily.date).all()
        if indicator in ("fear_greed", "market_temperature"):
            pts = [(r.date, getattr(r, indicator)) for r in rows]
        else:
            pts = [(r.date, ((r.indicator_scores or {}).get(indicator) or {}).get("percentile"))
                   for r in rows]
        series = pd.Series({d: v for d, v in pts if v is not None}, dtype=float)
        price_rows = db.query(MarketDaily.date, MarketDaily.index_close)\
            .order_by(MarketDaily.date).all()
        prices = pd.Series({d: c for d, c in price_rows if c is not None}, dtype=float)

        result = threshold_backtest(series, prices, op=op, threshold=threshold,
                                    hold_days=hold, first_only=bool(first_only),
                                    since="2020-01-01")
        # 近 3 年（约 750 个交易日）指标曲线
        s750 = series.dropna().sort_index().tail(750)
        return {
            "indicator": indicator, "op": op, "threshold": threshold, "hold": hold,
            "series": [{"date": d.isoformat(), "value": round(float(v), 2)}
                       for d, v in s750.items()],
            **result,
        }
    finally:
        db.close()


# ═══════════════ 市场判断：双阈值策略回测 ═══════════════

def _validate_strategy_ops(buy_op, sell_op):
    for op in (buy_op, sell_op):
        if op not in BACKTEST_OPS:
            raise HTTPException(status_code=400, detail="op 只能是 lt/le/gt/ge")


def _strategy_benchmarks(db):
    """策略回测基准价格序列：沪深300（库内 market_daily.index_close）+
    上证指数/中证500（akshare 新浪源实时拉取，失败则缺省不影响主结果）。"""
    import pandas as pd
    rows = db.query(MarketDaily.date, MarketDaily.index_close)\
        .order_by(MarketDaily.date).all()
    benches = {"沪深300": pd.Series({d: c for d, c in rows if c is not None}, dtype=float)}
    from app.market_data import fetch_index_daily
    for name, symbol in (("上证指数", "sh000001"), ("中证500", "sh000905")):
        try:
            df = fetch_index_daily(symbol)
            if df is not None and not df.empty:
                benches[name] = df["close"].astype(float)
        except Exception:
            pass
    return benches


@router.get("/market/strategy-bt")
def market_strategy_bt(indicator: str = Query("fear_greed"),
                       buy_op: str = Query("lt"), buy_th: float = Query(20.0),
                       sell_op: str = Query("gt"), sell_th: float = Query(60.0)):
    """双阈值策略回测：指标触发买入条件收盘建仓沪深300，触发卖出条件收盘清仓。
    indicator 取值同 /market/backtest；基准为沪深300/上证指数/中证500（后两者失败缺省）。
    返回 stats/trades/equity（净值全部归一至区间首日=1.0）。"""
    if indicator not in BACKTEST_INDICATORS:
        raise HTTPException(status_code=400,
                            detail=f"indicator 只能是 {'/'.join(BACKTEST_INDICATORS)}")
    _validate_strategy_ops(buy_op, sell_op)
    import pandas as pd
    from app.backtest import strategy_backtest
    db = SessionLocal()
    try:
        rows = db.query(MarketSentimentDaily).order_by(MarketSentimentDaily.date).all()
        if indicator in ("fear_greed", "market_temperature"):
            pts = [(r.date, getattr(r, indicator)) for r in rows]
        else:
            pts = [(r.date, ((r.indicator_scores or {}).get(indicator) or {}).get("percentile"))
                   for r in rows]
        series = pd.Series({d: v for d, v in pts if v is not None}, dtype=float)
        price_rows = db.query(MarketDaily.date, MarketDaily.index_close)\
            .order_by(MarketDaily.date).all()
        prices = pd.Series({d: c for d, c in price_rows if c is not None}, dtype=float)

        result = strategy_backtest(series, prices, buy_op, buy_th, sell_op, sell_th,
                                   since="2020-01-01",
                                   benchmarks=_strategy_benchmarks(db))
        return {
            "indicator": indicator,
            "buy_op": buy_op, "buy_th": buy_th,
            "sell_op": sell_op, "sell_th": sell_th,
            **result,
        }
    finally:
        db.close()


# ═══════════════ 顶层：全市场估值与位置（乐咕源） ═══════════════

@router.get("/market/valuation/current")
def market_valuation_current():
    """最新一行估值与位置（PE/PB 分位、ERP、250日位置、位置分）"""
    db = SessionLocal()
    try:
        row = db.query(MarketValuationDaily)\
            .order_by(desc(MarketValuationDaily.date)).first()
        if not row:
            raise HTTPException(status_code=404,
                                detail="暂无估值数据，请先触发 /market/trigger-valuation-backfill")
        return row.to_dict()
    finally:
        db.close()


@router.get("/market/valuation/history")
def market_valuation_history(days: int = Query(365, ge=1, le=2500)):
    """近 N 个交易日估值分位/ERP/位置时序（时间升序）"""
    db = SessionLocal()
    try:
        rows = db.query(MarketValuationDaily)\
            .order_by(desc(MarketValuationDaily.date)).limit(days).all()
        rows.reverse()
        return {"days": days, "total": len(rows), "items": [
            {"date": r.date.isoformat(), "hs300_pe": r.hs300_pe, "hs300_pe_pct": r.hs300_pe_pct,
             "hs300_pb_pct": r.hs300_pb_pct, "zz500_pe_pct": r.zz500_pe_pct,
             "erp": r.erp, "erp_pct": r.erp_pct, "pos_250": r.pos_250,
             "position_score": r.position_score} for r in rows]}
    finally:
        db.close()


@router.get("/market/trigger-valuation")
def market_trigger_valuation():
    """手动触发当日估值与位置更新"""
    from app.tasks_valuation import update_market_valuation
    result = update_market_valuation.delay()
    return {"task_id": result.id, "status": "已触发"}


@router.get("/market/trigger-valuation-backfill")
def market_trigger_valuation_backfill():
    """手动触发估值与位置全历史回补（约 5000 个交易日）"""
    from app.tasks_valuation import backfill_market_valuation
    result = backfill_market_valuation.delay()
    return {"task_id": result.id, "status": "已触发"}
