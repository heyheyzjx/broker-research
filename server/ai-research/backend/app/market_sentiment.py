"""市场情绪模块·指标计算层（恐贪指数 + 市场温度）。

每项底层指标 = 原始值 + 滚动窗口分位数（0-100，当日值在窗口内的排名百分位，
窗口 250 个交易日，市场温度用 750）。贪婪方向统一：0=极恐惧，100=极贪婪。

指标定义：
  volatility  指数波动率   qvix                          → 100 - pct(qvix)
  volume      量能         volume_proxy                  → pct(volume_proxy)
  margin      杠杆水平     margin_balance / margin_buy   → 两个分位取均值
  breadth     市场广度     上涨家数占比 / 真实涨停数      → 两个分位取均值（无数据则跳过）
  stock_bond  股债回报差   沪深300近20日收益率(%) − 10年国债收益率20日变动(百分点) → pct
  if_basis    期指升贴水   if_basis                      → pct

恐贪指数 = 可用指标贪婪分按 FG_WEIGHTS 加权平均（某指标不足 20 个观测
则该日记为 None 并从加权中剔除，indicator_scores 标 status="数据积累中"）。
市场温度 = 恐贪指数在 750 交易日窗口内的分位数。
"""
import pandas as pd

WINDOW = 250          # 分位数滚动窗口（交易日）
MIN_OBS = 20          # 最少观测数，不足记为数据积累中
TEMP_WINDOW = 750     # 市场温度窗口（约三年）

# 恐贪指数权重（默认等权），供 /system/config 暴露
FG_WEIGHTS = {
    "volatility": 1.0,
    "volume": 1.0,
    "margin": 1.0,
    "breadth": 1.0,
    "stock_bond": 1.0,
    "if_basis": 1.0,
}

INDICATOR_NAMES = {
    "volatility": "指数波动率",
    "volume": "量能",
    "margin": "杠杆水平",
    "breadth": "市场广度",
    "stock_bond": "股债回报差",
    "if_basis": "期指升贴水",
}

FG_LEVELS = [(20, "极度恐惧"), (40, "恐惧"), (60, "中性"), (80, "贪婪"), (101, "极度贪婪")]


def fg_level(score):
    """恐贪指数 → 分档"""
    if score is None or pd.isna(score):
        return None
    for upper, name in FG_LEVELS:
        if score < upper:
            return name
    return "极度贪婪"


def _rolling_pct(s, window=WINDOW, min_periods=MIN_OBS):
    """滚动窗口分位数（0-100）：当日值在窗口内的排名百分位。当日为 NaN 则结果为 NaN。"""
    return s.rolling(window, min_periods=min_periods).apply(
        lambda x: x.rank(pct=True).iloc[-1] * 100, raw=False)


def _has_data(s):
    return s is not None and s.notna().sum() >= MIN_OBS


def _f(v, nd=2):
    """NaN → None，其余四舍五入（JSON 安全）"""
    if v is None or pd.isna(v):
        return None
    return round(float(v), nd)


def compute_sentiment_df(df):
    """输入 market_data.fetch_history() 的输出（可附加当日 advance/decline/limit_up 等列），
    向量化算完全部历史，返回 DataFrame(date 索引)：
    fear_greed / fg_level / market_temperature / indicator_scores。
    日更与回补共用这一条代码路径。"""
    out = pd.DataFrame(index=df.index)
    raw_pct = {}   # key → 原始值滚动分位
    greedy = {}    # key → 贪婪方向分（0=极恐惧 100=极贪婪）
    raw_val = {}   # key → 展示用原始值

    # 1. 指数波动率：越高越恐惧
    if _has_data(df.get("qvix")):
        p = _rolling_pct(df["qvix"])
        raw_pct["volatility"], greedy["volatility"] = p, 100 - p
        raw_val["volatility"] = df["qvix"]

    # 2. 量能：越大越贪婪
    if _has_data(df.get("volume_proxy")):
        p = _rolling_pct(df["volume_proxy"])
        raw_pct["volume"], greedy["volume"] = p, p
        raw_val["volume"] = df["volume_proxy"]

    # 3. 杠杆水平：融资余额 / 融资买入额两个分位取均值
    if _has_data(df.get("margin_balance")) and _has_data(df.get("margin_buy")):
        p = (_rolling_pct(df["margin_balance"]) + _rolling_pct(df["margin_buy"])) / 2
        raw_pct["margin"], greedy["margin"] = p, p
        raw_val["margin"] = df["margin_balance"]

    # 4. 市场广度：上涨家数占比 + 真实涨停数，两项分位均值（无数据则跳过）
    if _has_data(df.get("advance")) and _has_data(df.get("decline")):
        total = df["advance"] + df["decline"]
        adv_ratio = (df["advance"] / total.where(total > 0)) * 100
        p = _rolling_pct(adv_ratio)
        if _has_data(df.get("limit_up")):
            p = (p + _rolling_pct(df["limit_up"])) / 2
        raw_pct["breadth"], greedy["breadth"] = p, p
        raw_val["breadth"] = adv_ratio

    # 5. 股债回报差：沪深300近20日收益率(%) − 10年国债收益率20日变动(百分点)
    if _has_data(df.get("index_close")) and _has_data(df.get("bond_yield_10y")):
        ret20 = df["index_close"].pct_change(20) * 100
        bond_chg20 = df["bond_yield_10y"].diff(20)
        sb = ret20 - bond_chg20
        p = _rolling_pct(sb)
        raw_pct["stock_bond"], greedy["stock_bond"] = p, p
        raw_val["stock_bond"] = sb

    # 6. 期指升贴水：升水越高越贪婪
    if _has_data(df.get("if_basis")):
        p = _rolling_pct(df["if_basis"])
        raw_pct["if_basis"], greedy["if_basis"] = p, p
        raw_val["if_basis"] = df["if_basis"]

    # ── 恐贪指数：可用指标贪婪分按权重加权平均（None 指标从加权中剔除） ──
    if greedy:
        gdf = pd.DataFrame(greedy)
        w = pd.Series({k: FG_WEIGHTS.get(k, 1.0) for k in gdf.columns})
        # pandas 3.0：Series.where(DataFrame) 已报错，改用 notna 掩码乘权重
        w_sum = gdf.notna().mul(w, axis=1).sum(axis=1)
        fg = gdf.mul(w, axis=1).sum(axis=1, min_count=1) / w_sum.where(w_sum > 0)
        out["fear_greed"] = fg
    else:
        out["fear_greed"] = None

    out["fg_level"] = out["fear_greed"].apply(fg_level)

    # ── 市场温度：恐贪指数在 750 交易日窗口内的分位数 ──
    out["market_temperature"] = _rolling_pct(out["fear_greed"], window=TEMP_WINDOW)

    # ── indicator_scores：每行一个 dict，六个 key 固定，无数据标「数据积累中」 ──
    def build_row(i):
        d = {}
        for key, name in INDICATOR_NAMES.items():
            if key in greedy:
                score = _f(greedy[key].iloc[i])
                d[key] = {
                    "name": name,
                    "value": _f(raw_val[key].iloc[i]),
                    "percentile": _f(raw_pct[key].iloc[i]),
                    "score": score,
                    "status": "ok" if score is not None else "数据积累中",
                }
            else:
                d[key] = {"name": name, "value": None, "percentile": None,
                          "score": None, "status": "数据积累中"}
        return d

    out["indicator_scores"] = [build_row(i) for i in range(len(out))]

    out["fear_greed"] = out["fear_greed"].apply(_f)
    out["market_temperature"] = out["market_temperature"].apply(_f)
    return out
