"""公开资讯的研究视图。所有匹配均为线索，不改变 AIHOT 主分类或精选结果。"""
import re
import unicodedata
from collections import Counter
from datetime import timedelta
from functools import cached_property
from html.parser import HTMLParser
from typing import NamedTuple

from app.aihot_broker import ORG_TOPICS
from app.broker_feedback import noise_reason, signal_for
from app.release_notes import news_summary
from app.broker_relevance import CLAUSES, CREDIT_SCOPE, PLANNED, credit_action, routine_reason

DOMAINS = {"margin": "融资融券", "wealth": "财富管理", "fintech": "金融科技"}
VIEWS = ("客户服务", "内部赋能")
NOISE = re.compile(r"例行升级|开户有礼|佣金优惠|品牌宣传")
BULLETIN = re.compile(r"数据日报|余额日报|两融数据周报")
STEPS = {
    "授信与开户": r"授信|开户|额度申请|额度调升授权|开通两融",
    "合约与交易": r"合约|展期|续约|还款|还券|还息|仅还利息|下单|委托|交易系统|信用持仓|持仓股管理|自选股持仓|持仓成本|已清仓|拆单|操作盈亏|参考盈亏|负债|条件单|智能订单|银证转账|批量交易|利息券|科创板盘后|北交所|信用大宗|大宗交易|专项融券|专项融资|新股申购|信用账单|信用投资账单|转股|历史成交|信用交易试算|可融券|券源|批量(?:卖出|买入|撤单)|佣金查询|息费查询",
    "风险管理": r"担保品|追保|维持担保|风险|适当性|集中度|预警|风控|可取金额测算|交易试算|两融计算器",
    "客户服务": r"两融专区|融券专区|投教|客服|客户服务|客户经理|投顾|客户陪伴|数据查询功能|两融数据查询|两融账户分析|信用账户分析|证券资格属性变动提醒|结息提醒",
    "运营流程": r"审批|流程|运营|工作台|内部赋能",
}
TECH = {
    "人工智能": r"人工智能|大模型|智能体|(?<![a-z])ai(?![a-z])|智能投顾",
    "系统建设": r"系统|平台建设|中台|数据治理|数字化|自动化|智能化",
    "终端体验": r"(?<![a-z])app(?![a-z])|客户端|交易终端|小程序",
}
CHANGE = re.compile(r"上线|推出|发布|新增|升级|试点|首创|接入|优化|改版|落地")
QUESTIONS = {
    "授信与开户": "客户准入与额度审核各有哪些环节？哪些仍需人工复核？",
    "合约与交易": "申请、审批和到期提醒分别在哪个终端完成？",
    "风险管理": "预警如何触达客户，后续处置由谁跟进？",
    "客户服务": "面向哪些客户？客户经理如何参与服务？",
    "运营流程": "改变了哪一步操作？如何衡量处理效率？",
}


# 变更动作和业务对象须来自同一标题或摘要短句，不跨标签与模型建议拼接。
OBJECT = re.compile(
    r"准入规则|折算率计算方式|试算功能|授信|额度申请|开户|展期|续约|还款|批量委托|条件单|担保品查询|折算率试算|预警|追保|风控系统|"
    r"审批|办理流程|工作台|交易系统|交易终端|计算器|账户诊断|持仓诊断|智能客服|智能体|投顾(?:工具|系统|平台|服务)|"
    r"风险测评|客户分层|身份核验|自动拦截|电子签约|自助办理|模拟交易|反诈系统")
NEGATED = re.compile(r"暂无|未支持|未开放|未增加|未优化|未经证实|未能|不具备|未开通|不涉及|尚无|暂停|停止|暂不|无法|不可|建议|有望|期待|未提供|未启用|未接入|假冒|仿冒|冒充|并未|尚未|暂未|未曾|未上线|未推出|未新增|未升级|并非|没有|未披露|不支持|不再|取消|下线|否认|若能|可借鉴")
PRACTICE = re.compile(r"自动|自助|批量|实时|一键|免临柜|线上办理|全流程|智能[展审]|从.{1,10}缩短至")
CORRECTIONS = {"margin": "margin", "wealth": "wealth", "terminal": "fintech"}


class Evidence(NamedTuple):
    action: str
    stage: str
    quote: str
    detail: bool
    credit: bool
    provenance: str
    rule: bool = False
    condition: str = ""
    effective: str = ""
    subject: str = ""


