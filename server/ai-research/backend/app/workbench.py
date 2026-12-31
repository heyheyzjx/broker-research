"""投资信号工作台聚合层（2026-11 券商研究改建重写，/invest/brief）。

旧版 index 页的 stance 主卡/must_read/预警统计/隔夜海外聚合已随模块下线删除
（旧函数仅被已归档的 routers/entity.py 引用，如需恢复见 git 历史）。

工作台全规则化、零 LLM，空表容错（任何一块无数据返回占位值，不抛错）：
  1. market_strip    市场状态条：恐贪指数 / 估值位置 / 宏观相位（普林格）/ 五年之锚
  2. signal_changes  最近信号变动：最近两个交易日关键指标状态/阈值穿越（≤5 条）
  3. industry        行业轮动快照：情绪 top5/bottom5 + 阶段分布 + 行业 stance 汇总
  4. low_frequency   低频四指标近两期及可核查的行情缓存日期
"""
import logging
from datetime import datetime, timedelta

from sqlalchemy import desc, func, select
from sqlalchemy.orm import aliased

from app.industry_rotation import STAGES, compute_industry_stance
from app.lowfreq_reading import FUND_CODES, reading
from app.models import (IndustrySentimentDaily, LowfreqDaily, LowfreqFundDaily, MacroCycleDaily,
                        MainlineSignalDaily, MarketDaily, MarketSentimentDaily,
                        MarketValuationDaily, TrendSignalDaily)


def _cn_today():
    return (datetime.utcnow() + timedelta(hours=8)).date()


_FIELDS = {
    MarketSentimentDaily: ("fg_level", "fear_greed"),
    MarketValuationDaily: ("position_score",),
    MacroCycleDaily: ("cycle_phase",),
    LowfreqDaily: ("anchor_dev", "fund_3y_ann", "equity_bond_gap", "zz500_seg_dir",
                   "zz500_seg_amp", "zz500_seg_pct", "zz500_seg_days"),
    MainlineSignalDaily: ("hl_zone", "hl_index", "sell_signal"),
}


def _latest_two(db, model):
    """只取所需列，新在前。其他板块失败回滚时，已取出的值不触发 ORM 过期重读。"""
    fields = [getattr(model, field) for field in _FIELDS[model]]
    return db.query(model.date, *fields).order_by(desc(model.date)).limit(2).all()


def _cached_through(db, cutoff):
    """缓存截至汇总日可查到的最后行情，不追认其为当次计算所用的观测。"""
    eq, bd = aliased(LowfreqFundDaily), aliased(LowfreqFundDaily)
    equity = (eq.code == FUND_CODES["equity"], eq.close.is_not(None), eq.date <= cutoff)
    # 收益差用的是两序列交易日交集，两个最新日取较早者仍可能落在单边缺失日。
    dates = db.execute(select(
        select(func.max(MarketDaily.date)).where(
            MarketDaily.index_close.is_not(None), MarketDaily.date <= cutoff).scalar_subquery(),
        select(func.max(eq.date)).where(*equity).scalar_subquery(),
        select(func.max(eq.date)).join(bd, bd.date == eq.date).where(
            *equity, bd.code == FUND_CODES["bond"], bd.close.is_not(None)).scalar_subquery(),
    )).one()
    keys = ("anchor_dev", "fund_3y_ann", "equity_bond_gap")
    return {key: value.isoformat() if value else None for key, value in zip(keys, dates)}


def _low_frequency(rows, cached):
    def period(row):
        return {"date": row.date.isoformat(), "readings": reading(row)}

    return {"current": period(rows[0]) if rows else None,
            "previous": period(rows[1]) if len(rows) > 1 else None,
            "cache_through": cached}


# ═══════════════ 1. 市场状态条 ═══════════════

def _strip_item(key, label, value, state, note):
    return {"key": key, "label": label, "value": value, "state": state, "note": note}


