"""统一指标注册表（二期市场策略板块数据底座）。

INDICATORS[key] = {
  key/name/group/unit/range/desc/usage/direction,
  is_pct:     True 表示指标本身已是分位/分值类（250 日分位直接取值，不再重算）
  source:     {"kind": "column",      "table": 表名, "col": 列名}
              {"kind": "json",        "table": 表名, "col": JSON列, "key": 子指标, "field": "percentile"/"value"}
              {"kind": "code_column", "table": 表名, "col": 列名}   # 带 code 维度
  bt_targets: 默认可回测标的（code_column 类在 /signals/backtest/options 里动态展开为全部行业）
}

direction 取值（前端卡片着色）：
  low_good  低=机会（恐慌/便宜）   high_good 高=好（便宜/扩张）
  high_bad  高=过热风险（贪婪）    band      区间判读（无单向好坏）

统一取数：
  get_series(key, code=None, since="2015-01-01") -> pd.Series（date 索引升序，float，无 NaN）
  get_series_freq(key, freq="d", code=None, days=365) -> [[date_iso, value], ...]
      freq: d 原样 / w resample("W-FRI").last() / m resample("ME").last()；
      days 先按日截取（tail）再聚合。

JSON 列逐行解析结果做模块级缓存（{cache_key: {"last_date", "pts"}}），
后续调用只增量查询新行，避免每次全表解析。
"""
import pandas as pd

from app.deps import SessionLocal
from app.models import (MarketDaily, MarketSentimentDaily, MarketValuationDaily,
                        MacroCycleDaily, MainlineSignalDaily, LowfreqDaily,
                        IndustrySentimentDaily)

MODELS = {
    "market_daily": MarketDaily,
    "market_sentiment_daily": MarketSentimentDaily,
    "market_valuation_daily": MarketValuationDaily,
    "macro_cycle_daily": MacroCycleDaily,
    "mainline_signals_daily": MainlineSignalDaily,
    "lowfreq_daily": LowfreqDaily,
    "industry_sentiment_daily": IndustrySentimentDaily,
}

# ═══════════════ 指标注册表 ═══════════════

