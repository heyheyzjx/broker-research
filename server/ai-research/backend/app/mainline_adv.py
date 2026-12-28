"""主线判断 v2·计算层（林荣雄《趋势、抱团与疯狂》框架）。

① 抱团三要素见顶序列（增量资金视角核心）：
   超额收益率先见顶（A卖，可卖可不卖）→ 估值分化指数见顶（高切低必要性上升）
   → 增量资金最后见顶；三者均确认 = B卖（M顶第二卖点，必须卖）。
   见顶判定：当前值从近 PEAK_WINDOW 日最大值回落超 PEAK_DROP（10%）。
② 高切低指数：各行业 HL_WINDOW 日累计收益率的横截面离散度（std），
   再做 250 日滚动分位 → 0-100。高位(≥HL_HI)→高切低有超额；低位(≤HL_LO)→新主线酝酿期。
③ 风格信号：10Y 国债 20 日变动定 下行/震荡/上行 → 杠铃/反杠铃/中性；
   PPI 当月同比（月度，ffill 到日）指引科技/周期轮动。

数据全部来自库内表（market_daily / industry_daily），PPI 例外（akshare 月度接口）。
"""
import re
from calendar import monthrange
from datetime import date as date_type

import akshare as ak
import numpy as np
import pandas as pd

from app.backtest import threshold_backtest
from app.industry_rotation import rolling_pct
from app.models import IndustryDaily, MainlineSignalDaily, MarketDaily

# AI 主线代理：申万一级四行业等权合成
AI_SEGMENTS = {"801080": "电子", "801750": "计算机", "801770": "通信", "801760": "传媒"}

HL_WINDOW = 60        # 高切低累计收益窗口（交易日）
HL_HI = 60            # 高切低指数高位阈值
HL_LO = 30            # 高切低指数低位阈值
PEAK_WINDOW = 20      # 见顶判定窗口（交易日）
PEAK_DROP = 0.1       # 见顶判定：从窗口最大值回落超 10%
EXCESS_WINDOW = 60    # 超额收益窗口（交易日）
MIN_INDUSTRIES = 20   # 横截面统计最少行业数
BOND_CHG_TH = 0.1     # 10Y 国债 20 日变动阈值（百分点）
SINCE = "2020-01-01"  # 回测/信号起点


def _f(v, nd=2):
    """NaN → None，numpy 标量 → Python float（JSON/入库安全）"""
    if v is None or pd.isna(v):
        return None
    return round(float(v), nd)


def _i(v):
    """NaN → None，否则转 Python int"""
    if v is None or pd.isna(v):
        return None
    return int(v)


# ═══════════════ 见顶判定 ═══════════════

def _peak_flag(s):
    """见顶序列（float 0/1，数据不足为 NaN）：
    当前值从近 PEAK_WINDOW 日最大值回落超 PEAK_DROP 且低于最大值 → 1。"""
    max_n = s.rolling(PEAK_WINDOW, min_periods=PEAK_WINDOW).max()
    base = max_n.abs().where(max_n.abs() > 1e-9)   # 防除零
    flag = ((max_n - s) / base > PEAK_DROP) & (s < max_n)
    flag = flag.where(s.notna() & max_n.notna())   # 无效区间置 NaN
    return flag.map({True: 1.0, False: 0.0})


# ═══════════════ PPI（akshare 月度，ffill 到日） ═══════════════

def _fetch_ppi():
    """中国 PPI 当月同比（%）。返回 Series(月末日期索引，升序)。失败返回 None 并 print 警告。"""
    try:
        df = ak.macro_china_ppi()
        if df is None or df.empty:
            return None
        pairs = []
        for _, r in df.iterrows():
            m = re.match(r"\s*(\d{4})\D+(\d{1,2})", str(r["月份"]))
            if not m:
                continue
            y, mo = int(m.group(1)), int(m.group(2))
            try:
                v = float(r["当月同比增长"])
            except (TypeError, ValueError):
                continue
            pairs.append((date_type(y, mo, monthrange(y, mo)[1]), v))
        if not pairs:
            return None
        return pd.Series(dict(pairs)).sort_index()
    except Exception as e:
        print(f"[mainline_adv] PPI 获取失败: {str(e)[:150]}")
        return None


# ═══════════════ 主计算 ═══════════════

