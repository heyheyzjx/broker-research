"""按北京日期或当前信源核对资讯积压。信源视图只用名称、编号和类型定位，不返回配置或错误原文。"""
from contextlib import closing
from datetime import date, datetime, timedelta, timezone

from app import wechat_pool
from app.feed_activity import ACTIVE_SQL, SCOPE_SQL

SPAN = 31
CN = timezone(timedelta(hours=8))
PUBLICATION = ("browseable", "search_only", "outside_pool", "unpublished")
BLOCKERS = ("unresolved", "not_found", "auth_error", "throttled", "connection", "bad_output", "other")
FETCH = ("not_feed", "feed_syntax", "fetch_denied", "fetch_network", "fetch_other")
ATTEMPTS = ("received", "request_failed", "request_unknown", "in_progress")
RECOVERY = {"recovered_visible": "browseable", "recovered_search": "search_only",
            "recovered_outside": "outside_pool"}
RECOVERY_DETAIL = ("recovered_selected", "recovered_blocked", "recovered_ineligible")
COMMON = ("arrived", *PUBLICATION, "failed_unpublished", *BLOCKERS, "fetch_ok", "fetch_failed", *FETCH)
COLUMNS = (*COMMON, "calls", *ATTEMPTS, *RECOVERY, "regular_verified", "regular_visible", *RECOVERY_DETAIL)
SOURCE_COLUMNS = (*COMMON, *RECOVERY, *RECOVERY_DETAIL)


def counts(values):
    """值均为上面定义的固定分类，不能接收请求参数。"""
    return ", ".join(f"count(*) FILTER (WHERE issue='{key}') AS {key}" for key in values)


# 分别聚合发起日和入库日，再按日历连接。任何一次模型重试或多次抓取都不会增加文章数。
# 错误原文只在数据库内部判断。看当前修订的未决回执，以免将曾出现 404 的未决稿误认为可重发。
# 补稿和普通请求都可能标为 live。只沿发布记录引用的分析编号核对正文修订和补稿标记。
_ANALYSIS = """r.service='llm' AND strpos(r.logical_key, ':' || 'history-d-v1')=0
    AND r.purpose IN ('prefilter_article','understand_article','structure_article','score_article','summarize_article')"""
# 同一篇的多个步骤只提供一份证据。没有历史标记也不够，须核对回执、实际末次请求和修订。
_REGULAR = f"""jsonb_typeof(n.output)='object' AND n.output->'history' IS NULL
         AND n.created_at<=now() AND EXISTS (
           SELECT 1 FROM receipts r JOIN receipt_attempts w
             ON w.receipt_id=r.id AND w.attempt=r.attempts
           WHERE r.id=ANY(n.receipt_ids) AND r.subject='article:'||a.id||'@'||a.revision
             AND r.status='completed' AND {_ANALYSIS}
             AND w.origin='live' AND w.service='llm' AND w.status='received'
             AND w.started_at>=a.created_at AND w.finished_at BETWEEN w.started_at AND n.created_at
         ) AS verified,"""