_RULE_OBJECT = re.compile(r"展期(?:申请|办理|审批)?(?:规则|条件|要求|标准)|准入(?:规则|条件|标准|要求|门槛)|适用条件|业务规则|授信规则|开户条件|保证金比例|维持担保比例|折算率计算方式|风险测评(?:要求|条件)")
_RULE_ACTION = re.compile(r"修订|调整|变更|修改|生效|实施|新增|提高|降低|施行")
_EFFECTIVE = re.compile(r"(?:拟于|拟自|将于|自|于)?((?:20\d{2}[年./-])?\d{1,2}[月./-]\d{1,2}日?)(?:起)?(?:生效|实施|执行|施行)")
_CONDITION = re.compile(r"(?:新增|要求|须|需|仅限|限于|适用于|调整为|变更为|不得低于|不低于|有效风险测评)[^，,。；;]{2,80}")


def _rules(text, field):
    # 日期与条件仅取同一业务句内的明示信息，不拼接不同来源或后续流程。
    if not _RULE_OBJECT.search(text):
        return
    for sentence in re.split(r"[。！？!?；;\n]", text):
        if not 5 <= len(sentence) <= 240 or not CREDIT_SCOPE.search(sentence):
            continue
        if NEGATED.search(sentence) or re.search("是否|能否|据传|假设|解读|指南|教程|未生效|未调整|未修订|未变更|维持不变|传闻|可能", sentence):
            continue
        sentence = re.split(r"[，,](?=原有|既有|此前|继续沿用|普通账户|期货|期权|其他业务)", sentence)[0]
        parts = re.split("[，,]", sentence)
        # 同句的市场评论、旧流程和其他业务不能成为规则的动作或条件。
        subject = next((part for part in parts if CREDIT_SCOPE.search(part) and _RULE_OBJECT.search(part)), "")
        if not subject or re.search("普通账户|债券展期|期权|期货|模拟盘|名单|维持原|保持不变|已于.{0,16}披露", subject):
            continue
        obj = _RULE_OBJECT.search(subject)
        action = _RULE_ACTION.search(subject, max(0, obj.start() - 24), obj.end() + 32)
        if not action:
            continue
        effective = _EFFECTIVE.search(sentence)
        condition = next((m[0] for part in parts if re.search("测评|评级|客户|资产|比例|门槛|年限|期限|交易经验|适用|准入", part)
                          and not re.search("普通账户|期权|期货|其他业务", part)
                          if (m := _CONDITION.search(part))), "")
        stage = "拟生效待核实" if re.search("拟|将于|计划|预计", sentence) else "规则待核实"
        yield Evidence(action.group(), stage, sentence.strip(), bool(condition), True, field,
                       True, condition, effective[1] if effective else "", subject)


def changes(item):
    """按短句给出每项披露，摘要不得继承另一个短句的业务对象。"""
    for field in ("title", "summary"):
        text = item.get(field) or ""
        if field == "summary":
            text = news_summary(item.get("title"), text, item.get("source"))
        rules = list(_rules(text, field))
        yield from rules
        for clause in CLAUSES.split(text):
            if any(clause == rule.subject for rule in rules):
                continue
            if NEGATED.search(clause) or re.search("是否|能否|或将|可能会|据传|假设|未生效|未调整|未修订|未变更", clause):
                continue
            credit = credit_action(clause)
            action = credit
            if not action:
                action = CHANGE.search(clause)
                if not action:
                    continue
                obj = OBJECT.search(clause)
                if not obj or abs(obj.start() - action.start()) > 24:
                    continue
            if re.search(r"(?:发布|推出|上线|新增).{0,24}(?:周报|教程|攻略|操作指南|使用指南|操作指引|培训课程|教学视频|操作视频|解读)|发布.{0,24}(?:公告|声明|提醒|报告|指南)", clause):
                continue
            stage = "预告待核实" if PLANNED.search(clause) or re.search("拟上线|拟新增|计划|预计推出|将推出", clause) else (
                "试点或灰度" if re.search("试点|灰度|内测", clause) else "进展待核实")
            start = max(0, action.start() - 80)
            yield Evidence(action.group(), stage, clause[start:start + 160].strip(),
                           bool(PRACTICE.search(clause)), bool(credit), field)


class _OriginalText(HTMLParser):
    """仅在公开原文的单个文本节点内核对，避免跨段误拼。"""
    def __init__(self, quotes):
        super().__init__()
        self.quotes = quotes
        self.matches = set()
        self.hidden = False

    def handle_starttag(self, tag, attrs):
        if tag in ("style", "script"):
            self.hidden = True

    def handle_endtag(self, tag):
        if tag in ("style", "script"):
            self.hidden = False

    def handle_data(self, data):
        if not self.hidden:
            self.matches.update(q for q in self.quotes if q in data)


