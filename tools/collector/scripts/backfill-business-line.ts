// Zero-model backfill of the business ownership columns (business_line, sub_topic, priority) for the
// rows that already went public before those columns existed. It never calls a model: the business
// dictionary (industry/business-taxonomy.ts) decides from the stored material, the same way the
// structure step does today.
//
// Safety shape:
//   - dry-run by default; --execute needs an explicit --limit (<= 50) and may narrow to one --source.
//   - Human decisions win: an article with an editorial_override is never touched.
//   - The judgement history stays append-only: the newest analysis of the current revision is copied
//     into a new row (origin='rule') that carries the business fields and points at the row it copied.
//     The original row keeps its relevance, score, selected flag and prompt version.
//   - The public projection is rebuilt by publishArticleTx inside the same transaction, and the
//     article's public state (visibility, eligible, selected, visible_after) must not change: a
//     change rolls the whole article back.
//   - One article per transaction: a failure costs that article, not the batch.
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { classifyBusiness, type BusinessClassification } from "@aihot/industry/taxonomy";
import { closeDb, sql, type Db, type Tx } from "@aihot/backend/db";
import { publishArticleTx } from "@aihot/backend/publication/publish";
import { collapseWhitespace } from "@aihot/backend/lib/text";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { installModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";

const MAX_LIMIT = 50;
const SOURCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;

export interface BackfillOptions {
  execute: boolean;
  limit?: number;
  source?: string;
}

export interface BackfillCandidate {
  articleId: string;
  sourceId: string;
  title: string;
  revision: number;
  analysisId: number;
  currentBusinessLine: string | null;
  classification: BusinessClassification;
}

export interface BackfillReport {
  mode: "dry-run" | "execute";
  scope: BackfillOptions;
  candidates: number;
  skippedManualOverrides: number;
  skippedAlreadyClassified: number;
  distribution: { businessLine: Record<string, number>; subTopic: Record<string, number> };
  examples: Array<{ articleId: string; title: string; businessLine: string; subTopic: string | null; priority: string | null }>;
  applied?: Array<{ articleId: string; analysisId: number; businessLine: string; subTopic: string | null; priority: string | null; copiedAnalysis: boolean }>;
  errors?: Array<{ articleId: string; error: string }>;
  runId?: string;
}

/** The public state that must survive a backfill untouched. */
interface PublicState {
  visibility: string;
  eligible: boolean;
  selected: boolean;
  visible_after: Date | null;
}

export interface AnalysisSource {
  id: number;
  input_revision: number;
  relevance: string | null;
  category: string | null;
  tags: string[];
  subjects: string[];
  title_zh: string | null;
  summary_zh: string | null;
  reason_zh: string | null;
  score: string | number | null;
  selected: boolean | null;
  prompt_version: string | null;
  model: string | null;
  receipt_ids: number[];
  output: Record<string, unknown> | null;
  business_line: string | null;
  sub_topic: string | null;
  priority: string | null;
}

interface ArticleMaterial {
  id: string;
  revision: number;
  title: string;
  body_text: string | null;
  excerpt: string | null;
  x_post: Record<string, any> | null;
}

function positiveLimit(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit <= 0 || limit > MAX_LIMIT) throw new Error(`--limit must be an integer between 1 and ${MAX_LIMIT}`);
  return limit;
}

/** No implicit execution and no unbounded execution: the limit is always required to write. */
export function parseBackfillArgs(argv: string[]): BackfillOptions {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      execute: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      limit: { type: "string" },
      source: { type: "string" },
    },
  });
  if (values.execute && values["dry-run"]) throw new Error("--execute and --dry-run are mutually exclusive");
  const source = values.source?.trim();
  if (values.source !== undefined && (!source || !SOURCE_PATTERN.test(source))) throw new Error("--source must be one safe source id");
  const limit = positiveLimit(values.limit);
  const execute = values.execute === true;
  if (execute && limit === undefined) throw new Error(`--execute requires an explicit --limit (at most ${MAX_LIMIT})`);
  return { execute, ...(source ? { source } : {}), ...(limit !== undefined ? { limit } : {}) };
}

