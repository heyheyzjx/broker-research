"""主线判断模块·Celery 任务（林荣雄「抓主线」方法论落地）。
  - update_mainline_quant：每交易日 17:10（Asia/Shanghai）计算增量资金/风格切换/高切低
    三个量化工具，按 (date, tool) upsert 入库
  - synthesize_mainline：每周五 17:30 汇总量化结论 + 恐贪指数 + 行业阶段分布 +
    本周精选信息，模型输出综合主线判断（宏观叙事/产业趋势/方向/阶段/置信度）
手动触发：GET /mainline/trigger-quant ｜ GET /mainline/trigger-synthesis
"""
import asyncio
import os
from datetime import datetime, timedelta

from sqlalchemy import create_engine, func
from sqlalchemy.orm import sessionmaker

from app.celery_app import celery_app
from app.deepseek_client import chat, extract_json
from app.mainline_adv import compute_signals_df, row_to_dict, run_backtests
from app.mainline_quant import (compute_high_low_switch, compute_incremental_capital,
                                compute_style_switch)
from app.models import (Base, IndustrySentimentDaily, InfoItem, MainlineJudgment,
                        MainlineSignalDaily, MarketDaily, MarketSentimentDaily)

DATABASE_URL = os.environ["DATABASE_URL"]
engine = create_engine(DATABASE_URL)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base.metadata.create_all(bind=engine)

QUANT_TOOLS = ["incremental_capital", "style_switch", "high_low_switch"]

SYSTEM_PROMPT = """你是一位 A股策略分析师，精通林荣雄「抓主线」方法论：
1. 通过宏观叙事、产业趋势、增量资金、风格切换四大工具识别与跟踪市场主线；
2. A股约 40% 的时间没有清晰主线，证据不足时必须敢于判断"无清晰主线"，不得强行编造方向；
3. 凡是趋势皆为抱团，主线阶段沿 酝酿→确立→加速→抱团→瓦解 演进；
4. 增量资金决定主线方向：增量资金属性（两融/公募/外资/游资）决定主线的风格与持续性；
5. 风格切换需交易信号（相对强弱）与逻辑信号（叙事/资金）交叉验证，单一信号不足为据；
6. 行业层面每年有 2-3 次"高切低"：抛高位拥挤方向、配低位萌芽方向；
7. 抱团三要素见顶序列（《趋势、抱团与疯狂》核心）：超额收益率先见顶（A卖，可卖可不卖）
   → 估值分化指数见顶（高切低必要性上升）→ 增量资金最后见顶；三者均确认 = B卖
   （M顶第二卖点，必须卖）；
8. 高切低指数（行业累计收益率横截面离散度）：高位（60 附近）→ 高切低有超额，
   低位（30 附近）→ 新主线酝酿期；每年 2-3 次；
9. 风格：PPI 指引科技/周期常态化轮动；突发逆转需「仓位失衡+宏观巨变」共振；
   反杠铃（10Y 国债下行→杠铃两端，震荡→回流大盘成长中间资产）；
10. 科技投资四阶段：巨头→基础设施→产业链关键环节→供需缺口。
分析须客观克制，仅基于给定数据，不做确定性承诺，不构成投资建议。"""


def _upsert_judgment(db, judge_date, tool, conclusion, narrative_md):
    """幂等 upsert mainline_judgments 单行（复合主键 date+tool）。"""
    row = db.get(MainlineJudgment, (judge_date, tool))
    if row is None:
        row = MainlineJudgment(date=judge_date, tool=tool)
        db.add(row)
    row.conclusion_json = conclusion
    row.narrative_md = narrative_md
    row.created_at = datetime.utcnow()


def _latest_quant(db):
    """各量化工具最新一行 → {tool: MainlineJudgment}"""
    out = {}
    for t in QUANT_TOOLS:
        row = db.query(MainlineJudgment).filter(MainlineJudgment.tool == t)\
            .order_by(MainlineJudgment.date.desc()).first()
        if row:
            out[t] = row
    return out


