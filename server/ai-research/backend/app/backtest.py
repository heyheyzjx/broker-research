"""通用阈值回测引擎。

给定一条指标时序（如恐贪指数、行业情绪分）和一条价格时序（如沪深300、行业指数），
回测「指标达到阈值时买入、持有 N 个交易日卖出」在历史上的表现。

典型用法：
  threshold_backtest(fear_greed_series, hs300_close, op="lt", threshold=20, hold_days=20)
  → 恐贪指数跌破 20（极度恐惧）时买入沪深300，20 个交易日后的收益统计
"""
import pandas as pd

OPS = {
    "lt": lambda s, t: s < t,
    "le": lambda s, t: s <= t,
    "gt": lambda s, t: s > t,
    "ge": lambda s, t: s >= t,
}


def _f(v, nd=2):
    if v is None or pd.isna(v):
        return None
    return round(float(v), nd)


def threshold_backtest(series, prices, op="lt", threshold=20, hold_days=20,
                       first_only=True, since="2020-01-01", benchmark=None, next_close=False):
    """阈值回测。

    next_close: 信号日后的第一个有效标的收盘价成交，默认保留旧口径。
    series:    指标时序（date 索引，值可为空）
    prices:    价格时序（date 索引，信号日收盘买入）
    op:        lt/le/gt/ge —— 指标与阈值比较方式
    threshold: 阈值
    hold_days: 持有交易日数
    first_only: True 时只在「从不满足变为满足」的翻转日触发（避免连续满足重复计数）
    since:     回测起点（含），形如 "2020-01-01"
    benchmark: 可选基准价格时序（用于计算超额收益）

    返回 dict：
      stats:   count / win_rate / avg_ret / median_ret / max_ret / min_ret /
               baseline_avg / excess（平均收益 - 同期无条件平均 N 日收益，百分点）
      yearly:  按信号年分组 {年: {count, win_rate, avg_ret}}
      signals: 全部信号 [{date, value, fwd_ret}]（时间升序，供前端标注/列表）
    """
    if op not in OPS:
        raise ValueError(f"op 必须是 {list(OPS)} 之一")
    cond_fn = OPS[op]

    s = series.dropna().sort_index()
    p = prices.dropna().sort_index()
    s = s[s.index >= pd.to_datetime(since).date()]
    if s.empty or len(p) < hold_days + 1:
        return {"stats": None, "yearly": {}, "signals": []}

    cond = cond_fn(s, threshold)
    if first_only:
        # 翻转日：今天满足、昨天不满足
        trigger = cond & ~cond.shift(1, fill_value=False)
    else:
        trigger = cond
    trigger_dates = list(s.index[trigger])

    fwd = p.pct_change(hold_days).shift(-hold_days) * 100  # 当日买入 N 日后收益%
    signals = []
    for d in trigger_dates:
        pos = p.index.searchsorted(d, side="right" if next_close else "left")
        if pos + hold_days >= len(p) or (not next_close and p.index[pos] != d):
            continue
        if pd.notna(fwd.iloc[pos]):
            signals.append({"date": d.isoformat(), "value": _f(s.loc[d]),
                            "entry_date": p.index[pos].isoformat(),
                            "exit_date": p.index[pos + hold_days].isoformat(),
                            "fwd_ret": _f(fwd.iloc[pos])})

    rets = pd.Series([x["fwd_ret"] for x in signals], dtype=float)
    base_window = fwd[fwd.index >= pd.to_datetime(since).date()].dropna()
    baseline_avg = _f(base_window.mean()) if len(base_window) else None

    stats = None
    if len(rets):
        stats = {
            "count": int(len(rets)),
            "win_rate": _f((rets > 0).mean() * 100, 1),
            "avg_ret": _f(rets.mean()),
            "median_ret": _f(rets.median()),
            "max_ret": _f(rets.max()),
            "min_ret": _f(rets.min()),
            "baseline_avg": baseline_avg,
            "excess": _f(rets.mean() - base_window.mean()) if len(base_window) else None,
        }

    # 基准超额（如行业回测相对沪深300）
    if benchmark is not None:
        b = benchmark.dropna().sort_index()
        excess_rets = []
        for x in signals:
            entry = pd.to_datetime(x["entry_date"]).date()
            end = pd.to_datetime(x["exit_date"]).date()
            if entry in b.index and end in b.index and b.loc[entry] and stats:
                bench_ret = (b.loc[end] / b.loc[entry] - 1) * 100
                x["bench_ret"] = _f(bench_ret)
                x["excess_ret"] = _f(x["fwd_ret"] - bench_ret)
                excess_rets.append(x["excess_ret"])
        if stats and excess_rets:
            er = pd.Series(excess_rets, dtype=float)
            stats["bench_avg_excess"] = _f(er.mean())
            stats["excess_win_rate"] = _f((er > 0).mean() * 100, 1)

    yearly = {}
    for x in signals:
        y = x["date"][:4]
        g = yearly.setdefault(y, [])
        if x["fwd_ret"] is not None:
            g.append(x["fwd_ret"])
    yearly = {y: {"count": len(v),
                  "win_rate": _f((pd.Series(v) > 0).mean() * 100, 1),
                  "avg_ret": _f(pd.Series(v).mean())}
              for y, v in yearly.items() if v}

    return {"stats": stats, "yearly": yearly, "signals": signals}


