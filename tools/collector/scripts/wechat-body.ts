// One-off body recovery for the unfinished WeChat subset of the December replay.
// No new articles, article-page requests, image downloads, provider calls or source cursor updates.
import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { audit } from "@aihot/backend/audit";
import { contentHash, reviseMaterial } from "@aihot/backend/content/materials";
import { closeDb, sql, type Db } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { sha256, stableJson } from "@aihot/backend/lib/ids";
import { collapseWhitespace, escapeXml } from "@aihot/backend/lib/text";
import { wechatPostUrl } from "@aihot/backend/lib/url";
import { installModules } from "@aihot/backend/modules";
import { admitListing, filterPublicationWindow } from "@aihot/backend/sources/filters";
import { parseFeed } from "@aihot/backend/sources/rss";
import type { Candidate, SourceRow } from "@aihot/backend/sources/types";
import { beijingDate } from "@aihot/contracts/time";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { inventory } from "./history-worker.ts";

const cutoff = new Date("2026-12-23T00:00:00.000Z");
const focus = /两融|融资融券|担保品|信用账户|展期|APP|手机端|条件单|网格交易/i;

type Target = {
  id: string; source_id: string; revision: number; title: string; url: string;
  published_at: Date | null; excerpt: string | null; media: { kind: string; url: string }[];
};
type Options = { archive?: string; seal?: string; after?: string; mode: "inventory" | "probe" | "apply"; sources: number; limit: number; expected?: string };
type Patch = { target: Target & { latest: number | null; published: boolean }; text: string; html: string; configHash: string };

export function options(args: string[]): Options {
  const { values } = parseArgs({ args, options: {
    archive: { type: "string" }, seal: { type: "string" },
    after: { type: "string" }, probe: { type: "boolean" }, apply: { type: "string" }, sources: { type: "string" }, limit: { type: "string" },
  } });
  if (values.apply !== undefined && (values.probe || !/^[0-9a-f]{64}$/.test(values.apply))) throw new Error("bad mode");
  if (values.after !== undefined && (!/^[01][a-f0-9]{64}$/.test(values.after) || !(values.probe || values.apply)))
    throw new Error("bad cursor");
  if (values.archive !== undefined && !values.archive) throw new Error("bad archive");
  if (values.seal !== undefined && (!values.archive || values.probe || values.after || values.sources || !/^[a-f0-9]{64}$/.test(values.seal)))
    throw new Error("bad seal");
  if (values.archive && !values.probe && !values.seal) throw new Error("bad archive");
  const sources = Number(values.sources ?? 3), limit = Number(values.limit ?? 10);
  if (!Number.isInteger(sources) || sources < 1 || sources > 100 || !Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new Error("bad scope");
  return { archive:values.archive, seal:values.seal, mode: values.apply ? "apply" : values.probe ? "probe" : "inventory", sources, limit, expected: values.apply, after: values.after };
}

// The signature can change. A missing or ambiguous issue number cannot be inferred from a title.
function identity(url: string) {
  const u = URL.parse(url);
  if (!u || u.port || ["__biz", "mid", "idx"].some(k => u.searchParams.getAll(k).length !== 1)) return null;
  return wechatPostUrl(url);
}

async function targets(db: Db, id?: string) {
  const unfinished = new Map((await inventory("wechat", cutoff, db, id))
    .filter(r => !r.done && !r.protected).map(r => [r.id, r]));
  if (!unfinished.size) return [];
  const rows = await db<Target[]>`
    SELECT a.id, a.source_id, a.revision, a.title, a.url, a.published_at, a.excerpt, a.media
    FROM articles a JOIN sources s ON s.id=a.source_id
    WHERE a.id IN ${db([...unfinished.keys()])} AND s.kind='rss'
      AND a.url ~* '^https?://mp[.]weixin[.]qq[.]com/s[/?]'
      AND a.body_status='pending' AND trim(coalesce(a.body_text,''))='' AND trim(coalesce(a.body_html,''))=''
      AND a.x_post IS NULL AND a.x_article IS NULL AND a.processing_attempt_tag IS NULL
      AND NOT (a.processing_state='new' AND a.processing_queued_at IS NOT NULL) ORDER BY a.source_id, a.id`;
  return rows.map(row => {
    const { latest, eligible, picked } = unfinished.get(row.id)!;
    // A standard material revision withdraws the previous projection. Keep live articles for review.
    return { ...row, latest, published: eligible || picked };
  });
}

async function feed(source: SourceRow) {
  const url = URL.parse(String(source.config.feedUrl));
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password ||
      /(^|\.)weixin\.qq\.com\.?$/i.test(url.hostname)) throw new Error("not a feed");
  const res = await guardedFetch(url.href, {
    privateFeedHost: true, maxRedirects: 0, timeoutMs: 20_000,
    headers: { accept: "application/rss+xml, application/atom+xml, application/xml" },
  });
  requireOk(res);
  // Never promote a description or an Atom summary, even on summaryIsBody feeds.
  const parsed = parseFeed(res.text(), res.url, { ...source, config: { ...source.config, summaryIsBody: false } });
  return filterPublicationWindow(admitListing(parsed, source), source.config.publishedAfter);
}

