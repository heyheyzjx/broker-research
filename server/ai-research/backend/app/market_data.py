"""市场情绪模块·akshare 采集层。
每个数据源一个函数，全部 try/except 隔离：失败返回 None 并 print 警告，不抛出。

Spike 结论（akshare 1.18.78，服务器容器验证）：
- 东财 push2 接口（index_zh_a_hist / stock_zh_a_spot_em）在部分网络下不稳定，严禁使用。
- 历史可得：50ETF qvix、指数日线（新浪）、融资融券余额、10年国债收益率、IF 主力连续。
- 仅当日可得：乐咕市场活跃度（涨跌停家数）、沪深交易所成交金额。
"""
from datetime import date as date_type
from datetime import datetime

import akshare as ak
import pandas as pd


def _to_date(s):
    """pandas Series 的日期列统一转 datetime.date"""
    return pd.to_datetime(s).dt.date


def _warn(name, e):
    print(f"[market_data] {name} 获取失败: {str(e)[:150]}")


# ═══════════════ 一、历史数据源（可回补） ═══════════════

def fetch_index_daily(symbol: str):
    """指数日线（新浪源）。symbol: sh000300 / sh000001 / sz399001。
    返回 DataFrame(date 索引): open, high, low, close, volume。失败返回 None。"""
    try:
        df = ak.stock_zh_index_daily(symbol=symbol)
        if df is None or df.empty:
            return None
        df = df[["date", "open", "high", "low", "close", "volume"]].copy()
        df["date"] = _to_date(df["date"])
        return df.set_index("date").sort_index()
    except Exception as e:
        _warn(f"指数日线 {symbol}", e)
        return None


def fetch_qvix():
    """50ETF 期权波动率（%）。返回 Series(date 索引): qvix。失败返回 None。"""
    try:
        df = ak.index_option_50etf_qvix()
        if df is None or df.empty:
            return None
        df["date"] = _to_date(df["date"])
        return df.set_index("date")["close"].astype(float).sort_index().rename("qvix")
    except Exception as e:
        _warn("50ETF qvix", e)
        return None


def fetch_margin():
    """融资融券（沪+深合计，单位元→亿元）。
    返回 DataFrame(date 索引): margin_balance(融资余额), margin_buy(融资买入额)。失败返回 None。"""
    try:
        sh = ak.macro_china_market_margin_sh()
        sz = ak.macro_china_market_margin_sz()
        if sh is None or sh.empty or sz is None or sz.empty:
            return None
        parts = []
        for df in (sh, sz):
            d = df[["日期", "融资余额", "融资买入额"]].copy()
            d["日期"] = _to_date(d["日期"])
            parts.append(d.set_index("日期"))
        m = parts[0].add(parts[1], fill_value=0) / 1e8  # 元 → 亿元
        m = m.rename(columns={"融资余额": "margin_balance", "融资买入额": "margin_buy"})
        return m.sort_index()
    except Exception as e:
        _warn("融资融券", e)
        return None


def fetch_bond_yield():
    """中国10年国债收益率（%）。返回 Series(date 索引): bond_yield_10y。失败返回 None。"""
    try:
        df = ak.bond_zh_us_rate(start_date="19900101")
        if df is None or df.empty:
            return None
        df["日期"] = _to_date(df["日期"])
        s = df.set_index("日期")["中国国债收益率10年"].astype(float)
        return s.sort_index().rename("bond_yield_10y")
    except Exception as e:
        _warn("10年国债收益率", e)
        return None


def fetch_if_close():
    """沪深300股指期货主力连续收盘价（IF0）。返回 Series(date 索引): if_close。失败返回 None。"""
    try:
        df = ak.futures_main_sina(symbol="IF0")
        if df is None or df.empty:
            return None
        df["日期"] = _to_date(df["日期"])
        s = df.set_index("日期")["收盘价"].astype(float)
        return s.sort_index().rename("if_close")
    except Exception as e:
        _warn("IF主力连续", e)
        return None


# ═══════════════ 二、当日数据源（无历史） ═══════════════

def fetch_legu():
    """乐咕市场活跃度（仅当日）：上涨/下跌/真实涨停/真实跌停家数。
    返回 dict，失败返回 None。"""
    try:
        df = ak.stock_market_activity_legu()
        if df is None or df.empty:
            return None
        kv = dict(zip(df["item"], df["value"]))

        def to_int(v):
            return int(float(str(v).replace(",", "").strip()))

        return {
            "advance": to_int(kv.get("上涨")),
            "decline": to_int(kv.get("下跌")),
            "limit_up": to_int(kv.get("真实涨停")),
            "limit_down": to_int(kv.get("真实跌停")),
            "stat_date": str(kv.get("统计日期", "")),
        }
    except Exception as e:
        _warn("乐咕市场活跃度", e)
        return None