def _window(span, *, daily=False, one_day=False):
    """入库和抓取各自聚合。按日和按来源共享范围与分类，避免多次抓取放大入库数。"""
    def within(stamp):
        bounds = f"{stamp} BETWEEN (SELECT cutoff FROM window_start) AND now()"
        if one_day:
            bounds += f" AND {stamp} < (SELECT cutoff + interval '24 hours' FROM window_start)"
        return bounds

    return f"""
WITH active AS (
{ACTIVE_SQL}), scope AS (
{SCOPE_SQL}), window_start AS (
  SELECT ((now() AT TIME ZONE 'Asia/Shanghai')::date - {span - 1})::timestamp
          AT TIME ZONE 'Asia/Shanghai' AS cutoff
), articles_in_window AS {'MATERIALIZED' if daily else ''} (
  SELECT a.source_id, (a.created_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
         p.article_id IS NULL AS missing, p.listed, p.browse_ok, p.picked, p.eligible, n.relevance,
         n.output->'history'->>'scope'='daily-recovery' AS recovered,
         {_REGULAR if daily else ''}
         CASE
           WHEN a.processing_state IS DISTINCT FROM 'failed' OR p.article_id IS NOT NULL THEN NULL
           WHEN a.processing_error ~* 'outcome unknown|unknown outcome' OR EXISTS (
             SELECT 1 FROM receipts r WHERE r.subject='article:'||a.id||'@'||a.revision
               AND r.status IN ('pending','unknown')) THEN 'unresolved'
           WHEN a.processing_error ~* 'HTTP 404([^0-9]|$)' THEN 'not_found'
           WHEN a.processing_error ~* 'HTTP (401|403)([^0-9]|$)' THEN 'auth_error'
           WHEN a.processing_error ~* 'HTTP 429([^0-9]|$)' THEN 'throttled'
           WHEN a.processing_error ~* 'timeout|timed out|fetch failed|connect failed|socket|network' THEN 'connection'
           WHEN a.processing_error ~* 'unusable|finish_reason|invalid json|parse error' THEN 'bad_output'
           ELSE 'other' END AS issue
  FROM articles a JOIN active s ON a.source_id=s.id
    LEFT JOIN scope p ON p.article_id=a.id
    LEFT JOIN analyses n ON n.id=p.analysis_id AND n.article_id=a.id
                         AND n.input_revision=a.revision AND n.origin='model'
  WHERE {within('a.created_at')}
), fetch_window AS (
  SELECT f.id, f.source_id, f.started_at, (f.started_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
         CASE WHEN f.status='ok' THEN NULL
              WHEN f.error ~* 'captcha|challenge|blocked|forbidden|access denied|HTTP (401|403|429)([^0-9]|$)' THEN 'fetch_denied'
              WHEN f.error ~* 'not an RSS/Atom document' THEN 'not_feed'
              WHEN f.error ~* 'feed parse error' THEN 'feed_syntax'
              WHEN f.error ~* 'connect|fetch failed|network|tls|socket|time.?out|timed out' THEN 'fetch_network'
              ELSE 'fetch_other' END AS issue
  FROM fetch_runs f JOIN active s ON f.source_id=s.id
  WHERE {within('f.started_at')} AND f.status IN ('ok','failed')
)
"""


_ARRIVALS = f"""count(*) AS arrived,
         count(*) FILTER (WHERE listed AND browse_ok) AS browseable,
         count(*) FILTER (WHERE listed AND NOT browse_ok) AS search_only,
         count(*) FILTER (WHERE NOT missing AND listed IS NOT TRUE) AS outside_pool,
         count(*) FILTER (WHERE missing) AS unpublished,
         count(*) FILTER (WHERE recovered AND listed AND browse_ok) AS recovered_visible,
         count(*) FILTER (WHERE recovered AND listed AND NOT browse_ok) AS recovered_search,
         count(*) FILTER (WHERE recovered AND listed IS NOT TRUE) AS recovered_outside,
         count(*) FILTER (WHERE recovered AND listed AND browse_ok AND picked) AS recovered_selected,
         count(*) FILTER (WHERE recovered AND listed IS NOT TRUE AND relevance='block') AS recovered_blocked,
         count(*) FILTER (WHERE recovered AND listed IS NOT TRUE AND relevance='pass'
                          AND eligible IS FALSE) AS recovered_ineligible,
         count(issue) AS failed_unpublished, {counts(BLOCKERS)}"""
_FETCHES = f"""count(*) FILTER (WHERE issue IS NULL) AS fetch_ok, count(issue) AS fetch_failed,
         {counts(FETCH)}"""