def _market_strip(samples):
    items = []

    # 恐贪指数（反向指标：越贪婪越危险）
    sent_rows = samples[MarketSentimentDaily]
    sent = sent_rows[0] if sent_rows else None
    if sent and sent.fear_greed is not None:
        fg = float(sent.fear_greed)
        state = "bear" if fg >= 80 else ("bull" if fg <= 20 else "neutral")
        items.append(_strip_item(
            "feargreed", "恐贪指数", f"{fg:.0f}", state,
            f"{sent.fg_level or '中性'}；反向指标，越贪婪越危险"))
    else:
        items.append(_strip_item("feargreed", "恐贪指数", "—", "neutral", "暂无数据"))

    # 估值位置分（越高越贵）
    val_rows = samples[MarketValuationDaily]
    val = val_rows[0] if val_rows else None
    if val and val.position_score is not None:
        pos = float(val.position_score)
        state = "bear" if pos >= 60 else ("bull" if pos <= 40 else "neutral")
        lvl = "偏高" if pos >= 60 else ("偏低" if pos <= 40 else "中性")
        items.append(_strip_item(
            "valuation", "估值位置", f"{pos:.0f}", state,
            f"全市场位置分{lvl}（越高越贵）"))
    else:
        items.append(_strip_item("valuation", "估值位置", "—", "neutral", "暂无数据"))

    # 宏观相位（普林格四象限）
    macro_rows = samples[MacroCycleDaily]
    macro = macro_rows[0] if macro_rows else None
    PHASE_STATE = {"复苏": "bull", "过热": "neutral", "滞胀": "warn", "衰退": "bear"}
    if macro and macro.cycle_phase:
        items.append(_strip_item(
            "macro", "宏观相位", macro.cycle_phase,
            PHASE_STATE.get(macro.cycle_phase, "neutral"),
            "普林格四象限（PMI/PPI 方向 + 信用脉冲 + M1M2 剪刀差）"))
    else:
        items.append(_strip_item("macro", "宏观相位", "—", "neutral", "暂无数据"))

    # 五年之锚偏离度（沪深300 vs MA1250，%）
    lf_rows = samples[LowfreqDaily]
    lf = lf_rows[0] if lf_rows else None
    if lf and lf.anchor_dev is not None:
        dev = float(lf.anchor_dev)
        state = "warn" if dev >= 20 else ("bull" if dev <= -20 else "neutral")
        items.append(_strip_item(
            "anchor5y", "五年之锚", f"{dev:+.1f}%", state,
            "沪深300 相对五年均线偏离度，正为高于锚"))
    else:
        items.append(_strip_item("anchor5y", "五年之锚", "—", "neutral", "暂无数据"))

    return items


# ═══════════════ 2. 最近信号变动（最近两个交易日对比，规则化，≤5 条） ═══════════════

def _change(text, tone):
    return {"text": text, "tone": tone}


def _signal_changes(samples):
    changes = []

    # 恐贪指数档位变化（档位定义见 app/market_sentiment.py FG_LEVELS）
    FG_TONE = {"极度恐惧": "bull", "恐惧": "bull", "中性": "neutral",
               "贪婪": "warn", "极度贪婪": "bear"}
    s = samples[MarketSentimentDaily]
    if len(s) == 2 and s[0].fear_greed is not None and s[0].fg_level and s[1].fg_level and s[0].fg_level != s[1].fg_level:
        changes.append(_change(
            f"恐贪指数进入「{s[0].fg_level}」区间（{s[0].fear_greed:.0f}）",
            FG_TONE.get(s[0].fg_level, "neutral")))

    # 估值位置分穿越 60/40 阈值（与 stance.py 的偏高/偏低口径一致）
    v = samples[MarketValuationDaily]
    if len(v) == 2 and v[0].position_score is not None and v[1].position_score is not None:
        cur, prev = float(v[0].position_score), float(v[1].position_score)
        if prev < 60 <= cur:
            changes.append(_change(f"估值位置分升至偏高区间（{cur:.0f}）", "warn"))
        elif prev > 40 >= cur:
            changes.append(_change(f"估值位置分降至偏低区间（{cur:.0f}）", "bull"))

    # 宏观相位切换
    PHASE_TONE = {"复苏": "bull", "过热": "neutral", "滞胀": "warn", "衰退": "bear"}
    m = samples[MacroCycleDaily]
    if len(m) == 2 and m[0].cycle_phase and m[1].cycle_phase \
            and m[0].cycle_phase != m[1].cycle_phase:
        changes.append(_change(
            f"宏观相位由「{m[1].cycle_phase}」转入「{m[0].cycle_phase}」",
            PHASE_TONE.get(m[0].cycle_phase, "neutral")))

    # 主线信号：新出 A卖/B卖、高切低区域切换
    ml = samples[MainlineSignalDaily]
    if len(ml) == 2:
        cur, prev = ml[0], ml[1]
        if cur.sell_signal in ("A卖", "B卖") and cur.sell_signal != prev.sell_signal:
            changes.append(_change(
                f"主线信号亮起「{cur.sell_signal}」",
                "bear" if cur.sell_signal == "B卖" else "warn"))
        if cur.hl_zone and prev.hl_zone and cur.hl_zone != prev.hl_zone:
            tone = "bull" if cur.hl_zone == "低位" else ("warn" if cur.hl_zone == "高位" else "neutral")
            changes.append(_change(
                f"高切低指数转入「{cur.hl_zone}」区（{cur.hl_index:.0f}）"
                if cur.hl_index is not None else f"高切低指数转入「{cur.hl_zone}」区",
                tone))

    # 五年之锚偏离度穿越 ±20%
    lf = samples[LowfreqDaily]
    if len(lf) == 2 and lf[0].anchor_dev is not None and lf[1].anchor_dev is not None:
        cur, prev = float(lf[0].anchor_dev), float(lf[1].anchor_dev)
        if prev < 20 <= cur:
            changes.append(_change(f"五年之锚偏离度升至 {cur:+.1f}%，明显高于五年均线", "warn"))
        elif prev > -20 >= cur:
            changes.append(_change(f"五年之锚偏离度降至 {cur:+.1f}%，明显低于五年均线", "bull"))

    return changes[:5]


