// Offline inventory by default. Optional capture only visits known public pages.
// Applying an exact, verified archive batch is separate and makes no network requests.
import { constants } from "node:fs";
import { mkdir, open, opendir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { audit } from "@aihot/backend/audit";
import { contentHash, reviseMaterial } from "@aihot/backend/content/materials";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { closeDb, sql, type Db } from "@aihot/backend/db";
import { isSignInUrl, pageFetchable, pageRules, readableDocument } from "@aihot/backend/content/extract";
import { sha256, stableJson } from "@aihot/backend/lib/ids";
import { contentDocument } from "@aihot/backend/lib/page-content";
import { collapseWhitespace } from "@aihot/backend/lib/text";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import { admitListing, filterPublicationWindow } from "@aihot/backend/sources/filters";
import type { SourceRow } from "@aihot/backend/sources/types";
import { beijingDate } from "@aihot/contracts/time";
import { installModules } from "@aihot/backend/modules";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { inventory } from "./history-worker.ts";

const cutoff = new Date("2026-12-23T00:00:00.000Z");
const maxBytes = 2 * 1024 * 1024;
const doc = /[.](pdf|docx?|xlsx?|pptx?|zip)(?:[?#]|$)/i;
const focus = /两融|融资融券|担保品|信用账户|合约展期|保证金比例|融券|APP|手机端|条件单|网格交易/i;
type Target = {
  id: string; revision: number; title: string; url: string; source_id: string;
  published_at: Date | null; excerpt: string | null; has_html: boolean;
  latest: number | null; busy: boolean; duplicate: boolean; prior: string[] | null; different_title: boolean | null;
};
type Proof = { page: string; body: string; length: number };
type Evidence = { proof: Proof; text: string; html: string };
type Page = ReturnType<typeof contentDocument>;

async function targets(tx: Db, id?: string) {
  const pending = (await inventory("articles", cutoff, tx, id))
    .filter(i => !i.done && !i.protected && !i.picked && !i.eligible);
  if (!pending.length) return { rows: [], sources: [] };
  const latest = new Map(pending.map(i => [i.id, i.latest]));
  // Old text alone cannot prove the publication date and URL. Compare its digest, never restore it directly.
  const rows = await tx<Target[]>`
    SELECT a.id,a.revision,a.source_id,a.title,a.url,a.excerpt,a.published_at,
           coalesce(octet_length(a.body_html)>0,false) AS has_html,
           (a.processing_state='new' AND a.processing_queued_at IS NOT NULL OR a.processing_attempt_tag IS NOT NULL) AS busy,
           EXISTS (SELECT 1 FROM articles b WHERE b.url=a.url AND b.id<>a.id) AS duplicate,
           old.prior,old.different_title
      FROM articles a JOIN sources s ON s.id=a.source_id
      LEFT JOIN LATERAL (
        SELECT array_agg(DISTINCT encode(sha256(convert_to(
          btrim(regexp_replace(ar.body_text,'[[:space:]]+',' ','g')),'UTF8')),'hex')) AS prior,
          bool_or(ar.title IS DISTINCT FROM a.title) AS different_title
        FROM article_revisions ar WHERE ar.article_id=a.id AND ar.revision<a.revision
          AND nullif(btrim(ar.body_text),'') IS NOT NULL
      ) old ON true
     WHERE a.id=ANY(${tx.array(pending.map(i => i.id))}::text[])
       AND coalesce(octet_length(a.body_text),0)=0 AND a.x_post IS NULL AND a.x_article IS NULL
       AND s.enabled AND s.kind IN ('rss','web_list') AND a.body_status='unconfirmed'
       AND a.url !~* '^https?://mp[.]weixin[.]qq[.]com/' AND NOT (s.tags @> ARRAY['公众号']::text[])
     ORDER BY a.id`;
  for (const row of rows) row.latest = latest.get(row.id)!;
  const ids = [...new Set(rows.map(row => row.source_id))];
  const sources = ids.length ? await tx<SourceRow[]>`SELECT * FROM sources WHERE id IN ${tx(ids)}` : [];
  return { rows, sources };
}

function snapshot() {
  return sql.begin("isolation level repeatable read read only", async tx => {
    await tx`SET LOCAL statement_timeout='20s'`;
    return targets(tx);
  });
}

function http(value: string | undefined) {
  const u = value && URL.parse(value);
  return u && /^https?:$/.test(u.protocol) && !u.username && !u.password && !u.hash && !u.port ? u : null;
}

function hold(a: Target, source: SourceRow, url: URL | null) {
  if (!url || !pageFetchable(url.href, source.kind) || isSignInUrl(url.href) || /(^|\.)weixin\.qq\.com\.?$/i.test(url.hostname)) return "urlReview";
  if (a.duplicate) return "ambiguous";
  if (a.busy) return "processingReview";
  if (doc.test(url.href)) return "document";
  if (!a.published_at || a.published_at >= cutoff || !a.title.trim()) return "metadataReview";
  if (a.has_html) return "storedHtml";
  if (a.different_title || (a.prior?.length ?? 0) > 1) return "revisionConflict";
  const base = source.kind === "rss" ? source.config.feedUrl : source.config.url;
  const origins = [base, ...(source.config.allowUrlPrefixes ?? [])].map(v => http(v)?.origin);
  if (!origins.includes(url.origin) || pageRules(source.config).bodyUrlSuffix) return "sourceReview";
  const entries = admitListing([{ url: a.url, title: a.title, publishedAt: a.published_at, excerpt: a.excerpt }], source);
  if (filterPublicationWindow(entries, source.config.publishedAfter)[0]?.url !== a.url) return "listingReview";
  return null;
}

// Only article-level declarations from the original file. No JSON-LD contexts are fetched.
// A recommendation or a modification time cannot fill the identity of the current page.
function declarations(page: Page) {
  const urls = new Set<string | undefined>(), dates: string[] = [], titles: string[] = [];
  let restricted = false, articles = 0;
  const addUrl = (value: unknown) => urls.add(typeof value === "string" ? http(value)?.href : undefined);
  for (const link of page.querySelectorAll('link[rel~="canonical"]')) addUrl(link.getAttribute("href"));
  for (const meta of page.querySelectorAll("meta")) {
    const name = (meta.getAttribute("name") ?? "").toLowerCase();
    const property = meta.getAttribute("property");
    const value = meta.getAttribute("content") ?? "";
    if (property === "og:url" || name === "articleurl") addUrl(value);
    if (property === "og:title" || name === "articletitle") titles.push(value);
    if (property === "article:published_time" || meta.getAttribute("itemprop") === "datePublished"
        || ["pubdate","parsely-pub-date","datepublished"].includes(name)) {
      dates.push(value);
      // The common extractor recognizes lower-case pubdate. Preserve the declared value.
      if (name === "pubdate" || name === "datepublished") meta.setAttribute("name","pubdate");
    }
  }
  for (const time of page.querySelectorAll('time[itemprop~="datePublished"][datetime]')) dates.push(time.getAttribute("datetime")!);
  const article = (node: unknown, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 6) return;
    if (Array.isArray(node)) {
      for (const child of node) article(child, depth+1);
      return;
    }
    const item = node as Record<string, unknown>;
    article(item["@graph"],depth+1);
    if (item.isAccessibleForFree !== undefined && !/^(true|1)$/i.test(String(item.isAccessibleForFree))) restricted = true;
    for (const part of [item.hasPart].flat()) {
      if (part && typeof part === "object" && "isAccessibleForFree" in part &&
          !/^(true|1)$/i.test(String(part.isAccessibleForFree))) restricted = true;
    }
    const types = [item["@type"]].flat();
    if (!types.some(t => typeof t === "string" && /^(?:https?:\/\/schema[.]org\/)?(?:NewsArticle|Article|BlogPosting|ReportageNewsArticle)$/.test(t))) return;
    // Multiple articles on a list page cannot supply separate pieces of one identity.
    if (++articles > 1) urls.add(undefined);
    if ("url" in item) addUrl(item.url);
    const main = item.mainEntityOfPage;
    if (typeof main === "string") addUrl(main);
    else if (main && typeof main === "object") {
      if ("@id" in main) addUrl(main["@id"]);
      if ("url" in main) addUrl(main.url);
    }
    if ("datePublished" in item) dates.push(typeof item.datePublished === "string" ? item.datePublished : "");
    if ("headline" in item) titles.push(typeof item.headline === "string" ? item.headline : "");
  };
  for (const script of page.querySelectorAll('script[type="application/ld+json"]')) {
    let data: unknown;
    try { data = JSON.parse(script.textContent ?? ""); }
    catch { continue; }
    article(data);
  }
  return { urls, titles, dates, restricted };
}

function match(a: Target, source: SourceRow, doc: ReturnType<typeof parsePage>): Evidence | string {
  const { page, raw, dates, titles, restricted } = doc;
  const headings = [...page.querySelectorAll("h1")].map(el => el.textContent ?? "");
  const names = [...headings, ...titles];
  if (!names.length || names.some(t => collapseWhitespace(t) !== collapseWhitespace(a.title))) return "titleConflict";
  if (restricted || page.querySelector("base, input[type=password]") ||
      /内容已被删除|环境异常|完成验证后|访问过于频繁|请登录后|登录后查看|安全验证|人机验证|仅限会员|本文已下架|付费阅读|�/.test(page.body.textContent ?? ""))
    return "unavailable";
  const rules = pageRules(source.config);
  const sameDay = (v?: Date | null) => !!v && beijingDate(v) === beijingDate(a.published_at!);
  if (!dates.length || dates.some(d => !sameDay(readPublicationDate(d, rules.utcOffset).publishedAt))) return "dateConflict";
  const body = readableDocument(page, a.url, rules);
  if (!body || !sameDay(body.publishedAt)) return "insufficient";
  const text = collapseWhitespace(body.text);
  if (text.length < 200 || Buffer.byteLength(body.html) > maxBytes || text === collapseWhitespace(a.title) || text === collapseWhitespace(a.excerpt ?? "")) return "insufficient";
  if (a.prior?.length && !a.prior.includes(sha256(text))) return "revisionConflict";
  return { proof: { page: sha256(raw), body: sha256(text), length: Array.from(text).length },
    text: body.text, html: body.html };
}

function parsePage(raw: Buffer) {
  const page = contentDocument(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  return { raw, page, ...declarations(page) };
}

// Sequential reads bound memory to one original at a time. Links out of the directory are never followed.
async function readPage(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > maxBytes) return null;
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size) return null;
    const raw = bytes.subarray(0, stat.size);
    return parsePage(raw);
  } finally { await file.close(); }
}

