// Topic pages: which articles a topic takes, and their counts.
// Written before the code, from the ways it can go wrong:
// - a company topic takes an article about another company that only mentions it (several subjects,
//   its name nowhere in the title), or drops one about it whose title names it in English, in another
//   case, next to Chinese text, or only by a product (it is the article's only subject);
// - a Latin name matches inside another word ("Metadata" is not Meta); a headline naming a company
//   that is not a subject of the article gets in;
// - a technical-direction topic stops taking its tags;
// - withdrawn or not yet released articles appear in a list or a count;
// - an article or story page names a topic its reports do not belong to;
// - an article page cannot tell which of its tags are a topic's own, so they link to filtered lists;
// - a topic without content has no page, or an unknown slug or a page past the end has one.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { publishArticle } from "@aihot/backend/publication/publish";
import { TOPICS, loadTopicPage, listTopicSummaries, topicsOfStory } from "@aihot/backend/publication/topics";
import { buildApp } from "../apps/api/src/app.ts";

const T = tag();
const OFFICIAL = `test-topics-official-${T}`;
const MEDIA = `test-topics-media-${T}`;
const app = await buildApp();

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${OFFICIAL}, 'Official', 'rss', 'T1', 'editorial', '2100-01-01'),
    (${MEDIA}, 'Media', 'rss', 'T2', 'editorial', '2100-01-01')`;
});
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

let n = 0;
interface Report {
  source?: string;
  at: Date;
  title: string;
  originalTitle?: string;
  subjects?: string[];
  tags?: string[];
  score?: number;
  selected?: boolean;
  fact?: number;
  category?: string;
}

/** A published report; `fact` links it to a fact before publishing, as grouping would. */
async function report(r: Report): Promise<string> {
  n += 1;
  const { articleId } = await upsertMaterial({
    sourceId: r.source ?? MEDIA, url: `https://example.com/topics-${T}-${n}`, title: r.originalTitle ?? r.title, bodyText: "body", bodyHtml: "<p>body</p>", bodyStatus: "ok", via: "fetch", publishedAt: r.at,
  });
  await sql`UPDATE articles SET discovered_at = ${r.at}, timeline_at = ${r.at}, grouped_at = now() WHERE id = ${articleId}`;
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, subjects, tags)
            VALUES (${articleId}, 1, 'rule', 'pass', ${r.category ?? "fintech"}, ${r.title}, ${`摘要 ${n}`}, ${r.score ?? 80}, ${r.selected ?? true}, ${r.subjects ?? []}, ${[r.category === "insight" ? "研究/复盘" : "行业动态", ...(r.tags ?? [])]})`;
  if (r.fact) await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${r.fact}, ${articleId}, 'report')`;
  await publishArticle(articleId, { releasedAt: new Date(r.at.getTime() + 60_000) });
  return articleId;
}

async function story(title: string): Promise<{ id: number; publicId: string }> {
  const publicId = randomUUID();
  const [s] = await sql<{ id: number }[]>`INSERT INTO stories (public_id, title, first_report_at, latest_at) VALUES (${publicId}, ${title}, now(), now()) RETURNING id`;
  return { id: s!.id, publicId };
}