@celery_app.task
def update_mainline_quant():
    """日更：以 market_daily 最新日期为判定日，三个量化工具各落一行。"""
    db = SessionLocal()
    try:
        judge_date = db.query(func.max(MarketDaily.date)).scalar()
        if not judge_date:
            raise RuntimeError("market_daily 无数据，请先运行市场情绪采集")

        cap = compute_incremental_capital(db)
        style = compute_style_switch()
        hilo = compute_high_low_switch(db)

        _upsert_judgment(db, judge_date, "incremental_capital", cap, cap["narrative"])
        _upsert_judgment(db, judge_date, "style_switch", style, style["narrative"])
        _upsert_judgment(db, judge_date, "high_low_switch", hilo, hilo["narrative"])
        db.commit()

        print(f"[mainline] 量化信号更新完成：{judge_date} 资金={cap['status']} "
              f"大小盘={style['size_style']} 成长价值={style['growth_style']} 高切低={hilo['status']}")
        return {"status": "ok", "date": judge_date.isoformat()}
    except Exception as e:
        db.rollback()
        print(f"[mainline] 量化信号更新失败: {str(e)[:200]}")
        raise
    finally:
        db.close()


def _gather_synthesis_input(db):
    """汇总模型综合判断的输入材料（紧凑文本）。"""
    parts = []

    # 1. 量化工具最新结论
    quant = _latest_quant(db)
    if quant:
        lines = []
        label = {"incremental_capital": "增量资金", "style_switch": "风格切换",
                 "high_low_switch": "高切低"}
        for t in QUANT_TOOLS:
            r = quant.get(t)
            if r:
                lines.append(f"- {label[t]}（{r.date.isoformat()}）：{r.narrative_md}")
        parts.append("【量化工具信号】\n" + "\n".join(lines))
    else:
        parts.append("【量化工具信号】暂无")

    # 2. 恐贪指数
    fg = db.query(MarketSentimentDaily)\
        .order_by(MarketSentimentDaily.date.desc()).first()
    if fg:
        parts.append(f"【市场情绪】恐贪指数 {fg.fear_greed}（{fg.fg_level}），"
                     f"日期 {fg.date.isoformat()}")
    else:
        parts.append("【市场情绪】暂无")

    # 3. 行业阶段分布
    latest_ind = db.query(func.max(IndustrySentimentDaily.date)).scalar()
    if latest_ind:
        rows = db.query(IndustrySentimentDaily)\
            .filter(IndustrySentimentDaily.date == latest_ind).all()
        dist = {}
        for r in rows:
            dist.setdefault(r.stage or "未知", []).append(
                f"{r.name}({r.sentiment:.0f})" if r.sentiment is not None else r.name)
        lines = [f"- {stage}（{len(names)}个）：{'、'.join(names)}"
                 for stage, names in sorted(dist.items(), key=lambda x: -len(x[1]))]
        parts.append(f"【行业阶段分布】（{latest_ind.isoformat()}，申万一级）\n" + "\n".join(lines))
    else:
        parts.append("【行业阶段分布】暂无")

    # 4. 本周精选信息（近 7 天，is_featured=1，按 weighted_score 前 10）
    cutoff = datetime.utcnow() - timedelta(days=7)
    infos = db.query(InfoItem)\
        .filter(InfoItem.is_featured == 1, InfoItem.collected_at >= cutoff)\
        .order_by(InfoItem.weighted_score.desc().nullslast())\
        .limit(10).all()
    if infos:
        lines = []
        for it in infos:
            summary = (it.summary or "").replace("\n", " ")[:120]
            lines.append(f"- {it.title}" + (f"：{summary}" if summary else ""))
        parts.append("【本周精选信息 Top%d】\n" % len(infos) + "\n".join(lines))
    else:
        parts.append("【本周精选信息】暂无")

    # 5. 抱团三要素 + 高切低 + 风格信号（mainline_signals_daily 最新行）
    sig = db.query(MainlineSignalDaily)\
        .order_by(MainlineSignalDaily.date.desc()).first()
    if sig:
        def peak_txt(v):
            return "已见顶" if v == 1 else ("未见顶" if v == 0 else "无数据")
        parts.append(
            f"【抱团三要素与风格信号】（{sig.date.isoformat()}）\n"
            f"- 超额收益（AI主线相对沪深300·60日）：{sig.excess_ret}%，{peak_txt(sig.excess_peak)}\n"
            f"- 估值分化指数（31行业PE变异系数）：{sig.val_dispersion}，{peak_txt(sig.dispersion_peak)}\n"
            f"- 增量资金（融资余额20日变化率）：{sig.margin_chg20}%，{peak_txt(sig.margin_peak)}\n"
            f"- 卖出信号：{sig.sell_signal}（A卖=可卖可不卖，B卖=M顶第二卖点必须卖）\n"
            f"- 高切低指数：{sig.hl_index}（{sig.hl_zone}；≥60高位切低有超额，≤30低位新主线酝酿）\n"
            f"- 10Y国债：{sig.bond_state} → {sig.barbell}；PPI当月同比 {sig.ppi_yoy}%（{sig.ppi_dir}）")
    else:
        parts.append("【抱团三要素与风格信号】暂无")

    # 6. 信号历史回测统计
    try:
        bt = run_backtests(db)
        bt_label = {"hl_high": "高切低高位(≥60)后沪深300·20日",
                    "hl_low": "高切低低位(≤30)后沪深300·20日",
                    "sell_b": "B卖信号后AI主线·60日",
                    "sell_a": "A卖信号后AI主线·20日"}
        lines = []
        for k in ("hl_high", "hl_low", "sell_b", "sell_a"):
            st = (bt.get(k) or {}).get("stats")
            if st:
                lines.append(f"- {bt_label[k]}：触发{st['count']}次，"
                             f"胜率{st['win_rate']}%，平均收益{st['avg_ret']}%")
        parts.append("【信号历史回测】\n" + ("\n".join(lines) if lines else "样本不足"))
    except Exception as e:
        parts.append(f"【信号历史回测】统计失败：{str(e)[:80]}")

    return "\n\n".join(parts)


