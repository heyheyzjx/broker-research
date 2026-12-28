"""事件追踪：基于 AIHOT story 的行业级事件聚合（后验视角）。

AIHOT 的 story 已做了事实归并、综述生成和热度计算；本模块在其上：
1. 只取"有后续"的 story（多源/多进展）作为候选——事件是后验聚合的，单篇报道不成事件；
2. 识别行业级主事件（监管规则、行业大事、市场级变化），吸收同窗口内其他 story 的"机构落地"；
3. 跟进窗口：正文有生效日 → 生效日 + 7 天；无时间线 → 首篇报道 + 14 天。
"""
import logging
import re
from datetime import datetime, timedelta

from app.aihot_client import get_json

logger = logging.getLogger(__name__)

# 行业级主事件的信号：标题/综述命中即视为候选主事件
INDUSTRY_SIGNALS = (
    "交易所", "证监会", "央行", "国务院", "国常会", "财政部", "协会", "登记结算",
    "下调", "上调", "调整", "新规", "通知", "办法", "规则", "实施", "生效",
    "合并", "重组", "成立", "联盟", " launches", "发布",
)
# 非事件类内容：获奖、备案、栏目介绍等
NON_EVENT_RE = re.compile(
    r"ICP备|公网安备|备案|增值电信|获奖|荣获|大奖|一等奖|金理财|金牛奖|君鼎奖|"
    r"资产管理业务拥有|完整的产品线|查看详情|客服|热线")

# 机构落地：券商/机构名（用于把跟进公告归到主事件下）
BROKER_RE = re.compile(
    r"(中信证券|华泰证券|国泰海通|国泰君安|海通证券|广发证券|招商证券|中国银河|中信建投|"
    r"申万宏源|国信证券|东方财富|东方证券|中泰证券|长江证券|方正证券|兴业证券|光大证券|"
    r"东吴证券|浙商证券|国金证券|财通证券|华西证券|西部证券|国元证券|华安证券|中银证券|"
    r"南京证券|华创证券|第一创业|西南证券|国联民生|国都证券|甬兴证券|华宝证券|平安证券|"
    r"民生证券|华龙证券|红塔证券|长城证券|太平洋证券|首创证券|信达证券|东兴证券|山西证券|"
    r"天风证券|中原证券|华林证券|财达证券|华鑫证券|国盛证券|江海证券|湘财证券|东莞证券|英大证券)")

# 生效日表述：自 X 年 X 月 X 日起实施 / 生效
_EFFECTIVE_RE = re.compile(
    r"自?\s*(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*起(?:起)?(?:实施|生效|执行|调整)")


def _parse_dt(value):
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return dt.replace(tzinfo=None) if dt.tzinfo else dt
    except (TypeError, ValueError):
        return None


def _effective_date(text):
    """从正文抽取生效日；无则 None。"""
    if not text:
        return None
    m = _EFFECTIVE_RE.search(text)
    if not m:
        return None
    try:
        return datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def _window_end(story):
    """跟进窗口终点：生效日 + 7 天，否则首篇报道 + 14 天。"""
    text = (story.get("digest") or "") + " " + (story.get("summary") or "")
    eff = _effective_date(text)
    if eff:
        return eff + timedelta(days=7), eff
    first = _parse_dt(story.get("firstReportAt"))
    if first:
        return first + timedelta(days=14), None
    return None, None


def _is_industry_event(story):
    """行业级主事件：命中行业信号且不是非事件内容，且有多篇报道/多进展。"""
    title = story.get("title") or ""
    digest = story.get("digest") or ""
    if NON_EVENT_RE.search(title):
        return False
    if (story.get("reportCount") or 0) < 2 and not (story.get("developments") or []):
        return False
    hay = title + " " + digest[:200]
    return any(sig in hay for sig in INDUSTRY_SIGNALS)


def _brokers_in(text):
    return sorted(set(BROKER_RE.findall(text or "")))


def _load_story(public_id):
    try:
        return get_json(f"/api/site/stories/{public_id}")
    except Exception as e:
        logger.warning("story %s 读取失败: %s", public_id, e)
        return None


def _story_card(story, followers=None, effective=None, window_end=None):
    """story → 事件卡片。latestReport 缺失时回退到时间线最后一条。"""
    tl = story.get("timeline") or []
    followers = followers or []
    latest_report = story.get("latestReport") or {}
    latest = {
        "title": latest_report.get("title") or (tl[-1].get("title") if tl else None),
        "source": latest_report.get("source") or ((tl[-1].get("source") or {}).get("name") if tl else None),
        "at": latest_report.get("publishedAt") or (tl[-1].get("publishedAt") if tl else None),
    }
    # 机构落地：从 developments 的非主事实 + 被吸附的 follower story 中提取
    dev_titles = [d.get("title") or "" for d in (story.get("developments") or [])]
    brokers = set()
    for t in dev_titles:
        brokers.update(_brokers_in(t))
    for f in followers:
        brokers.update(f.get("brokers") or [])
    return {
        "public_id": story.get("publicId"),
        "title": story.get("title"),
        "digest": story.get("digest"),
        "report_count": story.get("reportCount") or len(tl),
        "source_count": story.get("sourceCount") or len({(x.get("source") or {}).get("name") for x in tl}),
        "first_at": story.get("firstReportAt"),
        "latest_at": story.get("latestAt"),
        "effective_at": effective.isoformat() if effective else None,
        "window_end": window_end.isoformat() if window_end else None,
        "brokers": sorted(brokers),
        "followers": followers,
        "latest": latest,
        "timeline": [{
            "id": x.get("id"),
            "title": x.get("title"),
            "summary": x.get("summary"),
            "source": (x.get("source") or {}).get("name"),
            "first_party": (x.get("source") or {}).get("firstParty"),
            "published_at": x.get("publishedAt"),
            "selected": x.get("selected"),
        } for x in tl],
        "heat": story.get("heat"),
    }


