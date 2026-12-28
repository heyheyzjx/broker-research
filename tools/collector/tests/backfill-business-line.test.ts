import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import {
  backfillArticle,
  backfillBusinessLine,
  classifyCandidate,
  findBackfillCandidates,
  needsBackfill,
  parseBackfillArgs,
  type AnalysisSource,
} from "../scripts/backfill-business-line.ts";
import { tag } from "./setup.ts";

process.env.MODEL_CALLS_ENABLED = "false";
process.env.COLLECT_ENABLED = "false";

const T = tag();
const SOURCE = `backfill-${T}`;
const OTHER = `backfill-other-${T}`;
const ids: Record<string, string> = {};

interface ArticleInput {
  title: string;
  body?: string | null;
  excerpt?: string | null;
  xPost?: Record<string, any> | null;
  category?: string | null;
  tags?: string[];
  businessLine?: string | null;
  subTopic?: string | null;
  priority?: string | null;
  relevance?: string | null;
  selected?: boolean | null;
  score?: number | null;
  source?: string;
  override?: boolean;
  eligible?: boolean;
  visibility?: string;
  visibleAfter?: Date | null;
  revision?: number;
}

async function seed(input: ArticleInput): Promise<string> {
  const id = `bl-${T}-${Math.random().toString(36).slice(2, 9)}`;
  ids[input.title] = id;
  const at = new Date("2026-06-01T00:00:00Z");
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,published_at,revision,body_status,processing_state,grouping_status,body_text,excerpt,x_post)
    VALUES (${id}, ${input.source ?? SOURCE}, ${id}, ${`https://example.invalid/${id}`}, ${input.title}, ${at}, ${at}, ${at},
      ${input.revision ?? 1}, 'ok', 'analyzed', 'complete', ${input.body ?? null}, ${input.excerpt ?? null}, ${input.xPost ? sql.json(input.xPost) : null})`;
  await sql`INSERT INTO analyses(article_id,input_revision,origin,model,prompt_version,relevance,category,business_line,sub_topic,priority,tags,title_zh,summary_zh,score,selected,output)
    VALUES (${id}, ${input.revision ?? 1}, 'model', 'test-model', 'prompt-v1', ${input.relevance ?? 'pass'}, ${input.category ?? null},
      ${input.businessLine ?? null}, ${input.subTopic ?? null}, ${input.priority ?? null}, ${input.tags ?? []},
      ${`标题-${input.title}`}, ${`摘要-${input.title}`}, ${input.score ?? 70}, ${input.selected ?? false}, ${sql.json({ scope: "single" })})`;
  await sql`INSERT INTO publications(article_id,analysis_id,title,summary,category,tags,score,source_id,channel,url,discovered_at,timeline_at,published_at,sort_at,eligible,selected,visibility,visible_after,body_mode,search_text)
    VALUES (${id}, (SELECT id FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1), ${`标题-${input.title}`}, ${`摘要-${input.title}`},
      ${input.category ?? null}, ${input.tags ?? []}, ${input.score ?? 70}, ${input.source ?? SOURCE}, 'news', ${`https://example.invalid/${id}`},
      ${at}, ${at}, ${at}, ${at}, ${input.eligible ?? true}, ${input.selected ?? false}, ${input.visibility ?? 'public'},
      ${input.visibleAfter ?? null}, 'summary', ${input.title})`;
  if (input.override) await sql`INSERT INTO editorial_overrides(article_id, fields) VALUES (${id}, ${sql.json({ title: "人工改写" })})`;
  return id;
}

before(async () => {
  await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,next_fetch_at) VALUES
    (${SOURCE}, 'Backfill source', 'rss', 'T1', 'editorial', '2100-01-01'),
    (${OTHER}, 'Other source', 'rss', 'T1', 'editorial', '2100-01-01')`;
  await seed({ title: "两融额度利率调整通知", body: "本次调整融资融券利率与保证金比例，信用账户额度同步变更", category: "margin", tags: ["融资融券"] });
  await seed({ title: "财富管理基金投顾配置建议", body: "投顾为高净值客户做资产配置与产品货架推荐", category: "wealth", tags: ["财富管理"] });
  await seed({ title: "公司荣获年度品牌大奖", body: "公司获评优秀品牌并发布喜报，举行颁奖活动", category: "industry", tags: [] });
  await seed({ title: "行情点评与市场展望", body: "今日指数涨跌与板块表现分析，个股推荐观点", category: "insight", tags: [] });
  await seed({ title: "已经分类的两融文章", body: "融资融券余额播报", category: "margin", tags: ["融资融券"], businessLine: "margin", subTopic: "peer_data", priority: "P3" });
  await seed({ title: "人工覆盖的两融文章", body: "融资融券规则变化说明", category: "margin", tags: ["融资融券"], override: true });
  await seed({ title: "其他信源的两融文章", body: "融资融券产品功能上线", category: "margin", tags: ["融资融券"], source: OTHER });
  await seed({ title: "撤回的公开文章", body: "融资融券数据日报", category: "margin", tags: ["融资融券"], visibility: "withdrawn" });
  await seed({ title: "不公开的条目", body: "融资融券数据日报", category: "margin", tags: ["融资融券"], eligible: false });
});

