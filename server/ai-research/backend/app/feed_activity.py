"""管理员按需核对全部动态。一次只读快照，只返回计数、时间和固定提示。"""
from contextlib import closing
from datetime import timedelta

from app import wechat_pool


# 采集、处理与展示各有自己的时钟。调度每分钟一次，待处理扫描每五分钟一次。
# 比照采集端 publication/scope.ts 的 listedCondition、browsedCondition 与 selectedCondition。
# 浏览下限与 industry/selection.ts 及 series_coverage.py 一致。关键词搜索不使用浏览下限。
ACTIVE_SQL = """  SELECT id, name, kind, next_fetch_at FROM sources
  WHERE enabled AND participation_mode='editorial' AND id NOT LIKE 'app-%'
"""
SCOPE_SQL = """  SELECT p.article_id, p.analysis_id, p.timeline_at, p.eligible,
         CASE WHEN p.url ~* '^https?://mp[.]weixin[.]qq[.]com/'
              THEN coalesce(p.published_at, p.timeline_at) ELSE p.timeline_at END AS card_at,
         p.visibility='public' AND p.selected AND p.visible_after<=now() AS picked,
         p.visibility='public' AND p.eligible AND (NOT p.selected OR p.visible_after<=now()) AS listed,
         coalesce(s.tags @> ARRAY['公众号']::text[],false) OR p.score IS NULL OR p.score>=38 AS browse_ok
  FROM publications p LEFT JOIN sources s ON s.id=p.source_id
"""

ACTIVITY_SQL = f"""
WITH active AS (
{ACTIVE_SQL}), jobs AS (
  SELECT max(started_at) FILTER (WHERE job='sources.schedule') AS dispatch_at,
         max(finished_at) FILTER (WHERE job='sources.schedule' AND status='ok') AS dispatch_ok,
         max(finished_at) FILTER (WHERE job='content.sweep' AND status='ok') AS sweep_ok,
         count(*) FILTER (WHERE job='sources.schedule' AND status='failed'
                            AND started_at >= now()-interval '1 hour') AS dispatch_failures
  FROM job_runs WHERE job IN ('sources.schedule','content.sweep')
), sources_now AS (
  SELECT count(*) AS sources,
         count(*) FILTER (WHERE kind IN ('rss','web_list','json_list','x_search')
                           AND next_fetch_at < now()-interval '15 minutes') AS overdue
  FROM active
), fetches AS (
  SELECT max(f.started_at) AS fetch_at,
         max(f.finished_at) FILTER (WHERE f.status='ok') AS fetched_ok,
         count(*) FILTER (WHERE f.status='ok' AND f.started_at>=now()-interval '24 hours') AS successes,
         count(*) FILTER (WHERE f.status='failed' AND f.started_at>=now()-interval '24 hours') AS failures,
         count(DISTINCT f.source_id) FILTER (WHERE f.status='ok'
                  AND f.started_at>=now()-interval '24 hours') AS fetched_sources
  FROM fetch_runs f JOIN active s ON s.id=f.source_id
), arrivals AS (
  SELECT a.id, a.processing_state, a.created_at
  FROM articles a JOIN active s ON a.source_id=s.id
), scope AS (
{SCOPE_SQL}), recent AS (
  SELECT count(*) AS arrived,
         count(*) FILTER (WHERE a.processing_state='new') AS waiting,
         count(*) FILTER (WHERE a.processing_state='failed') AS failed,
         count(*) FILTER (WHERE p.article_id IS NULL) AS unpublished,
         count(*) FILTER (WHERE p.article_id IS NOT NULL AND p.listed IS NOT TRUE) AS outside_pool,
         count(*) FILTER (WHERE p.listed AND NOT p.browse_ok) AS search_only,
         count(*) FILTER (WHERE p.listed AND p.browse_ok) AS browseable
  FROM arrivals a LEFT JOIN scope p ON p.article_id=a.id
  WHERE a.created_at>=now()-interval '24 hours'
), feed AS (
  SELECT (SELECT card_at FROM scope WHERE listed AND browse_ok
          ORDER BY timeline_at DESC, article_id DESC LIMIT 1) AS first_card_at,
         max(timeline_at) FILTER (WHERE listed AND browse_ok) AS browse_at,
         max(timeline_at) FILTER (WHERE picked) AS selected_at
  FROM scope
)
SELECT now() AS checked_at, (SELECT max(created_at) FROM arrivals) AS arrival_at,
       jobs.*, sources_now.*, fetches.*, recent.*, feed.*
FROM jobs CROSS JOIN sources_now CROSS JOIN fetches CROSS JOIN recent CROSS JOIN feed
"""

TIMES = ("checked_at", "dispatch_at", "dispatch_ok", "sweep_ok", "fetch_at", "fetched_ok",
         "arrival_at", "first_card_at", "browse_at", "selected_at")
COUNTS = ("dispatch_failures", "sources", "overdue", "successes", "failures", "fetched_sources",
          "arrived", "waiting", "failed", "unpublished", "outside_pool", "search_only", "browseable")


def observations(row):
    now = row["checked_at"]
    notes = []

    def old(key, minutes):
        return row[key] is None or now - row[key] > timedelta(minutes=minutes)

    if any(row[k] and row[k] > now + timedelta(minutes=5) for k in TIMES):
        notes.append("发现晚于检查时间的记录，请核对站点时钟和稿件日期。")
    if not row["sources"]:
        notes.append("没有启用的资讯信源，请在信源管理检查参与方式和启用状态。")
    elif old("dispatch_ok", 15):
        notes.append("近 15 分钟没有成功的采集调度记录，请检查采集进程、采集开关和调度队列。")
    if row["overdue"]:
        notes.append("有信源超过计划时间 15 分钟仍未更新调度时间，请检查队列和信源状态。")
    if row["failures"] and not row["successes"]:
        notes.append("近 24 小时有抓取失败，未见成功抓取，请看信源管理的采集记录。")
    elif row["successes"] and not row["arrived"]:
        notes.append("近 24 小时有成功抓取，但没有新增稿件。请核对上游是否更新以及采集去重。")
    elif row["sources"] and not row["successes"]:
        notes.append("近 24 小时未见成功抓取，请核对采集周期和队列。")
    if old("sweep_ok", 20):
        notes.append("近 20 分钟没有成功的待处理扫描记录，请检查处理进程。")
    if row["failed"] or row["waiting"]:
        notes.append("新稿中有处理失败或待处理的记录，可继续检查内容处理任务与模型回执。")
    if row["first_card_at"] and row["first_card_at"] != row["browse_at"]:
        notes.append("首条公众号稿显示原文发布时间，与排序时间不同。")
    if row["arrived"] and not row["browseable"]:
        notes.append("新稿尚未出现在默认列表，请核对发布、入池与分数门槛。")
    elif row["browseable"] and old("browse_at", 1440):
        notes.append("有新入库的可见稿，但列表日期较早，可能补入了旧稿。")
    elif not old("browse_at", 1440):
        notes.append("默认列表的首条排序时间在近 24 小时内。可清空筛选并按时间核对首条原稿日期。")
    else:
        notes.append("默认列表首条排序时间不在近 24 小时内，单凭列表不能判定采集已停。")
    return notes


def snapshot():
    if not wechat_pool.enabled():
        return None
    with closing(wechat_pool.ledger_rows(ACTIVITY_SQL)) as rows:
        record = next(rows, None)
        if record is None:
            return None
        row = record._mapping
        return {**{key: row[key] for key in TIMES + COUNTS}, "notes": observations(row)}