function match(target: Target, entries: Candidate[]) {
  if (!entries.length) return "outsideFeed";
  if (entries.length !== 1) return "ambiguous";
  const [c] = entries;
  if (collapseWhitespace(target.title) !== collapseWhitespace(c.title) || !target.published_at ||
      !c.publishedAt || beijingDate(c.publishedAt) !== beijingDate(target.published_at)) return "metadataMismatch";
  if (c.bodyStatus !== "ok" || !c.bodyText || !c.bodyHtml)
    return c.media?.some(m => m.kind === "image") ? "imageReview" : "insufficient";
  if (c.bodyText.includes("�") || /内容已被删除|环境异常|完成验证后|访问过于频繁|该内容已被发布者删除/.test(c.bodyText))
    return "invalidText";
  return { text: c.bodyText, html: c.bodyHtml };
}

async function commit(patches: Patch[], digest: string, archive?: string) {
  await sql.begin("isolation level serializable", async tx => {
    await tx`SET LOCAL lock_timeout='3s'`;
    for (const p of patches) {
      const { target: a } = p;
      const [source] = await tx`SELECT s.config FROM articles a JOIN sources s ON s.id=a.source_id
        WHERE a.id=${a.id} AND s.enabled AND s.participation_mode='editorial' FOR UPDATE OF a FOR SHARE OF s`;
      const [live] = await targets(tx, a.id);
      if (!source || sha256(stableJson(source.config)) !== p.configHash || !live ||
          stableJson(live) !== stableJson(a)) throw new Error("changed");
      await reviseMaterial(tx, a.id, {
        set: tx`body_text=${p.text}, body_html=${p.html}, body_status='ok'`,
        title: a.title, bodyText: p.text, hash: contentHash({ title: a.title, bodyText: p.text, excerpt: a.excerpt }),
      });
      // The standard revision resets processing. Keep historical work out of the live model queue.
      const held = await tx`UPDATE articles SET processing_state='skipped'
        WHERE id=${a.id} AND NOT EXISTS (SELECT 1 FROM publications WHERE article_id=${a.id} AND (eligible OR selected))
        RETURNING id`;
      if (!held.length) throw new Error("unexpected publication");
      await audit("wechat-body", "history.restore-body", "content:" + a.id, "rss-original",
        { revision: a.revision }, { revision: a.revision + 1, digest, ...(archive ? { archive, body:sha256(p.text) } : {}) }, { db: tx });
    }
  });
}

// Optional handoff after a trusted feed read. Store only matched plain text and opaque proof,
// never the RSS document, image markup, configuration or subscriber URLs.
const archiveLimit = 12 * 1024 * 1024;
type Original = { ref: string; text: string };
function reference(target: Patch["target"], configHash: string) {
  return sha256(stableJson({ target, configHash }));
}