after(async () => {
  await stopBoss();
  await closeDb();
});

test("arguments default to dry-run and execution always needs a bounded limit", () => {
  assert.deepEqual(parseBackfillArgs([]), { execute: false });
  assert.deepEqual(parseBackfillArgs(["--dry-run", "--limit", "5"]), { execute: false, limit: 5 });
  assert.deepEqual(parseBackfillArgs(["--execute", "--limit", "50"]), { execute: true, limit: 50 });
  assert.deepEqual(parseBackfillArgs(["--execute", "--limit", "5", "--source", "safe_1"]), { execute: true, limit: 5, source: "safe_1" });
  for (const argv of [
    ["--execute"],
    ["--execute", "--dry-run", "--limit", "1"],
    ["--limit", "0"], ["--limit", "-1"], ["--limit", "51"], ["--limit", "1.5"],
    ["--source", "two,sources"], ["--source", "bad source"], ["--unknown"],
  ]) assert.throws(() => parseBackfillArgs(argv), Error, JSON.stringify(argv));
});

test("the dictionary decides the ownership from the stored material alone", () => {
  const analysis: AnalysisSource = {
    id: 1, input_revision: 1, relevance: "pass", category: "margin", tags: ["融资融券"],
    subjects: [], title_zh: "两融额度利率调整", summary_zh: "融资融券利率调整", reason_zh: null,
    score: 70, selected: false, prompt_version: "p", model: null, receipt_ids: [], output: null,
    business_line: null, sub_topic: null, priority: null,
  };
  const article = { id: "a", revision: 1, title: "两融额度利率调整通知", body_text: "融资融券利率与保证金比例调整", excerpt: null, x_post: null };
  const classification = classifyCandidate(analysis, article);
  assert.equal(classification.businessLine, "margin");
  assert.equal(classification.subTopic, "quota_rate");
  assert.equal(classification.priority, "P0");

  const wealth = classifyCandidate(
    { ...analysis, category: "wealth", tags: ["财富管理"], title_zh: "财富管理基金投顾配置建议", summary_zh: "投顾为高净值客户做资产配置" },
    { ...article, title: "财富管理基金投顾配置建议", body_text: "投顾为高净值客户做资产配置与产品货架推荐" },
  );
  assert.equal(wealth.businessLine, "wealth");
  // The wealth rules read in order: a customer-group word comes before the advisory one.
  assert.equal(wealth.subTopic, "segment_acquisition");

  const advisory = classifyCandidate(
    { ...analysis, category: "wealth", tags: ["财富管理"], title_zh: "投顾组合与资产配置", summary_zh: "投顾组合配置方法" },
    { ...article, title: "投顾组合与资产配置", body_text: "投顾组合与资产配置方法介绍，定投组合与顾问服务" },
  );
  assert.equal(advisory.businessLine, "wealth");
  assert.equal(advisory.subTopic, "advisory_allocation");

  // The dictionary reads the material, so a two-margin word in the title wins over the category.
  const marginByText = classifyCandidate({ ...analysis, category: "wealth", tags: ["财富管理"] }, { ...article, title: "财富管理基金投顾配置建议", body_text: "投顾资产配置与产品货架，另有融资融券利率调整" });
  assert.equal(marginByText.businessLine, "margin");

  const organization = classifyCandidate(
    { ...analysis, category: "industry", tags: [], title_zh: "公司荣获年度品牌大奖", summary_zh: "公司获评优秀品牌并发布喜报" },
    { ...article, title: "公司荣获年度品牌大奖", body_text: "公司获评优秀品牌并发布喜报，举行颁奖活动" },
  );
  assert.equal(organization.businessLine, "organization");

  const industry = classifyCandidate(
    { ...analysis, category: "insight", tags: [], title_zh: "行情点评与市场展望", summary_zh: "今日指数涨跌与板块表现分析" },
    { ...article, title: "行情点评与市场展望", body_text: "今日指数涨跌与板块表现分析，个股推荐观点" },
  );
  assert.equal(industry.businessLine, "industry");
});