function reference(a: Target, source: SourceRow) {
  return sha256(stableJson([a, source.kind, source.config]));
}

function batchLimit(n: number) {
  if (!Number.isInteger(n) || n < 1 || n > 25) throw new Error("bad limit");
}

export async function pagePlan(folder?: string, limit = 10, apply?: string) {
  batchLimit(limit);
  if (apply !== undefined && (!folder || !/^[0-9a-f]{64}$/.test(apply))) throw new Error("bad plan");
  const { rows, sources } = await snapshot();
  const paths = new Map<string, string>();
  const bySource = new Map(sources.map(s => [s.id, s]));
  const seen = new Set<string>();
  const matches = new Map<string, Proof | string>();
  const grouped = Map.groupBy(rows, a => http(a.url)?.href);
  let examined = 0, rejected = 0, unmatched = 0;
  for (const [url, group] of grouped) {
    if (!url || group.length !== 1) continue;
    const a = group[0], reason = hold(a, bySource.get(a.source_id)!, http(url));
    if (reason) matches.set(url, reason);
  }
  if (folder) {
    for await (const entry of await opendir(folder)) {
      if (!entry.isFile() || !/[.]html?$/i.test(entry.name)) continue;
      examined++;
      // A malformed page is kept outside the plan, and its content and path are never logged.
      const result = await readPage(join(folder, entry.name)).catch(() => null);
      if (!result) { rejected++; continue; }
      const { urls } = result;
      const [url] = urls;
      if (!url || urls.size !== 1) {
        rejected++;
        for (const ref of urls) if (ref && grouped.has(ref)) matches.set(ref, "urlConflict");
        continue;
      }
      const group = grouped.get(url);
      if (!group || group.length !== 1) { unmatched++; continue; }
      if (seen.has(url)) {
        if (matches.get(url) !== "urlConflict") matches.set(url, "ambiguous");
        continue;
      }
      seen.add(url);
      if (matches.has(url)) continue;
      const a = group[0];
      try {
        const verified = match(a, bySource.get(a.source_id)!, result);
        matches.set(url, typeof verified === "string" ? verified : verified.proof);
        if (typeof verified !== "string") paths.set(url, join(folder, entry.name));
      }
      catch { matches.set(url, "unavailable"); }
    }
  }
  const counts: Record<string, number> = {}, priority: Record<string, number> = {};
  const candidates: Patch[] = [];
  const records = rows.map(a => {
    const url = http(a.url)?.href;
    const result = !url ? "urlReview" : grouped.get(url)!.length !== 1 ? "ambiguous" :
      matches.get(url) ?? (a.prior?.length ? "priorRevision" : "needsPage");
    const status = typeof result === "string" ? result : "candidate";
    counts[status] = (counts[status] ?? 0) + 1;
    if (focus.test(a.title)) priority[status] = (priority[status] ?? 0) + 1;
    const ref = reference(a, bySource.get(a.source_id)!);
    if (typeof result !== "string") candidates.push({ a, path: paths.get(url!)!, proof: result, ref });
    return { ref, status, proof: typeof result === "string" ? undefined : result };
  });
  candidates.sort((x,y) => +focus.test(y.a.title) - +focus.test(x.a.title));
  const batch = candidates.slice(0,limit);
  const batchDigest = batch.length ? sha256(stableJson({ cutoff, limit, batch: batch.map(({ref,proof}) => ({ref,proof})) })) : null;
  if (apply !== undefined) {
    if (!batchDigest || apply !== batchDigest) throw new Error("changed plan");
    await restore(batch, apply, bySource);
  }
  return { cutoff: cutoff.toISOString(), total: rows.length, examined, rejected, unmatched, counts,
    priority, digest: sha256(stableJson(records)), records, planned: batch.length, batchDigest, applied: apply ? batch.length : 0 };
}

