"""全市场估值与位置（顶层仪表盘）·采集+计算。

数据源：乐咕指数估值（ak.stock_index_pe_lg / stock_index_pb_lg，沪深300/中证500，
约 20 年全历史，2026-07-30 服务器 spike 验证可用）+ 库内 market_daily（沪深300收盘/10Y国债）。

指标（均以 2500 交易日 ≈ 10 年滚动窗口分位，最少 250 个观测）：
  pe_pct / pb_pct   滚动市盈率 / 市净率的历史分位（0-100，越高越贵）
  erp               股债性价比 = 1/PE_TTM×100 − 10Y国债收益率（百分点，越高越便宜）
  erp_pct           ERP 的历史分位
  pos_250           沪深300收盘价在近 250 日高低区间中的位置（0-100）
  position_score    全市场位置分 = mean(pe_pct, pb_pct, 100−erp_pct, pos_250)（越高越贵/越热）
"""
import akshare as ak
import numpy as np
import pandas as pd

from app.models import MarketDaily

VAL_WINDOW = 2500     # 估值分位滚动窗口（约 10 年）
MIN_OBS = 250         # 最少观测数
VAL_INDEXES = {"沪深300": "hs300", "中证500": "zz500"}


def _warn(name, e):
    print(f"[valuation] {name} 获取失败: {str(e)[:150]}")


def _f(v, nd=2):
    if v is None or pd.isna(v):
        return None
    return round(float(v), nd)


def _rolling_pct(s, window=VAL_WINDOW, min_periods=MIN_OBS):
    """滚动窗口分位数（0-100，秩分位近似，raw numpy 实现）。"""
    return s.rolling(window, min_periods=min_periods).apply(
        lambda x: (x <= x[-1]).mean() * 100 if not np.isnan(x[-1]) else np.nan, raw=True)


def fetch_index_valuation(name):
    """单个指数的 PE(TTM)/PB 全历史（乐咕）。返回 DataFrame(date 索引): pe_ttm, pb。失败 None。"""
    try:
        pe = ak.stock_index_pe_lg(symbol=name)
        pb = ak.stock_index_pb_lg(symbol=name)
        if pe is None or pe.empty or pb is None or pb.empty:
            return None
        pe["date"] = pd.to_datetime(pe["日期"]).dt.date
        pb["date"] = pd.to_datetime(pb["日期"]).dt.date
        df = pe.set_index("date")[["滚动市盈率"]].rename(columns={"滚动市盈率": "pe_ttm"})
        df["pb"] = pb.set_index("date")["市净率"]
        return df.astype(float).sort_index()
    except Exception as e:
        _warn(f"指数估值 {name}", e)
        return None


def compute_valuation_df(db):
    """全历史向量化计算，返回 DataFrame(date 索引)。日更与回补共用一条路径。
    交易日历以沪深300 PE 数据为准（与 market_daily 对齐取交集）。"""
    hs = fetch_index_valuation("沪深300")
    if hs is None:
        raise RuntimeError("沪深300 估值数据获取失败")
    zz = fetch_index_valuation("中证500")

    mrows = db.query(MarketDaily.date, MarketDaily.index_close,
                     MarketDaily.bond_yield_10y).order_by(MarketDaily.date).all()
    if not mrows:
        raise RuntimeError("market_daily 无数据，请先运行市场情绪采集")
    mkt = pd.DataFrame(mrows, columns=["date", "hs300_close", "bond_yield_10y"])\
        .set_index("date").astype(float)

    out = pd.DataFrame(index=hs.index)
    out["hs300_pe"] = hs["pe_ttm"]
    out["hs300_pb"] = hs["pb"]
    if zz is not None:
        out["zz500_pe"] = zz["pe_ttm"].reindex(out.index).ffill()
        out["zz500_pb"] = zz["pb"].reindex(out.index).ffill()

    close = mkt["hs300_close"].reindex(out.index).ffill()
    bond = mkt["bond_yield_10y"].reindex(out.index).ffill()

    out["hs300_pe_pct"] = _rolling_pct(out["hs300_pe"])
    out["hs300_pb_pct"] = _rolling_pct(out["hs300_pb"])
    out["zz500_pe_pct"] = _rolling_pct(out["zz500_pe"]) if zz is not None else None
    out["erp"] = 100 / out["hs300_pe"] - bond
    out["erp_pct"] = _rolling_pct(out["erp"])
    hi250 = close.rolling(250, min_periods=60).max()
    lo250 = close.rolling(250, min_periods=60).min()
    out["pos_250"] = ((close - lo250) / (hi250 - lo250) * 100)\
        .replace([np.inf, -np.inf], np.nan)

    parts = pd.DataFrame({
        "pe": out["hs300_pe_pct"], "pb": out["hs300_pb_pct"],
        "erp_inv": 100 - out["erp_pct"], "pos": out["pos_250"],
    })
    out["position_score"] = parts.sum(axis=1, min_count=3) / parts.notna().sum(axis=1)\
        .where(parts.notna().sum(axis=1) >= 3)
    return out


def row_to_dict(row):
    """compute_valuation_df 的一行 → MarketValuationDaily 字段 dict。"""
    return {k: _f(row[k]) for k in
            ["hs300_pe", "hs300_pb", "zz500_pe", "zz500_pb",
             "hs300_pe_pct", "hs300_pb_pct", "zz500_pe_pct",
             "erp", "erp_pct", "pos_250", "position_score"]}
