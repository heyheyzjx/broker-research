"""仅供管理员按需核对本地已采到的公众号稿，不访问微信，不推送到公开专题。"""
from contextlib import closing
from datetime import datetime, timezone
import re

from app import wechat_pool
from app.series_index import coverage

# 与 AIHOT 的 listedCondition / browsedCondition 口径一致。原文限制是单独一项。
SERIES_SQL = """
WITH channels AS (
    SELECT dense_rank() OVER (ORDER BY id) AS source_no, id, name, enabled, tags
    FROM sources
    WHERE participation_mode='editorial' AND id NOT LIKE 'app-%'
)
SELECT s.source_no,s.name,s.enabled,a.title,p.title AS display_title,
       CASE WHEN a.body_status='ok' THEN coalesce(a.body_text,'') ~ '[^[:space:]]' ELSE false END AS body_ready,
       CASE WHEN p.article_id IS NULL THEN '无发布记录'
            WHEN p.visibility IS DISTINCT FROM 'public' THEN '未公开'
            WHEN p.eligible IS NOT TRUE THEN '未满足入池条件'
            WHEN p.selected AND (p.visible_after IS NULL OR p.visible_after>now()) THEN '未到展示时间'
            ELSE '状态待核对' END AS unlisted_state,
       p.visibility='public' AND p.eligible AND (NOT p.selected OR p.visible_after<=now()) AS listed,
       p.selected,p.suppress_original,
       coalesce(s.tags @> ARRAY['公众号']::text[],false) OR p.score IS NULL OR p.score>=38 AS browse_ok
FROM channels s JOIN articles a ON a.source_id=s.id
LEFT JOIN publications p ON p.article_id=a.id AND p.source_id=s.id
WHERE a.url ~* '^https?://mp[.]weixin[.]qq[.]com/s[/?]'
"""

NAME = re.compile(r"[\w\u3400-\u9fff ·（）()【】.、-]{1,80}")


def summarize(rows):
    paused = set()

    def safe():
        for row in rows:
            item = dict(row._mapping)
            name = item["name"].strip()
            if not item.pop("enabled"):
                paused.add(item["source_no"])
            item["name"] = name if NAME.fullmatch(name) else "名称待核对"
            yield item

    result = coverage(safe())
    for group in result["栏目"] + result["未识别出栏目的信源"]:
        group["已暂停"] = group["本次信源序号"] in paused
    result["核对时间"] = datetime.now(timezone.utc).isoformat()
    return result


def snapshot():
    if not wechat_pool.enabled():
        return None
    with closing(wechat_pool.ledger_rows(SERIES_SQL)) as rows:
        return summarize(rows)