SQL = _window(SPAN, daily=True) + f""", days AS (
  SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date - i AS day
  FROM generate_series(0, {SPAN - 1}) i
), arrival_day AS (
  SELECT day, {_ARRIVALS},
         count(*) FILTER (WHERE verified) AS regular_verified,
         count(*) FILTER (WHERE verified AND listed AND browse_ok) AS regular_visible
  FROM articles_in_window GROUP BY day
), fetch_day AS (
  SELECT day, {_FETCHES}
  FROM fetch_window GROUP BY day
), model_day AS (
  SELECT (a.started_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
         count(*) AS calls, count(*) FILTER (WHERE a.status='received') AS received,
         count(*) FILTER (WHERE a.status='failed') AS request_failed,
         count(*) FILTER (WHERE a.status='unknown') AS request_unknown,
         count(*) FILTER (WHERE a.status='pending') AS in_progress
  FROM receipt_attempts a JOIN receipts r ON r.id=a.receipt_id
  WHERE a.started_at BETWEEN (SELECT cutoff FROM window_start) AND now()
    AND a.origin='live' AND a.service='llm' AND {_ANALYSIS}
  GROUP BY 1
)
SELECT now() AS checked_at, day, {', '.join(f'coalesce({k},0) AS {k}' for k in COLUMNS)}
FROM days LEFT JOIN arrival_day USING (day) LEFT JOIN fetch_day USING (day)
          LEFT JOIN model_day USING (day)
ORDER BY day DESC
"""

# 只列已结束且有结果的抓取，按发起时间排列。同刻的两条以记录编号定序。
# 来源窗口不连接模型请求。重试数、跨来源归组都不能归成某一个来源的失败文章。
_SOURCES = f""", arrivals AS (
  SELECT source_id, {_ARRIVALS} FROM articles_in_window GROUP BY source_id
), fetches AS (
  SELECT source_id, {_FETCHES},
         max(started_at) AS last_at,
         max(started_at) FILTER (WHERE issue IS NULL) AS last_ok_at,
         (array_agg(coalesce(issue,'ok') ORDER BY started_at DESC, id DESC))[1] AS latest
  FROM fetch_window GROUP BY source_id
)
SELECT now() AS checked_at, a.id AS source_id, a.name, a.kind, f.last_at, f.last_ok_at, f.latest,
       {', '.join(f'coalesce({k},0) AS {k}' for k in SOURCE_COLUMNS)}
FROM (SELECT 1) clock LEFT JOIN active a ON true
LEFT JOIN arrivals ar ON ar.source_id=a.id
LEFT JOIN fetches f ON f.source_id=a.id
ORDER BY failed_unpublished DESC, fetch_failed DESC, a.name, a.id
"""
SOURCE_SQL = {span: _window(span) + _SOURCES for span in (7, 14, 31)}
DAY_SOURCES = {n: _window(n, one_day=True) + _SOURCES for n in range(1, SPAN + 1)}


def day_window(value):
    """只用日期选择固定查询，不向查询传浏览器参数。"""
    day = date.fromisoformat(value)
    span = (datetime.now(CN).date() - day).days + 1
    if value != day.isoformat() or span not in DAY_SOURCES:
        raise ValueError("outside feed calendar")
    return span, day


def _metrics(raw, columns):
    values = {key: raw[key] for key in columns}
    if any(type(n) is not int or n < 0 for n in values.values()):
        raise ValueError("invalid feed count")
    for total, parts in (("arrived", PUBLICATION), ("failed_unpublished", BLOCKERS),
                         ("fetch_failed", FETCH), ("calls", ATTEMPTS)):
        if total in values and values[total] != sum(values[k] for k in parts):
            raise ValueError("inconsistent feed split")
    if values["failed_unpublished"] > values["unpublished"]:
        raise ValueError("inconsistent feed backlog")
    if any(values[key] > values[total] for key, total in RECOVERY.items()):
        raise ValueError("inconsistent recovery subset")
    # 有发布记录但未展示也可能是延迟或撤回，不能把差额都归到筛选排除。
    if (values["recovered_selected"] > values["recovered_visible"] or
            values["recovered_blocked"] + values["recovered_ineligible"] > values["recovered_outside"]):
        raise ValueError("inconsistent recovery detail")
    if "regular_verified" in values:
        visible = values["regular_visible"]
        other = values["regular_verified"] - visible
        if (visible + values["recovered_visible"] > values["browseable"] or other < 0
                or other + values["recovered_search"] + values["recovered_outside"]
                > values["search_only"] + values["outside_pool"]):
            raise ValueError("inconsistent regular subset")
    return values


