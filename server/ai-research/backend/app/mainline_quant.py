"""主线判断模块·量化计算层（林荣雄「抓主线」四工具之三：增量资金 / 风格切换 / 高切低）。

- compute_incremental_capital：增量资金。两融余额变化 + 量能比 → 资金状态四档。
  增量资金决定主线方向；存量博弈下主线难以持续。
- compute_style_switch：风格切换。中证1000/沪深300 比价（大小盘）、创业板指/红利ETF 比价
  （成长价值）的 20 日与 60 日变化率；短期与中期符号背离 → 切换窗口（交易信号），
  需与逻辑信号交叉验证。
- compute_high_low_switch：高切低。行业情绪阶段分布中「退潮 ≥ 阈值 且 萌芽 ≥ 阈值」
  → 抛高位配低位的高切低进行中（行业层面每年约 2-3 次）。

所有返回值均为 Python 原生类型（JSON 安全）。akshare 单序列失败时对应维度置 None
并在 narrative/notes 注明，不抛出。
"""
import akshare as ak
import pandas as pd

from app.market_data import fetch_index_daily
from app.models import IndustrySentimentDaily, MarketDaily

# ── 规则阈值（供 /system/config 暴露） ──
MARGIN_CHG20_TH = 2.0     # 融资余额 20 日变化率阈值（%）：>|th| 视为显著流入/流出
VOL_RATIO_TH = 1.1        # 量能比阈值（5日均量 / 20日均量）：>th 视为放量
HOT_RETREAT_MIN = 3       # 高切低触发：退潮行业数下限
SPROUT_MIN = 3            # 高切低触发：萌芽行业数下限

_LOOKBACK = 60            # 增量资金取数窗口（交易日）


def _f(v, nd=2):
    """NaN → None，numpy 标量 → Python float（JSON/入库安全）"""
    if v is None or pd.isna(v):
        return None
    return round(float(v), nd)


# ═══════════════ ① 增量资金 ═══════════════

def compute_incremental_capital(db) -> dict:
    """两融 + 量能 → 资金状态四档：加速流入 / 温和流入 / 存量博弈 / 流出。
    数据来自 market_daily 近 60 个交易日，失败字段置 None。"""
    rows = db.query(MarketDaily.date, MarketDaily.margin_balance,
                    MarketDaily.volume_proxy)\
        .order_by(MarketDaily.date.desc()).limit(_LOOKBACK).all()
    rows.reverse()
    if len(rows) < 25:
        return {"status": None, "margin_chg5": None, "margin_chg20": None,
                "vol_ratio": None, "margin_balance": None,
                "narrative": "market_daily 数据不足（<25 个交易日），无法判断增量资金"}

    df = pd.DataFrame(rows, columns=["date", "margin_balance", "volume_proxy"])
    margin = df["margin_balance"].astype(float)
    vol = df["volume_proxy"].astype(float)

    margin_chg5 = _f(margin.pct_change(5).iloc[-1] * 100)
    margin_chg20 = _f(margin.pct_change(20).iloc[-1] * 100)
    vol5, vol20 = vol.rolling(5).mean().iloc[-1], vol.rolling(20).mean().iloc[-1]
    vol_ratio = _f(vol5 / vol20) if pd.notna(vol5) and pd.notna(vol20) and vol20 else None
    margin_balance = _f(margin.iloc[-1], 0)

    if margin_chg20 is None and vol_ratio is None:
        status = None
        narrative = "两融与量能数据均缺失，无法判断增量资金"
    else:
        m20 = margin_chg20 if margin_chg20 is not None else 0.0
        vr = vol_ratio if vol_ratio is not None else 1.0
        if m20 > MARGIN_CHG20_TH and vr > VOL_RATIO_TH:
            status = "加速流入"
        elif m20 > 0 or vr > 1.0:
            status = "温和流入"
        elif m20 > -MARGIN_CHG20_TH:
            status = "存量博弈"
        else:
            status = "流出"
        m5_txt = f"{margin_chg5:+.1f}%" if margin_chg5 is not None else "—"
        m20_txt = f"{m20:+.1f}%" if margin_chg20 is not None else "—"
        vr_txt = f"{vr:.2f}" if vol_ratio is not None else "—"
        narrative = (f"增量资金{status}：融资余额 20 日 {m20_txt}（5 日 {m5_txt}），"
                     f"量能比 {vr_txt}")
    return {"status": status, "margin_chg5": margin_chg5, "margin_chg20": margin_chg20,
            "vol_ratio": vol_ratio, "margin_balance": margin_balance,
            "narrative": narrative}


# ═══════════════ ② 风格切换 ═══════════════

def _fetch_dividend_etf():
    """红利代理：红利ETF（sh510880，新浪源，全历史）。中证红利指数 sh000922 已停更，禁用。
    返回 Series(date 索引): close。失败返回 None。"""
    try:
        df = ak.fund_etf_hist_sina(symbol="sh510880")
        if df is None or df.empty:
            return None
        df["date"] = pd.to_datetime(df["date"]).dt.date
        return df.set_index("date")["close"].astype(float).sort_index()
    except Exception as e:
        print(f"[mainline] 红利ETF sh510880 获取失败: {str(e)[:150]}")
        return None