def strategy_backtest(series, prices, buy_op, buy_th, sell_op, sell_th,
                      since="2020-01-01", benchmarks=None, next_close=False):
    """双阈值策略回测：指标触发买入阈值 → 当日收盘建仓；触发卖出阈值 → 当日收盘清仓。

    series/prices: date 索引的 pandas Series（指标与交易标的价格）
    buy_op/sell_op: lt/le/gt/ge（如 buy: lt 20 = 指标跌破 20 买入；sell: gt 60 = 指标升破 60 卖出）
    benchmarks: dict {名称: 价格 Series}，用于净值曲线对比与超额（如 上证/沪深300/中证500）

    返回：
      stats:  trade_count / win_rate / avg_ret / total_ret / annual_ret / max_drawdown /
              bench_total {名称: 区间涨幅} / excess {名称: 超额（总收益-基准涨幅）}
      trades: [{buy_date, buy_value, sell_date, sell_value, ret, holding_days, open}]
      equity: [{date, nav, bench: {名称: nav}}]（全部归一到区间首日=1.0）
    """
    if buy_op not in OPS or sell_op not in OPS:
        raise ValueError(f"op 必须是 {list(OPS)} 之一")

    s = series.dropna().sort_index()
    p = prices.dropna().sort_index()
    # 延后成交时按标的价格日期查找严格早于当日的最近事件，避免跨休市日丢失信号。
    if next_close:
        pos = s.index.searchsorted(p.index, side="left") - 1
        s = pd.Series([s.iloc[i] if i >= 0 else float("nan") for i in pos], index=p.index)
    else:
        s = s.reindex(p.index).ffill()
    since_d = pd.to_datetime(since).date()
    s, p = s[s.index >= since_d], p[p.index >= since_d]
    s = s.reindex(p.index).ffill()
    if len(p) < 2 or s.isna().all():
        return {"stats": None, "trades": [], "equity": []}

    cond_buy = OPS[buy_op](s, buy_th)
    cond_sell = OPS[sell_op](s, sell_th)

    trades = []
    nav_values = []
    nav = 1.0
    holding = False
    buy_date = buy_price = buy_value = None
    prev_price = None

    for d, price in p.items():
        if holding and prev_price:
            nav *= price / prev_price
        sig_buy = bool(cond_buy.get(d, False))
        sig_sell = bool(cond_sell.get(d, False))
        if not holding and sig_buy and not sig_sell:
            holding, buy_date, buy_price = True, d, price
            buy_value = _f(s.loc[d])
        elif holding and sig_sell:
            ret = (price / buy_price - 1) * 100
            trades.append({
                "buy_date": buy_date.isoformat(), "buy_value": buy_value,
                "sell_date": d.isoformat(), "sell_value": _f(s.loc[d]),
                "ret": _f(ret),
                "holding_days": int((p.index.get_loc(d) - p.index.get_loc(buy_date))),
                "open": False,
            })
            holding = False
        nav_values.append(nav)
        prev_price = price

    # 期末仍持仓 → 以最新价标记浮动盈亏
    if holding:
        ret = (p.iloc[-1] / buy_price - 1) * 100
        trades.append({
            "buy_date": buy_date.isoformat(), "buy_value": buy_value,
            "sell_date": None, "sell_value": _f(s.iloc[-1]),
            "ret": _f(ret),
            "holding_days": int(len(p) - 1 - p.index.get_loc(buy_date)),
            "open": True,
        })

    nav_s = pd.Series(nav_values, index=p.index)
    closed = [t for t in trades if not t["open"]]
    rets = pd.Series([t["ret"] for t in closed], dtype=float)
    days = max(len(p), 1)
    total_ret = (nav_s.iloc[-1] - 1) * 100
    drawdown = ((nav_s.cummax() - nav_s) / nav_s.cummax() * 100).max()

    stats = {
        "trade_count": len(trades),
        "closed_count": len(closed),
        "win_rate": _f((rets > 0).mean() * 100, 1) if len(rets) else None,
        "avg_ret": _f(rets.mean()) if len(rets) else None,
        "total_ret": _f(total_ret),
        "annual_ret": _f(((nav_s.iloc[-1]) ** (244 / days) - 1) * 100) if days > 20 else None,
        "max_drawdown": _f(drawdown),
    }

    # 基准净值与超额
    bench_nav = {}
    if benchmarks:
        bench_total, excess = {}, {}
        for name, bser in benchmarks.items():
            b = bser.dropna().sort_index().reindex(p.index).ffill()
            if b.isna().all():
                continue
            b0 = b.dropna().iloc[0]
            bench_nav[name] = (b / b0)
            bt = (b.dropna().iloc[-1] / b0 - 1) * 100
            bench_total[name] = _f(bt)
            excess[name] = _f(total_ret - bt)
        stats["bench_total"] = bench_total
        stats["excess"] = excess

    equity = []
    for d in p.index:
        point = {"date": d.isoformat(), "nav": _f(nav_s.loc[d], 4)}
        for name, bnav in bench_nav.items():
            v = bnav.get(d)
            point.setdefault("bench", {})[name] = _f(v, 4) if pd.notna(v) else None
        equity.append(point)

    return {"stats": stats, "trades": trades, "equity": equity}
