// Re-evaluate existing public cards without fetching posts or calling a model. Run inside one
// repeatable-read transaction with an explicit preview fingerprint for the apply pass.
import { audit } from "../audit.ts";
import type { Tx } from "../db.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import { projectArchivedRepeat, type ArchivedProjection } from "./publish.ts";
import { candidates, checkSource, earlierMatch, lockSource, type Card, type Match } from "./repeats.ts";
import type { Evidence } from "./repeat-evidence.ts";
import { listedCondition } from "./scope.ts";

type Change = Match & { revision: number; keptRevision: number; selected: boolean; proof: string };
const counts = () => ({ post: 0, body: 0, guide: 0, feedback: 0 });
export const version = "publication-repeats-v1";

export async function reviewRepeats(tx: Tx, now: Date) {
  const sources = await tx<{ id: string; kind: string }[]>`
    SELECT p.source_id AS id, s.kind FROM publications p JOIN sources s ON s.id=p.source_id
    WHERE ${listedCondition(now)} AND NOT p.suppress_original AND s.participation_mode='editorial'
      AND s.kind <> 'x_search' AND p.source_id NOT LIKE 'app-%'
    GROUP BY p.source_id,s.kind HAVING count(*) > 1 ORDER BY p.source_id`;
  let checked = 0,
    protectedCount = 0,
    review = 0;
  const reasons = counts(),
    changes: Change[] = [];
  for (const { id, kind } of sources) {
    const kept: Card[] = [];
    for (const row of await candidates(tx, id, now)) {
      if (!checkSource(kind, id, !!row.material.address)) continue;
      checked++;
      if (row.protected) protectedCount++;
      const match = earlierMatch(row, kept);
      if (!match || match === "review") {
        if (match) review++;
        kept.push(row);
        continue;
      }
      reasons[match.reason]++;
      const winner = kept.find((r) => r.id === match.keep)!;
      changes.push({
        ...match,
        revision: row.revision,
        selected: row.selected,
        keptRevision: winner.revision,
        proof: sha256(stableJson([row, winner])),
      });
    }
  }
  const signature = sha256(stableJson({ version, changes }));
  return {
    changes,
    summary: {
      checked,
      protected: protectedCount,
      review,
      fold: changes.length,
      representatives: new Set(changes.map((c) => c.keep)).size,
      selected: changes.filter((c) => c.selected).length,
      reasons,
      signature,
    },
  };
}

// Hash the immutable fields instead of copying private material into the audit log.
// Seats are derived again across the fact, both when folding and on restoration.
type State = ArchivedProjection & {
  revision: number;
  eligible: boolean;
  fingerprint: string;
};

async function publicationState(tx: Tx, id: string) {
  const [row] = await tx<State[]>`
    SELECT p.revision,p.eligible,p.selected,p.selection_candidate,p.reason,p.indexable,
      p.visible_after::text,p.sort_at::text,
      EXISTS(SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id) AS searchable,
      encode(sha256(convert_to((jsonb_build_array(a.revision,s.participation_mode,s.site_fulltext,
        to_jsonb(p) - ARRAY['revision','eligible','selected','selection_candidate','reason','visible_after',
          'sort_at','seat','indexable','updated_at']::text[]))::text,'UTF8')),'hex') AS fingerprint
    FROM publications p JOIN articles a ON a.id=p.article_id AND p.source_id=a.source_id
      JOIN sources s ON s.id=p.source_id
    WHERE p.article_id=${id} AND p.visibility='public' AND s.participation_mode='editorial'
      AND p.seo_indexed_at IS NULL AND p.seo_excluded_at IS NULL AND NOT p.suppress_original
      AND NOT EXISTS(SELECT 1 FROM editorial_overrides WHERE article_id=a.id)
      AND NOT EXISTS(SELECT 1 FROM grouping_overrides WHERE article_id=a.id)`;
  if (!row) throw new Error("CARD_PROTECTED");
  return row;
}