/** 标准免责声明/风险揭示不应改变业务主归属；模型正文常把它附在文末。 */
const DISCLAIMER_PATTERN = /完成投资者适当性匹配[\s\S]*?股市有风险，投资需谨慎。/;
/** 公众号署名/账号名（如“原创 中信证券证券金融”）不是正文业务信号。 */
const ACCOUNT_BYLINE_PATTERN = /(?:原创|来源|作者)[:：\s]*[^\n]{0,80}(?:证券金融部|证券金融|信用业务|融资融券|财富管理|金融科技|数字科技|科技金融|证券微讯|证券微服务|证券公司|证券发布|证券官方|证券资讯|证券研究|证券观察|证券智库|证券小方|证券涨乐|证券君弘|证券信e投|证券蜻蜓点金|证券优理宝|证券金太阳|证券智远理财|证券佣金宝|证券汇金谷|证券秀财|证券赢财富|证券金长江|证券炼金术|证券股市通|证券金融世界|证券融e通|证券牵牛花财富|证券省心投|证券数字科技|证券科技先锋|证券私享家|证券AI涨乐|官方发布|发布|微讯|微服务|小方|涨乐|君弘|e海通财|信e投|蜻蜓点金|优理宝|金太阳|智远理财|佣金宝|汇金谷|秀财|赢财富|金长江|炼金术|股市通|金融世界|融e通|牵牛花财富|省心投|私享家|AI涨乐|证券|基金|财经|资讯|研究|观察|智库)[^\n]*?\d{4}[-年]\d{1,2}[-月]\d{1,2}日?\s*(?:\d{1,2}:\d{2})?\s*(?:北京|上海|深圳|广州|成都|杭州|南京|武汉|西安|重庆|苏州|天津|长沙|青岛|郑州|合肥|宁波|厦门|福州|济南|昆明|哈尔滨|长春|沈阳|大连|石家庄|太原|南昌|南宁|贵阳|兰州|海口|三亚|乌鲁木齐|拉萨|呼和浩特|银川|西宁|香港|澳门|台北)?[^\n]*/g;

/** The material the dictionary reads: the article's own title, body and post text. */
export function materialText(article: ArticleMaterial): string {
  const post = article.x_post ? String(article.x_post.text ?? "") : "";
  const quoted = article.x_post?.quoted ? String(article.x_post.quoted.text ?? "") : "";
  return [article.title, article.body_text ?? "", article.excerpt ?? "", post, quoted]
    .map(part => collapseWhitespace(part ?? ""))
    .filter(Boolean)
    .join("\n")
    .replace(ACCOUNT_BYLINE_PATTERN, " ")
    .replace(DISCLAIMER_PATTERN, " ");
}

/** 旧分析摘要常把账号署名（“中信证券证券金融”）写进首句；它不是正文业务信号。 */
function stripAccountByline(text: string): string {
  return text.replace(/(?:^|\s)(?:[\u4e00-\u9fa5]{2,12}(?:证券|基金|期货|信托|保险|银行|财富|资产|投资|资本|控股|集团))?(?:证券金融|信用业务|融资融券|财富管理|金融科技|数字科技|科技金融|证券微讯|证券微服务|官方发布|证券发布|证券官方|证券资讯|证券研究|证券观察|证券智库|证券公司)(?=\s|基于|发布|表示|指出|认为|介绍|称|：|:)/g, " ");
}

/** The published article's own text is the material the structure step judged; the title is always in it. */
function publishedText(analysis: AnalysisSource, article: ArticleMaterial): string {
  const parts = [article.title, analysis.title_zh ?? "", analysis.summary_zh ?? "", materialText(article)];
  return [...new Set(parts.map(part => collapseWhitespace(part ?? "")).filter(Boolean))]
    .map(part => stripAccountByline(part))
    .join("\n");
}

