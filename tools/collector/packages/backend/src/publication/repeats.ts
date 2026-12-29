// Decide at publication time, before the search row, selection, push or sync ledger is written.
// The archive check loads the same candidates and calls the same evidence function.
import { BEIJING_TIMEZONE } from "@aihot/contracts/time";
import type { Tx } from "../db.ts";
import { listedCondition } from "./scope.ts";
import { evidence, prepare, type Evidence, type Material, type Prepared } from "./repeat-evidence.ts";

export function checkSource(kind: string, source: string, wechat: boolean) {
  return !source.startsWith("app-") && (kind === "rss" || kind === "web_list" || (wechat && kind !== "x_search"));
}

interface Row extends Material {
  id: string;
  protected: boolean;
  selected: boolean;
  revision: number;
  originalRevision: number;
  listed: boolean;
}
export type Card = Pick<Row, "id" | "protected" | "selected" | "revision" | "originalRevision" | "listed"> & {
  material: Prepared;
};
export type Match = { article: string; keep: string; reason: Evidence };

// The advisory lock serializes competing publications for one source, not the whole feed.
export async function lockSource(tx: Tx, source: string) {
  await tx`SELECT pg_advisory_xact_lock(hashtext(${"wechat-publication:" + source}))`;
}

export async function candidates(
  tx: Tx,
  source: string,
  now: Date,
  current?: { id: string; summary: string | null; wechat: boolean },
) {
  const currentId = current?.id ?? null;
  // Non-WeChat matches require the full original body. Skip unrelated teasers/documents.
  const relevant = !current
    ? tx``
    : current.wechat
      ? tx`AND a.url ~* '^https?://mp[.]weixin[.]qq[.]com/s[/?]'`
      : tx`AND a.body_status='ok' AND a.body_text IS NOT NULL AND NOT (a.url ~* '^https?://mp[.]weixin[.]qq[.]com/s[/?]')`;
  const listed = tx`(${listedCondition(now)} AND NOT p.suppress_original AND p.source_id=a.source_id)`;
  // Never compare truncated material. A pending, withdrawn or delayed card cannot hide a public one.
  // Keep editorial decisions, then existing selections, then the first arrival (including microseconds).
  const rows = await tx<Row[]>`
    SELECT a.id, a.source_id, s.name AS "publisherName", a.author,
      to_char(a.published_at AT TIME ZONE ${BEIJING_TIMEZONE}, 'YYYY-MM-DD HH24:MI:SS') AS "publishedLocal",
      a.revision AS "originalRevision", a.url, a.raw->>'guid' AS guid, a.title, a.excerpt,
      CASE WHEN a.body_status='ok' AND length(a.body_text)<=60000 THEN a.body_text END AS body,
      coalesce(a.body_status='ok' AND length(a.body_text)>60000,false) AS clipped,
      a.media::text AS media, p.summary, p.selected, p.revision, ${listed} IS TRUE AS listed,
      (eo.article_id IS NOT NULL OR go.article_id IS NOT NULL OR
        p.seo_indexed_at IS NOT NULL OR p.seo_excluded_at IS NOT NULL) AS protected
    FROM articles a JOIN sources s ON s.id=a.source_id LEFT JOIN publications p ON p.article_id=a.id
      LEFT JOIN editorial_overrides eo ON eo.article_id=a.id
      LEFT JOIN grouping_overrides go ON go.article_id=a.id
    WHERE a.source_id=${source} AND a.x_post IS NULL ${relevant} AND (a.id=${currentId} OR ${listed})
    ORDER BY listed DESC, protected DESC, p.selected DESC, a.discovered_at, a.id`;
  return rows.map((row) => {
    if (current && row.id === current.id) row.summary = current.summary;
    return {
      id: row.id,
      protected: row.protected,
      listed: row.listed,
      selected: row.selected,
      revision: row.revision,
      originalRevision: row.originalRevision,
      material: prepare(row),
    };
  });
}

export function earlierMatch(card: Card, before: Card[]): Match | "review" | null {
  if (card.protected) return null;
  let review = false;
  for (const prior of before) {
    if (!prior.listed || prior.id === card.id) continue;
    const reason = evidence(card.material, prior.material);
    if (reason === "review") review = true;
    else if (reason) return { article: card.id, keep: prior.id, reason };
  }
  return review ? "review" : null;
}

// The caller holds lockSource before capturing the evaluation clock.
export async function repeatedPost(
  tx: Tx,
  article: { id: string; source_id: string },
  summary: string | null,
  wechat: boolean,
  now: Date,
) {
  const group = await candidates(tx, article.source_id, now, { id: article.id, summary, wechat });
  const pos = group.findIndex((c) => c.id === article.id);
  if (pos < 1) return null;
  const match = earlierMatch(group[pos], group.slice(0, pos));
  return match === "review" ? null : match;
}
