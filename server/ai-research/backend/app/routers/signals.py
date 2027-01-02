"""二期·市场策略板块数据底座：统一指标注册表查询 + 多指标组合回测。

读侧（/signals/indicators*）与回测侧（/signals/backtest/*）共用 app/indicators.py 的
注册表与统一取数；回测引擎复用 app/backtest.py 纯函数（引擎本身不改），
旧端点 /market/backtest、/industry/{code}/backtest 不受影响。
"""
from typing import Optional

from fastapi import APIRouter, Header, Body, HTTPException, Query

from app import indicators as ind
from app.deps import SessionLocal
from app.models import IndustryDaily, MarketDaily

router = APIRouter()

OPS = {"lt", "le", "gt", "ge"}
OP_TXT = {"lt": "<", "le": "≤", "gt": ">", "ge": "≥"}
HOLDS = {5, 10, 20, 60}
DEFAULT_INDUSTRY_CODE = "801080"   # 电子：/signals/indicators 主列表里行业指标的默认 code


# ═══════════════ 指标注册表（读侧） ═══════════════

@router.get("/signals/indicators")
def signals_indicators():
    """全部指标一拉全：最新非空值 value / 250 日分位 percentile（is_pct 类 percentile=value）/
    指标值日期 date / 近 120 日 spark（[date, value]）。
    行业类指标（need_code=true）以默认 code=电子(801080) 进主列表，前端可换 code 单独拉。"""
    unavailable = []
    items = []
    for key, meta in ind.INDICATORS.items():
        code = DEFAULT_INDUSTRY_CODE if ind.need_code(key) else None
        try:
            s = ind.get_series(key, code=code)
        except Exception:
            unavailable.append(meta["name"] + "（读取失败）")
            continue
        if s.empty:
            unavailable.append(meta["name"] + "（暂无数据）")
            continue
        spark = [[d.isoformat(), ind._f(v)] for d, v in s.tail(120).items()]
        items.append({
            "key": key, "name": meta["name"], "group": meta["group"],
            "unit": meta["unit"], "desc": meta["desc"], "usage": meta["usage"],
            "direction": meta["direction"], "range": meta["range"],
            "value": ind._f(s.iloc[-1]),
            "percentile": ind.pct_250(key, s),
            "date": s.index[-1].isoformat(),
            "bt_targets": meta["bt_targets"],
            "need_code": ind.need_code(key),
            "code": code,
            "spark": spark,
        })
    if not items:
        raise HTTPException(status_code=404, detail="暂无指标数据")
    return {
        "date": max(it["date"] for it in items),
        "items": items,
        "unavailable": unavailable,
        "groups": ind.GROUPS,
    }


@router.get("/signals/indicators/{key}/history")
def signals_indicator_history(key: str,
                              freq: str = Query("d"),
                              days: int = Query(365, ge=1, le=5000),
                              code: Optional[str] = Query(None)):
    """单指标时序：freq=d 日度 / w 周（W-FRI 取最后）/ m 月（ME 取最后），days 先按日截取再聚合。"""
    if key not in ind.INDICATORS:
        raise HTTPException(status_code=400, detail=f"未知指标：{key}")
    if freq not in ("d", "w", "m"):
        raise HTTPException(status_code=400, detail="freq 只能是 d/w/m")
    if ind.need_code(key) and not code:
        raise HTTPException(status_code=400, detail=f"指标 {key} 需要 code 参数（行业代码）")
    items = ind.get_series_freq(key, freq=freq, code=code, days=days)
    return {
        "key": key, "freq": freq, "unit": ind.INDICATORS[key]["unit"],
        "items": [{"date": d, "value": v} for d, v in items],
    }


# ═══════════════ 组合回测 ═══════════════

@router.get("/signals/backtest/options")
def signals_backtest_options():
    """可回测指标 + 可回测标的（沪深300 + 31 申万一级行业）。
    行业类指标（code_column）的 bt_targets 动态展开为全部行业代码。"""
    db = SessionLocal()
    try:
        industries = ind.industry_codes(db)
    finally:
        db.close()
    ind_codes = [x["code"] for x in industries]
    indicators = []
    for key, meta in ind.INDICATORS.items():
        bt = ind_codes if ind.need_code(key) else meta["bt_targets"]
        indicators.append({"key": key, "name": meta["name"], "bt_targets": bt,
                           "need_code": ind.need_code(key)})
    targets = [{"code": "hs300", "name": "沪深300"}] + industries
    return {"indicators": indicators, "targets": targets}