type Patch = { a: Target; path: string; proof: Proof; ref: string };

// Do all file I/O before locking the database. Only keep the small, verified body batch.
async function restore(batch: Patch[], digest: string, sources: Map<string, SourceRow>) {
  let size = 0;
  const originals: Evidence[] = [];
  for (const p of batch) {
    const doc = await readPage(p.path);
    if (!doc || sha256(doc.raw) !== p.proof.page || doc.urls.size !== 1 || !doc.urls.has(http(p.a.url)!.href))
      throw new Error("changed archive");
    const body = match(p.a, sources.get(p.a.source_id)!, doc);
    if (typeof body === "string" || stableJson(body.proof) !== stableJson(p.proof)) throw new Error("changed evidence");
    size += Buffer.byteLength(body.html) + Buffer.byteLength(body.text);
    if (size > 12 * 1024 * 1024) throw new Error("smaller batch required");
    originals.push(body);
  }
  await sql.begin("isolation level serializable", async tx => {
    await tx`SET LOCAL lock_timeout='3s'`;
    await tx`SET LOCAL statement_timeout='15s'`;
    // A concurrent editor or source change must invalidate the entire plan, not only one row.
    const ids = batch.map(p => p.a.id);
    const locks = await tx`SELECT a.id FROM articles a JOIN sources s ON s.id=a.source_id
      WHERE a.id IN ${tx(ids)} ORDER BY a.id FOR UPDATE OF a FOR SHARE OF s`;
    if (locks.length !== batch.length) throw new Error("missing article");
    for (const [index, p] of batch.entries()) {
      const { rows: [a], sources: [source] } = await targets(tx, p.a.id);
      if (!a || !source || reference(a, source) !== p.ref || hold(a, source, http(a.url)))
        throw new Error("changed target");
      const body = originals[index]!;
      await reviseMaterial(tx, a.id, {
        set: tx`body_text=${body.text}, body_html=${body.html}, body_status='ok'`,
        title: a.title, bodyText: body.text, hash: contentHash({ title: a.title, bodyText: body.text, excerpt: a.excerpt }),
      });
      // Keep this revision for explicit historical replay. The live sweeper queues 'new' articles.
      const held = await tx`UPDATE articles SET processing_state='skipped'
        WHERE id=${a.id} AND NOT EXISTS (SELECT 1 FROM publications WHERE article_id=${a.id} AND (eligible OR selected))
        RETURNING id`;
      if (!held.length) throw new Error("unexpected publication");
      await audit("history-pages", "history.restore-body", "content:" + a.id, "public-original",
        { revision: a.revision }, { revision: a.revision + 1, digest, proof: p.proof }, { db: tx });
    }
  });
}

