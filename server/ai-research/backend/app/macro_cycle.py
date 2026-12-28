"""宏观周期层（普林格框架简化四象限）·采集+计算。

数据源（akshare 宏观月度接口，2026-07-31 服务器 spike 验证）：
  增长轴：制造业 PMI（macro_china_pmi，当月 2026-07 最新）
  通胀轴：PPI 当月同比（macro_china_ppi，与主线模块同源）
  信用轴：社融增量（macro_china_shrzgm，约 11 年）→ 信用脉冲 = 增量 12 月滚动和的同比变化率
  货币轴：M1/M2 同比（macro_china_money_supply）→ M1−M2 剪刀差（货币活化）
  生产：  工业增加值同比（macro_china_gyzjz）

月度数据 ffill 到交易日（与 market_daily 日历对齐），方向判定用近 3 期差分。
周期四象限（普林格简化）：增长↑通胀↓=复苏 / 增长↑通胀↑=过热 / 增长↓通胀↑=滞胀 / 增长↓通胀↓=衰退。
"""
import re
from calendar import monthrange
from datetime import date as date_type

import akshare as ak
import pandas as pd

from app.models import MarketDaily

DIR_MONTHS = 3        # 方向判定：近 3 期差分


def _warn(name, e):
    print(f"[macro] {name} 获取失败: {str(e)[:150]}")


def _f(v, nd=2):
    if v is None or pd.isna(v):
        return None
    return round(float(v), nd)


def _parse_month(s):
    """解析 '2026年07月份' / '202604' / '2026-07' 为月末日期。"""
    m = re.match(r"\s*(\d{4})\D*(\d{1,2})\D*$", str(s))
    if not m:
        return None
    y, mo = int(m.group(1)), int(m.group(2))
    if not (1990 <= y <= 2100 and 1 <= mo <= 12):
        return None
    return date_type(y, mo, monthrange(y, mo)[1])


def _monthly_series(df, month_col, value_col):
    """月度 df → Series(月末日期索引, float, 升序)。失败返回 None。"""
    try:
        pairs = {}
        for _, r in df.iterrows():
            d = _parse_month(r[month_col])
            try:
                v = float(r[value_col])
            except (TypeError, ValueError):
                continue
            if d:
                pairs[d] = v
        if not pairs:
            return None
        return pd.Series(pairs).sort_index()
    except Exception:
        return None


def fetch_pmi():
    """制造业 PMI 月度指数。返回 Series。"""
    try:
        df = ak.macro_china_pmi()
        return _monthly_series(df, "月份", "制造业-指数")
    except Exception as e:
        _warn("PMI", e)
        return None


def fetch_money_gap():
    """M1/M2 同比 → (m1_yoy, m2_yoy, gap=M1−M2) 三个 Series。"""
    try:
        df = ak.macro_china_money_supply()
        m1 = _monthly_series(df, "月份", "货币(M1)-同比增长")
        m2 = _monthly_series(df, "月份", "货币和准货币(M2)-同比增长")
        if m1 is None or m2 is None:
            return None, None, None
        gap = (m1 - m2).dropna()
        return m1, m2, gap
    except Exception as e:
        _warn("货币供应", e)
        return None, None, None


def fetch_credit_impulse():
    """社融增量 → 信用脉冲 = 增量 12 月滚动和的同比变化率（%）。返回 Series。"""
    try:
        df = ak.macro_china_shrzgm()
        inc = _monthly_series(df, "月份", "社会融资规模增量")
        if inc is None:
            return None
        rolling12 = inc.rolling(12, min_periods=12).sum()
        impulse = rolling12.pct_change(12) * 100
        return impulse.dropna()
    except Exception as e:
        _warn("社融增量", e)
        return None


def fetch_iav():
    """工业增加值当月同比。返回 Series。"""
    try:
        df = ak.macro_china_gyzjz()
        return _monthly_series(df, "月份", "同比增长")
    except Exception as e:
        _warn("工业增加值", e)
        return None


