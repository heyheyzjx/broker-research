"""低频择时模块（券源管理汇报方法论数据底座）·采集+计算。

四大指标：
  1. 五年之锚 anchor_dev：沪深300 收盘 vs 五年均线（MA1250）偏离度 %。
     数据：库内 market_daily.index_close（2002 年起），MA 不足 1250 日为空。
  2. 偏股基金 3 年滚动年化 fund_3y_ann：中证偏股型基金指数（930950）
     (close/close.shift(756))^(1/3)-1（%）。30% 附近=泡沫风险，-10% 附近=底部机会。
  3. 股债基金收益差 equity_bond_gap：930950 − H11023（中证债券型基金指数）
     近 3 年（756 交易日）累计收益差（pct），差值极大=顶部共振区。
  4. 中证500 ZigZag 段（zz500_*）：新浪源 sh000905 全历史（2005 年起），
     阈值 ZIG_THRESHOLD=0.08。未闭合段不计入历史统计，仅作为 current。

基金指数数据（csindex 接口，中文列名 日期/收盘，spike 已验证服务器可用）做增量
拉取并缓存到 lowfreq_fund_daily 小表，避免每次全量拉 4500 行。

项目教训遵守：禁 Series.where(DataFrame)；入库前 numpy 转原生（_f/_i）；
date 用中国交易日（datetime.date），时间戳 naive UTC。
"""
import bisect
from datetime import date as date_type
from datetime import datetime, timedelta

import akshare as ak
import numpy as np
import pandas as pd
from sqlalchemy import desc, func

from app.market_data import fetch_index_daily
from app.models import IndustryDaily, LowfreqFundDaily, MarketDaily

ZIG_THRESHOLD = 0.08        # ZigZag 段确认阈值：自极值反向波动 ≥8% 确认新段（2026-08-03 与券源管理 PPT 对拍校准：8% 时段数 73:73、涨均 27.0%/跌均 17.1%，最接近 PPT 的 79:80 与 28.6%/18.6%；10% 时段数偏少 56:56）
MA_ANCHOR = 1250            # 五年均线窗口（交易日）
ANN_DAYS = 756              # 3 年 ≈ 756 个交易日
FUND_CODES = {"equity": "930950", "bond": "H11023"}
FUND_START = "20080101"     # 基金指数数据起点（csindex 2008 年起）
BACKFILL_START = date_type(2008, 1, 1)


def _warn(name, e):
    print(f"[lowfreq] {name} 获取失败: {str(e)[:150]}")


def _f(v, nd=2):
    """numpy 标量 → Python float（psycopg2 遇到 np.float64 会生成非法 SQL）"""
    if v is None or pd.isna(v):
        return None
    return round(float(v), nd)


def _i(v):
    if v is None or pd.isna(v):
        return None
    return int(v)


# ═══════════════ 一、基金指数采集与缓存 ═══════════════

def fetch_fund_index(code, start_date, end_date):
    """中证指数日线（csindex 接口）。code: 930950 / H11023。
    返回 Series(date 索引): close。失败返回 None。
    列名防御：spike 输出为中文列名（日期/指数代码/指数中文全称/开盘/最高/最低/收盘…），
    若接口变动则回退按常见英文名或「日期列之后第一个数值列」取收盘。"""
    try:
        df = ak.stock_zh_index_hist_csindex(symbol=code, start_date=start_date,
                                            end_date=end_date)
        if df is None or df.empty:
            return None
        cols = list(df.columns)
        date_col = "日期" if "日期" in cols else cols[0]
        close_col = None
        for c in ("收盘", "close", "Close", "CLOSE"):
            if c in cols:
                close_col = c
                break
        if close_col is None:
            num_cols = [c for c in cols if c != date_col
                        and pd.api.types.is_numeric_dtype(df[c])]
            close_col = num_cols[0] if num_cols else None
        if close_col is None:
            print(f"[lowfreq] 基金指数 {code} 未找到收盘列，实际列名: {cols}")
            return None
        out = df[[date_col, close_col]].copy()
        out.columns = ["date", "close"]
        out["date"] = pd.to_datetime(out["date"]).dt.date
        s = out.set_index("date")["close"].astype(float).sort_index()
        return s[~s.index.duplicated(keep="last")]
    except Exception as e:
        _warn(f"基金指数 {code}", e)
        return None


