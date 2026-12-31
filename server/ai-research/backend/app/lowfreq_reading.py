"""低频指标共用判读规则。只读已存数据，导入时不加载行情采集器。"""

FUND_CODES = {"equity": "930950", "bond": "H11023"}


def reading(row):
    """各指标状态判读（阈值来自方法论 PPT）。"""
    out = {}

    v = row.anchor_dev
    if v is None:
        out["anchor_dev"] = {"value": None, "label": "数据不足（MA1250 未满）"}
    elif v >= 15:
        out["anchor_dev"] = {"value": v, "label": "暂停加仓区（偏离五年均线 ≥15%）"}
    elif v >= 5:
        out["anchor_dev"] = {"value": v, "label": "偏高"}
    elif v > -5:
        out["anchor_dev"] = {"value": v, "label": "锚定区"}
    else:
        out["anchor_dev"] = {"value": v, "label": "低于五年均线（关注加仓机会）"}

    v = row.fund_3y_ann
    if v is None:
        out["fund_3y_ann"] = {"value": None, "label": "数据不足"}
    elif v >= 30:
        out["fund_3y_ann"] = {"value": v, "label": "泡沫风险区（3年滚动年化 ≥30%）"}
    elif v <= -10:
        out["fund_3y_ann"] = {"value": v, "label": "底部机会区（3年滚动年化 ≤-10%）"}
    else:
        out["fund_3y_ann"] = {"value": v, "label": "中性"}

    v = row.equity_bond_gap
    if v is None:
        out["equity_bond_gap"] = {"value": None, "label": "数据不足"}
    elif v >= 100:
        out["equity_bond_gap"] = {"value": v, "label": "顶部共振区（股债3年收益差极大）"}
    elif v >= 50:
        out["equity_bond_gap"] = {"value": v, "label": "偏高"}
    elif v <= 0:
        out["equity_bond_gap"] = {"value": v, "label": "股弱债强"}
    else:
        out["equity_bond_gap"] = {"value": v, "label": "中性"}

    if row.zz500_seg_dir is None:
        out["zz500"] = {"value": None, "label": "数据不足"}
    else:
        pct = row.zz500_seg_pct
        if pct is not None and pct >= 90:
            label = ("上涨段尾部（幅度分位 ≥90%，追高风险）" if row.zz500_seg_dir == "上涨"
                     else "下跌段深度罕见（幅度分位 ≥90%，关注见底）")
        else:
            label = "段运行中"
        out["zz500"] = {"value": row.zz500_seg_amp, "dir": row.zz500_seg_dir,
                        "pct": pct, "days": row.zz500_seg_days, "label": label}
    return out