async function readOriginals(path: string, seal: string): Promise<Original[]> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > archiveLimit || !stat.size || stat.nlink !== 1) throw new Error("invalid snapshot");
    const data = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(data, 0, data.length, 0);
    const bytes = data.subarray(0,bytesRead);
    if (bytesRead !== stat.size || sha256(bytes) !== seal) throw new Error("snapshot changed");
    const rows = JSON.parse(bytes.toString("utf8"));
    if (!Array.isArray(rows) || rows.length>10000 || !rows.every(o=>o && typeof o.ref==="string" &&
      /^[a-f0-9]{64}$/.test(o.ref) && typeof o.text==="string" && o.text.trim().length>280) ||
      new Set(rows.map(o=>o.ref)).size !== rows.length) throw new Error("invalid snapshot");
    return rows;
  } finally { await file.close(); }
}

async function useOriginals(opts: Options, targets: Patch["target"][], sources: SourceRow[]) {
  const originals = await readOriginals(opts.archive!,opts.seal!);
  const byRef = new Map<string, { target: Patch["target"]; configHash: string }>();
  const active = new Map(sources.filter(s=>s.enabled && s.config.feedUrl).map(s=>[s.id,sha256(stableJson(s.config))]));
  // Match the current revision and configuration. A new duplicate in this subscription is a conflict.
  for (const group of Map.groupBy(targets, r=>r.source_id).values()) {
    const configHash = active.get(group[0].source_id);
    if (!configHash) continue;
    for (const [key, records] of Map.groupBy(group, r=>identity(r.url))) {
      const target = records[0];
      if (key && records.length===1 && !target.published) byRef.set(reference(target,configHash), { target, configHash });
    }
  }
  const candidates = originals.filter(o=>byRef.has(o.ref));
  const page = candidates.slice(0,opts.limit);
  const digest = page.length ? sha256(stableJson({ cutoff, seal:opts.seal, limit:opts.limit, refs:page.map(o=>o.ref) })) : null;
  const report = { archived:originals.length, unmatched:originals.length-candidates.length, ready:candidates.length,
    planned:page.length, digest, applied:0 };
  if (opts.mode === "apply") {
    if (process.env.COLLECT_ENABLED !== "true") throw new Error("collection disabled");
    if (!digest || opts.expected !== digest) throw new Error("plan changed");
    await commit(page.map(o=>({ ...byRef.get(o.ref)!, text:o.text, html:"<p>"+escapeXml(o.text)+"</p>" })),digest,opts.seal);
    report.applied = page.length;
  }
  return report;
}