def refresh_fund_cache(db, full=False):
    """增量拉取 930950/H11023 拼接入 lowfreq_fund_daily（每个 code 独立 commit）。
    full=True 时强制从 2008 年全量回补。返回 {code: 处理行数}。"""
    today_cn = (datetime.utcnow() + timedelta(hours=8)).date()
    end = today_cn.strftime("%Y%m%d")
    stats = {}
    for code in FUND_CODES.values():
        last = None if full else db.query(func.max(LowfreqFundDaily.date))\
            .filter(LowfreqFundDaily.code == code).scalar()
        # 增量时向前多取 10 天，覆盖 csindex 可能的历史修正
        start = FUND_START if last is None \
            else (last - timedelta(days=10)).strftime("%Y%m%d")
        s = fetch_fund_index(code, start, end)
        n = 0
        if s is not None:
            for d, v in s.items():
                row = db.get(LowfreqFundDaily, (d, code))
                if row is None:
                    row = LowfreqFundDaily(date=d, code=code)
                    db.add(row)
                row.close = float(v)
                row.updated_at = datetime.utcnow()
                n += 1
                if n % 500 == 0:
                    db.commit()     # 长任务分批 commit（项目教训）
            db.commit()
        stats[code] = n
    return stats


def _fund_series(db, code):
    """从缓存表读基金指数全历史。返回 Series(date 索引，升序): close。"""
    rows = db.query(LowfreqFundDaily.date, LowfreqFundDaily.close)\
        .filter(LowfreqFundDaily.code == code)\
        .order_by(LowfreqFundDaily.date).all()
    return pd.Series({d: float(c) for d, c in rows if c is not None},
                     dtype=float).sort_index()


# ═══════════════ 二、指标时序计算 ═══════════════

def anchor_series(db):
    """五年之锚：沪深300收盘 vs MA1250 偏离度 %。返回 Series(date 索引，升序)。
    MA 不足 1250 日为 NaN（前期为空）。"""
    rows = db.query(MarketDaily.date, MarketDaily.index_close)\
        .order_by(MarketDaily.date).all()
    if not rows:
        return pd.Series(dtype=float)
    s = pd.Series({d: c for d, c in rows if c is not None}, dtype=float).sort_index()
    ma = s.rolling(MA_ANCHOR, min_periods=MA_ANCHOR).mean()
    return (s / ma - 1) * 100


def fund_metric_series(db):
    """偏股基金 3 年滚动年化（%）与股债基金 3 年累计收益差（pct）。
    返回 (fund_3y_ann, equity_bond_gap) 两条 Series（date 索引，升序）。"""
    eq = _fund_series(db, FUND_CODES["equity"])
    bd = _fund_series(db, FUND_CODES["bond"])
    ann = pd.Series(dtype=float)
    gap = pd.Series(dtype=float)
    if not eq.empty:
        ret3_eq = eq / eq.shift(ANN_DAYS) - 1
        ann = ((1 + ret3_eq) ** (1.0 / 3) - 1) * 100
    if not eq.empty and not bd.empty:
        ret3_eq, ret3_bd = (eq / eq.shift(ANN_DAYS) - 1).align(
            bd / bd.shift(ANN_DAYS) - 1, join="inner")
        gap = (ret3_eq - ret3_bd) * 100
    return ann, gap


# ═══════════════ 三、中证500 ZigZag 段 ═══════════════

def _zigzag_walk(closes, threshold=ZIG_THRESHOLD):
    """逐日推进的 ZigZag 状态机（因果、无未来函数）：第 i 日的段状态只用 ≤i 的数据。

    段确认逻辑：处于上涨段时跟踪行进高点，自高点反向回撤 ≥threshold 当日，
    该高点被「确认」为段终点（peak），上涨段闭合、进入下跌段；下跌段对称。
    首个极值点的确立：等待价格自起始运行高低点间出现 ≥threshold 的波动，
    以先出现的那个极值作为起点（trough 先出现则首段为上涨，反之下跌）。

    返回 (pivots, daily)：
      pivots: [(idx, "trough"/"peak")] 已确认极值点，相邻两点构成已闭合段
      daily[i]: (dir, amp, days, pct) 第 i 日视角的未闭合段（dir=±1，amp 带正负号 %，
                days 持续交易日数（含起点与当日），pct 为 |amp| 在当时已闭合同类段
                中的分位 0-100，无同类历史段时为 None）；方向未确立前为 None
    """
    n = len(closes)
    pivots = []
    daily = [None] * n
    up_amps, down_amps = [], []   # 已闭合段 |幅度| 升序（bisect 维护，分位用）
    dir_ = 0                      # 0=方向未确立, 1=上涨段, -1=下跌段
    hi = lo = closes[0]
    hi_i = lo_i = 0
    ext, ext_i = closes[0], 0     # 当前段行进中的极值
    for i in range(1, n):
        p = closes[i]
        if dir_ == 0:
            if p > hi:
                hi, hi_i = p, i
            if p < lo:
                lo, lo_i = p, i
            if hi / lo - 1 >= threshold:
                if lo_i < hi_i:    # 先走出低点 → 首段为上涨
                    pivots.append((lo_i, "trough"))
                    dir_ = 1
                    ext, ext_i = hi, hi_i
                else:
                    pivots.append((hi_i, "peak"))
                    dir_ = -1
                    ext, ext_i = lo, lo_i
        elif dir_ == 1:
            if p > ext:
                ext, ext_i = p, i
            elif p / ext - 1 <= -threshold:
                # 自高点回撤 ≥threshold → 确认 peak，上涨段闭合
                pivots.append((ext_i, "peak"))
                amp = (ext / closes[pivots[-2][0]] - 1) * 100
                bisect.insort(up_amps, abs(amp))
                dir_ = -1
                ext, ext_i = p, i
        else:
            if p < ext:
                ext, ext_i = p, i
            elif p / ext - 1 >= threshold:
                # 自低点反弹 ≥threshold → 确认 trough，下跌段闭合
                pivots.append((ext_i, "trough"))
                amp = (ext / closes[pivots[-2][0]] - 1) * 100
                bisect.insort(down_amps, abs(amp))
                dir_ = 1
                ext, ext_i = p, i
        if dir_ != 0 and pivots:
            start_i = pivots[-1][0]
            amp = (p / closes[start_i] - 1) * 100
            amps = up_amps if dir_ == 1 else down_amps
            pct = bisect.bisect_right(amps, abs(amp)) / len(amps) * 100 if amps else None
            daily[i] = (dir_, amp, i - start_i + 1, pct)
    return pivots, daily