def verified_quotes(item, body, candidates=changes):
    html = body.get("zh") if body.get("zhKind") == "original" else body.get("original")
    if not isinstance(html, str) or not html:
        return []
    parser = _OriginalText({e.quote for e in candidates(item)})
    parser.feed(html)
    parser.close()
    return sorted(parser.matches)


def change_evidence(item):
    # 索引卡只选一处最具体的变化。对读保留其余同篇不同操作。
    return max(changes(item), key=lambda e: (e.credit, e.rule, e.detail), default=None)


def _org_keywords(aliases):
    return [(key.casefold(), name) for slug, (name, group, _) in ORG_TOPICS.items()
            if group != "intl_broker" for key in (name, *aliases.get(slug, [])) if key]


def classify(item, aliases, signal=None, *, routine=None, keywords=None):
    signal = signal or {}
    text = " ".join([item["title"], item["summary"], *map(str, item["tags"])])
    views = [v for v in VIEWS if v in item["tags"]]
    tagged = {k for k, label in DOMAINS.items() if label in item["tags"]}
    domains = set()
    for key in ("businessLine", "category"):
        if item.get(key) in DOMAINS:
            domains.add(item[key])
    if re.search("两融|融资融券|信用账户|担保品|融资买入|融券卖出", text):
        domains.add("margin")
    if re.search("财富管理|投顾|基金投顾|资产配置|理财", text):
        domains.add("wealth")
    tech = [k for k, pattern in TECH.items() if re.search(pattern, text, re.I)]
    if tech or "金融科技" in text or item.get("businessLine") == "terminal":
        domains.add("fintech")
    steps = [k for k, pattern in STEPS.items() if re.search(pattern, text)]
    if tagged:
        domains = tagged | ({item["businessLine"]} if item.get("businessLine") in DOMAINS else set())
    evidence = change_evidence(item)
    # 保留明确披露的两融操作，即使上游只标为金融科技。人工纠偏仍然优先。
    if evidence and evidence.credit:
        domains.add("margin")
    correction = signal.get("suggested")
    if correction:
        domains = {CORRECTIONS[correction]} if correction in CORRECTIONS else set()
    folded = text.casefold()
    if keywords is None:
        keywords = _org_keywords(aliases)
    orgs = list(dict.fromkeys(name for key, name in keywords if key in folded))
    excluded = noise_reason(item, routine=routine)
    # 日报标题、旧的数据标签不能遮住另一条明确操作。预告、营销与人工纠偏仍单独判断。
    operation = evidence and evidence.credit and not evidence.rule and evidence.stage != "预告待核实"
    if NOISE.search(text) or (not operation and BULLETIN.search(text)):
        excluded = "例行公告、营销或数据简报"
    if item.get("subTopic") == "peer_data" and not operation:
        excluded = "同业数据"
    if signal.get("consensus") == "irrelevant":
        excluded = "多人反馈不相关"
    candidate = bool(evidence and domains and not excluded)
    action, stage, quote, detail = evidence[:4] if evidence else (None, "", "", False)
    if candidate:
        direct = [k for k, pattern in STEPS.items() if re.search(pattern, quote)]
        steps = direct + [k for k in steps if k not in direct]
    question = QUESTIONS.get(next(iter(steps), ""), "该能力在哪个版本首次披露？哪些场景可用？")
    if "margin" not in domains:
        question = "材料明确披露了哪些变化？"
    elif candidate and evidence.rule:
        question = "适用哪些客户和合约？生效日期、审批方式及存量过渡安排有何依据？"
    return {**item, "domains": [v for k, v in DOMAINS.items() if k in domains],
            "views": views, "stage": stage, "tech": tech, "steps": steps, "orgs": orgs,
            "action": action if candidate else None, "question": question,
            "provenance": evidence.provenance if candidate else "",
            "evidence": quote if candidate else "", "practice": bool(candidate and detail),
            "useful": signal.get("consensus") == "useful",
            "excluded": excluded if CHANGE.search(text) and domains else ""}


