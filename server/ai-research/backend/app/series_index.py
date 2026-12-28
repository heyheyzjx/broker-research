"""逐期汇总公众号的两个已核准方向，在线与离线核对共用相同规则。"""
import re
from collections import defaultdict

from app.margin_series import NUMBER, NUMBERS, BUSINESS, APP, category, UNIT, identify, compact


def matches(row):
    return {identify(t, row["name"]) for t in (row["title"], row.get("display_title"))} - {None}


# 自定义栏目只进入待核对清单。至少两个不同编号才能构成候选。
UNKNOWN = re.compile(rf"^(.{{2,24}}?)(?:[|丨·:—-]*第{NUMBER}{UNIT}|[|丨·:—-]*[(【]{NUMBER}[)】])")


def possible_column(row):
    title = compact(row.get("title"))
    match = UNKNOWN.match(title)
    if not match or not (re.search(BUSINESS + r"(?!科技|世界)", match[1]) or APP.search(match[1])):
        return None
    label = match[1].strip("【】|丨·:—-")
    if len(label) < 2 or re.search(r"日报|周报|月报|公告|名单|调整通知|数据速递", label):
        return None
    token = match[2] or match[3]
    n = int(token) if token.isdecimal() else NUMBERS.get(token)
    return (label, n) if n else None


def issue_stats(found):
    pending_states = {}
    for n, group in sorted(found.items()):
        if not any(r["listed"] for r in group):
            pending_states[n] = sorted({r.get("unlisted_state") or "状态待核对" for r in group})
    return {
        "未入池期号与状态": pending_states,
        "有正文": sorted(n for n, group in found.items() if any(r["body_ready"] for r in group)),
        "公开入池": sorted(n for n, group in found.items() if any(r["listed"] for r in group)),
        "入池且已选": sorted(n for n, group in found.items() if any(r["listed"] and r["selected"] for r in group)),
        "已收录但无可用正文": sorted(n for n, group in found.items() if not any(r["body_ready"] for r in group)),
        "已收录但未公开入池": sorted(n for n, group in found.items() if not any(r["listed"] for r in group)),
        "同号多稿": sorted(n for n, group in found.items() if len(group) > 1),
    }


def coverage(rows):
    """扫描一次。按来源与栏目计期，摘要不返回文章题名、链接、未识别栏目前缀和账号配置。"""
    sources = set()
    identified = set()
    groups = defaultdict(lambda: defaultdict(list))
    possible = defaultdict(set)
    conflicts = 0
    for row in rows:
        source = row["source_no"], row["name"]
        sources.add(source)
        pair = matches(row)
        if not pair:
            candidate = possible_column(row)
            if candidate:
                possible[source, candidate[0]].add(candidate[1])
            continue
        if len(pair) > 1:
            conflicts += 1
            continue
        identified.add(source)
        label, n = pair.pop()
        groups[source, label][n].append({k: row.get(k) for k in (
            "body_ready", "listed", "selected", "unlisted_state", "suppress_original", "browse_ok")})
    result = []
    for ((slot, name), column), found in sorted(groups.items()):
        g = issue_stats(found)
        numbers = sorted(found)
        result.append({
            "本次信源序号": slot, "来源": name, "类别": category(column), "栏目": column,
            "最早期号": numbers[0], "最晚期号": numbers[-1],
            "收录期数": len(numbers), "有正文期数": len(g["有正文"]),
            "公开入池期数": len(g["公开入池"]), "入池且已选期数": len(g["入池且已选"]),
            "区间内缺号待核实": sorted(set(range(numbers[0], numbers[-1] + 1)) - set(numbers)),
            "已收录但无可用正文": g["已收录但无可用正文"],
            "已收录但未公开入池": g["已收录但未公开入池"],
            "同号多稿": g["同号多稿"],
            "未入池期号与状态": g["未入池期号与状态"],
            "入池但仅搜索": sorted(n for n in g["公开入池"]
                             if all(r["browse_ok"] is False for r in found[n] if r["listed"])),
            "入池但限制原文": sorted(n for n in g["公开入池"]
                              if all(r["suppress_original"] for r in found[n] if r["listed"])),
        })
    return {
        "有候选稿的信源数": len(sources), "识别出栏目的信源数": len(identified),
        "栏目数": len(groups), "待确认栏目数": sum(len(numbers) >= 2 for numbers in possible.values()),
        "原题与展示题冲突数": conflicts,
        "未识别出栏目的信源": [{"本次信源序号": n, "来源": name} for n, name in sorted(sources - identified)],
        "栏目": result,
    }