INDICATORS = {
    # ── 情绪（market_sentiment_daily / market_daily） ──
    "fear_greed": {
        "key": "fear_greed", "name": "恐贪指数", "group": "情绪", "unit": "分",
        "range": [0, 100],
        "desc": "6 项底层指标 250 日分位加权合成（0=极度恐惧，100=极度贪婪）",
        "usage": "<25 恐慌分批买，>75 贪婪逐步减",
        "direction": "low_good",
        "source": {"kind": "column", "table": "market_sentiment_daily", "col": "fear_greed"},
        "bt_targets": ["hs300"],
    },
    "market_temperature": {
        "key": "market_temperature", "name": "市场温度", "group": "情绪", "unit": "分",
        "range": [0, 100], "is_pct": True,
        "desc": "恐贪指数在 750 交易日窗口内的分位（长期冷热视角）",
        "usage": "长期低位布局，长期高位逐步减仓",
        "direction": "low_good",
        "source": {"kind": "column", "table": "market_sentiment_daily", "col": "market_temperature"},
        "bt_targets": ["hs300"],
    },
    "volatility": {
        "key": "volatility", "name": "指数波动率分位", "group": "情绪", "unit": "分位",
        "range": [0, 100], "is_pct": True,
        "desc": "50ETF 期权波动率（QVIX）的 250 日分位，越高越恐慌",
        "usage": ">80 恐慌可逆向关注，<20 警惕过热",
        "direction": "high_good",
        "source": {"kind": "json", "table": "market_sentiment_daily",
                   "col": "indicator_scores", "key": "volatility", "field": "percentile"},
        "bt_targets": ["hs300"],
    },
    "volume": {
        "key": "volume", "name": "量能分位", "group": "情绪", "unit": "分位",
        "range": [0, 100], "is_pct": True,
        "desc": "两市成交量代理（上证+深证成指成交量之和）的 250 日分位，越大越贪婪",
        "usage": ">80 量能过热，<20 地量关注拐点",
        "direction": "high_bad",
        "source": {"kind": "json", "table": "market_sentiment_daily",
                   "col": "indicator_scores", "key": "volume", "field": "percentile"},
        "bt_targets": ["hs300"],
    },
    "margin": {
        "key": "margin", "name": "杠杆水平分位", "group": "情绪", "unit": "分位",
        "range": [0, 100], "is_pct": True,
        "desc": "融资余额 / 融资买入额两个 250 日分位的均值，越高杠杆越重",
        "usage": ">80 杠杆过热警惕，<20 去杠杆末端",
        "direction": "high_bad",
        "source": {"kind": "json", "table": "market_sentiment_daily",
                   "col": "indicator_scores", "key": "margin", "field": "percentile"},
        "bt_targets": ["hs300"],
    },
    "breadth": {
        "key": "breadth", "name": "市场广度分位", "group": "情绪", "unit": "分位",
        "range": [0, 100], "is_pct": True,
        "desc": "上涨家数占比 + 真实涨停数两项 250 日分位均值（无数据则仅占比）",
        "usage": ">80 普涨过热，<20 普跌恐慌",
        "direction": "high_bad",
        "source": {"kind": "json", "table": "market_sentiment_daily",
                   "col": "indicator_scores", "key": "breadth", "field": "percentile"},
        "bt_targets": ["hs300"],
    },
    "stock_bond": {
        "key": "stock_bond", "name": "股债回报差分位", "group": "情绪", "unit": "分位",
        "range": [0, 100], "is_pct": True,
        "desc": "沪深300近20日收益率(%) − 10年国债收益率20日变动(百分点) 的 250 日分位",
        "usage": ">80 股强债弱（贪婪），<20 股弱债强（恐慌）",
        "direction": "high_bad",
        "source": {"kind": "json", "table": "market_sentiment_daily",
                   "col": "indicator_scores", "key": "stock_bond", "field": "percentile"},
        "bt_targets": ["hs300"],
    },
    "if_basis": {
        "key": "if_basis", "name": "期指升贴水分位", "group": "情绪", "unit": "分位",
        "range": [0, 100], "is_pct": True,
        "desc": "IF 主力基差率的 250 日分位，升水越高越贪婪",
        "usage": ">80 乐观过热，<20 深度贴水恐慌",
        "direction": "high_bad",
        "source": {"kind": "json", "table": "market_sentiment_daily",
                   "col": "indicator_scores", "key": "if_basis", "field": "percentile"},
        "bt_targets": ["hs300"],
    },

    # ── 估值（market_valuation_daily） ──
    "hs300_pe_pct": {
        "key": "hs300_pe_pct", "name": "沪深300 PE 分位", "group": "估值", "unit": "%",
        "range": [0, 100], "is_pct": True,
        "desc": "沪深300 滚动市盈率（TTM）的 10 年滚动分位，越高越贵",
        "usage": "<20 低估布局，>80 高估减仓",
        "direction": "low_good",
        "source": {"kind": "column", "table": "market_valuation_daily", "col": "hs300_pe_pct"},
        "bt_targets": ["hs300"],
    },
    "hs300_pb_pct": {
        "key": "hs300_pb_pct", "name": "沪深300 PB 分位", "group": "估值", "unit": "%",
        "range": [0, 100], "is_pct": True,
        "desc": "沪深300 市净率的 10 年滚动分位，越高越贵",
        "usage": "<20 低估布局，>80 高估减仓",
        "direction": "low_good",
        "source": {"kind": "column", "table": "market_valuation_daily", "col": "hs300_pb_pct"},
        "bt_targets": ["hs300"],
    },
    "zz500_pe_pct": {
        "key": "zz500_pe_pct", "name": "中证500 PE 分位", "group": "估值", "unit": "%",
        "range": [0, 100], "is_pct": True,
        "desc": "中证500 滚动市盈率（TTM）的 10 年滚动分位，越高越贵",
        "usage": "<20 中盘低估，>80 中盘高估",
        "direction": "low_good",
        "source": {"kind": "column", "table": "market_valuation_daily", "col": "zz500_pe_pct"},
        "bt_targets": ["hs300"],
    },
    "erp_pct": {
        "key": "erp_pct", "name": "股债性价比分位", "group": "估值", "unit": "%",
        "range": [0, 100], "is_pct": True,
        "desc": "ERP（1/PE×100 − 10Y国债）的 10 年分位，越高股票越便宜",
        "usage": ">80 股票极具性价比，<20 股票偏贵",
        "direction": "high_good",
        "source": {"kind": "column", "table": "market_valuation_daily", "col": "erp_pct"},
        "bt_targets": ["hs300"],
    },
    "pos_250": {
        "key": "pos_250", "name": "250日位置", "group": "估值", "unit": "%",
        "range": [0, 100],
        "desc": "沪深300 收盘价在近 250 日高低区间中的位置（0=最低，100=最高）",
        "usage": "<20 区间低位，>80 区间高位",
        "direction": "low_good",
        "source": {"kind": "column", "table": "market_valuation_daily", "col": "pos_250"},
        "bt_targets": ["hs300"],
    },
    "position_score": {
        "key": "position_score", "name": "全市场位置分", "group": "估值", "unit": "分",
        "range": [0, 100],
        "desc": "估值与位置合成的全市场位置分，越高越贵/越热",
        "usage": "<30 整体便宜，>70 整体偏贵",
        "direction": "low_good",
        "source": {"kind": "column", "table": "market_valuation_daily", "col": "position_score"},
        "bt_targets": ["hs300"],
    },

    # ── 宏观（macro_cycle_daily，月度 ffill 到日） ──
    "pmi": {
        "key": "pmi", "name": "制造业PMI", "group": "宏观", "unit": "",
        "range": [45, 55],
        "desc": "制造业采购经理指数（月度，ffill 到交易日）",
        "usage": ">50 扩张利好权益，<50 收缩谨慎",
        "direction": "high_good",
        "source": {"kind": "column", "table": "macro_cycle_daily", "col": "pmi"},
        "bt_targets": ["hs300"],
    },
    "m1_m2_gap": {
        "key": "m1_m2_gap", "name": "M1M2剪刀差", "group": "宏观", "unit": "pct",
        "range": [-15, 10],
        "desc": "M1 同比 − M2 同比，衡量货币活化程度",
        "usage": "回升=资金活化利好权益，持续走低=资金空转",
        "direction": "high_good",
        "source": {"kind": "column", "table": "macro_cycle_daily", "col": "m1_m2_gap"},
        "bt_targets": ["hs300"],
    },
    "credit_impulse": {
        "key": "credit_impulse", "name": "信用脉冲", "group": "宏观", "unit": "%",
        "range": [-10, 20],
        "desc": "社融增量 12M 滚动和的同比 %，信用扩张/收缩节奏",
        "usage": "上行=宽信用利好，下行=紧信用谨慎",
        "direction": "high_good",
        "source": {"kind": "column", "table": "macro_cycle_daily", "col": "credit_impulse"},
        "bt_targets": ["hs300"],
    },
    "ppi_yoy": {
        "key": "ppi_yoy", "name": "PPI同比", "group": "宏观", "unit": "%",
        "range": [-6, 10],
        "desc": "PPI 当月同比（月度 ffill），科技投资四阶段的风格锚",
        "usage": "回升期利于周期与拔估值阶段，回落期偏防御",
        "direction": "high_good",
        "source": {"kind": "column", "table": "macro_cycle_daily", "col": "ppi_yoy"},
        "bt_targets": ["hs300"],
    },

    # ── 主线（mainline_signals_daily） ──
    "hl_index": {
        "key": "hl_index", "name": "高切低指数", "group": "主线", "unit": "分位",
        "range": [0, 100], "is_pct": True,
        "desc": "31 行业 60 日累计收益率横截面离散度的 250 日分位",
        "usage": "≥60 高位=切低窗口（高低位差距大有超额），≤30 低位=新主线酝酿",
        "direction": "band",
        "source": {"kind": "column", "table": "mainline_signals_daily", "col": "hl_index"},
        "bt_targets": ["hs300"],
    },
    "excess_ret": {
        "key": "excess_ret", "name": "AI主线60日超额", "group": "主线", "unit": "%",
        "range": [-30, 30],
        "desc": "AI 主线代理指数（电子/计算机/通信/传媒等权）相对沪深300 的 60 日超额收益",
        "usage": "从近 20 日高点回落超 10% = A卖预警（抱团瓦解第一信号）",
        "direction": "high_good",
        "source": {"kind": "column", "table": "mainline_signals_daily", "col": "excess_ret"},
        "bt_targets": ["hs300"],
    },
    "val_dispersion": {
        "key": "val_dispersion", "name": "估值分化指数", "group": "主线", "unit": "",
        "range": [0, 50],
        "desc": "31 个申万一级行业 PE(TTM) 横截面变异系数 ×100（2026-07-25 起逐日积累）",
        "usage": "见顶回落=高低位开始收敛，抱团见顶序列的中间确认",
        "direction": "high_bad",
        "source": {"kind": "column", "table": "mainline_signals_daily", "col": "val_dispersion"},
        "bt_targets": ["hs300"],
    },
    "margin_chg20": {
        "key": "margin_chg20", "name": "融资余额20日变化率", "group": "主线", "unit": "%",
        "range": [-20, 30],
        "desc": "增量资金代理：融资余额 20 日变化率，通常最后见顶",
        "usage": "见顶回落=增量资金断流（B卖确认），持续上行=抱团有燃料",
        "direction": "high_good",
        "source": {"kind": "column", "table": "mainline_signals_daily", "col": "margin_chg20"},
        "bt_targets": ["hs300"],
    },

    # ── 低频择时（lowfreq_daily，券源管理汇报方法论） ──
    "anchor_dev": {
        "key": "anchor_dev", "name": "五年均线偏离度", "group": "低频", "unit": "%",
        "range": [-30, 30],
        "desc": "沪深300 收盘 vs 五年均线（MA1250）偏离度（MA 未满 1250 日为空）",
        "usage": "≥15% 暂停加仓，<-5% 低于五年均线关注加仓机会",
        "direction": "low_good",
        "source": {"kind": "column", "table": "lowfreq_daily", "col": "anchor_dev"},
        "bt_targets": ["hs300"],
    },
    "fund_3y_ann": {
        "key": "fund_3y_ann", "name": "偏股基金3年滚动年化", "group": "低频", "unit": "%",
        "range": [-20, 40],
        "desc": "中证偏股基金指数（930950）3 年滚动年化收益",
        "usage": "≥30% 泡沫风险区，≤-10% 底部机会区",
        "direction": "low_good",
        "source": {"kind": "column", "table": "lowfreq_daily", "col": "fund_3y_ann"},
        "bt_targets": ["hs300"],
    },
    "equity_bond_gap": {
        "key": "equity_bond_gap", "name": "股债3年收益差", "group": "低频", "unit": "pct",
        "range": [-50, 150],
        "desc": "偏股基金(930950) − 债券基金(H11023) 近 3 年累计收益差",
        "usage": "≥100 顶部共振区，≤0 股弱债强",
        "direction": "low_good",
        "source": {"kind": "column", "table": "lowfreq_daily", "col": "equity_bond_gap"},
        "bt_targets": ["hs300"],
    },
    "zz500_seg_amp": {
        "key": "zz500_seg_amp", "name": "中证500当前段幅度", "group": "低频", "unit": "%",
        "range": [-40, 60],
        "desc": "中证500 ZigZag 当前有效段幅度 %（带正负号，下跌为负，阈值 10%）",
        "usage": "下跌段幅度分位 ≥90% 关注见底，上涨段 ≥90% 追高风险",
        "direction": "band",
        "source": {"kind": "column", "table": "lowfreq_daily", "col": "zz500_seg_amp"},
        "bt_targets": ["hs300"],
    },

    # ── 行业（code_column，需 code 参数） ──
    "industry_sentiment": {
        "key": "industry_sentiment", "name": "行业情绪分", "group": "行业", "unit": "分",
        "range": [0, 100],
        "desc": "申万一级行业情绪分：动量/换手热度/相对强度/波动率合成（0-100）",
        "usage": "40-70 主升可参与，>80 过热警惕，<30 退潮回避",
        "direction": "band",
        "source": {"kind": "code_column", "table": "industry_sentiment_daily", "col": "sentiment"},
        "bt_targets": [],   # /signals/backtest/options 动态展开为全部行业代码
    },
}