def briefing(rows):
    """按文章统计全部筛选结果，每个业务环节选一条不同的候选作为阅读起点。"""
    candidates = [r for r in rows if r["action"]]
    priority = sorted(candidates, key=lambda r: ("融资融券" not in r["domains"], not r["useful"],
                                                 not r["practice"], not r.get("selected")))
    highlights = []
    seen = set()
    for step in STEPS:
        for row in priority:
            if step in row["steps"] and row["id"] not in seen:
                seen.add(row["id"])
                highlights.append({"step": step, **{k: row[k] for k in (
                    "id", "title", "day", "source", "stage", "question", "summary",
                    "orgs", "domains", "steps", "tech", "views", "action", "evidence", "provenance", "practice")}})
                break
    return {
        "steps": Counter(step for r in candidates for step in r["steps"]),
        "stages": Counter(r["stage"] for r in candidates),
        "wealth": sum("财富管理" in r["domains"] for r in rows),
        "highlights": highlights,
    }


def _report_key(row):
    # 摘要短时不为每次检索重复规范化来源、标题等字段。
    text = row.get("summary") or ""
    if len(text) >= 60 and row.get("source") and len(re.sub(r"\s", "", text)) >= 60:
        source, title, summary = (" ".join((row.get(k) or "").split())
                                  for k in ("source", "title", "summary"))
        if source and title and summary != title:
            return (source, title, summary)
    return (row["id"],)


def _distinct_reports(rows):
    """仅在研究窗口内折叠同源同题且有足够相同正文摘要的记录。"""
    reports = {}
    for key, row in rows:
        # 保留精选、已获认可的记录，同等条件取最早一条，原稿及反馈不变。
        rank = (not row.get("selected"), not row["useful"], row["day"], row["publishedAt"], row["id"])
        if key not in reports or rank < reports[key][0]:
            reports[key] = (rank, row)
    return [row for _, row in reports.values()]


def normalized(text):
    return unicodedata.normalize("NFKC", text).casefold()


class PublicPool(list):
    """只用于已通过 review_item 的只读公开快照。刷新时整批替换，旧索引随之释放。"""

    @cached_property
    def classifications(self):
        return {}

    def window(self, start, today, to_date, *, include_collected=False):
        result = PublicPool()
        result.classifications = self.classifications
        for item in self:
            day = _report_day(item, to_date, include_collected)
            if day and start <= day <= today:
                result.append(item)
        return result


class DatedItem(dict):
    """保留筛选日期与来源，不改写公开池条目。"""

    __slots__ = ("day", "disclosed", "collected")

    def __init__(self, item, day, disclosed=True, collected=None):
        super().__init__(item)
        self.day = day
        self.disclosed = disclosed
        self.collected = collected


def _report_day(item, to_date, include_collected):
    # 仅对读为未披露材料优先采用明确收录日。原快照、其他菜单和索引仍沿用时间线。
    if isinstance(item, DatedItem):
        return item.collected if include_collected and not item.disclosed and item.collected else item.day
    if include_collected and not item.get("publishedAt"):
        return to_date(item.get("discoveredAt")) or to_date(item.get("timelineAt"))
    return to_date(item.get("publishedAt"))


def research_rows(pool, aliases, to_date, today, *, days, signals, selected=False, q="",
                  technology="", step="", cases=False, preserve_reports=False):
    """反馈按请求重读。索引只存不含反馈、个人信息或原文链接的分类结果。"""
    start = today - timedelta(days=days - 1) if days else None
    keywords = _org_keywords(aliases)
    terms = normalized(q).split()
    rows, seen = [], set()
    index = pool.classifications if isinstance(pool, PublicPool) else {}
    for item in pool:
        day = _report_day(item, to_date, preserve_reports)
        if not day or day > today or (start and day < start) or not item.get("id") or item["id"] in seen:
            continue
        signal = signal_for(item, signals or {})
        routine = item.get("noise") if isinstance(item, DatedItem) else routine_reason(item)
        if signal.get("consensus") == "irrelevant" or routine:
            continue
        seen.add(item["id"])
        if selected and not item.get("selected"):
            continue
        entry = index.get(id(item))
        if entry is None or entry[0] is not aliases:
            row = classify(item, aliases, routine="", keywords=keywords)
            row["day"] = day.isoformat()
            row["disclosed"] = getattr(item, "disclosed", True)
            search = normalized(" ".join([row["title"], row["summary"], row["source"],
                                          *map(str, row["tags"]), *row["orgs"]]))
            entry = (aliases, row, search, _report_key(row))
            # 只在首轮访问时建索引，控制单个 worker 的长期占用。
            if isinstance(item, DatedItem) and day == item.day and len(index) < 4096 and len(search) <= 2048:
                index[id(item)] = entry
        _, row, search, key = entry
        if any(term not in search for term in terms):
            continue
        if signal.get("suggested"):
            row = classify(item, aliases, signal, routine="", keywords=keywords)
            row["day"] = day.isoformat()
            row["disclosed"] = getattr(item, "disclosed", True)
        elif signal.get("consensus") == "useful":
            row = dict(row, useful=True)
        if technology and technology not in row["tech"]:
            continue
        if step and step not in row["steps"]:
            continue
        if cases and not row["action"]:
            continue
        if preserve_reports:
            # 对读在划分两期后才合并同文，保留每份材料各自的日期与入口。
            collected = getattr(item, "collected", None) or to_date(item.get("discoveredAt"))
            rows.append(dict(row, day=day.isoformat(), disclosed=getattr(item, "disclosed", bool(item.get("publishedAt"))),
                             collected=collected.isoformat() if collected and collected <= today else ""))
        else:
            rows.append((key, row))
    if preserve_reports:
        return rows
    return _distinct_reports(rows)