def fetch_turnover(trade_date):
    """两市成交额（亿元，仅当日）= 上交所成交金额（亿元）+ 深交所成交金额（元/1e8）。
    返回 float，部分失败取可得部分并 print 警告，全失败返回 None。"""
    total, got = 0.0, False
    try:
        sse = ak.stock_sse_summary()
        row = sse[sse["项目"] == "成交金额"]
        if not row.empty:
            total += float(row.iloc[0]["股票"])  # 单位：亿元
            got = True
    except Exception as e:
        _warn("上交所成交金额", e)
    try:
        szse = ak.stock_szse_summary(date=trade_date.strftime("%Y%m%d"))
        row = szse[szse["证券类别"] == "股票"]
        if not row.empty:
            total += float(row.iloc[0]["成交金额"]) / 1e8  # 单位：元 → 亿元
            got = True
    except Exception as e:
        _warn("深交所成交金额", e)
    return round(total, 2) if got else None


# ═══════════════ 三、聚合接口 ═══════════════

def fetch_history():
    """拉全历史并 merge 成以 date(datetime.date) 为索引的日线 DataFrame。
    列：index_close / volume_proxy / margin_balance / margin_buy / bond_yield_10y / qvix / if_basis。
    以沪深300交易日历为基准，其余源按日期对齐后前向填充。成交额/广度无历史，不在此函数。"""
    hs300 = fetch_index_daily("sh000300")
    if hs300 is None:
        raise RuntimeError("沪深300指数日线获取失败，无法构建市场历史数据")
    df = pd.DataFrame(index=hs300.index)
    df["index_close"] = hs300["close"]

    # 量能代理：上证 + 深证成指成交量之和（亿股）
    sh = fetch_index_daily("sh000001")
    sz = fetch_index_daily("sz399001")
    if sh is not None and sz is not None:
        vol = pd.DataFrame({"sh": sh["volume"], "sz": sz["volume"]})
        df["volume_proxy"] = (vol["sh"] + vol["sz"]) / 1e8
    else:
        df["volume_proxy"] = None
        print("[market_data] 量能代理缺失（sh000001/sz399001 获取失败）")

    margin = fetch_margin()
    if margin is not None:
        df["margin_balance"] = margin["margin_balance"].reindex(df.index).ffill()
        df["margin_buy"] = margin["margin_buy"].reindex(df.index).ffill()
    else:
        df["margin_balance"] = None
        df["margin_buy"] = None

    bond = fetch_bond_yield()
    df["bond_yield_10y"] = bond.reindex(df.index).ffill() if bond is not None else None

    qvix = fetch_qvix()
    df["qvix"] = qvix.reindex(df.index).ffill() if qvix is not None else None

    # IF 主力基差率（%）= (IF收盘 / 沪深300收盘 - 1) * 100
    if_close = fetch_if_close()
    if if_close is not None:
        if_aligned = if_close.reindex(df.index)
        df["if_basis"] = (if_aligned / df["index_close"] - 1) * 100
    else:
        df["if_basis"] = None

    return df.sort_index()


def fetch_today(trade_date, hist=None):
    """当日各项数据。trade_date: datetime.date。
    广度/成交额用仅当日接口；其余字段从 fetch_history() 结果中取 trade_date 行
    （hist 为 None 时内部重新拉取）。返回 dict（含 notes 备注）。"""
    if isinstance(trade_date, str):
        trade_date = datetime.strptime(trade_date, "%Y-%m-%d").date()
    result = {"date": trade_date}
    notes = []

    legu = fetch_legu()
    if legu:
        stat_date = legu.pop("stat_date", "")
        result.update(legu)
        if stat_date and stat_date[:10] != trade_date.isoformat():
            notes.append(f"乐咕涨跌家数统计日期 {stat_date} 与目标日期不一致")
    else:
        notes.append("乐咕涨跌家数获取失败")

    turnover = fetch_turnover(trade_date)
    if turnover is not None:
        result["turnover"] = turnover
    else:
        notes.append("两市成交额获取失败")

    if hist is None:
        hist = fetch_history()
    if trade_date in hist.index:
        row = hist.loc[trade_date]
        for col in ["index_close", "volume_proxy", "margin_balance", "margin_buy",
                    "bond_yield_10y", "qvix", "if_basis"]:
            v = row.get(col)
            if pd.notna(v):
                result[col] = float(v)
    else:
        notes.append(f"{trade_date.isoformat()} 不在历史数据中（可能非交易日或数据未更新）")

    if notes:
        result["notes"] = notes
    return result
