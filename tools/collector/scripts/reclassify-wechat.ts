// Controlled historical reclassification for WeChat sources. The default only reports work; execution
// requires one source and a hard limit. Every queued article goes through the admin's atomic rerun
// command, so attempt tags, receipts, processing backoff and the grouping handoff stay unchanged.
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { closeDb, sql, type Db } from "@aihot/backend/db";
import { rerun } from "@aihot/backend/admin/content";
import { ANALYZE_PROMPT_VERSION } from "@aihot/backend/editorial/analyze";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { installModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";

const MAX_LIMIT = 500;
const SOURCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})$/;

export interface ReclassifyOptions {
  execute: boolean;
  source?: string;
  limit?: number;
  from?: string;
  to?: string;
}

interface AnalysisClassification {
  prompt_version: string | null;
  business_line: string | null;
  sub_topic: string | null;
  priority: string | null;
}

export interface ReclassifyCandidate extends AnalysisClassification {
  id: string;
  source_id: string;
  title: string;
  revision: number;
  discovered_at: Date;
  processing_state: string;
  grouping_status: string;
}

export interface ReclassifyReport {
  mode: "dry-run" | "execute";
  promptVersion: string;
  scope: ReclassifyOptions;
  dateField: "discovered_at";
  toExclusive: true;
  selected: number;
  skippedManualOverrides: number;
  processing: Record<string, number>;
  grouping: Record<string, number>;
  estimatedRequests: { min: number; expected: number; max: number; note: string };
  candidates: ReclassifyCandidate[];
  runId?: string;
  queued?: Array<{ articleId: string; revision: number; requestId: string; jobId: string | null }>;
  errors?: Array<{ articleId: string; error: string }>;
}

function positiveLimit(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit <= 0 || limit > MAX_LIMIT) throw new Error(`--limit must be an integer between 1 and ${MAX_LIMIT}`);
  return limit;
}

function dateBoundary(value: string | undefined, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (DATE_ONLY.test(value)) {
    const date = new Date(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error(`--${name} must be a valid date`);
    return date.toISOString();
  }
  if (!DATE_TIME.test(value)) throw new Error(`--${name} must be YYYY-MM-DD or an ISO date-time with a timezone`);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`--${name} must be a valid date-time`);
  return date.toISOString();
}

/** No implicit execution and no unbounded/all-source execution. Dry-run can inspect any bounded scope. */
export function parseReclassifyArgs(argv: string[]): ReclassifyOptions {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      execute: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      source: { type: "string" },
      limit: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
    },
  });
  if (values.execute && values["dry-run"]) throw new Error("--execute and --dry-run are mutually exclusive");
  const source = values.source?.trim();
  if (values.source !== undefined && (!source || !SOURCE_PATTERN.test(source))) throw new Error("--source must be one safe source id");
  const limit = positiveLimit(values.limit);
  const from = dateBoundary(values.from, "from");
  const to = dateBoundary(values.to, "to");
  if (from && to && Date.parse(from) >= Date.parse(to)) throw new Error("--from must be earlier than --to");
  const execute = values.execute === true;
  if (execute && (!source || limit === undefined)) throw new Error("--execute requires both --source and --limit");
  return { execute, ...(source ? { source } : {}), ...(limit !== undefined ? { limit } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/** The latest judgement of the current revision must carry the current prompt and business contract. */
export function needsNewAnalysis(a: AnalysisClassification | null): boolean {
  if (!a || a.prompt_version !== ANALYZE_PROMPT_VERSION || a.business_line === null) return true;
  if (["margin", "wealth"].includes(a.business_line) && a.sub_topic === null) return true;
  return a.business_line === "margin" && a.priority === null;
}

function analysisNeedsUpdateSql(db: Db) {
  return db`(
    an.id IS NULL OR an.prompt_version IS DISTINCT FROM ${ANALYZE_PROMPT_VERSION} OR an.business_line IS NULL
    OR (an.business_line IN ('margin', 'wealth') AND an.sub_topic IS NULL)
    OR (an.business_line = 'margin' AND an.priority IS NULL)
  )`;
}

function scopedCondition(options: ReclassifyOptions, db: Db) {
  return db`
    s.tags @> ARRAY['公众号']::text[]
    AND (${options.source ?? null}::text IS NULL OR a.source_id = ${options.source ?? null})
    AND (${options.from ?? null}::timestamptz IS NULL OR a.discovered_at >= ${options.from ?? null}::timestamptz)
    AND (${options.to ?? null}::timestamptz IS NULL OR a.discovered_at < ${options.to ?? null}::timestamptz)
  `;
}

const fromLatestAnalysis = `
  FROM articles a
  JOIN sources s ON s.id = a.source_id
  LEFT JOIN LATERAL (
    SELECT an0.id, an0.prompt_version, an0.business_line, an0.sub_topic, an0.priority
    FROM analyses an0
    WHERE an0.article_id = a.id AND an0.input_revision = a.revision
    ORDER BY an0.id DESC LIMIT 1
  ) an ON TRUE
  LEFT JOIN editorial_overrides eo ON eo.article_id = a.id
`;

/** Only current revisions of WeChat-tagged sources that need a fresh analysis; human overrides win. */
export async function findReclassifyCandidates(options: ReclassifyOptions, db: Db = sql): Promise<ReclassifyCandidate[]> {
  return db<ReclassifyCandidate[]>`
    SELECT a.id, a.source_id, a.title, a.revision, a.discovered_at, a.processing_state, a.grouping_status,
           an.prompt_version, an.business_line, an.sub_topic, an.priority
    ${db.unsafe(fromLatestAnalysis)}
    WHERE ${scopedCondition(options, db)} AND ${analysisNeedsUpdateSql(db)} AND eo.article_id IS NULL
    ORDER BY a.discovered_at, a.id
    ${options.limit === undefined ? db`` : db`LIMIT ${options.limit}`}
  `;
}

async function countManualOverrides(options: ReclassifyOptions, db: Db): Promise<number> {
  const [row] = await db<{ count: number }[]>`
    SELECT count(*)::int AS count
    ${db.unsafe(fromLatestAnalysis)}
    WHERE ${scopedCondition(options, db)} AND ${analysisNeedsUpdateSql(db)} AND eo.article_id IS NOT NULL
  `;
  return Number(row?.count ?? 0);
}

function counts(rows: ReclassifyCandidate[], key: "processing_state" | "grouping_status"): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) out[row[key]] = (out[row[key]] ?? 0) + 1;
  return out;
}

