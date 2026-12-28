// What readers see of a group and a search: a folded card stands for the fact its representative
// reports (not an earlier fact with no selected report), and a query naming a company finds the
// articles about it that never write that name. And of a post's text: lists people type (a lead-in with
// "- " lines under it, items a blank line apart) are lists, a numbered section title or a switch between
// numbered and bulleted lines is not merged into one, and bare addresses read short and stay safe links.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { publishArticle } from "@aihot/backend/publication/publish";
import { textToHtml } from "@aihot/backend/content/sanitize";
import { addressRuns, shortAddresses } from "@aihot/contracts/addresses";
import { buildApp } from "../apps/api/src/app.ts";

const T = tag();
const OFFICIAL = `test-reading-official-${T}`;
const MEDIA = `test-reading-media-${T}`;
const LEAKS = `test-reading-leaks-${T}`;
const WECHAT = `test-reading-wechat-${T}`;
const app = await buildApp();

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${OFFICIAL}, 'Official', 'rss', 'T1', 'editorial', '2100-01-01'),
    (${MEDIA}, 'Media', 'rss', 'T2', 'editorial', '2100-01-01'),
    (${LEAKS}, 'Leaks', 'rss', 'T2', 'editorial', '2100-01-01'),
    (${WECHAT}, 'WeChat', 'rss', 'T1_5', 'editorial', '2100-01-01')`;
  await sql`UPDATE sources SET tags = ARRAY['公众号'] WHERE id = ${WECHAT}`;
});
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

let n = 0;
async function report(source: string, opts: {
  selected: boolean; hoursAgo: number; subjects?: string[]; title?: string; score?: number; relevance?: "pass" | "block";
  businessLine?: string; subTopic?: string; priority?: string;
}) {
  n += 1;
  const at = new Date(Date.now() - opts.hoursAgo * 3600_000);
  const { articleId } = await upsertMaterial({
    sourceId: source, url: `https://example.com/reading-${T}-${n}`, title: `Report ${n} ${T}`, bodyText: "body", bodyHtml: "<p>body</p>", bodyStatus: "ok", via: "fetch", publishedAt: at,
  });
  await sql`UPDATE articles SET discovered_at = ${at}, timeline_at = ${at} WHERE id = ${articleId}`;
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, business_line, sub_topic, priority, title_zh, summary_zh, score, selected, subjects, tags)
            VALUES (${articleId}, 1, 'rule', ${opts.relevance ?? "pass"}, 'fintech', ${opts.businessLine ?? "terminal"}, ${opts.subTopic ?? null}, ${opts.priority ?? null},
              ${opts.title ?? `标题${n}-${T}`}, ${`摘要${n}-${T}`}, ${opts.score ?? 80}, ${opts.selected}, ${opts.subjects ?? []}, ${[`t-${T}`]})`;
  return articleId;
}

test("a folded card's other sources are those of the fact its representative reports", async () => {
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories (public_id, title, first_report_at, latest_at) VALUES (${randomUUID()}, ${`S-${T}`}, now(), now()) RETURNING id`;
  const [leak] = await sql<{ id: number; public_id: string }[]>`INSERT INTO facts (public_id, story_id, title) VALUES (${`leak-${T}`}, ${story!.id}, '疑似泄露') RETURNING id, public_id`;
  const [launch] = await sql<{ id: number; public_id: string }[]>`INSERT INTO facts (public_id, story_id, title) VALUES (${`launch-${T}`}, ${story!.id}, '正式发布') RETURNING id, public_id`;
  // The leak came first and was not selected; the launch has an official and a media report.
  const leaked = await report(LEAKS, { selected: false, hoursAgo: 20 });
  const official = await report(OFFICIAL, { selected: true, hoursAgo: 2 });
  const media = await report(MEDIA, { selected: true, hoursAgo: 1 });
  await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${leak!.id}, ${leaked}, 'report'), (${launch!.id}, ${official}, 'report'), (${launch!.id}, ${media}, 'report')`;
  await sql`UPDATE articles SET grouping_status = 'complete', grouped_at = now() WHERE id IN ${sql([leaked, official, media])}`;
  for (const id of [leaked, official, media]) await publishArticle(id, { releasedAt: new Date(Date.now() - 60_000) });

  // This test's reports only.
  const res = await app.inject({ method: "GET", url: `/api/site/timeline?limit=40&tag=${encodeURIComponent(`t-${T}`)}` });
  const card = (JSON.parse(res.body).cards as Array<{ item: { id: string }; group: { factId: string; additionalSourceCount: number } | null }>)
    .find((c) => c.item.id === official || c.item.id === media);
  assert.ok(card, "the story has a card");
  assert.equal(card.item.id, official, "first-party representative");
  assert.equal(card.group?.factId, launch!.public_id, "the fact the representative reports");
  assert.equal(card.group?.additionalSourceCount, 1, "the launch's other source, not the leak's");
});

test("a query that names a company also finds the articles about it", async () => {
  const about = await report(MEDIA, { selected: false, hoursAgo: 3, subjects: ["CITIC"], title: `中信证券上线新系统 ${T}` });
  const mention = await report(MEDIA, { selected: false, hoursAgo: 4, title: `中信证券被一篇盘点顺带提到 ${T}` });
  const other = await report(MEDIA, { selected: false, hoursAgo: 5, title: `无关的新闻 ${T}` });
  for (const id of [about, mention, other]) await publishArticle(id);
  const search = async (q: string, tab = "") => {
    const res = await app.inject({ method: "GET", url: `/api/site/pool?q=${encodeURIComponent(q)}${tab}` });
    return (JSON.parse(res.body).items as Array<{ id: string }>).map((i) => i.id);
  };
  const latest = await search("中信证券");
  assert.ok(latest.includes(about), "the CITIC subject without the word");
  assert.ok(latest.includes(mention), "text matches stay");
  assert.ok(!latest.includes(other));
  const relevance = await search("中信证券", "&tab=relevance");
  assert.ok(relevance.indexOf(about) >= 0 && relevance.indexOf(about) < relevance.indexOf(mention), "the subject ranks first");
  // Only the whole query names the company: a narrower search stays a text search.
  assert.ok(!(await search(`中信证券 ${T}-nothing`)).includes(about));
});

test("publication projects business fields, prefers manual overrides and stays idempotent", async () => {
  const id = await report(WECHAT, { selected: false, hoursAgo: 1, businessLine: "margin", subTopic: "peer_data", priority: "P2" });
  const [originalBefore] = await sql<{ title: string; body_text: string }[]>`SELECT title, body_text FROM articles WHERE id = ${id}`;
  await publishArticle(id);
  await sql`INSERT INTO editorial_overrides (article_id, fields, version, reason) VALUES (${id}, ${sql.json({ businessLine: "wealth", subTopic: "product_shelf" })}, 1, 'business correction')`;
  await publishArticle(id);
  const [projected] = await sql<{ business_line: string; sub_topic: string; priority: string | null; revision: number }[]>`
    SELECT business_line, sub_topic, priority, revision FROM publications WHERE article_id = ${id}`;
  assert.deepEqual({ ...projected }, { business_line: "wealth", sub_topic: "product_shelf", priority: null, revision: 2 });
  const again = await publishArticle(id);
  assert.equal(again!.changed, false);
  const [after] = await sql<{ revision: number }[]>`SELECT revision FROM publications WHERE article_id = ${id}`;
  assert.equal(after!.revision, projected!.revision);
  const [originalAfter] = await sql<{ title: string; body_text: string }[]>`SELECT title, body_text FROM articles WHERE id = ${id}`;
  assert.deepEqual(originalAfter, originalBefore, "reclassification never rewrites the source article");
});

test("pool business filters compose in SQL and margin priority order is opt-in", async () => {
  const p3Newest = await report(WECHAT, { selected: false, hoursAgo: 1, businessLine: "margin", subTopic: "peer_data", priority: "P3" });
  const p0Older = await report(WECHAT, { selected: false, hoursAgo: 2, businessLine: "margin", subTopic: "quota_rate", priority: "P0" });
  const other = await report(WECHAT, { selected: false, hoursAgo: 3, businessLine: "margin", subTopic: "other", priority: "P2" });
  const wealth = await report(WECHAT, { selected: false, hoursAgo: 4, businessLine: "wealth", subTopic: "product_shelf" });
  for (const id of [p3Newest, p0Older, other, wealth]) await publishArticle(id);
  const get = async (query: string) => {
    const res = await app.inject({ method: "GET", url: `/api/site/pool?tag=${encodeURIComponent(`t-${T}`)}&${query}` });
    assert.equal(res.statusCode, 200);
    return JSON.parse(res.body) as { filters: Record<string, unknown>; items: Array<{ id: string; businessLine: string | null; subTopic: string | null; priority: string | null }> };
  };
  const latest = await get("businessLine=margin");
  assert.deepEqual(latest.items.map((x) => x.id), [p3Newest, p0Older, other]);
  const priority = await get("businessLine=margin&sort=priority");
  assert.deepEqual(priority.items.map((x) => x.id), [p0Older, other, p3Newest]);
  assert.deepEqual([priority.filters.businessLine, priority.filters.subTopic, priority.filters.sort], ["margin", null, "priority"]);
  const quota = await get("businessLine=margin&subTopic=quota_rate&sort=priority");
  assert.deepEqual(quota.items.map((x) => x.id), [p0Older]);
  assert.deepEqual([quota.items[0]!.businessLine, quota.items[0]!.subTopic, quota.items[0]!.priority], ["margin", "quota_rate", "P0"]);
  assert.deepEqual((await get("businessLine=margin&subTopic=other")).items.map((x) => x.id), [other], "other remains a countable subtopic");
  const wealthRows = (await get("businessLine=wealth&subTopic=product_shelf")).items;
  assert.ok(wealthRows.some((x) => x.id === wealth));
  assert.ok(wealthRows.every((x) => x.businessLine === "wealth" && x.subTopic === "product_shelf"));
  for (const query of ["businessLine=unknown", "subTopic=unknown", "sort=unknown"]) {
    const res = await app.inject({ method: "GET", url: `/api/site/pool?${query}` });
    assert.equal(res.statusCode, 400, query);
  }
});

test("tagged WeChat PASS articles bypass only the browse score floor", async () => {
  const lowWechat = await report(WECHAT, { selected: false, hoursAgo: 1, score: 10, businessLine: "margin", subTopic: "rules_targets", priority: "P0" });
  const blockedWechat = await report(WECHAT, { selected: false, hoursAgo: 2, score: 90, relevance: "block", businessLine: "margin" });
  const lowMedia = await report(MEDIA, { selected: false, hoursAgo: 3, score: 10, businessLine: "margin" });
  const highMedia = await report(MEDIA, { selected: false, hoursAgo: 4, score: 80, businessLine: "margin" });
  for (const id of [lowWechat, blockedWechat, lowMedia, highMedia]) await publishArticle(id);
  const poolRes = await app.inject({ method: "GET", url: `/api/site/pool?businessLine=margin&tag=${encodeURIComponent(`t-${T}`)}` });
  const poolIds = (JSON.parse(poolRes.body).items as Array<{ id: string }>).map((x) => x.id);
  assert.ok(poolIds.includes(lowWechat));
  assert.ok(poolIds.includes(highMedia));
  assert.ok(!poolIds.includes(blockedWechat), "BLOCK never becomes pool eligible");
  assert.ok(!poolIds.includes(lowMedia), "ordinary sources keep the 38-point floor");
  const rss = await app.inject({ method: "GET", url: "/feed/all.xml" });
  assert.ok(rss.body.includes(lowWechat));
  assert.ok(!rss.body.includes(blockedWechat));
  assert.ok(!rss.body.includes(lowMedia));

  await sql`UPDATE articles SET grouping_status = 'complete', grouped_at = now() WHERE id = ${lowWechat}`;
  await sql`UPDATE analyses SET selected = true WHERE article_id = ${lowWechat}`;
  await publishArticle(lowWechat);
  const timeline = await app.inject({ method: "GET", url: `/api/site/timeline?businessLine=margin&subTopic=rules_targets&tag=${encodeURIComponent(`t-${T}`)}` });
  const selectedIds = (JSON.parse(timeline.body).cards as Array<{ item: { id: string } }>).map((x) => x.item.id);
  assert.deepEqual(selectedIds, [lowWechat], "the existing selected/release rules still admit a qualifying low-score WeChat item");
});

test("bare addresses in post text become safe links that read short, as X shows them", () => {
  const html = textToHtml("see https://arxiv.org/abs/2502.11089. <b>x</b> https://x.com/RunwayMLDevs/status/2118911299040292943?a=Don6pEhOTdeTcqtIwsg&s=20 和 http://tibo.dog's site, https://www.example.com/");
  assert.match(html, /<a href="https:\/\/arxiv\.org\/abs\/2502\.11089" target="_blank" rel="noopener noreferrer nofollow">arxiv\.org\/abs\/2502\.11089<\/a>\./);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(html, /<a href="https:\/\/x\.com\/RunwayMLDevs\/status\/2118911299040292943\?a=Don6pEhOTdeTcqtIwsg&amp;s=20" [^>]*>x\.com\/RunwayMLDevs\/status\/211…<\/a>/);
  assert.match(html, /<a href="http:\/\/tibo\.dog" [^>]*>tibo\.dog<\/a>'s site/);
  assert.match(html, /<a href="https:\/\/www\.example\.com\/" [^>]*>example\.com<\/a>/);
});

test("where a page draws a post's words itself, its addresses read as they do in the post: short, linked where a link can sit", () => {
  const text = "see https://arxiv.org/abs/2502.11089. and https://x.com/RunwayMLDevs/status/2118911299040292943?a=Don6pEhOTdeTcqtIwsg&s=20 和 http://tibo.dog's site";
  // A card is a link as a whole: there the address is short text.
  assert.equal(shortAddresses(text), "see arxiv.org/abs/2502.11089. and x.com/RunwayMLDevs/status/211… 和 tibo.dog's site");
  assert.deepEqual(addressRuns(text), [
    "see ", { text: "arxiv.org/abs/2502.11089", href: "https://arxiv.org/abs/2502.11089" }, ". and ",
    { text: "x.com/RunwayMLDevs/status/211…", href: "https://x.com/RunwayMLDevs/status/2118911299040292943?a=Don6pEhOTdeTcqtIwsg&s=20" },
    " 和 ", { text: "tibo.dog", href: "http://tibo.dog" }, "'s site",
  ]);
  assert.deepEqual(addressRuns("没有地址"), ["没有地址"]);
});

test("lists in post text: under a lead-in, a blank line apart, numbered from where they start", () => {
  assert.equal(textToHtml("1. one\n2. two"), "<ol><li>one</li><li>two</li></ol>");
  assert.equal(textToHtml("亮点：\n- 排名第一\n- 成本低 10 倍\n祝贺团队！"), "<p>亮点：</p><ul><li>排名第一</li><li>成本低 10 倍</li></ul><p>祝贺团队！</p>");
  assert.equal(textToHtml("要点：\n\n- 甲\n\n- 乙\n\n- 丙"), "<p>要点：</p><ul><li>甲</li><li>乙</li><li>丙</li></ul>");
  assert.equal(textToHtml("3. 第三\n4. 第四"), '<ol start="3"><li>第三</li><li>第四</li></ol>');
  for (const mark of ["•", "·", "➤", "*"]) assert.equal(textToHtml(`${mark} a\n${mark} b`), "<ul><li>a</li><li>b</li></ul>");
  assert.equal(textToHtml("1、甲\n2、乙"), "<ol><li>甲</li><li>乙</li></ol>");
});

test("what only looks like a list stays text", () => {
  assert.equal(textToHtml("先说结论\n- 只有一条"), "<p>先说结论<br>- 只有一条</p>");
  // An article's numbered section titles between paragraphs.
  assert.equal(textToHtml("1. 股票代码ANT\n\nAnthropic 申请在纳斯达克上市。\n\n2. 夸张的增速"), "<p>1. 股票代码ANT</p><p>Anthropic 申请在纳斯达克上市。</p><p>2. 夸张的增速</p>");
  // Numbered steps with a command between them keep their own numbers.
  assert.equal(textToHtml("1. 安装依赖\n\n- npm install\n\n2. 启动服务"), "<p>1. 安装依赖</p><p>- npm install</p><p>2. 启动服务</p>");
  assert.equal(textToHtml("1. 安装依赖\n- npm install\n2. 启动服务"), "<p>1. 安装依赖<br>- npm install<br>2. 启动服务</p>");
  assert.equal(textToHtml("1. a\n2. b\n- c\n- d"), "<ol><li>a</li><li>b</li></ol><ul><li>c</li><li>d</li></ul>");
});

test("a WeChat reprint on a later day does not return to the pool or selection, but a changed notice does", async () => {
  const headline = `两融展期服务更新 ${T}`;
  const body = "本次调整涉及信用账户的展期办理时间。请通过手机交易终端进入信用交易，选择合约展期，核对可申请的合约、提交日期和还款计划后确认。".repeat(3);
  async function post(suffix: string, hoursAgo: number, text: string, guid = "") {
    const id = await report(WECHAT, { selected: true, hoursAgo });
    await sql`UPDATE articles SET url = ${"https://mp.weixin.qq.com/s/" + T + suffix}, title = ${headline},
      body_text = ${text}, raw = jsonb_build_object('guid', ${guid}::text), timeline_at = now(), grouping_status = 'complete', grouped_at = now() WHERE id = ${id}`;
    await publishArticle(id);
    return id;
  }
  const original = await post("first", 96, body);
  const repeated = await post("later", 48, body);
  // A revised summary changes the publication, not the publisher's material.
  await sql`UPDATE analyses SET summary_zh = '信用账户展期办理流程与适用时间' WHERE article_id = ${original}`;
  await publishArticle(original);
  const [edited] = await sql`SELECT p.selected, p.revision <> a.revision AS independent
    FROM articles a JOIN publications p ON p.article_id = a.id WHERE a.id = ${original}`;
  assert.equal(edited!.selected, true);
  assert.equal(edited!.independent, true);
  const afterEdit = await post("after-edit", 24, body);
  const changed = await post("update", 1, body + "新规则延长办理时段至十七点。");
  const guid = "https://mp.weixin.qq.com/s?__biz=sample&mid=1&idx=2&sn=";
  const [a, b] = await Promise.all([post("a", 48, "", guid + "old"), post("b", 12, "", guid + "new")]);
  const short = await post("short", 6, "内容见海报");
  const another = await post("another", 2, "内容见海报");
  const count = await sql`SELECT article_id FROM publications WHERE selected AND article_id IN ${sql([a, b, short, another])}`;
  assert.equal(count.length, 3);
  await publishArticle(original);
  const rows = await sql`SELECT article_id, eligible, selected, timeline_at = published_at AS dated FROM publications
    WHERE article_id IN ${sql([original, repeated, afterEdit, changed])}`;
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.equal(row.dated, true);
    const keep = row.article_id === original || row.article_id === changed;
    assert.equal(row.eligible, keep);
    assert.equal(row.selected, keep);
  }
});