async function lockCards(tx: Tx, rows: Match[]) {
  if (!rows.length) return;
  const ids = [...new Set(rows.flatMap((row) => [row.article, row.keep]))].sort();
  const locked = await tx<
    { source_id: string }[]
  >`SELECT source_id FROM articles WHERE id IN ${tx(ids)} ORDER BY id FOR UPDATE`;
  if (locked.length !== ids.length) throw new Error("MISSING_CARD");
  await tx`SELECT 1 FROM publications WHERE article_id IN ${tx(ids)} ORDER BY article_id FOR UPDATE`;
  for (const source of [...new Set(locked.map((row) => row.source_id))].sort()) await lockSource(tx, source);
}

export async function reconcileRepeats(tx: Tx, signature: string, now: Date) {
  const { changes, summary } = await reviewRepeats(tx, now);
  if (summary.signature !== signature) throw new Error("REPEATS_PLAN_CHANGED");
  await lockCards(tx, changes);
  for (const { article: id, keep, reason, revision, keptRevision } of changes) {
    const before = await publicationState(tx, id);
    await projectArchivedRepeat(tx, id, revision, null, now);
    const after = await publicationState(tx, id);
    const [survivor] = await tx`SELECT 1 FROM publications p WHERE p.article_id=${keep}
      AND p.revision=${keptRevision} AND ${listedCondition(now)} AND NOT p.suppress_original`;
    if (
      !before.eligible ||
      before.revision !== revision ||
      !survivor ||
      after.selected ||
      after.eligible ||
      after.searchable ||
      after.selection_candidate ||
      after.revision !== revision + 1 ||
      before.fingerprint !== after.fingerprint
    )
      throw new Error("REPEATS_STATE_CHANGED");
    await audit(
      "publication-review",
      "publication.fold",
      "content:" + id,
      version,
      before,
      { ...after, keep, reasonCode: reason, signature },
      { db: tx, requestId: sha256(version + id + ":" + revision) },
    );
  }
  return summary;
}

// Whole-batch rollback, scoped to the exact review. A later manual edit or article revision
// aborts the transaction. Revisions and the selected-set ledger always move forwards.
export async function restoreRepeats(tx: Tx, signature: string, expected: number, now: Date) {
  if (!/^[0-9a-f]{64}$/.test(signature) || !Number.isSafeInteger(expected) || expected < 1)
    throw new Error("REPEATS_BAD_RECEIPT");
  const entries = await tx<
    { article: string; before: State; after: State & { keep: string; reasonCode: Evidence; signature: string } }[]
  >`
    SELECT substr(subject,9) AS article,before,after FROM audit_log
    WHERE action='publication.fold' AND reason=${version} AND actor='publication-review'
      AND subject LIKE 'content:%' AND after->>'signature'=${signature} ORDER BY id DESC`;
  if (entries.length !== expected || new Set(entries.map((e) => e.article)).size !== expected)
    throw new Error("REPEATS_RECEIPTS_CHANGED");
  await lockCards(
    tx,
    entries.map(({ article, after }) => ({ article, keep: after.keep, reason: after.reasonCode })),
  );
  for (const { article: id, before, after } of entries) {
    const { keep, reasonCode, signature: key, ...projected } = after;
    const current = await publicationState(tx, id);
    if (
      !before.eligible ||
      current.eligible ||
      current.revision !== before.revision + 1 ||
      key !== signature ||
      stableJson(current) !== stableJson(projected)
    )
      throw new Error("REPEATS_RESTORE_DRIFT");
    await projectArchivedRepeat(tx, id, current.revision, before, now);
    const restored = await publicationState(tx, id);
    if (stableJson(restored) !== stableJson({ ...before, revision: current.revision + 1 }))
      throw new Error("REPEATS_RESTORE_FAILED");
    await audit(
      "publication-review",
      "publication.unfold",
      "content:" + id,
      version,
      current,
      { ...restored, keep, reasonCode, signature },
      { db: tx, requestId: sha256(version + id + ":" + current.revision) },
    );
  }
  return { restored: expected, signature };
}