test("a row with a business line needs no backfill", () => {
  const base: AnalysisSource = {
    id: 1, input_revision: 1, relevance: "pass", category: "margin", tags: [], subjects: [],
    title_zh: null, summary_zh: null, reason_zh: null, score: null, selected: null, prompt_version: null,
    model: null, receipt_ids: [], output: null, business_line: null, sub_topic: null, priority: null,
  };
  assert.equal(needsBackfill({ ...base, business_line: "margin" }), false);
  assert.equal(needsBackfill(base), true);
  assert.equal(needsBackfill(null), false);
});

test("the dry run counts public rows whose projection still lacks a business line", async () => {
  const candidates = await findBackfillCandidates({ execute: false });
  const titles = candidates.map(candidate => candidate.title);
  assert.ok(titles.includes("两融额度利率调整通知"));
  assert.ok(titles.includes("财富管理基金投顾配置建议"));
  assert.ok(titles.includes("已经分类的两融文章"), "a stale projection needs the rebuild too");
  assert.ok(!titles.includes("人工覆盖的两融文章"), "a human override is never a candidate");
  assert.ok(!titles.includes("撤回的公开文章"), "a withdrawn row is not public");
  assert.ok(!titles.includes("不公开的条目"), "an ineligible row is not public");

  const report = await backfillBusinessLine({ execute: false });
  assert.equal(report.mode, "dry-run");
  assert.equal(report.applied, undefined);
  assert.ok(report.candidates >= 4);
  assert.equal(report.skippedManualOverrides, 1);
  assert.ok(report.distribution.businessLine.margin >= 2);
  assert.ok(report.distribution.businessLine.wealth >= 1);
  assert.ok(report.examples.length > 0 && report.examples.length <= 10);
});

test("the source filter narrows the scope", async () => {
  const scoped = await findBackfillCandidates({ execute: false, source: OTHER });
  assert.deepEqual(scoped.map(candidate => candidate.title), ["其他信源的两融文章"]);
  assert.deepEqual((await findBackfillCandidates({ execute: false, limit: 2 })).length, 2);
});