interface RerunArticle {
  (articleId: string, requestId: string): Promise<{ jobId: string | null } | null>;
}

interface ReclassifyDependencies {
  db?: Db;
  rerunArticle?: RerunArticle;
  runId?: string;
}

/** Builds the same report for inspection and execution; only execution invokes the bounded rerun loop. */
export async function reclassifyWechat(options: ReclassifyOptions, deps: ReclassifyDependencies = {}): Promise<ReclassifyReport> {
  if (options.execute && (!options.source || !SOURCE_PATTERN.test(options.source) || options.limit === undefined || options.limit <= 0 || options.limit > MAX_LIMIT)) {
    throw new Error("execution requires one safe source and a limit within the allowed range");
  }
  const db = deps.db ?? sql;
  const candidates = await findReclassifyCandidates(options, db);
  const skippedManualOverrides = await countManualOverrides(options, db);
  const report: ReclassifyReport = {
    mode: options.execute ? "execute" : "dry-run",
    promptVersion: ANALYZE_PROMPT_VERSION,
    scope: options,
    dateField: "discovered_at",
    toExclusive: true,
    selected: candidates.length,
    skippedManualOverrides,
    processing: counts(candidates, "processing_state"),
    grouping: counts(candidates, "grouping_status"),
    estimatedRequests: {
      min: candidates.length,
      expected: candidates.length * 5,
      max: candidates.length * 6,
      note: "Per revision: normally prefilter + two scores + structure + one writing call; a prefilter block can stop at one and wording repair can add one. Regrouping, provider retries and budget backoff are not new planned requests.",
    },
    candidates,
  };
  if (!options.execute) return report;

  const runId = deps.runId ?? randomUUID();
  const rerunArticle = deps.rerunArticle ?? ((articleId: string, requestId: string) => rerun(articleId, "analyze", requestId, "script:reclassify-wechat"));
  const queued: NonNullable<ReclassifyReport["queued"]> = [];
  const errors: NonNullable<ReclassifyReport["errors"]> = [];
  for (const [index, candidate] of candidates.entries()) {
    const requestId = `wechat-${runId}-${index + 1}`;
    try {
      const result = await rerunArticle(candidate.id, requestId);
      if (!result) throw new Error("article disappeared before it could be queued");
      queued.push({ articleId: candidate.id, revision: candidate.revision, requestId, jobId: result.jobId });
    } catch (error) {
      errors.push({ articleId: candidate.id, error: String(error instanceof Error ? error.message : error).slice(0, 500) });
    }
  }
  return { ...report, runId, queued, errors };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const options = parseReclassifyArgs(argv);
  installModules(SERVER_MODULES);
  try {
    console.log(JSON.stringify(await reclassifyWechat(options), null, 2));
  } finally {
    await stopBoss();
    await closeDb();
  }
}

if (import.meta.main) await main();