export async function recover(opts: Options) {
  const { rows, sources } = await sql.begin("isolation level repeatable read read only", async tx => {
    const rows = await targets(tx);
    const ids = [...new Set(rows.map(a => a.source_id))];
    // Base priority on the entire historical window: applying page one must not reorder page two.
    const sources = ids.length ? await tx<(SourceRow & { priority: boolean })[]>`
      SELECT s.*, EXISTS (SELECT 1 FROM articles a WHERE a.source_id=s.id AND a.title ~* ${focus.source}
        AND a.discovered_at<${cutoff} AND a.created_at<${cutoff}) AS priority
      FROM sources s WHERE s.id IN ${tx(ids)}` : [];
    return { rows, sources };
  });
  const groups = Map.groupBy(rows, a => a.source_id);
  const priorities = new Map([...groups].map(([id, posts]) => [id, posts.filter(a => focus.test(a.title)).length]));
  const available = sources.filter(s => s.enabled && s.config.feedUrl)
    .map(s => ({ source:s, key:(s.priority ? "0" : "1") + sha256(s.id) }))
    .filter(s => s.key > (opts.after ?? "")).sort((a,b) => a.key.localeCompare(b.key, "en"));
  const page = available.slice(0,opts.sources);
  // Some feed proxies encode the actual image in a query parameter. Compare both keys without
  // fetching images, disclosing URLs or treating either kind of uniqueness as evidence of a body.
  const images = rows.map(a => a.media.filter(m => m.kind === "image" && m.url).map(m => m.url));
  const uniquePosts = (key: (url: string) => string) => {
    const sets = images.map(urls => new Set(urls.map(key)));
    const refs = new Map<string, number>();
    for (const urls of sets) for (const url of urls) refs.set(url, (refs.get(url) ?? 0) + 1);
    return sets.filter(urls => [...urls].some(url => refs.get(url) === 1)).length;
  };
  const report = {
    pending: rows.length, sources: groups.size, focus: [...priorities.values()].reduce((a,b) => a+b, 0),
    withImage: images.filter(urls => urls.length).length,
    uniqueImageUrl: uniquePosts(url => url), uniqueImagePath: uniquePosts(url => url.split("?")[0]!),
    feedsRead: 0, feedFailures: 0, examined: 0, results: {} as Record<string, number>,
    next: opts.mode !== "inventory" && available.length > page.length ? page.at(-1)!.key : null,
    planned: 0, applied: 0, digest: null as string | null,
    archived: 0, unmatched: 0, ready: 0, seal: opts.seal ?? null,
  };
  if (opts.archive && opts.seal) {
    return { ...report, ...await useOriginals(opts, rows, sources), next:null };
  }
  if (opts.mode === "inventory") return report;
  if (process.env.COLLECT_ENABLED !== "true") throw new Error("collection disabled");
  const count = (key: string, n = 1) => { report.results[key] = (report.results[key] ?? 0) + n; };
  const batch: Patch[] = [];
  const originals: (Original & { priority: boolean })[] = [];
  let bytes = 0;
  for (const { source } of page) {
    const posts = groups.get(source.id)!;
    report.examined += posts.length;
    if (report.feedsRead + report.feedFailures) await sleep(1000);
    let entries: Candidate[];
    try { entries = await feed(source); }
    catch { report.feedFailures++; count("unread", posts.length); continue; }
    report.feedsRead++;
    const listed = Map.groupBy(entries, c => identity(c.url));
    const stored = Map.groupBy(posts, a => identity(a.url));
    for (const a of posts) {
      const key = identity(a.url);
      if (!key || stored.get(key)!.length !== 1) { count("ambiguous"); continue; }
      const found = match(a, listed.get(key) ?? []);
      if (typeof found === "string") { count(found); continue; }
      if (a.published) { count("publishedReview"); continue; }
      const configHash = sha256(stableJson(source.config));
      if (opts.archive) {
        if (found.text.includes(String(source.config.feedUrl))) { count("review"); continue; }
        bytes += Buffer.byteLength(found.text);
        if (bytes > archiveLimit || originals.length >= 10000) throw new Error("smaller source batch required");
        originals.push({ ref:reference(a,configHash), text:found.text, priority:focus.test(a.title) });
      } else batch.push({ target: a, ...found, configHash });
      count("ready");
    }
    batch.sort((a,b) => +focus.test(b.target.title) - +focus.test(a.target.title));
    if (batch.length > opts.limit) batch.length = opts.limit;
  }
  if (opts.archive) {
    originals.sort((a,b)=>+b.priority - +a.priority || a.ref.localeCompare(b.ref,"en"));
    const json = stableJson(originals.map(({ref,text})=>({ ref, text })));
    if (Buffer.byteLength(json)>archiveLimit) throw new Error("smaller source batch required");
    await writeFile(opts.archive,json,{flag:"wx",mode:0o600});
    const seal = sha256(json);
    return { ...report, ...await useOriginals({...opts, seal}, rows, sources), seal };
  }
  report.planned = batch.length;
  if (batch.length) report.digest = sha256(stableJson({ cutoff, sources: opts.sources, after:opts.after, page:page.map(s => s.key), limit: opts.limit, batch }));
  if (opts.mode === "apply") {
    if (!report.digest || opts.expected !== report.digest || report.feedFailures) throw new Error("plan changed");
    await commit(batch, report.digest);
    report.applied = batch.length;
  }
  return report;
}

export async function main(args: string[]) {
  try {
    installModules(SERVER_MODULES);
    const opts = options(args);
    console.log("WECHAT_BODY", opts.mode, JSON.stringify(await recover(opts)));
  } catch {
    // Fetch and SQL errors can include credentials, destination URLs and the source document.
    console.error("WECHAT_BODY_STOP");
    process.exitCode = 1;
  } finally { await stopBoss(); await closeDb(); }
}
if (import.meta.main) await main(process.argv.slice(2));