def _build_synthesis_prompt(digest: str) -> str:
    return f"""基于林荣雄《趋势、抱团与疯狂》抓主线框架，对当前 A 股市场进行主线判断。

以下是平台采集的真实数据：
{digest}

请按研报框架分四步输出：
1. 抱团阶段判断：依据抱团三要素见顶序列（超额收益→估值分化→增量资金），
   判断当前处于序列的哪个位置；若出现 A卖/B卖 信号必须明确指出其含义
   （A卖=可卖可不卖，B卖=M顶第二卖点必须卖）；
2. 高切低判断：当前是否处于高切低窗口（指数高位→抛高位配低位有超额；
   低位→新主线酝酿期，不宜切低）；
3. 科技投资四阶段定位：AI 产业当前处于 巨头/基础设施/产业链关键环节/供需缺口
   哪一阶段，说明依据；
4. 综合主线判断：结合宏观叙事、产业趋势、增量资金属性、风格切换信号，
   给出主线方向与所处阶段。证据不足时 direction 填 null、stage 填"无清晰主线"——
   A股约 40% 时间无清晰主线，这是正常且合法的结论。

严格只返回 JSON（不要输出任何其他文字）：
{{"herd_stage": "抱团阶段判断（三要素见顶序列位置+A卖/B卖提示，100字内）",
 "hl_advice": "高切低判断与建议（100字内）",
 "tech_phase": "巨头/基础设施/产业链关键环节/供需缺口 之一",
 "macro_narrative": "宏观叙事判断（100字内）",
 "industry_trend": "产业趋势判断（100字内）",
 "direction": "具体主线方向（如 AI算力-光模块），无清晰主线时填 null",
 "stage": "酝酿/确立/加速/抱团/瓦解/无清晰主线 之一",
 "confidence": "高/中/低",
 "logic": "推理逻辑：框架各信号如何交叉验证（250字内）",
 "risk": "风险提示（100字内）"}}"""


def _synthesis_narrative(c: dict) -> str:
    """综合结论 → markdown 小节（抱团/高切低/四阶段/macro/industry/logic/risk）。"""
    return (f"## 抱团阶段\n{c.get('herd_stage') or '—'}\n\n"
            f"## 高切低建议\n{c.get('hl_advice') or '—'}\n\n"
            f"## 科技投资四阶段\n{c.get('tech_phase') or '—'}\n\n"
            f"## 宏观叙事\n{c.get('macro_narrative') or '—'}\n\n"
            f"## 产业趋势\n{c.get('industry_trend') or '—'}\n\n"
            f"## 推理逻辑\n{c.get('logic') or '—'}\n\n"
            f"## 风险提示\n{c.get('risk') or '—'}")