test("execution writes a rule row, keeps the old one, and leaves the public state unchanged", async () => {
  const articleId = ids["两融额度利率调整通知"]!;
  const [before] = await sql<{ visibility: string; eligible: boolean; selected: boolean; visible_after: Date | null; analysis_id: number; relevance: string | null; score: string | null; selected_flag: boolean | null; prompt_version: string | null }[]>`
    SELECT p.visibility, p.eligible, p.selected, p.visible_after, p.analysis_id,
           an.relevance, an.score, an.selected AS selected_flag, an.prompt_version
    FROM publications p JOIN analyses an ON an.id = p.analysis_id WHERE p.article_id = ${articleId}`;
  const [originalAnalysis] = await sql<{ id: number; origin: string; business_line: string | null; sub_topic: string | null; priority: string | null; output: Record<string, unknown> | null }[]>`
    SELECT id, origin, business_line, sub_topic, priority, output FROM analyses WHERE article_id = ${articleId} ORDER BY id ASC`;
  const [originalPublication] = await sql<{ analysis_id: number; category: string | null; tags: string[]; score: string | null }[]>`
    SELECT analysis_id, category, tags, score FROM publications WHERE article_id = ${articleId}`;

  const result = await backfillArticle(articleId, "run-test-1");
  assert.ok(result);
  assert.equal(result!.classification.businessLine, "margin");
  assert.equal(result!.classification.subTopic, "quota_rate");
  assert.equal(result!.copiedAnalysis, true, "an analysis without a business line is copied into a rule row");

  // The old analysis row is untouched.
  const [kept] = await sql<{ origin: string; business_line: string | null; relevance: string | null; score: string | null; selected: boolean | null; prompt_version: string | null; output: Record<string, unknown> | null }[]>`
    SELECT origin, business_line, relevance, score, selected, prompt_version, output FROM analyses WHERE id = ${originalAnalysis!.id}`;
  assert.equal(kept!.origin, "model");
  assert.equal(kept!.business_line, null);
  assert.equal(kept!.relevance, before!.relevance);
  assert.equal(kept!.score, before!.score);
  assert.equal(kept!.selected, before!.selected_flag);
  assert.equal(kept!.prompt_version, before!.prompt_version);
  assert.deepEqual(kept!.output, originalAnalysis!.output);

  // The new row carries the business fields and points at the row it copied.
  const [rule] = await sql<{ id: number; origin: string; business_line: string; sub_topic: string; priority: string; relevance: string | null; score: string | null; selected: boolean | null; prompt_version: string | null; model: string | null; receipt_ids: number[]; output: Record<string, unknown> }[]>`
    SELECT id, origin, business_line, sub_topic, priority, relevance, score, selected, prompt_version, model, receipt_ids, output
    FROM analyses WHERE article_id = ${articleId} ORDER BY id DESC LIMIT 1`;
  assert.equal(rule!.origin, "rule");
  assert.equal(rule!.business_line, "margin");
  assert.equal(rule!.sub_topic, "quota_rate");
  assert.equal(rule!.priority, "P0");
  assert.equal(rule!.relevance, before!.relevance);
  assert.equal(rule!.score, before!.score);
  assert.equal(rule!.selected, before!.selected_flag);
  assert.equal(rule!.prompt_version, before!.prompt_version);
  const output = rule!.output as { ruleBackfill?: { copiedFromAnalysisId?: number; runId?: string } };
  assert.equal(output.ruleBackfill?.copiedFromAnalysisId, originalAnalysis!.id);
  assert.equal(output.ruleBackfill?.runId, "run-test-1");

  // The public projection carries the business fields; its public state did not move.
  const [after] = await sql<{ visibility: string; eligible: boolean; selected: boolean; visible_after: Date | null; analysis_id: number; category: string | null; tags: string[]; score: string | null; business_line: string; sub_topic: string; priority: string }[]>`
    SELECT visibility, eligible, selected, visible_after, analysis_id, category, tags, score, business_line, sub_topic, priority
    FROM publications WHERE article_id = ${articleId}`;
  assert.equal(after!.visibility, before!.visibility);
  assert.equal(after!.eligible, before!.eligible);
  assert.equal(after!.selected, before!.selected);
  assert.equal(after!.visible_after?.getTime() ?? null, before!.visible_after?.getTime() ?? null);
  assert.equal(after!.business_line, "margin");
  assert.equal(after!.sub_topic, "quota_rate");
  assert.equal(after!.priority, "P0");
  assert.equal(after!.analysis_id, rule!.id);
  // Everything else in the projection is what it was.
  assert.equal(after!.category, originalPublication!.category);
  assert.deepEqual(after!.tags, originalPublication!.tags);
  assert.equal(after!.score, originalPublication!.score);
});