export function classifyCandidate(analysis: AnalysisSource, article: ArticleMaterial): BusinessClassification {
  const text = publishedText(analysis, article);
  // 旧分析标签只作弱辅助：不能仅凭“财富管理”等标签把内容判成两融，否则 ETF 持有人分析这类
  // 财富内容会被“证券金融”字样误吸到两融。真正两融信号仍由标题/正文决定。
  const tags = (analysis.tags ?? []).filter((tag) => tag !== "财富管理");
  return classifyBusiness({ text, category: analysis.category, tags });
}

/** A row already carrying a business line needs no backfill; the newest analysis decides. */
export function needsBackfill(analysis: AnalysisSource | null): boolean {
  if (!analysis) return false;
  return analysis.business_line === null;
}

/** The joins every scope reads: the public projection and the newest analysis of the current revision. */
function scopeJoins(options: BackfillOptions, db: Db) {
  return db`
    FROM articles a
    JOIN sources s ON s.id = a.source_id
    JOIN publications p ON p.article_id = a.id
    LEFT JOIN LATERAL (
      SELECT an0.id, an0.input_revision, an0.relevance, an0.category, an0.tags, an0.subjects, an0.title_zh, an0.summary_zh,
             an0.reason_zh, an0.score, an0.selected, an0.prompt_version, an0.model, an0.receipt_ids, an0.output,
             an0.business_line, an0.sub_topic, an0.priority
      FROM analyses an0
      WHERE an0.article_id = a.id
      ORDER BY an0.input_revision DESC, an0.id DESC LIMIT 1
    ) an ON TRUE
    LEFT JOIN editorial_overrides eo ON eo.article_id = a.id
  `;
}

/** The shared scope: public rows of the current revision that still lack a business line. */
function scopeWhere(options: BackfillOptions, db: Db) {
  return db`
    p.visibility = 'public' AND p.eligible
    AND an.id IS NOT NULL AND an.input_revision = a.revision
    AND (${options.source ?? null}::text IS NULL OR a.source_id = ${options.source ?? null})
  `;
}

/** A row needs the backfill when its projection has no business line yet. */
function needsProjection(sqlDb: Db) {
  return sqlDb`(p.business_line IS NULL
    OR (p.business_line IN ('margin', 'wealth') AND p.sub_topic IS NULL)
    OR (p.business_line = 'margin' AND p.priority IS NULL))`;
}

/** The public rows whose newest analysis of the current revision has no business line yet. */
export async function findBackfillCandidates(options: BackfillOptions, db: Db = sql): Promise<BackfillCandidate[]> {
  const rows = await db<Array<{
    id: string;
    source_id: string;
    title: string;
    revision: number;
    body_text: string | null;
    excerpt: string | null;
    x_post: Record<string, any> | null;
    analysis_id: number;
    category: string | null;
    tags: string[];
    business_line: string | null;
  }>>`
    SELECT a.id, a.source_id, a.title, a.revision, a.body_text, a.excerpt, a.x_post,
           an.id AS analysis_id, an.category, an.tags, an.business_line
    ${scopeJoins(options, db)}
    WHERE ${scopeWhere(options, db)}
      AND ${needsProjection(db)} AND eo.article_id IS NULL
    ORDER BY a.timeline_at, a.id
    ${options.limit === undefined ? db`` : db`LIMIT ${options.limit}`}
  `;
  return rows.map(row => {
    const analysis: AnalysisSource = {
      id: row.analysis_id,
      input_revision: row.revision,
      relevance: null,
      category: row.category,
      tags: row.tags ?? [],
      subjects: [],
      title_zh: null,
      summary_zh: null,
      reason_zh: null,
      score: null,
      selected: null,
      prompt_version: null,
      model: null,
      receipt_ids: [],
      output: null,
      business_line: row.business_line,
      sub_topic: null,
      priority: null,
    };
    const article: ArticleMaterial = { id: row.id, revision: row.revision, title: row.title, body_text: row.body_text, excerpt: row.excerpt, x_post: row.x_post };
    return {
      articleId: row.id,
      sourceId: row.source_id,
      title: row.title,
      revision: row.revision,
      analysisId: row.analysis_id,
      currentBusinessLine: row.business_line,
      classification: classifyCandidate(analysis, article),
    };
  });
}