def research(pool, aliases, to_date, today, *, days, q, domain, technology, step, org, cases, page, view="", selected=False, signals=None):
    start = today - timedelta(days=days - 1)
    rows = research_rows(pool, aliases, to_date, today, days=days, signals=signals, selected=selected,
                         q=q, technology=technology, step=step, cases=cases)

    def matches(row):
        return (not domain or domain in row["domains"]) and (not view or view in row["views"])

    ranking = Counter(name for row in rows if matches(row) for name in row["orgs"])
    if org:
        rows = [r for r in rows if org in r["orgs"]]
    matrix = {v: {d: sum(v in r["views"] and d in r["domains"] for r in rows)
                  for d in DOMAINS.values()} for v in VIEWS}
    rows = [r for r in rows if matches(r)]
    rows.sort(key=lambda r: (r["day"], r["useful"], r["practice"], r["publishedAt"], r["id"]), reverse=True)
    # Count eligible articles before pagination. Each cross-tagged article can
    # appear in multiple cells, but counts only once per institution.
    activity = {}
    for row in rows:
        if "融资融券" not in row["domains"] or not row["action"] or not row["steps"]:
            continue
        for name in row["orgs"]:
            stats = activity.setdefault(name, dict(total=0, steps=Counter()))
            stats["total"] += 1
            stats["steps"].update(row["steps"])
    comparison = [dict(org=name, **stats) for name, stats in
                  sorted(activity.items(), key=lambda pair: (-pair[1]["total"], pair[0]))]
    size = 12
    pages = max(1, (len(rows) + size - 1) // size)
    page = min(page, pages)
    return {
        "comparison": comparison,
        "briefing": briefing(rows), "matrix": matrix, "from": start.isoformat(), "to": today.isoformat(), "total": len(rows),
        "margin": sum("融资融券" in r["domains"] for r in rows),
        "fintech": sum("金融科技" in r["domains"] for r in rows),
        "cases": sum(bool(r["action"]) for r in rows),
        "orgs": ranking.most_common(), "steps": list(STEPS), "technologies": list(TECH),
        "domains": list(DOMAINS.values()), "page": page, "pages": pages,
        "items": rows[(page - 1) * size:page * size],
    }


def institution_profile(items, aliases, to_date, today, scope, signals=None):
    """Summarize one topic before pagination. Never export feedback, URLs or private notes."""
    start = today - timedelta(days=29)
    groups = {"recent": [], "margin": [], "cases": [], "review": []}
    steps, reasons = Counter(), Counter()
    highlights = []
    keywords = _org_keywords(aliases)
    for item in items:
        day = to_date(item["publishedAt"])
        if not day or not start <= day <= today:
            continue
        groups["recent"].append(item)
        row = classify(item, aliases, signal_for(item, signals or {}), keywords=keywords)
        if "融资融券" in row["domains"]:
            groups["margin"].append(item)
        if row["action"]:
            groups["cases"].append(item)
            steps.update(row["steps"])
            if len(highlights) < 20:
                highlights.append({**{k: row[k] for k in ("id", "title", "source", "stage", "question", "steps", "domains")},
                                   "day": day.isoformat()})
        reason = row["excluded"] or noise_reason(item)
        if reason:
            reasons[reason] += 1
            groups["review"].append({**item, "reviewReason": reason})
    profile = {"from": start.isoformat(), "to": today.isoformat(),
               "counts": {"all": len(items), **{k: len(v) for k, v in groups.items()}},
               "steps": dict(steps.most_common()), "reasons": dict(reasons.most_common()),
               "highlights": highlights}
    return profile, items if scope == "all" else groups[scope]