def _validate_condition(c, industries):
    """单条条件校验，返回规范化 dict。失败抛 400。"""
    if not isinstance(c, dict):
        raise HTTPException(status_code=400, detail="条件必须是对象 {indicator, code, op, threshold}")
    key = c.get("indicator")
    if key not in ind.INDICATORS:
        raise HTTPException(status_code=400, detail=f"未知指标：{key}")
    op = c.get("op")
    if op not in OPS:
        raise HTTPException(status_code=400, detail="op 只能是 lt/le/gt/ge")
    th = c.get("threshold")
    if not isinstance(th, (int, float)) or isinstance(th, bool):
        raise HTTPException(status_code=400, detail=f"指标 {key} 的 threshold 必须是数值")
    code = c.get("code")
    if ind.need_code(key):
        if not code:
            raise HTTPException(status_code=400,
                                detail=f"指标 {key} 需要 code 参数（行业代码）")
        if code not in industries:
            raise HTTPException(status_code=400, detail=f"行业 {code} 不存在")
    return {"indicator": key, "code": code, "op": op, "threshold": float(th)}


def _combined_mask(conds, logic):
    """各条件取全历史 series → 布尔列 inner join 交集 → and/or 合成 0/1 Series（升序）。
    交集为空返回 None（路由层转 400）。"""
    import pandas as pd
    from app.backtest import OPS as BT_OPS
    cols = []
    for i, c in enumerate(conds):
        s = ind.get_series(c["indicator"], code=c.get("code"))
        b = BT_OPS[c["op"]](s, c["threshold"])
        b.name = i
        cols.append(b)
    df = pd.concat(cols, axis=1, join="inner")
    if df.empty:
        return None
    mask = df.all(axis=1) if logic == "and" else df.any(axis=1)
    return mask.astype(int).sort_index()


def _cond_text(c):
    name = ind.INDICATORS[c["indicator"]]["name"]
    if ind.need_code(c["indicator"]):
        name = f"{name}({c['code']})"
    return f"{name} {OP_TXT[c['op']]} {c['threshold']:g}"


def _target_prices(db, target, industry_names):
    """回测标的价格序列：hs300 → market_daily.index_close；行业 code → industry_daily.close。"""
    import pandas as pd
    if target == "hs300":
        rows = db.query(MarketDaily.date, MarketDaily.index_close)\
            .order_by(MarketDaily.date).all()
        return pd.Series({d: c for d, c in rows if c is not None}, dtype=float), "沪深300"
    if target not in industry_names:
        raise HTTPException(status_code=400,
                            detail=f"target 只能是 hs300 或申万行业代码（收到 {target}）")
    rows = db.query(IndustryDaily.date, IndustryDaily.close)\
        .filter(IndustryDaily.code == target).order_by(IndustryDaily.date).all()
    return pd.Series({d: c for d, c in rows if c is not None}, dtype=float), \
        industry_names[target]