async function countScope(options: BackfillOptions, db: Db): Promise<{ overrides: number; classified: number }> {
  const [overrides] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n
    ${scopeJoins(options, db)}
    WHERE ${scopeWhere(options, db)}
      AND ${needsProjection(db)} AND eo.article_id IS NOT NULL
  `;
  const [classified] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n
    ${scopeJoins(options, db)}
    WHERE ${scopeWhere(options, db)}
      AND NOT ${needsProjection(db)}
  `;
  return { overrides: Number(overrides?.n ?? 0), classified: Number(classified?.n ?? 0) };
}

/** The projection's public state, read inside the transaction before and after the write. */
async function readPublicState(tx: Tx, articleId: string): Promise<PublicState | null> {
  const [row] = await tx<PublicState[]>`
    SELECT visibility, eligible, selected, visible_after FROM publications WHERE article_id = ${articleId}`;
  return row ?? null;
}

function samePublicState(before: PublicState | null, after: PublicState | null): boolean {
  if (!before || !after) return before === after;
  const sameTime = (a: Date | null, b: Date | null) => (a === null && b === null) || (!!a && !!b && a.getTime() === b.getTime());
  return before.visibility === after.visibility
    && before.eligible === after.eligible
    && before.selected === after.selected
    && sameTime(before.visible_after, after.visible_after);
}

/**
 * Fills the business fields of one public article inside a single transaction.
 *
 * Two cases, and the safer one is preferred:
 *   - The newest analysis already carries a business line: the projection is stale and only needs
 *     rebuilding. No new analysis row is written at all.
 *   - The analysis has no business line (the rows that predate the columns): the newest analysis is
 *     copied into a new rule row that carries the business fields and points at the row it copied.
 *     The original row is never changed.
 *
 * Either way the article's public state (visibility, eligible, selected, visible_after) must not
 * change: a change rolls the whole article back.
 */
export async function backfillArticle(articleId: string, runId: string, db: Db = sql): Promise<{
  articleId: string;
  analysisId: number;
  classification: BusinessClassification;
  copiedAnalysis: boolean;
} | null> {
  const run = async (tx: Tx) => {
    const [article] = await tx<ArticleMaterial[]>`
      SELECT id, revision, title, body_text, excerpt, x_post FROM articles WHERE id = ${articleId} FOR UPDATE`;
    if (!article) return null;
    const [analysis] = await tx<AnalysisSource[]>`
      SELECT id, input_revision, relevance, category, business_line, sub_topic, priority, tags, subjects, title_zh, summary_zh,
             reason_zh, score, selected, prompt_version, model, receipt_ids, output
      FROM analyses WHERE article_id = ${articleId} ORDER BY input_revision DESC, id DESC LIMIT 1`;
    if (!analysis || analysis.input_revision !== article.revision) return null;
    const [override] = await tx<{ article_id: string }[]>`SELECT article_id FROM editorial_overrides WHERE article_id = ${articleId}`;
    if (override) return null;
    const before = await readPublicState(tx, articleId);
    if (!before) return null;

    const classification = classifyCandidate(analysis, article);
    let analysisId = analysis.id;
    let copiedAnalysis = false;
    if (analysis.business_line === null) {
      // The new row keeps the old judgement's own fields; only the business fields and the pointer to
      // the copied row are added. The copied row itself stays untouched.
      const output = {
        ...(analysis.output ?? {}),
        businessLine: classification.businessLine,
        subTopic: classification.subTopic,
        priority: classification.priority,
        ruleBackfill: { copiedFromAnalysisId: analysis.id, runId, at: new Date().toISOString() },
      };
      const [created] = await tx<{ id: number }[]>`
        INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, receipt_ids, relevance, category,
          business_line, sub_topic, priority, tags, subjects, title_zh, summary_zh, reason_zh, score, selected, output)
        VALUES (${articleId}, ${analysis.input_revision}, 'rule', ${analysis.model}, ${analysis.prompt_version}, ${analysis.receipt_ids},
          ${analysis.relevance}, ${analysis.category}, ${classification.businessLine}, ${classification.subTopic}, ${classification.priority},
          ${analysis.tags}, ${analysis.subjects}, ${analysis.title_zh}, ${analysis.summary_zh}, ${analysis.reason_zh},
          ${analysis.score}, ${analysis.selected}, ${tx.json(output as never)})
        RETURNING id`;
      analysisId = created!.id;
      copiedAnalysis = true;
    }

    await publishArticleTx(tx, articleId);
    const after = await readPublicState(tx, articleId);
    if (!samePublicState(before, after)) {
      throw new Error(`public state changed (visibility ${before.visibility}->${after?.visibility}, eligible ${before.eligible}->${after?.eligible}, selected ${before.selected}->${after?.selected}); the article is rolled back`);
    }
    return { articleId, analysisId, classification, copiedAnalysis };
  };
  // The transaction belongs to the caller: a test may hand its own transaction.
  return "begin" in db ? db.begin(run) : run(db as Tx);
}