const agent = "NewsBriefHistory";
const headers = { "user-agent": agent + "/1.0", accept: "text/html,application/xhtml+xml" };

// Fail closed on unclear policy. A more specific Allow never overrides a denial in this small batch tool.
async function robots(origin: string, request: typeof guardedFetch) {
  const url = origin + "/robots.txt";
  const res = await request(url, { headers: { ...headers, accept:"text/plain" }, timeoutMs: 8000, maxBytes: 512000, maxRedirects: 0 });
  if (res.url !== url || res.truncated) return null;
  if (res.status === 404 || res.status === 410) return [];
  if (res.status !== 200 || !/^text\/plain\b/i.test(res.headers.get("content-type") ?? "")) return null;
  const deny: string[] = [];
  let active = false, directives = false;
  for (const line of res.text().split(/[\r\n]+/)) {
    const rule = line.split("#")[0]!.trim();
    if (!rule) continue;
    const i = rule.indexOf(":");
    if (i < 1 || rule.includes("�")) return null;
    const name = rule.slice(0,i).trim().toLowerCase(), value = rule.slice(i+1).trim();
    if (name === "user-agent") {
      if (directives) active = false;
      directives = false;
      if (value === "*" || agent.toLowerCase().includes(value.toLowerCase())) active = true;
      continue;
    }
    directives = true;
    if (!active) continue;
    if (name === "crawl-delay" && !(Number(value) <= 2)) return null;
    if (name === "disallow" && value) deny.push(decodeURIComponent(value.split(/[*$]/)[0]!));
  }
  return deny;
}