@router.post("/signals/backtest/combo")
def signals_backtest_combo(payload: dict = Body(...)):
    """多指标组合回测。

    mode=threshold：conditions 组按 logic 合成 0/1 series → 满足时买入持有 hold 日
      （调 threshold_backtest(mask, prices, op="ge", threshold=1, first_only=True)）。
    mode=dual：buy/sell 两组各自合成布尔 mask → 事件状态 series（买=1/卖=0，同日冲突卖优先）
      → 调 strategy_backtest(state, prices, "ge", 1, "le", 0)（引擎 reindex+ffill 驱动状态机）。
    返回与现有单指标回测同构，另加 effective_range（多 series 交集区间）与 conditions_desc。"""
    import pandas as pd
    from app.backtest import threshold_backtest, strategy_backtest
    from app.routers.market import _strategy_benchmarks

    mode = payload.get("mode", "threshold")
    if mode not in ("threshold", "dual"):
        raise HTTPException(status_code=400, detail="mode 只能是 threshold/dual")
    execution = payload.get("execution", "same_close")
    if execution not in ("same_close", "next_close"):
        raise HTTPException(status_code=400, detail="不支持的成交时点")
    logic = payload.get("logic", "and")
    if logic not in ("and", "or"):
        raise HTTPException(status_code=400, detail="logic 只能是 and/or")
    hold = payload.get("hold", 20)
    if hold not in HOLDS:
        raise HTTPException(status_code=400, detail="hold 只能是 5/10/20/60")
    since = payload.get("since", "2020-01-01")
    try:
        since_d = pd.to_datetime(since).date()
    except Exception:
        raise HTTPException(status_code=400, detail=f"since 日期格式非法：{since}")
    target = payload.get("target", "hs300")

    db = SessionLocal()
    try:
        industry_names = {x["code"]: x["name"] for x in ind.industry_codes(db)}
        industries = set(industry_names)

        def norm_conds(raw, label):
            if not isinstance(raw, list) or not raw:
                raise HTTPException(status_code=400, detail=f"{label} 条件不能为空")
            return [_validate_condition(c, industries) for c in raw]

        prices, target_name = _target_prices(db, target, industry_names)
        if prices.empty:
            raise HTTPException(status_code=400, detail=f"标的 {target} 无价格数据")

        joiner = " 且 " if logic == "and" else " 或 "

        if mode == "threshold":
            conds = norm_conds(payload.get("conditions"), "threshold 模式 conditions")
            mask = _combined_mask(conds, logic)
            if mask is None:
                raise HTTPException(status_code=400,
                                    detail="所选指标序列无日期交集，无法组合回测")
            mask = mask[mask.index >= since_d]
            if mask.empty:
                raise HTTPException(status_code=400,
                                    detail=f"since={since} 之后无有效数据（指标交集为空）")
            # 行业标的以沪深300为基准算超额（复用 industry.py 先例）；hs300 不带基准
            benchmark = None
            if target != "hs300":
                rows = db.query(MarketDaily.date, MarketDaily.index_close)\
                    .order_by(MarketDaily.date).all()
                benchmark = pd.Series({d: c for d, c in rows if c is not None}, dtype=float)
            result = threshold_backtest(mask, prices, op="ge", threshold=1,
                                        hold_days=hold, first_only=True,
                                        since=since, benchmark=benchmark, next_close=execution == "next_close")
            return {
                "mode": mode, "execution": execution, "logic": logic, "target": target, "target_name": target_name,
                "hold": hold, "threshold": 1, "since": since,
                "conditions": conds,
                "conditions_desc": joiner.join(_cond_text(c) for c in conds),
                "effective_range": {"start": mask.index[0].isoformat(),
                                    "end": mask.index[-1].isoformat()},
                "series": [{"date": d.isoformat(), "value": int(v)}
                           for d, v in mask.items()],
                **result,
            }

        # dual：buy/sell 两组各自合成布尔 mask → 事件状态 series
        buy_conds = norm_conds(payload.get("buy"), "dual 模式 buy")
        sell_conds = norm_conds(payload.get("sell"), "dual 模式 sell")
        buy_mask = _combined_mask(buy_conds, logic)
        sell_mask = _combined_mask(sell_conds, logic)
        if buy_mask is None or sell_mask is None:
            raise HTTPException(status_code=400,
                                detail="所选指标序列无日期交集，无法组合回测")
        union_idx = buy_mask.index.union(sell_mask.index)
        b = buy_mask.reindex(union_idx).fillna(0).astype(bool)
        sl = sell_mask.reindex(union_idx).fillna(0).astype(bool)
        state = pd.Series(float("nan"), index=union_idx, dtype=float)
        state[sl] = 0.0              # 卖出事件
        state[b & ~sl] = 1.0         # 买入事件（同日买卖冲突时卖优先）
        state = state.dropna().sort_index()
        state = state[state.index >= since_d]
        if state.empty:
            raise HTTPException(status_code=400,
                                detail=f"since={since} 之后无有效数据（指标交集为空）")
        result = strategy_backtest(state, prices, "ge", 1, "le", 0,
                                   since=since, benchmarks=_strategy_benchmarks(db), next_close=execution == "next_close")
        return {
            "mode": mode, "execution": execution, "logic": logic, "target": target, "target_name": target_name,
            "hold": None, "since": since,
            "buy": buy_conds, "sell": sell_conds,
            "conditions_desc": "买入：" + joiner.join(_cond_text(c) for c in buy_conds)
                               + "；卖出：" + joiner.join(_cond_text(c) for c in sell_conds),
            "effective_range": {"start": state.index[0].isoformat(),
                                "end": state.index[-1].isoformat()},
            **result,
        }
    finally:
        db.close()


@router.get("/signals/etf-observations")
def etf_observations():
    """Admin only. A read never starts an upstream request or writes a table."""
    from fastapi.responses import JSONResponse
    from app.etf_observations import history
    with SessionLocal() as db:
        return JSONResponse(history(db), headers={"Cache-Control": "private, no-store"})


@router.get("/signals/etf-library")
def etf_library_status():
    from fastapi.responses import JSONResponse
    from app.etf_library import status
    with SessionLocal() as db:
        return JSONResponse(status(db), headers={"Cache-Control": "private, no-store"})


@router.post("/signals/etf-library")
def etf_library_request(payload: dict = Body(...), x_etf_request: str = Header("")):
    from fastapi.responses import JSONResponse
    from app.etf_library import change, snapshot
    if x_etf_request != "lab":
        raise HTTPException(403, "请从投研实验室操作")
    version = payload.get("version")
    with SessionLocal() as db:
        try:
            if set(payload) == {"version", "codes"}:
                codes = payload["codes"]
                if not isinstance(codes, list) or len(codes) > 20 or not all(isinstance(k, str) for k in codes):
                    raise ValueError("请选择有效清单")
                return JSONResponse(snapshot(db, codes, version), headers={"Cache-Control": "private, no-store"})
            if set(payload) != {"version", "items"}:
                raise ValueError("配置字段不正确")
            new = change(db, payload["items"], version)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
    if payload["items"]:
        try:
            from app.celery_app import celery_app
            celery_app.send_task("app.tasks_macro.update_etf_history", args=[new], expires=900, retry=False)
        except Exception:
            return {"queued": False}
    return {"queued": True}