GROUPS = ["情绪", "估值", "宏观", "主线", "低频", "行业"]

# JSON 列解析缓存：{(table, col, key, field): {"last_date": date|None, "pts": {date: float}}}
_json_cache = {}


# ═══════════════ 统一取数 ═══════════════

def _f(v, nd=2):
    if v is None or pd.isna(v):
        return None
    return round(float(v), nd)


def _json_pts(db, src):
    """JSON 列逐行解析（增量缓存）：返回 {date: float}（仅非空值）与表内最大日期。"""
    model = MODELS[src["table"]]
    ck = (src["table"], src["col"], src["key"], src["field"])
    cached = _json_cache.get(ck)
    pts = dict(cached["pts"]) if cached else {}
    q = db.query(model.date, getattr(model, src["col"])).order_by(model.date)
    if cached and cached["last_date"] is not None:
        q = q.filter(model.date > cached["last_date"])
    rows = q.all()
    last_date = rows[-1][0] if rows else (cached["last_date"] if cached else None)
    for d, js in rows:
        v = ((js or {}).get(src["key"]) or {}).get(src["field"])
        if v is not None:
            pts[d] = float(v)
    _json_cache[ck] = {"last_date": last_date, "pts": pts}
    return pts


def get_series(key, code=None, since="2015-01-01"):
    """指标全历史时序：pd.Series，date 索引升序，float，无 NaN。
    未知 key / code_column 缺 code 抛 KeyError / ValueError（路由层转 400）。"""
    if key not in INDICATORS:
        raise KeyError(key)
    ind = INDICATORS[key]
    src = ind["source"]
    model = MODELS[src["table"]]
    since_d = pd.to_datetime(since).date()

    db = SessionLocal()
    try:
        if src["kind"] == "json":
            pts = _json_pts(db, src)
        elif src["kind"] == "column":
            rows = db.query(model.date, getattr(model, src["col"]))\
                .order_by(model.date).all()
            pts = {d: float(v) for d, v in rows if v is not None}
        elif src["kind"] == "code_column":
            if not code:
                raise ValueError(f"指标 {key} 需要 code 参数")
            rows = db.query(model.date, getattr(model, src["col"]))\
                .filter(model.code == code).order_by(model.date).all()
            pts = {d: float(v) for d, v in rows if v is not None}
        else:
            raise ValueError(f"未知 source kind: {src['kind']}")
    finally:
        db.close()

    pts = {d: v for d, v in pts.items() if d >= since_d}
    if not pts:
        return pd.Series(dtype=float)
    return pd.Series(pts, dtype=float).sort_index()