def compute_signals_df(db):
    """全历史向量化计算（2020 起），返回 DataFrame(date 索引)，列为
    MainlineSignalDaily 全部字段。日更与回补共用这一条代码路径。"""
    # ── 市场表：沪深300 / 融资余额 / 10Y 国债 ──
    mrows = db.query(MarketDaily.date, MarketDaily.index_close,
                     MarketDaily.margin_balance, MarketDaily.bond_yield_10y)\
        .order_by(MarketDaily.date).all()
    if not mrows:
        raise RuntimeError("market_daily 无数据，请先运行市场情绪采集")
    mkt = pd.DataFrame(mrows, columns=["date", "hs300", "margin_balance", "bond_yield_10y"])\
        .set_index("date").astype(float)

    # ── 行业表：close / pe_ttm 透视（行=交易日，列=行业代码） ──
    irows = db.query(IndustryDaily.date, IndustryDaily.code,
                     IndustryDaily.close, IndustryDaily.pe_ttm)\
        .order_by(IndustryDaily.date).all()
    if not irows:
        raise RuntimeError("industry_daily 无数据，请先运行行业采集")
    idf = pd.DataFrame(irows, columns=["date", "code", "close", "pe_ttm"])
    close_pv = idf.pivot_table(index="date", columns="code", values="close")
    pe_pv = idf.pivot_table(index="date", columns="code", values="pe_ttm")

    dates = mkt.index  # 以 market_daily 交易日历为准
    out = pd.DataFrame(index=dates)

    # 1. AI 主线代理指数：四行业 close 各自按首日归一后等权平均，基准日=1000
    ai_close = close_pv.reindex(columns=list(AI_SEGMENTS)).ffill()
    norm = ai_close / ai_close.apply(lambda c: c.dropna().iloc[0] if c.notna().any() else np.nan)
    ai_index = norm.mean(axis=1) * 1000
    out["ai_index"] = ai_index.reindex(dates).ffill()

    # 2. 超额收益（60 日）+ 见顶（A卖）
    excess = out["ai_index"].pct_change(EXCESS_WINDOW) * 100 \
        - mkt["hs300"].pct_change(EXCESS_WINDOW) * 100
    out["excess_ret"] = excess
    out["excess_peak"] = _peak_flag(excess)

    # 3. 估值分化指数：31 行业 PE 横截面变异系数×100（PE 仅部署日起有，之前 None）
    pe_count = pe_pv.notna().sum(axis=1)
    dispersion = pe_pv.std(axis=1, skipna=True) / pe_pv.mean(axis=1, skipna=True) * 100
    dispersion = dispersion.where(pe_count >= MIN_INDUSTRIES).reindex(dates)
    out["val_dispersion"] = dispersion
    out["dispersion_peak"] = _peak_flag(dispersion)

    # 4. 增量资金代理：融资余额 20 日变化率 % + 见顶
    margin_chg20 = mkt["margin_balance"].pct_change(20) * 100
    out["margin_chg20"] = margin_chg20
    out["margin_peak"] = _peak_flag(margin_chg20)

    # 5. 卖出信号：三要素见顶序列（B卖 优先；仅超额见顶 → A卖）
    ep = out["excess_peak"].fillna(0)
    dp = out["dispersion_peak"].fillna(0)   # PE 无数据视为未见顶
    mp = out["margin_peak"].fillna(0)
    out["sell_signal"] = np.where((ep == 1) & (dp == 1) & (mp == 1), "B卖",
                                  np.where(ep == 1, "A卖", "无"))

    # 6. 高切低指数：行业 60 日累计收益率横截面 std → 250 日滚动分位
    ret_hl = close_pv.pct_change(HL_WINDOW) * 100
    cs_std = ret_hl.std(axis=1, skipna=True)\
        .where(ret_hl.notna().sum(axis=1) >= MIN_INDUSTRIES).reindex(dates)
    hl = rolling_pct(cs_std)
    out["hl_index"] = hl
    out["hl_zone"] = hl.apply(
        lambda v: None if pd.isna(v) else ("高位" if v >= HL_HI else ("低位" if v <= HL_LO else "中性")))

    # 7. 10Y 国债 → 杠铃/反杠铃
    bond_chg20 = mkt["bond_yield_10y"].diff(20)
    out["bond_state"] = bond_chg20.apply(
        lambda v: None if pd.isna(v) else ("下行" if v < -BOND_CHG_TH
                                           else ("上行" if v > BOND_CHG_TH else "震荡")))
    out["barbell"] = out["bond_state"].map(
        {"下行": "杠铃", "震荡": "反杠铃", "上行": "中性"})

    # 8. PPI 当月同比（月度 ffill 到日）+ 近 3 期方向
    ppi = _fetch_ppi()
    if ppi is not None:
        out["ppi_yoy"] = ppi.reindex(dates).ffill()
        ppi_dir_m = ppi.diff(3).apply(
            lambda v: None if pd.isna(v) else ("回升" if v > 0 else ("回落" if v < 0 else "持平")))
        out["ppi_dir"] = ppi_dir_m.reindex(dates).ffill()
    else:
        out["ppi_yoy"] = None
        out["ppi_dir"] = None

    return out