def source_report(span, *, day=None):
    if not wechat_pool.enabled():
        return None
    checked, out, seen = None, [], set()
    query = SOURCE_SQL[span] if day is None else DAY_SOURCES[span]
    with closing(wechat_pool.ledger_rows(query)) as rows:
        for record in rows:
            row = record._mapping
            checked = checked or row["checked_at"]
            if not isinstance(checked, datetime) or checked.utcoffset() is None or row["checked_at"] != checked:
                raise ValueError("inconsistent source snapshot")
            if day is not None and (checked.astimezone(CN).date() - day).days != span - 1:
                raise ValueError("inconsistent feed calendar")
            source = row["source_id"]
            if source is None:  # No active sources. The left join still supplies database time.
                if out or next(rows, None) is not None:
                    raise ValueError("inconsistent empty source list")
                break
            if source in seen or any(not isinstance(row[k], str) for k in ("source_id", "name", "kind")):
                raise ValueError("invalid feed source")
            seen.add(source)
            values = _metrics(row, SOURCE_COLUMNS)
            last, ok, latest = row["last_at"], row["last_ok_at"], row["latest"]
            for stamp in (last, ok):
                if stamp is not None and (not isinstance(stamp, datetime) or stamp.utcoffset() is None or stamp > checked):
                    raise ValueError("invalid feed clock")
                if day is not None and stamp is not None and stamp.astimezone(CN).date() != day:
                    raise ValueError("wrong source day")
            if (latest not in (None, "ok", *FETCH) or (last is None) != (latest is None)
                    or bool(values["fetch_ok"]) != (ok is not None)
                    or bool(values["fetch_ok"] + values["fetch_failed"]) != (last is not None)
                    or (ok is not None and ok > last) or (latest == "ok" and last != ok)
                    or (latest in FETCH and not values[latest])):
                raise ValueError("inconsistent fetch result")
            out.append({"id": source, "name": row["name"], "kind": row["kind"], "last_at": last,
                        "last_ok_at": ok, "latest": latest, **values})
    if not checked:
        raise ValueError("missing source clock")
    if day is not None:
        return {"checked_at": checked, "span": 1, "day": day.isoformat(), "sources": out}
    return {"checked_at": checked, "span": span, "sources": out}


def report():
    if not wechat_pool.enabled():
        return None
    checked, out = None, []
    available = 0
    with closing(wechat_pool.ledger_rows(SQL)) as rows:
        for record in rows:
            raw = record._mapping
            checked = checked or raw["checked_at"]
            day = raw["day"]
            if (not isinstance(checked, datetime) or checked.utcoffset() is None or raw["checked_at"] != checked
                    or type(day) is not date or day != checked.astimezone(CN).date() - timedelta(days=len(out))):
                raise ValueError("inconsistent feed calendar")
            values = _metrics(raw, COLUMNS)
            # 结果按入库日倒序。入库后的请求可跨日，只有同日或之后的返回能支持该日的稿件。
            available += values["received"] - values["regular_verified"]
            if available < 0:
                raise ValueError("insufficient live responses")
            out.append({"day": day.isoformat(), **values})
    if len(out) != SPAN:
        raise ValueError("incomplete calendar")
    return {"checked_at": checked, "days": out}