function distribution(candidates: BackfillCandidate[]) {
  const businessLine: Record<string, number> = {};
  const subTopic: Record<string, number> = {};
  for (const candidate of candidates) {
    businessLine[candidate.classification.businessLine] = (businessLine[candidate.classification.businessLine] ?? 0) + 1;
    const key = candidate.classification.subTopic ?? "（无子类）";
    subTopic[key] = (subTopic[key] ?? 0) + 1;
  }
  return { businessLine, subTopic };
}

export async function backfillBusinessLine(options: BackfillOptions, deps: { db?: Db; runId?: string } = {}): Promise<BackfillReport> {
  if (options.execute && (options.limit === undefined || options.limit <= 0 || options.limit > MAX_LIMIT)) {
    throw new Error(`execution requires an explicit --limit within 1..${MAX_LIMIT}`);
  }
  const db = deps.db ?? sql;
  const candidates = await findBackfillCandidates(options, db);
  const scope = await countScope(options, db);
  const report: BackfillReport = {
    mode: options.execute ? "execute" : "dry-run",
    scope: options,
    candidates: candidates.length,
    skippedManualOverrides: scope.overrides,
    skippedAlreadyClassified: scope.classified,
    distribution: distribution(candidates),
    examples: candidates.slice(0, 10).map(candidate => ({
      articleId: candidate.articleId,
      title: candidate.title.slice(0, 80),
      businessLine: candidate.classification.businessLine,
      subTopic: candidate.classification.subTopic,
      priority: candidate.classification.priority,
    })),
  };
  if (!options.execute) return report;

  const runId = deps.runId ?? randomUUID();
  const applied: NonNullable<BackfillReport["applied"]> = [];
  const errors: NonNullable<BackfillReport["errors"]> = [];
  for (const candidate of candidates) {
    try {
      const result = await backfillArticle(candidate.articleId, runId, db);
      if (!result) continue;
      applied.push({
        articleId: result.articleId,
        analysisId: result.analysisId,
        businessLine: result.classification.businessLine,
        subTopic: result.classification.subTopic,
        priority: result.classification.priority,
        copiedAnalysis: result.copiedAnalysis,
      });
    } catch (error) {
      errors.push({ articleId: candidate.articleId, error: String(error instanceof Error ? error.message : error).slice(0, 500) });
    }
  }
  return { ...report, runId, applied, errors };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const options = parseBackfillArgs(argv);
  installModules(SERVER_MODULES);
  try {
    console.log(JSON.stringify(await backfillBusinessLine(options), null, 2));
  } finally {
    await stopBoss();
    await closeDb();
  }
}

if (import.meta.main) await main();
