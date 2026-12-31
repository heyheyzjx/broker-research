"""按北京时间追查资讯积压。仅查询固定的聚合数，不返回响应正文、账号或信源地址。"""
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
COLUMNS = ("arrived", *PUBLICATION, "failed_unpublished", *BLOCKERS, "fetch_ok", "fetch_failed",
           *FETCH, "calls", *ATTEMPTS, *RECOVERY)


def counts(values):
    """值均为上面定义的固定分类，不能接收请求参数。"""
    return ", ".join(f"count(*) FILTER (WHERE issue='{key}') AS {key}" for key in values)


# 分别聚合发起日和入库日，再按日历连接。任何一次模型重试或多次抓取都不会增加文章数。
# 错误原文只在数据库内部判断。看当前修订的未决回执，以免将曾出现 404 的未决稿误认为可重发。
# 补稿和普通请求都可能标为 live。只沿发布记录引用的分析编号核对正文修订和补稿标记。
SQL = f"""
WITH active AS (
{ACTIVE_SQL}), scope AS (
{SCOPE_SQL}), window_start AS (
  SELECT ((now() AT TIME ZONE 'Asia/Shanghai')::date - {SPAN - 1})::timestamp
          AT TIME ZONE 'Asia/Shanghai' AS cutoff
), days AS (
  SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date - i AS day
  FROM generate_series(0, {SPAN - 1}) i
), articles_in_window AS (
  SELECT (a.created_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
         p.article_id IS NULL AS missing, p.listed, p.browse_ok,
         n.output->'history'->>'scope'='daily-recovery' AS recovered,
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
  WHERE a.created_at BETWEEN (SELECT cutoff FROM window_start) AND now()
), arrival_day AS (
  SELECT day, count(*) AS arrived,
         count(*) FILTER (WHERE listed AND browse_ok) AS browseable,
         count(*) FILTER (WHERE listed AND NOT browse_ok) AS search_only,
         count(*) FILTER (WHERE NOT missing AND listed IS NOT TRUE) AS outside_pool,
         count(*) FILTER (WHERE missing) AS unpublished,
         count(*) FILTER (WHERE recovered AND listed AND browse_ok) AS recovered_visible,
         count(*) FILTER (WHERE recovered AND listed AND NOT browse_ok) AS recovered_search,
         count(*) FILTER (WHERE recovered AND listed IS NOT TRUE) AS recovered_outside,
         count(issue) AS failed_unpublished, {counts(BLOCKERS)}
  FROM articles_in_window GROUP BY day
), fetch_window AS (
  SELECT (f.started_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
         CASE WHEN f.status='ok' THEN NULL
              WHEN f.error ~* 'captcha|challenge|blocked|forbidden|access denied|HTTP (401|403|429)([^0-9]|$)' THEN 'fetch_denied'
              WHEN f.error ~* 'not an RSS/Atom document' THEN 'not_feed'
              WHEN f.error ~* 'feed parse error' THEN 'feed_syntax'
              WHEN f.error ~* 'connect|fetch failed|network|tls|socket|time.?out|timed out' THEN 'fetch_network'
              ELSE 'fetch_other' END AS issue
  FROM fetch_runs f JOIN active s ON f.source_id=s.id
  WHERE f.started_at BETWEEN (SELECT cutoff FROM window_start) AND now() AND f.status IN ('ok','failed')
), fetch_day AS (
  SELECT day, count(*) FILTER (WHERE issue IS NULL) AS fetch_ok, count(issue) AS fetch_failed,
         {counts(FETCH)}
  FROM fetch_window GROUP BY day
), model_day AS (
  SELECT (a.started_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
         count(*) AS calls, count(*) FILTER (WHERE a.status='received') AS received,
         count(*) FILTER (WHERE a.status='failed') AS request_failed,
         count(*) FILTER (WHERE a.status='unknown') AS request_unknown,
         count(*) FILTER (WHERE a.status='pending') AS in_progress
  FROM receipt_attempts a JOIN receipts r ON r.id=a.receipt_id
  WHERE a.started_at BETWEEN (SELECT cutoff FROM window_start) AND now()
    AND a.origin='live' AND a.service='llm' AND r.service='llm'
    AND strpos(r.logical_key, ':' || 'history-d-v1')=0
    AND r.purpose IN ('prefilter_article','understand_article','structure_article','score_article','summarize_article')
  GROUP BY 1
)
SELECT now() AS checked_at, day, {', '.join(f'coalesce({k},0) AS {k}' for k in COLUMNS)}
FROM days LEFT JOIN arrival_day USING (day) LEFT JOIN fetch_day USING (day)
          LEFT JOIN model_day USING (day)
ORDER BY day DESC
"""


def report():
    if not wechat_pool.enabled():
        return None
    checked, out = None, []
    with closing(wechat_pool.ledger_rows(SQL)) as rows:
        for record in rows:
            raw = record._mapping
            checked = checked or raw["checked_at"]
            day = raw["day"]
            if (not isinstance(checked, datetime) or checked.utcoffset() is None or raw["checked_at"] != checked
                    or type(day) is not date or day != checked.astimezone(CN).date() - timedelta(days=len(out))):
                raise ValueError("inconsistent feed calendar")
            values = {key: raw[key] for key in COLUMNS}
            if any(type(n) is not int or n < 0 for n in values.values()):
                raise ValueError("invalid feed count")
            for total, parts in (("arrived", PUBLICATION), ("failed_unpublished", BLOCKERS),
                                 ("fetch_failed", FETCH), ("calls", ATTEMPTS)):
                if values[total] != sum(values[k] for k in parts):
                    raise ValueError("inconsistent feed split")
            if values["failed_unpublished"] > values["unpublished"]:
                raise ValueError("inconsistent feed backlog")
            if any(values[key] > values[total] for key, total in RECOVERY.items()):
                raise ValueError("inconsistent recovery subset")
            out.append({"day": day.isoformat(), **values})
    if len(out) != SPAN:
        raise ValueError("incomplete calendar")
    return {"checked_at": checked, "days": out}