def _candidate_stories(days=30):
    """候选 story：AIHOT 热点榜 + AIHOT 库内近期有报道的 story（直接查库最完整）。"""
    seen = set()
    out = []
    try:
        hot = get_json("/api/site/hot")
        for e in hot.get("entries") or []:
            s = e.get("story") or {}
            pid = s.get("publicId")
            if pid and pid not in seen:
                seen.add(pid)
                out.append(pid)
    except Exception as e:
        logger.warning("hot 读取失败: %s", e)
    return out


def _recent_story_ids(days=30, min_reports=2):
    """直接查 AIHOT 库：近 N 天、报道数达标且未合并的 story。"""
    import re as _re
    from app.deps import create_engine, sessionmaker
    import os
    url = os.getenv("AIHOT_DATABASE_URL") or ""
    if not url:
        # 部署约定：AIHOT 库与主库同实例，库名 aihot_backend；把主库连接串中的库名替换
        url = os.getenv("DATABASE_URL") or ""
        if not url:
            return []
        url = _re.sub(r"/([^/?]+)(\?|$)", r"/aihot_backend\2", url)
    from sqlalchemy import create_engine, text
    engine = create_engine(url)
    try:
        with engine.connect() as conn:
            rows = conn.execute(text(
                "SELECT public_id FROM stories "
                "WHERE merged_into IS NULL AND latest_at > now() - make_interval(days => :days) "
                "AND (SELECT count(*) FROM fact_articles fa JOIN facts f ON f.id=fa.fact_id WHERE f.story_id=stories.id) >= :min_reports "
                "ORDER BY latest_at DESC LIMIT 200"
            ), {"days": days, "min_reports": min_reports})
            return [r[0] for r in rows]
    except Exception as e:
        logger.warning("AIHOT story 查询失败: %s", e)
        return []
    finally:
        engine.dispose()


def build_events(days=30, top=8):
    """构建事件追踪列表：主事件 + 吸附的机构落地。"""
    ids = _candidate_stories(days)
    for pid in _recent_story_ids(days):
        if pid not in ids:
            ids.append(pid)
    stories = []
    for pid in ids:
        s = _load_story(pid)
        if s:
            stories.append(s)
    if not stories:
        return {"days": days, "total": 0, "events": []}

    # 分主事件 / 候选跟进
    mains, others = [], []
    for s in stories:
        (mains if _is_industry_event(s) else others).append(s)

    # 主事件去重：先按标题去重（hot 榜与库查询可能重复），再按报道数排序
    dedup_mains = {}
    for s in mains:
        pid = s.get("publicId")
        title = s.get("title") or ""
        key = pid or title
        if key not in dedup_mains or (s.get("reportCount") or 0) > (dedup_mains[key].get("reportCount") or 0):
            dedup_mains[key] = s
    mains = list(dedup_mains.values())
    mains.sort(key=lambda s: -(s.get("reportCount") or 0))

    # 吸附跟进：其他 story 落在主事件窗口内且提及主事件关键词 → 作为 follower
    used = set()
    events = []
    for m in mains:
        if m.get("publicId") in used:
            continue
        wend, eff = _window_end(m)
        m_title = m.get("title") or ""
        # 主事件关键词：取标题中的核心名词（去掉机构名）；要求 >=2 个词命中，避免误吸
        kws = [k for k in re.split(r"[，。、：:；;！？\s]+", m_title) if len(k) >= 3 and not BROKER_RE.search(k)]
        followers = []
        for o in others:
            if o.get("publicId") in used or o.get("publicId") == m.get("publicId"):
                continue
            o_first = _parse_dt(o.get("firstReportAt"))
            if wend and o_first and o_first > wend:
                continue
            o_text = (o.get("title") or "") + " " + (o.get("digest") or "")[:300]
            hits = [k for k in kws if k in o_text]
            # 至少 2 个主事件关键词命中，或明确提及生效规则关键词组合
            if len(hits) >= 2:
                followers.append({
                    "public_id": o.get("publicId"),
                    "title": o.get("title"),
                    "brokers": _brokers_in(o.get("title") or ""),
                    "report_count": o.get("reportCount"),
                    "latest_at": o.get("latestAt"),
                })
                used.add(o.get("publicId"))
        events.append(_story_card(m, followers, eff, wend))

    # 未被吸收的其他 story，若报道数 >= 2 且标题唯一，也作为独立事件
    seen_titles = set()
    for e in events:
        seen_titles.add(e["title"])
    for o in others:
        if o.get("publicId") in used:
            continue
        if (o.get("reportCount") or 0) >= 2 and not NON_EVENT_RE.search(o.get("title") or ""):
            if o.get("title") in seen_titles:
                continue
            seen_titles.add(o.get("title"))
            wend, eff = _window_end(o)
            events.append(_story_card(o, [], eff, wend))

    # 排序：报道数 + 机构落地数
    events.sort(key=lambda e: -(e["report_count"] + 2 * len(e["followers"])))
    return {"days": days, "total": len(events), "events": events[:top]}