async function fact(storyId: number | null, title: string): Promise<number> {
  const [f] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, title) VALUES (${`f-${T}-${randomUUID()}`}, ${storyId}, ${title}) RETURNING id`;
  return f!.id;
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000);
const ids = (items: Array<{ id: string }>) => items.map((i) => i.id);
const page = async (slug: string, p = 1) => {
  const data = await loadTopicPage(slug, p, new Date());
  assert.ok(data, `${slug} page ${p}`);
  return data;
};
/** Every article of a topic, over all its pages. */
async function members(slug: string): Promise<string[]> {
  const first = await page(slug);
  const out = ids(first.items);
  for (let p = 2; p <= first.pageCount; p++) out.push(...ids((await page(slug, p)).items));
  return out;
}

test("a company topic takes the articles about it, not the ones that only mention it", async () => {
  const about = await report({ at: hoursAgo(30), title: `信e投推出插件 ${T}`, subjects: ["CITIC"] });
  const product = await report({ at: hoursAgo(31), title: `中信证券新版上线 ${T}`, subjects: ["CITIC"] });
  const english = await report({ at: hoursAgo(32), title: `新系统发布 ${T}`, originalTitle: `CITIC Securities launches a system ${T}`, subjects: ["CITIC", "HUNDSUN"] });
  const subpoena = await report({ at: hoursAgo(33), title: `证监会向国泰海通发出监管函 ${T}`, subjects: ["HUNDSUN", "CITIC", "GTHT"] });
  const lowerCase = await report({ at: hoursAgo(34), title: `hundsun 公布新的安全框架 ${T}`, subjects: ["HUNDSUN", "CITIC"] });
  const pact = await report({ at: hoursAgo(35), title: `二十余家科技公司签署安全协议 ${T}`, subjects: ["HUNDSUN", "CITIC", "CSC"] });
  const metadata = await report({ at: hoursAgo(36), title: `Metadata 标准发布，恒生电子参与 ${T}`, subjects: ["CICC", "HUNDSUN"] });
  const adjacent = await report({ at: hoursAgo(37), title: `发布中金公司的新系统 ${T}`, subjects: ["CICC", "HUNDSUN"] });
  const headline = await report({ at: hoursAgo(38), title: `中信证券被一篇盘点提到 ${T}`, subjects: ["CSC"] });
  const agent = await report({ at: hoursAgo(39), title: `智能投研框架发布 ${T}`, tags: ["AI应用"] });

  const citic = await members("citic");
  for (const id of [about, product, english]) assert.ok(citic.includes(id), "about CITIC");
  for (const id of [subpoena, lowerCase, pact, headline]) assert.ok(!citic.includes(id), "only mentions CITIC");
  const hundsun = await members("hundsun");
  for (const id of [lowerCase, metadata]) assert.ok(hundsun.includes(id), "about HUNDSUN");
  for (const id of [subpoena, english, pact]) assert.ok(!hundsun.includes(id), "only mentions HUNDSUN");
  const cicc = await members("cicc");
  assert.ok(cicc.includes(adjacent), "CICC next to Chinese text");
  assert.ok(!cicc.includes(metadata), "Metadata is not CICC");
  assert.ok((await members("fintech")).includes(agent), "a technical direction takes its tag");

  // The article page names the topics it belongs to.
  const topicsOf = async (id: string) => {
    const res = await app.inject({ method: "GET", url: `/api/site/items/${id}` });
    return (JSON.parse(res.body) as { topics: Array<{ slug: string }> }).topics.map((t) => t.slug);
  };
  assert.deepEqual(await topicsOf(about), ["citic"]);
  assert.deepEqual(await topicsOf(subpoena), ["gtht"]);
  assert.deepEqual(await topicsOf(pact), []);
  assert.deepEqual(await topicsOf(agent), ["fintech"]);
});

test("an article page says which of its tags are a topic's own", async () => {
  // A direction's or a form's tags, and the tag cards show for a company (its subject tag is never shown).
  const id = await report({ at: hoursAgo(3), title: `中信证券开源智能投研框架 ${T}`, subjects: ["CITIC", "HUNDSUN"], tags: ["AI应用", "中信证券", "恒生电子", "框架"] });
  const res = await app.inject({ method: "GET", url: `/api/site/items/${id}` });
  const body = JSON.parse(res.body) as { tags: string[]; tagTopics: Record<string, string>; topics: Array<{ slug: string }> };
  assert.deepEqual(body.tags, ["行业动态", "AI应用", "中信证券", "恒生电子", "框架"]);
  assert.deepEqual(body.tagTopics, { AI应用: "fintech", 中信证券: "citic", 恒生电子: "hundsun" });
  // The company its title does not name is a topic of the tag, not of the article.
  assert.deepEqual(body.topics.map((t) => t.slug), ["citic", "fintech"]);
});

test("renaming a company topic keeps its old full name usable for search", async () => {
  const id = await report({at: hoursAgo(2), title: `中信证券新系统上线 ${T}`, subjects: ["CITIC"], selected: false});
  for (const query of ["中信证券", "信e投"]) {
    const res = await app.inject({method: "GET", url: `/api/site/pool?q=${encodeURIComponent(query)}`});
    assert.equal(res.statusCode, 200);
    assert.ok(ids(JSON.parse(res.body).items).includes(id), "full company names must still find subject-tagged reports");
  }
});

test("a story page names the topics of its reports", async () => {
  const launch = await story(`智能投研框架 V2 发布 ${T}`);
  await report({ source: OFFICIAL, at: hoursAgo(26), title: `智能投研框架 V2 发布 ${T}`, tags: ["AI应用"], fact: await fact(launch.id, "发布 V2") });
  assert.deepEqual(await topicsOfStory(launch.id), [{ slug: "fintech", name: "金融科技" }]);
});

test("withdrawn articles stay out of lists and counts", async () => {
  const kept = await report({ at: hoursAgo(5), title: `国泰海通发布新系统 ${T}`, subjects: ["GTHT"] });
  const withdrawn = await report({ at: hoursAgo(4), title: `国泰海通撤回的消息 ${T}`, subjects: ["GTHT"] });
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${withdrawn}`;

  const data = await page("gtht");
  const shown = ids(data.items);
  assert.ok(shown.includes(kept), "the public article remains listed");
  assert.ok(!shown.includes(withdrawn), "the withdrawn article leaves the list");
  assert.ok(data.topic.total >= 1, "the public article is still counted");
  const summary = (await listTopicSummaries()).topics.find((t) => t.slug === "gtht")!;
  assert.equal(summary.latest?.title, `国泰海通发布新系统 ${T}`, "the index shows the newest public article");
});

test("every topic has a page; unknown topics and pages past the end have none", async () => {
  const empty = await page("wealthfront");
  assert.equal(empty.topic.indexable, false, "a topic without content is not indexed");
  assert.deepEqual(empty.items, []);
  assert.equal(await loadTopicPage("not-a-topic", 1, new Date()), null);
  assert.equal(await loadTopicPage("wealthfront", 2, new Date()), null);
  const index = await app.inject({ method: "GET", url: "/api/site/topics" });
  const body = JSON.parse(index.body) as { groups: Array<{ key: string }>; topics: Array<{ slug: string }> };
  assert.deepEqual(body.groups.map((g) => g.key), ["company", "field", "genre"]);
  assert.deepEqual(body.topics.map((t) => t.slug).sort(), TOPICS.map((t) => t.slug).sort(), "the index lists every topic");
});
