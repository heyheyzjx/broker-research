// Private fixed-window projection. No queue access, article text, links, request payloads or settings.
import { sql } from "../db.ts";

const cutoff = new Date("2026-12-23T00:00:00.000Z");
const report = "history-d-v1";

type SourceSlice = {
  slot: number; name: string; kind: string; route: string; count: number; focus: number;
  title: number; excerpt: number; material: number;
};

// Source names are visible to administrators. Do not export a URL or pasted credentials as a name.
function label(raw: string) {
  const clean = raw.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();
  return /^[\p{L}\p{N} ·（）()【】_.、-]{1,80}$/u.test(clean) && !/[A-Za-z0-9_-]{24}/.test(clean)
    && !/\.[a-z]{2,}(?:\b|$)/i.test(clean) ? clean : "待核对信源";
}

export async function historyCoverage() {
  return sql.begin("isolation level repeatable read read only", async tx => {
    await tx`SET LOCAL statement_timeout='6s'`;
    // Keep the window, current revision and protection checks aligned with history-worker.inventory.
    // Choose one status per article. A protected article with an earlier decision stays protected.
    const slices = await tx<(SourceSlice & {pool: number; picked: number; grouping: number})[]>`
      WITH cases AS (
        SELECT a.source_id, s.name,
          CASE WHEN s.kind='rss' AND a.url ~* '^https?://mp[.]weixin[.]qq[.]com/s[/?]' THEN 'wechat'
               WHEN s.kind='rss' THEN 'rss' WHEN s.kind='web_list' THEN 'web' ELSE 'other' END AS kind,
          CASE WHEN a.x_post IS NOT NULL OR a.x_article IS NOT NULL OR nullif(btrim(a.body_text),'') IS NOT NULL THEN 'material'
               WHEN nullif(btrim(a.excerpt),'') IS NOT NULL THEN 'excerpt' ELSE 'title' END AS level,
          a.title ~* '两融|融资融券|担保品|信用账户|合约展期|融券|融资买入|维保比例|(^|[^a-z])app([^a-z]|$)|手机端|条件单|网格交易' AS focus,
          s.participation_mode<>'editorial' OR eo.article_id IS NOT NULL OR go.article_id IS NOT NULL
            OR coalesce(p.visibility<>'public' OR p.suppress_original,false)
            OR coalesce(p.selected AND p.visible_after>now(),false) AS protected,
          coalesce(an.output->'history'->>'version' = ${report}, false) AS done,
          coalesce(p.eligible,false) AS eligible,coalesce(p.selected,false) AS picked, a.grouping_status,
          (a.processing_state='new' AND a.processing_queued_at IS NOT NULL OR a.processing_attempt_tag IS NOT NULL) AS busy,
          s.enabled, nullif(btrim(s.config->>'feedUrl'),'') IS NOT NULL AS feed,
          nullif(btrim(a.body_html),'') IS NOT NULL AS html, a.body_status,
          a.url ~* '[.](pdf|docx?|xlsx?|pptx?|zip)([?#]|$)' AS attachment,
          a.url ~* '^https://' AND a.url !~* '^https://mp[.]weixin[.]qq[.]com/'
            AND NOT (s.tags @> ARRAY['公众号']::text[]) AS webpage
        FROM articles a JOIN sources s ON s.id=a.source_id
        LEFT JOIN publications p ON p.article_id=a.id
        LEFT JOIN editorial_overrides eo ON eo.article_id=a.id
        LEFT JOIN grouping_overrides go ON go.article_id=a.id
        LEFT JOIN LATERAL (SELECT output FROM analyses WHERE article_id=a.id AND input_revision=a.revision
                           ORDER BY id DESC LIMIT 1) an ON true
        WHERE a.discovered_at<${cutoff} AND a.created_at<${cutoff} AND s.id NOT LIKE 'app-%'
      ), marked AS (
        SELECT *,CASE WHEN protected THEN 'protected' WHEN done THEN 'done'
          WHEN eligible OR picked THEN 'listed' WHEN busy THEN 'busy' WHEN NOT enabled THEN 'paused'
          WHEN level='material' THEN 'analysis' WHEN html THEN 'html'
          WHEN kind='wechat' AND feed AND body_status='pending' THEN 'feed'
          WHEN kind IN ('web','rss') AND attachment THEN 'document'
          WHEN kind IN ('web','rss') AND webpage AND body_status='unconfirmed' THEN 'page'
          ELSE 'review' END AS route FROM cases
      )
      SELECT dense_rank() OVER(ORDER BY source_id)::int AS slot, name, kind, route,
        count(*)::int AS count, count(*) FILTER (WHERE focus)::int AS focus,
        count(*) FILTER (WHERE level='title')::int AS title,
        count(*) FILTER (WHERE level='excerpt')::int AS excerpt,
        count(*) FILTER (WHERE level='material')::int AS material,
        count(*) FILTER (WHERE eligible)::int AS pool,
        count(*) FILTER (WHERE picked)::int AS picked,
        count(*) FILTER (WHERE eligible AND grouping_status<>'complete')::int AS grouping
      FROM marked GROUP BY source_id,name,kind,route ORDER BY source_id,kind,route`;
    const result = { total: 0, protected: 0, done: 0, pending: 0, pool: 0, picked: 0, grouping: 0 };
    const gaps: SourceSlice[] = [];
    for (const { slot, name, kind, route, count, focus, title, excerpt, material, pool, picked, grouping } of slices) {
      result.total += count;
      if (route === "protected") { result.protected += count; continue; }
      if (route === "done") {
        result.done += count;
        result.pool += pool;
        result.picked += picked;
        result.grouping += grouping;
        continue;
      }
      result.pending += count;
      gaps.push({ slot, name: label(name), kind, route, count, focus, title, excerpt, material });
    }
    const [progress] = await tx<{ observed: Date; lastWrite: Date | null; recent: number }[]>`
      SELECT now() AS observed, max(created_at) AS "lastWrite",
        count(DISTINCT subject) FILTER (WHERE created_at>now()-interval '15 min')::int AS recent
      FROM audit_log WHERE action='history.reclassify' AND reason=${report}`;
    // One attempt can appear twice in a gateway's combo and provider totals. Count the ledger exactly once.
    const [activity] = await tx<{
      calls: number; metered: number; tokens: number; lastCall: Date | null; reason: string;
    }[]>`
      WITH attempts AS MATERIALIZED (
        SELECT a.started_at,a.id,a.status,r.status AS receipt,coalesce(a.error,r.error,'') AS error,
          CASE WHEN a.usage->>'total_tokens' ~ '^[0-9]{1,12}$' THEN (a.usage->>'total_tokens')::bigint END AS tokens
        FROM receipt_attempts a JOIN receipts r ON r.id=a.receipt_id
        WHERE r.logical_key LIKE '%:history-d-v1' OR r.logical_key LIKE '%:history-d-v1:%'
      ), latest AS (SELECT * FROM attempts ORDER BY started_at DESC,id DESC LIMIT 1)
      SELECT count(*)::int AS calls,count(tokens)::int AS metered,coalesce(sum(tokens),0) AS tokens,
        max(started_at) AS "lastCall",
        coalesce((SELECT CASE WHEN status='unknown' OR receipt='unknown' THEN 'unknown'
          WHEN status='pending' THEN 'pending'
          WHEN status='received' AND receipt<>'failed' THEN 'received'
          WHEN error ~* 'HTTP 429|rate.limit' THEN 'limit'
          WHEN error ~* 'HTTP (401|403)' THEN 'auth'
          WHEN error ~* 'HTTP 5[0-9][0-9]' THEN 'gateway'
          WHEN error ~* 'timeout|timed out' THEN 'timeout'
          WHEN error ~* 'connect failed|fetch failed|socket|terminated' THEN 'network'
          WHEN error ~* 'finish_reason=length|token limit' THEN 'length'
          WHEN error ~* 'release' THEN 'released' ELSE 'other' END FROM latest),'none') AS reason
      FROM attempts`;
    return { report, cutoff, ...result, ...progress, ...activity, gaps };
  });
}
