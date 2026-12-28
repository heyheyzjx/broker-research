import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { ANALYZE_PROMPT_VERSION } from "@aihot/backend/editorial/analyze";
import { stopBoss } from "@aihot/backend/jobs/queue";
import {
  findReclassifyCandidates,
  needsNewAnalysis,
  parseReclassifyArgs,
  reclassifyWechat,
} from "../scripts/reclassify-wechat.ts";
import { tag } from "./setup.ts";

process.env.MODEL_CALLS_ENABLED = "false";
process.env.COLLECT_ENABLED = "false";

const T = tag();
const WECHAT = `reclassify-wechat-${T}`;
const OTHER = `reclassify-other-${T}`;
const ids: Record<string, string> = {};

async function article(name: string, discoveredAt: string, sourceId = WECHAT, processing = "new", grouping = "pending") {
  const id = `rw-${T}-${name}`;
  ids[name] = id;
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,revision,body_status,processing_state,grouping_status)
    VALUES (${id}, ${sourceId}, ${id}, ${`https://example.invalid/${id}`}, ${name}, ${discoveredAt}, ${discoveredAt}, 1, 'ok', ${processing}, ${grouping})`;
  return id;
}

async function analysis(articleId: string, revision: number, value: {
  promptVersion?: string | null;
  businessLine?: string | null;
  subTopic?: string | null;
  priority?: string | null;
  relevance?: string;
} = {}) {
  await sql`INSERT INTO analyses(article_id,input_revision,origin,prompt_version,business_line,sub_topic,priority,relevance)
    VALUES (${articleId}, ${revision}, 'model', ${value.promptVersion === undefined ? ANALYZE_PROMPT_VERSION : value.promptVersion},
      ${value.businessLine ?? null}, ${value.subTopic ?? null}, ${value.priority ?? null}, ${value.relevance ?? "pass"})`;
}

before(async () => {
  await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,next_fetch_at,tags) VALUES
    (${WECHAT}, 'WeChat reclassification', 'rss', 'T1', 'editorial', '2100-01-01', ARRAY['公众号']),
    (${OTHER}, 'Ordinary source', 'rss', 'T1', 'editorial', '2100-01-01', ARRAY[]::text[])`;

  await article("no-analysis", "2026-01-01", WECHAT, "failed", "pending");
  await article("complete", "2026-01-02", WECHAT, "analyzed", "complete");
  await analysis(ids.complete!, 1, { businessLine: "margin", subTopic: "other", priority: "P2" });

  await article("margin-subtopic", "2026-01-03");
  await analysis(ids["margin-subtopic"]!, 1, { businessLine: "margin", subTopic: null, priority: "P2" });
  await article("wealth-subtopic", "2026-01-04", WECHAT, "new", "complete");
  await analysis(ids["wealth-subtopic"]!, 1, { businessLine: "wealth", subTopic: null });

  await article("terminal", "2026-01-05", WECHAT, "analyzed", "complete");
  await analysis(ids.terminal!, 1, { businessLine: "terminal" });
  await article("old-prompt", "2026-01-06", WECHAT, "failed", "failed");
  await analysis(ids["old-prompt"]!, 1, { promptVersion: "old-prompt", businessLine: "margin", subTopic: "other", priority: "P2" });
  await article("ordinary", "2026-01-07", OTHER);

  await article("manual-override", "2026-01-08");
  await sql`INSERT INTO editorial_overrides(article_id) VALUES (${ids["manual-override"]!})`;

  await article("new-revision", "2026-01-09");
  await sql`UPDATE articles SET revision=2 WHERE id=${ids["new-revision"]!}`;
  await analysis(ids["new-revision"]!, 1, { businessLine: "margin", subTopic: "other", priority: "P2" });
  await article("margin-priority", "2026-01-10", WECHAT, "failed", "failed");
  await analysis(ids["margin-priority"]!, 1, { businessLine: "margin", subTopic: "other", priority: null });

  await article("wealth-complete", "2026-01-11", WECHAT, "analyzed", "complete");
  await analysis(ids["wealth-complete"]!, 1, { businessLine: "wealth", subTopic: "other", priority: null });
  await article("blocked-current", "2026-01-12", WECHAT, "blocked", "complete");
  await analysis(ids["blocked-current"]!, 1, { businessLine: "industry", relevance: "block" });

  await article("latest-wins", "2026-01-13", WECHAT, "analyzed", "complete");
  await analysis(ids["latest-wins"]!, 1, { businessLine: null });
  await analysis(ids["latest-wins"]!, 1, { businessLine: "margin", subTopic: "other", priority: "P1" });
  await article("business-null", "2026-01-14");
  await analysis(ids["business-null"]!, 1, { businessLine: null });
  await article("february", "2026-02-01");
});

after(async () => {
  await stopBoss();
  await closeDb();
});