@celery_app.task
def synthesize_mainline():
    """周度综合（周五 17:30）：量化结论 + 情绪 + 行业分布 + 精选信息 → 模型主线判断。
    模型密钥缺失或解析失败时不报错，落一行 {"error": ...} 兜底。"""
    db = SessionLocal()
    try:
        judge_date = db.query(func.max(MarketDaily.date)).scalar()
        if not judge_date:
            raise RuntimeError("market_daily 无数据，请先运行市场情绪采集")

        digest = _gather_synthesis_input(db)
        prompt = _build_synthesis_prompt(digest)
        content = None
        for attempt in (1, 2):
            content = asyncio.run(chat(SYSTEM_PROMPT, prompt,
                                       temperature=0.4, max_tokens=6000, timeout=300))
            if content:
                break
            print(f"[mainline] 模型第 {attempt} 次调用失败"
                  + ("，重试一次" if attempt == 1 else ""))
        conclusion = extract_json(content) if content else None
        if not conclusion or not isinstance(conclusion, dict) or "stage" not in conclusion:
            err = "模型未配置或调用失败" if content is None else "模型输出解析失败"
            print(f"[mainline] 综合判断生成失败：{err}")
            _upsert_judgment(db, judge_date, "synthesis", {"error": err}, None)
            db.commit()
            return {"status": "error", "date": judge_date.isoformat(), "error": err}

        # 字段规整：direction 空串 → None；其余字段统一 str
        if not conclusion.get("direction"):
            conclusion["direction"] = None
        for k in ("herd_stage", "hl_advice", "tech_phase", "macro_narrative",
                  "industry_trend", "stage", "confidence", "logic", "risk"):
            if conclusion.get(k) is not None:
                conclusion[k] = str(conclusion[k])

        _upsert_judgment(db, judge_date, "synthesis", conclusion,
                         _synthesis_narrative(conclusion))
        db.commit()

        print(f"[mainline] 综合主线判断完成：{judge_date} "
              f"方向={conclusion.get('direction') or '无清晰主线'} "
              f"阶段={conclusion.get('stage')} 置信度={conclusion.get('confidence')}")
        return {"status": "ok", "date": judge_date.isoformat(),
                "direction": conclusion.get("direction"), "stage": conclusion.get("stage")}
    except Exception as e:
        db.rollback()
        print(f"[mainline] 综合主线判断失败: {str(e)[:200]}")
        raise
    finally:
        db.close()


# ═══════════════ v2：抱团三要素 + 高切低指数 + 风格信号（林荣雄框架） ═══════════════

@celery_app.task
def update_mainline_signals():
    """主线信号日更：compute_signals_df 全历史向量化重算 → 全量 upsert
    mainline_signals_daily（date 主键幂等；首次部署手动触发一次即全量回补）。"""
    db = SessionLocal()
    try:
        df = compute_signals_df(db)
        n = 0
        for d, row in df.iterrows():
            values = row_to_dict(row)
            rec = db.get(MainlineSignalDaily, d)
            if rec is None:
                rec = MainlineSignalDaily(date=d)
                db.add(rec)
            for k, v in values.items():
                setattr(rec, k, v)
            n += 1
        db.commit()

        last = row_to_dict(df.iloc[-1])
        print(f"[mainline] 主线信号更新完成：{n} 行，最新 {df.index[-1]} "
              f"sell={last['sell_signal']} 超额={last['excess_ret']}% "
              f"估值分化={last['val_dispersion']} 融资20日={last['margin_chg20']}% "
              f"hl={last['hl_index']}({last['hl_zone']}) "
              f"ppi={last['ppi_yoy']}({last['ppi_dir']})")
        return {"status": "ok", "rows": n, "date": df.index[-1].isoformat()}
    except Exception as e:
        db.rollback()
        print(f"[mainline] 主线信号更新失败: {str(e)[:200]}")
        raise
    finally:
        db.close()