function online(a: Target, source: SourceRow) {
  const u = http(a.url);
  if (!u || u.protocol !== "https:" || u.hostname.endsWith(".") || !u.hostname.includes(".") ||
      u.href.length > 1500 || u.pathname === "/" || /%2f|%5c|%25|[\\;]/i.test(u.pathname) ||
      hold(a, source, u)) return null;
  // No feed, proxy, arbitrary endpoint, signed link or action URL. Article links must be on the registered site.
  const base = http(source.kind === "rss" ? source.config.feedUrl : source.config.url);
  if (base?.origin !== u.origin || base.pathname === u.pathname && !u.search ||
      /(?:^|\/)(?:api|admin|logout|login|download|auth|oauth|user|account)(?:[/.]|$)/i.test(u.pathname)) return null;
  for (const [key,v] of u.searchParams) {
    if (!/^(?:id|articleid|newsid|p|aid|contentid|infoid|docid)$/i.test(key) ||
        !/^[\da-z_-]{1,64}$/i.test(v) || u.searchParams.getAll(key).length !== 1) return null;
  }
  return u;
}

// New directory only, one page at a time, hard cap on requests and bytes. The opaque cursor survives
// applying a prior batch, including when none of the prior pages were usable.
export async function capture(folder: string, limit = 10, after = "", request = guardedFetch) {
  batchLimit(limit);
  if (process.env.COLLECT_ENABLED !== "true") throw new Error("collection disabled");
  if (after && !/^[01][a-f0-9]{64}$/.test(after)) throw new Error("bad cursor");
  const { rows, sources } = await snapshot();
  const bySource = new Map(sources.map(s => [s.id,s]));
  const grouped = Map.groupBy(rows, a => http(a.url)?.href);
  const queue = rows.flatMap(a => {
    const source = bySource.get(a.source_id)!, url = online(a, source);
    const key = (focus.test(a.title) ? "0" : "1") + sha256(a.id);
    return url && grouped.get(url.href)?.length === 1 && key > after ? [{ a, source, url, key }] : [];
  }).sort((x,y) => x.key < y.key ? -1 : x.key > y.key ? 1 : 0);
  await mkdir(folder, { mode: 0o700 });
  const batch = queue.slice(0,limit);
  const policies = new Map<string,string[] | null>();
  const results: Record<string,number> = {};
  const count = (kind: string) => { results[kind] = (results[kind] ?? 0) + 1; };
  let reads = 0;
  for (const { a, source, url, key } of batch) {
    const { origin, href } = url;
    if (!policies.has(origin)) policies.set(origin, await robots(origin, request).catch(() => null));
    const deny = policies.get(origin);
    let path: string;
    try { path = decodeURIComponent(url.pathname + url.search); }
    catch { count("urlReview"); continue; }
    if (!deny || deny.some(prefix => path.startsWith(prefix))) { count("policyReview"); continue; }
    await sleep(2000);
    reads++;
    const response = await request(href, { headers, timeoutMs: 15000, maxBytes, maxRedirects: 0 }).catch(() => null);
    if (!response || response.status !== 200 || response.url !== href || response.truncated ||
        !/^(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get("content-type") ?? "")) {
      if (!response || [401,403,429].includes(response.status) || response.status >= 500) policies.set(origin, null);
      count(response?.status === 429 ? "rateLimited" : "unavailable");
      continue;
    }
    const raw = response.body;
    try {
      const doc = parsePage(raw);
      const { urls } = doc;
      if (urls.size !== 1 || !urls.has(href)) { count("urlConflict"); continue; }
      const evidence = match(a,source,doc);
      if (typeof evidence === "string") { count(evidence); continue; }
    } catch { count("unavailable"); continue; }
    await writeFile(join(folder,key + ".html"), raw, { flag: "wx", mode: 0o600 });
    count("saved");
  }
  return { examined:batch.length, reads, results, next:queue.length > limit ? batch.at(-1)!.key : null };
}

export async function main(args: string[]) {
  try {
    const { values } = parseArgs({ args, options: { folder: { type:"string" }, report: { type:"string" },
      probe: { type:"boolean" }, after: { type:"string" }, limit: { type:"string" }, apply: { type:"string" } } });
    const limit = Number(values.limit ?? 10);
    if (values.probe && (!values.folder || values.apply !== undefined) || !values.probe && values.after !== undefined)
      throw new Error("bad mode");
    if (values.apply !== undefined && values.report !== undefined) throw new Error("use separate report");
    if (values.apply !== undefined) installModules(SERVER_MODULES);
    if (values.probe) console.log("HISTORY_CAPTURE", JSON.stringify(await capture(values.folder!,limit,values.after)));
    const report = await pagePlan(values.folder, limit, values.apply);
    if (values.report) await writeFile(values.report, stableJson(report) + "\n", { flag: "wx", mode: 0o600 });
    console.log("HISTORY_PAGES", JSON.stringify({ ...report, records: undefined }));
  } catch {
    console.error("HISTORY_PAGES_STOP");
    process.exitCode = 1;
  } finally { await stopBoss(); await closeDb(); }
}
if (import.meta.main) await main(process.argv.slice(2));