def _segments_from_pivots(pivots, closes, dates):
    """相邻已确认极值点 → 已闭合段列表（numpy→原生，date→iso）。"""
    segments = []
    for k in range(len(pivots) - 1):
        i0, _ = pivots[k]
        i1, _ = pivots[k + 1]
        amp = (closes[i1] / closes[i0] - 1) * 100
        segments.append({
            "start": dates[i0].isoformat(),
            "end": dates[i1].isoformat(),
            "dir": "上涨" if amp > 0 else "下跌",
            "amp": round(float(amp), 2),
            "days": int(i1 - i0 + 1),
        })
    return segments


def _seg_stats(amps):
    """段幅度统计：count/avg/median/max（|幅度|，原生 float）。"""
    if not amps:
        return {"count": 0, "avg": None, "median": None, "max": None}
    a = np.asarray(amps, dtype=float)
    return {"count": int(len(a)),
            "avg": round(float(a.mean()), 2),
            "median": round(float(np.median(a)), 2),
            "max": round(float(a.max()), 2)}


def _fetch_zz500():
    """中证500 全历史日线（新浪）。返回 (dates, closes)。失败抛 RuntimeError。"""
    df = fetch_index_daily("sh000905")
    if df is None or df.empty:
        raise RuntimeError("中证500 指数日线（新浪 sh000905）获取失败")
    return list(df.index), df["close"].astype(float).tolist()


def zz500_frame():
    """中证500 逐日未闭合段状态。返回 DataFrame(date 索引，升序)，列：
    zz500_seg_dir / zz500_seg_amp / zz500_seg_pct / zz500_seg_days。"""
    dates, closes = _fetch_zz500()
    _, daily = _zigzag_walk(closes)
    recs = {}
    for i, d in enumerate(dates):
        st = daily[i]
        if st is None:
            continue
        dir_, amp, days, pct = st
        recs[d] = {"zz500_seg_dir": "上涨" if dir_ == 1 else "下跌",
                   "zz500_seg_amp": round(float(amp), 2),
                   "zz500_seg_pct": round(float(pct), 1) if pct is not None else None,
                   "zz500_seg_days": int(days)}
    return pd.DataFrame.from_dict(recs, orient="index").sort_index()


def zz500_segment_stats():
    """段统计全量（路由 on-demand 调用，5k 行计算很快）。
    未闭合段不计入历史统计，仅作为 current 返回。全部 numpy→Python 原生。"""
    dates, closes = _fetch_zz500()
    pivots, daily = _zigzag_walk(closes)
    segments = _segments_from_pivots(pivots, closes, dates)
    up_amps = [s["amp"] for s in segments if s["dir"] == "上涨"]
    down_amps = [abs(s["amp"]) for s in segments if s["dir"] == "下跌"]

    # 下跌段幅度分布直方图（PPT 口径：65% 下跌段在 10-20% 区间，从未超 40%）
    bins = [(10, 15), (15, 20), (20, 25), (25, 30), (30, 40), (40, None)]
    hist_bins = []
    total = len(down_amps)
    for lo, hi in bins:
        cnt = sum(1 for a in down_amps
                  if a >= lo and (hi is None or a < hi))
        hist_bins.append({
            "range": f"{lo}-{hi}%" if hi is not None else f">={lo}%",
            "count": int(cnt),
            "pct": round(cnt / total * 100, 1) if total else None,
        })

    current = None
    for i in range(len(daily) - 1, -1, -1):
        if daily[i] is not None:
            dir_, amp, days, pct = daily[i]
            current = {"date": dates[i].isoformat(),
                       "dir": "上涨" if dir_ == 1 else "下跌",
                       "amp": round(float(amp), 2),
                       "days": int(days),
                       "pct": round(float(pct), 1) if pct is not None else None}
            break

    return {
        "symbol": "sh000905",
        "threshold": ZIG_THRESHOLD,
        "range": {"start": dates[0].isoformat(), "end": dates[-1].isoformat()},
        "up_stats": _seg_stats(up_amps),
        "down_stats": _seg_stats(down_amps),
        "hist_bins": hist_bins,
        "current": current,
        "segments": segments,
    }