test("arguments default to dry-run and execution is always source- and limit-bound", async () => {
  await assert.rejects(reclassifyWechat({ execute: true }), /requires one safe source and a limit/);
  await assert.rejects(reclassifyWechat({ execute: true, source: WECHAT }), /requires one safe source and a limit/);
  assert.deepEqual(parseReclassifyArgs([]), { execute: false });
  assert.deepEqual(parseReclassifyArgs(["--dry-run", "--source", WECHAT, "--limit", "2", "--from", "2026-01-01", "--to", "2026-02-01T00:00:00Z"]), {
    execute: false, source: WECHAT, limit: 2, from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z",
  });
  assert.deepEqual(parseReclassifyArgs(["--execute", "--source", "mp-safe_1", "--limit", "1"]), { execute: true, source: "mp-safe_1", limit: 1 });
  for (const argv of [
    ["--execute"],
    ["--execute", "--source", WECHAT],
    ["--execute", "--limit", "1"],
    ["--execute", "--dry-run", "--source", WECHAT, "--limit", "1"],
    ["--limit", "0"], ["--limit", "-1"], ["--limit", "1.5"], ["--limit", "501"],
    ["--source", "two,sources"], ["--source", "bad source"],
    ["--from", "2026-02-30"], ["--from", "01/01/2026"],
    ["--from", "2026-02-01", "--to", "2026-01-01"],
    ["--unknown"],
  ]) assert.throws(() => parseReclassifyArgs(argv), Error, JSON.stringify(argv));
});

test("the classification predicate requires the current prompt and a complete business contract", () => {
  const current = { prompt_version: ANALYZE_PROMPT_VERSION, business_line: "margin", sub_topic: "other", priority: "P2" };
  assert.equal(needsNewAnalysis(null), true);
  assert.equal(needsNewAnalysis(current), false);
  assert.equal(needsNewAnalysis({ ...current, prompt_version: "old" }), true);
  assert.equal(needsNewAnalysis({ ...current, business_line: null }), true);
  assert.equal(needsNewAnalysis({ ...current, sub_topic: null }), true);
  assert.equal(needsNewAnalysis({ ...current, priority: null }), true);
  assert.equal(needsNewAnalysis({ ...current, business_line: "terminal", sub_topic: null, priority: null }), false);
  assert.equal(needsNewAnalysis({ ...current, business_line: "wealth", sub_topic: "other", priority: null }), false);
});

test("selection uses only WeChat current revisions needing analysis and preserves manual overrides", async () => {
  const candidates = await findReclassifyCandidates({ execute: false });
  assert.deepEqual(candidates.map((row) => row.id), [
    ids["no-analysis"], ids["margin-subtopic"], ids["wealth-subtopic"], ids["old-prompt"],
    ids["new-revision"], ids["margin-priority"], ids["business-null"], ids.february,
  ]);
  const report = await reclassifyWechat({ execute: false });
  assert.equal(report.mode, "dry-run");
  assert.equal(report.selected, 8);
  assert.equal(report.skippedManualOverrides, 1);
  assert.deepEqual(report.processing, { failed: 3, new: 5 });
  assert.deepEqual(report.grouping, { pending: 5, complete: 1, failed: 2 });
  assert.deepEqual(report.estimatedRequests, {
    min: 8,
    expected: 40,
    max: 48,
    note: report.estimatedRequests.note,
  });
  assert.equal(report.queued, undefined);
});

test("source, date and limit filters are inclusive at from and exclusive at to", async () => {
  const bounded = await findReclassifyCandidates({ execute: false, source: WECHAT, from: "2026-01-03T00:00:00.000Z", to: "2026-01-10T00:00:00.000Z", limit: 2 });
  assert.deepEqual(bounded.map((row) => row.id), [ids["margin-subtopic"], ids["wealth-subtopic"]]);
  const toDate = await findReclassifyCandidates({ execute: false, source: WECHAT, from: "2026-01-10T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" });
  assert.deepEqual(toDate.map((row) => row.id), [ids["margin-priority"], ids["business-null"]]);
  assert.equal((await findReclassifyCandidates({ execute: false, source: OTHER })).length, 0);
});

test("execute reruns only the bounded selection through injected admin commands without a worker or model", async () => {
  const calls: Array<{ articleId: string; requestId: string }> = [];
  const report = await reclassifyWechat(
    { execute: true, source: WECHAT, limit: 2 },
    {
      runId: "fixed-test-run",
      rerunArticle: async (articleId, requestId) => {
        calls.push({ articleId, requestId });
        return { jobId: `job-${calls.length}` };
      },
    },
  );
  assert.deepEqual(calls, [
    { articleId: ids["no-analysis"]!, requestId: "wechat-fixed-test-run-1" },
    { articleId: ids["margin-subtopic"]!, requestId: "wechat-fixed-test-run-2" },
  ]);
  assert.equal(report.mode, "execute");
  assert.equal(report.runId, "fixed-test-run");
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.queued, [
    { articleId: ids["no-analysis"]!, revision: 1, requestId: calls[0]!.requestId, jobId: "job-1" },
    { articleId: ids["margin-subtopic"]!, revision: 1, requestId: calls[1]!.requestId, jobId: "job-2" },
  ]);
});