def get_series_freq(key, freq="d", code=None, days=365):
    """近 days 个日度观测，按 freq 聚合：d 原样 / w 周（W-FRI 取最后）/ m 月（ME 取最后）。
    返回 [[date_iso, value], ...]（升序）。"""
    s = get_series(key, code=code)
    s = s.dropna().sort_index().tail(days)
    if s.empty:
        return []
    if freq == "d":
        return [[d.isoformat(), _f(v)] for d, v in s.items()]
    # resample 需要 DatetimeIndex；聚合后取期内最后一个观测
    ts = pd.Series(s.values, index=pd.to_datetime(s.index), dtype=float)
    rule = {"w": "W-FRI", "m": "ME"}[freq]
    agg = ts.resample(rule).last().dropna()
    return [[d.date().isoformat(), _f(v)] for d, v in agg.items()]


def pct_250(key, series):
    """该指标的 250 日分位；指标本身已是分位/分值类（is_pct）则直接取最新值。"""
    if series is None or series.empty:
        return None
    latest = float(series.iloc[-1])
    if INDICATORS[key].get("is_pct"):
        return _f(latest)
    tail = series.tail(250)
    if len(tail) < 20:
        return None
    pct = float(tail.rank(pct=True).iloc[-1] * 100)
    return _f(pct)


def industry_codes(db):
    """全部申万一级行业 [{code, name}]（按 code 升序，供 options / 校验复用）。"""
    rows = db.query(IndustrySentimentDaily.code, IndustrySentimentDaily.name)\
        .distinct(IndustrySentimentDaily.code)\
        .order_by(IndustrySentimentDaily.code).all()
    # distinct(code) 在部分后端不可靠，Python 侧去重兜底
    seen, out = set(), []
    for c, n in sorted(rows, key=lambda r: r[0]):
        if c not in seen:
            seen.add(c)
            out.append({"code": c, "name": n})
    return out


def need_code(key):
    return INDICATORS[key]["source"]["kind"] == "code_column"