# ═══════════════ 四、汇总：日更 / 回补共用的行计算 ═══════════════

def compute_lowfreq_rows(db, full=False):
    """计算 lowfreq_daily 行。full=True 返回 2008 年起全历史 [(date, dict)]（幂等回补用）；
    full=False 仅返回最新交易日一行。内部会先增量刷新基金指数缓存（commit 在 refresh 内）。"""
    refresh_fund_cache(db, full=full)
    anchor = anchor_series(db)
    ann, gap = fund_metric_series(db)
    zz = zz500_frame()

    df = pd.DataFrame({
        "anchor_dev": anchor,
        "fund_3y_ann": ann,
        "equity_bond_gap": gap,
    })
    if not zz.empty:
        df = df.join(zz, how="outer")
    df = df.sort_index()
    if df.empty:
        raise RuntimeError("低频择时：无任何数据源（market_daily/基金指数/中证500 均空）")
    if full:
        df = df[df.index >= BACKFILL_START]
    # 各源交易日历基本一致，ffill 对齐偶发错位；首个有效观测之前保持 NaN
    df = df.ffill()

    def row_to_values(row):
        seg_dir = row.get("zz500_seg_dir")
        return {
            "anchor_dev": _f(row.get("anchor_dev")),
            "fund_3y_ann": _f(row.get("fund_3y_ann")),
            "equity_bond_gap": _f(row.get("equity_bond_gap")),
            "zz500_seg_dir": seg_dir if isinstance(seg_dir, str) else None,
            "zz500_seg_amp": _f(row.get("zz500_seg_amp")),
            "zz500_seg_pct": _f(row.get("zz500_seg_pct"), nd=1),
            "zz500_seg_days": _i(row.get("zz500_seg_days")),
        }

    if not full:
        return [(df.index[-1], row_to_values(df.iloc[-1]))]
    return [(d, row_to_values(row)) for d, row in df.iterrows()]


# ═══════════════ 五、行业乖离率 + RPS（on-demand，无需新表） ═══════════════

def industry_bias_rps(db):
    """31 个申万一级行业：close vs EMA20 乖离率（%）+ 60 日涨幅横截面分位（RPS60）。
    按 rps60 降序返回 [{code, name, close, bias20, ret60, rps60}]。"""
    latest = db.query(func.max(IndustryDaily.date)).scalar()
    if latest is None:
        raise RuntimeError("industry_daily 无数据，请先运行行业采集")
    # 取最近 120 个交易日（EMA20 预热足够，RPS60 需要 ≥61 日）
    dates = [d for (d,) in db.query(IndustryDaily.date).distinct()
             .order_by(desc(IndustryDaily.date)).limit(120).all()]
    rows = db.query(IndustryDaily.date, IndustryDaily.code,
                    IndustryDaily.name, IndustryDaily.close)\
        .filter(IndustryDaily.date.in_(dates)).all()
    if not rows:
        raise RuntimeError("industry_daily 无数据，请先运行行业采集")
    df = pd.DataFrame(rows, columns=["date", "code", "name", "close"])
    pv = df.pivot_table(index="date", columns="code", values="close").sort_index()
    names = df.groupby("code")["name"].last()

    ema20 = pv.ewm(span=20, adjust=False).mean()
    bias = (pv / ema20 - 1) * 100
    ret60 = pv.pct_change(60) * 100

    b = bias.iloc[-1]
    r = ret60.iloc[-1]
    rps = r.rank(pct=True) * 100
    last_close = pv.iloc[-1]

    items = []
    for code in pv.columns:
        if pd.isna(r.get(code)) or pd.isna(b.get(code)):
            continue    # 历史不足 61 日的行业跳过
        items.append({
            "code": str(code),
            "name": str(names.get(code, "")),
            "close": _f(last_close.get(code)),
            "bias20": _f(b.get(code)),
            "ret60": _f(r.get(code)),
            "rps60": _f(rps.get(code), nd=1),
        })
    items.sort(key=lambda x: x["rps60"] if x["rps60"] is not None else -1,
               reverse=True)
    return {"date": pv.index[-1].isoformat(), "items": items}