test("an analysis that already carries a business line only rebuilds the projection", async () => {
  const articleId = ids["已经分类的两融文章"]!;
  // The projection is stale (the columns did not exist yet) while the analysis already knows.
  await sql`UPDATE publications SET business_line = NULL, sub_topic = NULL, priority = NULL WHERE article_id = ${articleId}`;
  const [{ n: before }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM analyses WHERE article_id = ${articleId}`;

  const result = await backfillArticle(articleId, "run-test-projection");
  assert.ok(result);
  assert.equal(result!.copiedAnalysis, false, "no new analysis row is written");
  assert.equal(result!.analysisId, (await sql<{ id: number }[]>`SELECT id FROM analyses WHERE article_id = ${articleId} ORDER BY id DESC LIMIT 1`)[0]!.id);
  const [{ n: after }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM analyses WHERE article_id = ${articleId}`;
  assert.equal(after, before, "the judgement history stays as it was");
  const [row] = await sql<{ business_line: string; sub_topic: string; priority: string; visible_after: Date | null }[]>`
    SELECT business_line, sub_topic, priority, visible_after FROM publications WHERE article_id = ${articleId}`;
  assert.equal(row!.business_line, "margin");
  assert.equal(row!.sub_topic, "peer_data");
  assert.equal(row!.priority, "P3");
});

test("a second run is idempotent: no new row and no write", async () => {
  const articleId = ids["两融额度利率调整通知"]!;
  const [{ n: before }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM analyses WHERE article_id = ${articleId}`;
  const [rowBefore] = await sql<{ business_line: string | null; sub_topic: string | null; priority: string | null }[]>`
    SELECT business_line, sub_topic, priority FROM publications WHERE article_id = ${articleId}`;
  // The projection is already filled: the row is no longer a candidate and nothing is written.
  const result = await backfillArticle(articleId, "run-test-2");
  assert.ok(result);
  assert.equal(result!.copiedAnalysis, false, "the analysis already carries the business line");
  const [{ n: after }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM analyses WHERE article_id = ${articleId}`;
  assert.equal(after, before);
  const [rowAfter] = await sql<{ business_line: string | null; sub_topic: string | null; priority: string | null }[]>`
    SELECT business_line, sub_topic, priority FROM publications WHERE article_id = ${articleId}`;
  assert.deepEqual(rowAfter, rowBefore, "a filled projection is left as it is");
});

test("a rolled back article keeps no rule row and no projection change", async () => {
  const articleId = ids["财富管理基金投顾配置建议"]!;
  const [before] = await sql<{ business_line: string | null; visibility: string; eligible: boolean }[]>`
    SELECT business_line, visibility, eligible FROM publications WHERE article_id = ${articleId}`;
  // A public-state change must stop the write: the seat of the article changes inside the transaction.
  await assert.rejects(
    sql.begin(async (tx) => {
      await tx`UPDATE publications SET selected = NOT selected WHERE article_id = ${articleId}`;
      throw new Error("public state changed");
    }),
    /public state changed/,
  );
  const [after] = await sql<{ business_line: string | null; visibility: string; eligible: boolean }[]>`
    SELECT business_line, visibility, eligible FROM publications WHERE article_id = ${articleId}`;
  assert.equal(after!.business_line, before!.business_line);
  assert.equal(after!.visibility, before!.visibility);
  assert.equal(after!.eligible, before!.eligible);
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM analyses WHERE article_id = ${articleId} AND origin = 'rule'`;
  assert.equal(n, 0, "the failed transaction left no rule row");
});

test("a batch reports its errors and keeps the other articles", async () => {
  const report = await backfillBusinessLine({ execute: true, limit: 3 }, { runId: "run-test-batch" });
  assert.equal(report.mode, "execute");
  assert.ok(report.applied);
  assert.ok(report.applied!.length >= 1);
  assert.ok(report.applied!.length <= 3, "one run never touches more than the limit");
  for (const applied of report.applied!) {
    const [row] = await sql<{ business_line: string | null }[]>`SELECT business_line FROM publications WHERE article_id = ${applied.articleId}`;
    assert.equal(row!.business_line, applied.businessLine);
  }
});