def fetch_ppi():
    """PPI 当月同比。返回 Series。"""
    try:
        df = ak.macro_china_ppi()
        return _monthly_series(df, "月份", "当月同比增长")
    except Exception as e:
        _warn("PPI", e)
        return None


def _dir_of(s, months=DIR_MONTHS):
    """近 N 期方向：回升/回落/持平（NaN→None）"""
    d = s.diff(months)
    return d.apply(lambda v: None if pd.isna(v) else ("回升" if v > 0 else ("回落" if v < 0 else "持平")))


def compute_macro_df(db):
    """全历史计算（月度 ffill 到交易日），返回 DataFrame(date 索引)。日更与回补共用。"""
    mrows = db.query(MarketDaily.date).order_by(MarketDaily.date).all()
    if not mrows:
        raise RuntimeError("market_daily 无数据，请先运行市场情绪采集")
    dates = pd.Index([r[0] for r in mrows])
    out = pd.DataFrame(index=dates)

    pmi = fetch_pmi()
    if pmi is None:
        raise RuntimeError("PMI 数据获取失败（增长轴缺失）")
    out["pmi"] = pmi.reindex(dates, method="ffill")
    out["pmi_dir"] = _dir_of(pmi).reindex(dates, method="ffill")

    ppi = fetch_ppi()
    if ppi is not None:
        out["ppi_yoy"] = ppi.reindex(dates, method="ffill")
        out["ppi_dir"] = _dir_of(ppi).reindex(dates, method="ffill")
    else:
        out["ppi_yoy"] = None
        out["ppi_dir"] = None

    m1, m2, gap = fetch_money_gap()
    if gap is not None:
        out["m1_yoy"] = m1.reindex(dates, method="ffill")
        out["m2_yoy"] = m2.reindex(dates, method="ffill")
        out["m1_m2_gap"] = gap.reindex(dates, method="ffill")
        out["gap_dir"] = _dir_of(gap).reindex(dates, method="ffill")

    impulse = fetch_credit_impulse()
    if impulse is not None:
        out["credit_impulse"] = impulse.reindex(dates, method="ffill")
        out["credit_dir"] = _dir_of(impulse).reindex(dates, method="ffill")

    iav = fetch_iav()
    if iav is not None:
        out["iav_yoy"] = iav.reindex(dates, method="ffill")

    # 周期四象限：增长↑通胀↓=复苏 / 增长↑通胀↑=过热 / 增长↓通胀↑=滞胀 / 增长↓通胀↓=衰退
    def _phase(row):
        g, i = row["pmi_dir"], row["ppi_dir"]
        if g is None or i is None or pd.isna(g) or pd.isna(i):
            return None
        if g == "回升" and i == "回落":
            return "复苏"
        if g == "回升" and i == "回升":
            return "过热"
        if g == "回落" and i == "回升":
            return "滞胀"
        if g == "回落" and i == "回落":
            return "衰退"
        return None

    out["cycle_phase"] = out.apply(_phase, axis=1)
    return out


def row_to_dict(row):
    return {
        "pmi": _f(row.get("pmi")),
        "pmi_dir": row.get("pmi_dir") if pd.notna(row.get("pmi_dir")) else None,
        "ppi_yoy": _f(row.get("ppi_yoy")),
        "ppi_dir": row.get("ppi_dir") if pd.notna(row.get("ppi_dir")) else None,
        "m1_yoy": _f(row.get("m1_yoy")),
        "m2_yoy": _f(row.get("m2_yoy")),
        "m1_m2_gap": _f(row.get("m1_m2_gap")),
        "gap_dir": row.get("gap_dir") if pd.notna(row.get("gap_dir")) else None,
        "credit_impulse": _f(row.get("credit_impulse")),
        "credit_dir": row.get("credit_dir") if pd.notna(row.get("credit_dir")) else None,
        "iav_yoy": _f(row.get("iav_yoy")),
        "cycle_phase": row.get("cycle_phase") if pd.notna(row.get("cycle_phase")) else None,
    }