# ═══════════════ 3. 行业轮动快照 ═══════════════

def _industry_dates(db):
    return db.execute(select(
        select(func.max(IndustrySentimentDaily.date)).scalar_subquery(),
        select(func.max(TrendSignalDaily.date)).where(
            TrendSignalDaily.object_type == "industry").scalar_subquery(),
    )).one()


def _industry_snapshot(db, dates):
    """最新日期行业情绪 top5/bottom5 + 阶段分布 + stance 汇总（可参与/谨慎/回避计数）。
    stance 合成逻辑复用 industry_rotation.compute_industry_stance（与 /industry/stance 同口径）。"""
    empty = {"top5": [], "bottom5": [],
             "stage_dist": [{"stage": s, "count": 0} for s in STAGES],
             "stance": {"ok": 0, "caution": 0, "avoid": 0}}
    if dates is None:
        return empty
    latest, trend_date = dates
    if not latest:
        return empty

    sents = db.query(IndustrySentimentDaily)\
        .filter(IndustrySentimentDaily.date == latest).all()
    if not sents:
        return empty

    ranked = sorted([s for s in sents if s.sentiment is not None],
                    key=lambda s: -s.sentiment)

    def _brief(s):
        return {"code": s.code, "name": s.name, "temp": round(float(s.sentiment), 1)}

    top5 = [_brief(s) for s in ranked[:5]]
    bottom5 = [_brief(s) for s in ranked[-5:][::-1]] if len(ranked) > 5 else []

    stage_counts = {s: 0 for s in STAGES}
    for s in sents:
        if s.stage in stage_counts:
            stage_counts[s.stage] += 1
    stage_dist = [{"stage": s, "count": stage_counts[s]} for s in STAGES]

    trends = {}
    if trend_date:
        trends = {t.code: t for t in db.query(TrendSignalDaily)
                  .filter(TrendSignalDaily.object_type == "industry",
                          TrendSignalDaily.date == trend_date).all()}
    stance = {"ok": 0, "caution": 0, "avoid": 0}
    STANCE_KEY = {"可参与": "ok", "谨慎": "caution", "回避": "avoid"}
    for s in sents:
        t = trends.get(s.code)
        _, st = compute_industry_stance(s.sentiment, s.stage, t.var2 if t else None)
        if st in STANCE_KEY:
            stance[STANCE_KEY[st]] += 1

    return {"top5": top5, "bottom5": bottom5,
            "stage_dist": stage_dist, "stance": stance}


# ═══════════════ 汇总入口 ═══════════════

def invest_brief(db):
    """投资信号工作台每日摘要。全规则化、零 LLM；任何一块异常/无数据时降级为占位值，始终可返回。"""
    errors = []

    def read(name, fn, fallback):
        try:
            return fn(db)
        except Exception:
            db.rollback()
            logging.getLogger(__name__).exception("投资摘要读取失败 %s", name)
            errors.append(name)
            return fallback

    # 同一份取样用于展示、日期和变动判断，避免更新期间读到不同批次。
    sources = (
        ("情绪", MarketSentimentDaily, "fg_level"),
        ("估值", MarketValuationDaily, "position_score"),
        ("宏观", MacroCycleDaily, "cycle_phase"),
        ("低频", LowfreqDaily, "anchor_dev"),
        ("主线", MainlineSignalDaily, "hl_zone"),
    )
    samples, dates, missing = {}, {}, []
    for label, model, field in sources:
        rows = read(label, lambda session: _latest_two(session, model), [])
        samples[model] = rows
        dates[label] = rows[0].date.isoformat() if rows else None
        if len(rows) < 2 or any(getattr(row, field) in (None, "") for row in rows) or (
                model is MarketSentimentDaily and any(row.fear_greed is None for row in rows)):
            missing.append(label)

    industry = read("行业日期", _industry_dates, None)
    if industry is not None:
        for label, day in zip(("行业", "行业趋势"), industry):
            dates[label] = day.isoformat() if day else None
    low = samples[LowfreqDaily]
    cached = read("低频底层行情", lambda session: _cached_through(session, low[0].date),
                  {}) if low else {}
    return {
        "date": _cn_today().isoformat(),
        "source_dates": dates,
        "incomplete_signals": missing,
        "market_strip": read("市场状态", lambda _: _market_strip(samples), []),
        "signal_changes": read("信号变动", lambda _: _signal_changes(samples), []),
        "low_frequency": read("低频判读", lambda _: _low_frequency(low, cached), None),
        "industry": read("行业轮动", lambda session: _industry_snapshot(session, industry),
                         {"top5": [], "bottom5": [], "stage_dist": [],
                          "stance": {"ok": 0, "caution": 0, "avoid": 0}}),
        "errors": errors,
    }
