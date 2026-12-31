"""行业轮动模块·指标计算层（申万一级行业情绪 + 阶段判断）。

四项指标均为滚动窗口分位数（0-100，当日值在窗口内 ≤ 当日 的比例，秩分位近似，
250 交易日窗口，最少 20 个观测），情绪方向统一：越高越热。
  momentum       动量       close 20 日涨跌幅(%)              → pct
  turnover_heat  成交热度   成交额 / 20 日均成交额             → pct
  rs             相对强度   行业/沪深300 比价 20 日涨跌幅(%)    → pct
  volatility     波动率     日收益 20 日滚动 std               → 100 - pct（低波动得分高）

sentiment = 四项按 IND_WEIGHTS 加权平均（NaN 项剔除）。
delta5 = sentiment − 5 个交易日前 sentiment。
stage：sentiment≥80 → 过热；≥55 且 delta5≤−5 → 退潮；≥55 → 主升；
      <55 且 delta5≥5 → 萌芽；其他 → 震荡。
"""
import numpy as np
import pandas as pd

WINDOW = 250          # 分位数滚动窗口（交易日）
MIN_OBS = 20          # 最少观测数

# 行业情绪权重（默认等权），供 /system/config 暴露
IND_WEIGHTS = {
    "momentum": 1.0,
    "turnover_heat": 1.0,
    "rs": 1.0,
    "volatility": 1.0,
}

STAGES = ["主升", "过热", "退潮", "萌芽", "震荡"]

# 行业 stance（S4）：阶段 → 阶段分
STAGE_SCORE = {"主升": 100, "萌芽": 60, "震荡": 50, "过热": 70, "退潮": 20}
STANCE_BANDS = (65, 35)     # ≥65 可参与 / ≤35 回避 / 其余 谨慎


def compute_industry_stance(sentiment, stage, trend_var2):
    """行业层合成结论（可解释规则）：
    score = 0.5×情绪分 + 0.2×阶段分 + 0.3×多空 VAR2（多头位置）。
    ≥65 可参与 / ≤35 回避 / 其余 谨慎。缺项按可用权重归一。"""
    parts, weights = {}, {}
    if sentiment is not None and not pd.isna(sentiment):
        parts["sentiment"] = float(sentiment)
        weights["sentiment"] = 0.5
    if stage in STAGE_SCORE:
        parts["stage"] = STAGE_SCORE[stage]
        weights["stage"] = 0.2
    if trend_var2 is not None and not pd.isna(trend_var2):
        parts["trend"] = float(trend_var2)
        weights["trend"] = 0.3
    if not weights:
        return None, None
    w_sum = sum(weights.values())
    score = sum(parts[k] * weights[k] for k in parts) / w_sum
    hi, lo = STANCE_BANDS
    stance = "可参与" if score >= hi else ("回避" if score <= lo else "谨慎")
    return round(score, 1), stance


def rolling_pct(s, window=WINDOW, min_periods=MIN_OBS):
    """滚动窗口分位数（0-100）：当日值 ≤ 当日 的比例（秩分位近似）。raw numpy 实现，快。"""
    return s.rolling(window, min_periods=min_periods).apply(
        lambda x: (x <= x[-1]).mean() * 100 if not np.isnan(x[-1]) else np.nan, raw=True)


def _f(v, nd=2):
    """NaN → None，其余四舍五入（JSON 安全）"""
    if v is None or pd.isna(v):
        return None
    return round(float(v), nd)


def _stage(sentiment, delta5):
    """情绪分 + 5 日变化 → 阶段判断。sentiment 为 NaN（数据积累中）时返回 None。"""
    if sentiment is None or pd.isna(sentiment):
        return None
    d = 0.0 if delta5 is None or pd.isna(delta5) else delta5
    if sentiment >= 80:
        return "过热"
    if sentiment >= 55 and d <= -5:
        return "退潮"
    if sentiment >= 55:
        return "主升"
    if sentiment < 55 and d >= 5:
        return "萌芽"
    return "震荡"


def compute_industry_df(hist_df, hs300_close):
    """输入单行业日线 df（date 索引，含 close/volume/turnover）+ 沪深300 close Series（date 索引），
    向量化算完全历史，返回 DataFrame(date 索引)：
    sentiment / delta5 / stage / components（每行 dict，四项 {value, pct}）。
    日更与回补共用这一条代码路径。"""
    out = pd.DataFrame(index=hist_df.index)
    close = hist_df["close"]
    turnover = hist_df["turnover"]
    raw_val = {}   # key → 展示用原始值
    raw_pct = {}   # key → 原始值滚动分位
    greedy = {}    # key → 情绪方向分（越高越热）

    # 1. 动量：close 20 日涨跌幅(%)
    ret20 = close.pct_change(20) * 100
    raw_val["momentum"] = ret20
    p = rolling_pct(ret20)
    raw_pct["momentum"], greedy["momentum"] = p, p

    # 2. 成交热度：成交额 / 20 日均成交额
    turnover_ratio = turnover / turnover.rolling(20).mean()
    raw_val["turnover_heat"] = turnover_ratio
    p = rolling_pct(turnover_ratio)
    raw_pct["turnover_heat"], greedy["turnover_heat"] = p, p

    # 3. 相对强度：行业/沪深300 比价（按日期对齐后前向填充）20 日涨跌幅(%)
    hs = hs300_close.reindex(hist_df.index).ffill()
    rs_chg20 = (close / hs).pct_change(20) * 100
    raw_val["rs"] = rs_chg20
    p = rolling_pct(rs_chg20)
    raw_pct["rs"], greedy["rs"] = p, p

    # 4. 波动率：日收益 20 日滚动 std，低波动得分高
    hv20 = close.pct_change().rolling(20).std()
    raw_val["volatility"] = hv20
    p = rolling_pct(hv20)
    raw_pct["volatility"], greedy["volatility"] = 100 - p, 100 - p

    # ── 情绪分：可用指标按权重加权平均（NaN 项剔除） ──
    gdf = pd.DataFrame(greedy)
    w = pd.Series({k: IND_WEIGHTS.get(k, 1.0) for k in gdf.columns})
    # pandas 3.0：Series.where(DataFrame) 已报错，改用 notna 掩码乘权重
    w_sum = gdf.notna().mul(w, axis=1).sum(axis=1)
    out["sentiment"] = gdf.mul(w, axis=1).sum(axis=1, min_count=1) / w_sum.where(w_sum > 0)

    out["delta5"] = out["sentiment"] - out["sentiment"].shift(5)
    out["stage"] = [_stage(s, d) for s, d in zip(out["sentiment"], out["delta5"])]

    # ── components：每行一个 dict，四项 {value, pct} ──
    def build_row(i):
        d = {}
        for key in IND_WEIGHTS:
            d[key] = {"value": _f(raw_val[key].iloc[i]),
                      "pct": _f(raw_pct[key].iloc[i])}
        return d

    out["components"] = [build_row(i) for i in range(len(out))]

    out["sentiment"] = out["sentiment"].apply(_f)
    out["delta5"] = out["delta5"].apply(_f)
    return out