def row_to_dict(row):
    """compute_signals_df 的一行 → MainlineSignalDaily 字段 dict（Python 原生类型）。"""
    return {
        "ai_index": _f(row["ai_index"]),
        "excess_ret": _f(row["excess_ret"]),
        "excess_peak": _i(row["excess_peak"]),
        "val_dispersion": _f(row["val_dispersion"]),
        "dispersion_peak": _i(row["dispersion_peak"]),
        "margin_chg20": _f(row["margin_chg20"]),
        "margin_peak": _i(row["margin_peak"]),
        "sell_signal": row["sell_signal"] if pd.notna(row["sell_signal"]) else None,
        "hl_index": _f(row["hl_index"]),
        "hl_zone": row["hl_zone"] if pd.notna(row["hl_zone"]) else None,
        "bond_state": row["bond_state"] if pd.notna(row["bond_state"]) else None,
        "barbell": row["barbell"] if pd.notna(row["barbell"]) else None,
        "ppi_yoy": _f(row["ppi_yoy"]),
        "ppi_dir": row["ppi_dir"] if pd.notna(row["ppi_dir"]) else None,
    }


# ═══════════════ 信号回测（读已入库信号，实时统计，数据量小） ═══════════════

def run_backtests(db):
    """四组回测（数据来自 mainline_signals_daily + market_daily）：
      hl_high / hl_low：hl_index ≥60 / ≤30 触发（翻转日），沪深300 20 日收益
      sell_b：sell_signal 变为 B卖 的翻转日，AI 主线指数 60 日前瞻收益
      sell_a：sell_signal 变为 A卖 的翻转日，AI 主线指数 20 日前瞻收益
    返回 {hl_high, hl_low, sell_b, sell_a}，每项为 threshold_backtest 的完整 dict。"""
    rows = db.query(MainlineSignalDaily.date, MainlineSignalDaily.ai_index,
                    MainlineSignalDaily.hl_index, MainlineSignalDaily.sell_signal)\
        .order_by(MainlineSignalDaily.date).all()
    mrows = db.query(MarketDaily.date, MarketDaily.index_close)\
        .order_by(MarketDaily.date).all()
    empty = {"stats": None, "yearly": {}, "signals": []}
    if not rows or not mrows:
        return {"hl_high": empty, "hl_low": empty, "sell_b": empty, "sell_a": empty}

    sig = pd.DataFrame(rows, columns=["date", "ai_index", "hl_index", "sell_signal"])\
        .set_index("date")
    hs300 = pd.Series({d: c for d, c in mrows}).astype(float)
    ai_index = sig["ai_index"].astype(float)
    hl = sig["hl_index"].astype(float)
    is_b = (sig["sell_signal"] == "B卖").astype(float)
    is_a = (sig["sell_signal"] == "A卖").astype(float)

    return {
        "hl_high": threshold_backtest(hl, hs300, op="gt", threshold=HL_HI,
                                      hold_days=20, first_only=True, since=SINCE),
        "hl_low": threshold_backtest(hl, hs300, op="lt", threshold=HL_LO,
                                     hold_days=20, first_only=True, since=SINCE),
        "sell_b": threshold_backtest(is_b, ai_index, op="ge", threshold=1,
                                     hold_days=60, first_only=True, since=SINCE),
        "sell_a": threshold_backtest(is_a, ai_index, op="ge", threshold=1,
                                     hold_days=20, first_only=True, since=SINCE),
    }