def _rs_chg(numerator, denominator, days):
    """比价（前向填充对齐）的 N 日变化率（%），取最新值。"""
    df = pd.DataFrame({"n": numerator, "d": denominator}).ffill().dropna()
    if len(df) < days + 1:
        return None
    return _f((df["n"] / df["d"]).pct_change(days).iloc[-1] * 100)


def compute_style_switch() -> dict:
    """大小盘（中证1000/沪深300）× 成长价值（创业板指/红利ETF）两个维度。
    rs 20 日变化率定当前占优风格；20 日与 60 日变化率符号相反 → 切换窗口（布尔）。
    单序列失败则该维度整体置 None 并在 narrative 注明。"""
    hs300 = fetch_index_daily("sh000300")       # 沪深300
    zz1000 = fetch_index_daily("sh000852")      # 中证1000
    cyb = fetch_index_daily("sz399006")         # 创业板指
    dividend = _fetch_dividend_etf()            # 红利ETF

    notes = []
    out = {"size_style": None, "growth_style": None,
           "rs_small_chg20": None, "rs_small_chg60": None,
           "rs_growth_chg20": None, "rs_growth_chg60": None,
           "size_switch": None, "growth_switch": None}

    # 大小盘维度
    if hs300 is not None and zz1000 is not None:
        c20 = _rs_chg(zz1000["close"], hs300["close"], 20)
        c60 = _rs_chg(zz1000["close"], hs300["close"], 60)
        out["rs_small_chg20"], out["rs_small_chg60"] = c20, c60
        if c20 is not None:
            out["size_style"] = "小盘占优" if c20 > 0 else "大盘占优"
        if c20 is not None and c60 is not None:
            out["size_switch"] = (c20 > 0) != (c60 > 0)
    else:
        notes.append("大小盘维度数据缺失（沪深300或中证1000获取失败）")

    # 成长价值维度
    if cyb is not None and dividend is not None:
        c20 = _rs_chg(cyb["close"], dividend, 20)
        c60 = _rs_chg(cyb["close"], dividend, 60)
        out["rs_growth_chg20"], out["rs_growth_chg60"] = c20, c60
        if c20 is not None:
            out["growth_style"] = "成长占优" if c20 > 0 else "价值占优"
        if c20 is not None and c60 is not None:
            out["growth_switch"] = (c20 > 0) != (c60 > 0)
    else:
        notes.append("成长价值维度数据缺失（创业板指或红利ETF获取失败）")

    def _dim(style, c20, c60, switch):
        if style is None:
            return None
        t20 = f"{c20:+.1f}%" if c20 is not None else "—"
        t60 = f"{c60:+.1f}%" if c60 is not None else "—"
        tag = "，处于切换窗口" if switch else "，趋势延续"
        return f"{style}（20日 {t20} / 60日 {t60}{tag}）"

    parts = [p for p in [_dim(out["size_style"], out["rs_small_chg20"],
                              out["rs_small_chg60"], out["size_switch"]),
                         _dim(out["growth_style"], out["rs_growth_chg20"],
                              out["rs_growth_chg60"], out["growth_switch"])] if p]
    narrative = ("风格：" + "；".join(parts)) if parts else "风格判断失败：行情序列获取失败"
    if notes:
        narrative += "（" + "；".join(notes) + "）"
    out["narrative"] = narrative
    return out


# ═══════════════ ③ 高切低 ═══════════════

def compute_high_low_switch(db) -> dict:
    """行业情绪阶段分布（最新日期）：退潮多 + 萌芽多 → 高切低进行中。"""
    from sqlalchemy import func
    latest = db.query(func.max(IndustrySentimentDaily.date)).scalar()
    if not latest:
        return {"status": None, "n_hot": 0, "n_retreat": 0, "n_sprout": 0,
                "retreat_names": [], "sprout_names": [],
                "narrative": "暂无行业情绪数据，无法判断高切低"}

    rows = db.query(IndustrySentimentDaily)\
        .filter(IndustrySentimentDaily.date == latest).all()
    hot = [r.name for r in rows if r.stage == "过热"]
    retreat = [r.name for r in rows if r.stage == "退潮"]
    sprout_rows = [r for r in rows if r.stage == "萌芽"]
    sprout = [r.name for r in sprout_rows]
    sprout_senti = [r.sentiment for r in sprout_rows if r.sentiment is not None]
    sprout_avg = _f(sum(sprout_senti) / len(sprout_senti), 1) if sprout_senti else None

    n_hot, n_retreat, n_sprout = len(hot), len(retreat), len(sprout)
    if n_retreat >= HOT_RETREAT_MIN and n_sprout >= SPROUT_MIN:
        status = "高切低进行中"
    else:
        status = "无显著高切低"
    narrative = (f"{status}：过热 {n_hot} 个、退潮 {n_retreat} 个"
                 f"（{'、'.join(retreat[:6]) or '无'}），萌芽 {n_sprout} 个"
                 f"（{'、'.join(sprout[:6]) or '无'}）")
    return {"status": status, "n_hot": n_hot, "n_retreat": n_retreat,
            "n_sprout": n_sprout, "retreat_names": retreat, "sprout_names": sprout,
            "sprout_avg_sentiment": sprout_avg, "narrative": narrative}
