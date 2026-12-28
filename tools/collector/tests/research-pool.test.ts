import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { loadPool, researchBatch, RESEARCH_BATCH } from "@aihot/backend/publication/pool";
import { decodeCursor, encodeCursor, InvalidCursorError } from "@aihot/backend/lib/cursor";
import { buildApp } from "../apps/api/src/app.ts";

const label = "research-" + tag();
const now = new Date("2026-01-01T08:00:00Z");
const params = { channel: "all", category: null, tag: label, q: null, now } as const;
const count = 2127;
const id = (n: number) => label + "-" + String(n).padStart(5, "0");
before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier) VALUES (${label}, ${label}, 'rss', 'T1')`;
  // Tie groups straddle batch boundaries, and adjacent groups differ by just one microsecond.
  await sql`WITH base AS (SELECT (${label} || '-' || lpad(n::text, 5, '0')) AS id,
      ${now}::timestamptz - '1 minute'::interval + (n / 3) * INTERVAL '1 microsecond' AS ts
      FROM generate_series(1, ${count+4}::int) AS series(n))
    INSERT INTO articles (id,source_id,identity_key,url,title,discovered_at,timeline_at,body_text)
    SELECT id,${label},id,'https://example.org/'||id,'两融研究 '||id,ts,ts,'not a public field' FROM base`;
  await sql`INSERT INTO publications(article_id,title,source_id,channel,category,tags,url,discovered_at,
      timeline_at,sort_at,selected,eligible,visibility,visible_after,search_text,score,summary)
    SELECT id,title,source_id,'news','fintech',${[label]}::text[],url,discovered_at,timeline_at,timeline_at,
      id=${id(count+1)},id<>${id(count+2)},CASE WHEN id=${id(count+3)} THEN 'withdrawn' ELSE 'public' END,
      CASE WHEN id=${id(count+1)} THEN TIMESTAMPTZ '2099-12-31' ELSE timeline_at END,
      '两融研究 '||id,CASE WHEN id=${id(count+4)} THEN 1 ELSE 90 END,'公开摘要'
    FROM articles WHERE source_id=${label}`;
});
after(closeDb);

test("numeric pages keep their cap, research sees every browsable summary exactly once", async () => {
  const page = await loadPool(params);
  assert.equal(page.pageCount, 50);
  assert.equal(page.total, 2000);
  const ids: string[] = [];
  let cursor: string | undefined;
  let calls = 0;
  do {
    const batch = await researchBatch({ ...params, cursor });
    calls++;
    if (calls === 1) {
      assert.equal(batch.todayCount, count);
      assert.deepEqual(batch.items.slice(0, 40), page.items.map(({ channel, x, ...fields }) => fields));
    } else assert.equal(batch.todayCount, undefined);
    assert.ok(batch.items.length <= RESEARCH_BATCH && batch.items.length);
    ids.push(...batch.items.map(i => i.id));
    assert.ok(!JSON.stringify(batch).includes("not a public field"));
    cursor = batch.nextBatch ?? undefined;
    assert.ok(calls <= Math.ceil(count / RESEARCH_BATCH));
  } while (cursor);
  assert.deepEqual(ids, Array.from({ length: count }, (_, n) => id(count-n)));
});

test("time search sees low scores, respects filters, and never returns withdrawn, private or scheduled material", async () => {
  const batch = await researchBatch({ ...params, q: "两融研究" });
  assert.equal(batch.items[0]?.id, id(count+4));
  assert.equal(batch.items[1]?.id, id(count));
  assert.equal((await researchBatch({ ...params, category:"wealth" })).items.length, 0);
  assert.equal((await researchBatch({ ...params, q: "%" })).items.length, 0);
  const cursor = batch.nextBatch!;
  for (const change of [{ q: null }, { tag: null }, { businessLine:"margin" as const }]) {
    await assert.rejects(researchBatch({ ...params, q:"两融研究", cursor, ...change }), InvalidCursorError);
  }
  const payload = decodeCursor<Record<string, unknown>>("research1", cursor);
  for (const token of ["", "research1.%", "x", cursor + "!", encodeCursor("research1", { ...payload, t:"2026-02-31T00:00:00.000000Z" }),
                       encodeCursor("research1", { ...payload, i:[] }), encodeCursor("research1", { ...payload, i:"!" })]) {
    await assert.rejects(researchBatch({ ...params, q:"两融研究", cursor:token }), InvalidCursorError);
  }
});

test("research HTTP batches recheck release and withdrawal, expose no links or body, reject invalid positions", async () => {
  const app = await buildApp();
  try {
    const path = "/api/site/pool?scan=research&tag=" + label;
    const reply = await app.inject({ method:"GET", url:path });
    assert.equal(reply.statusCode, 200);
    assert.equal(reply.headers["cache-control"], "no-store");
    const first = reply.json();
    assert.equal(first.items.length, RESEARCH_BATCH);
    assert.ok(first.nextBatch);
    assert.deepEqual(Object.keys(first.items[0]).sort(), [
      "id","title","summary","reason","source","publishedAt","timelineAt","category",
      "businessLine","subTopic","priority","tags","score","selected",
    ].sort());
    assert.equal(first.items[0].summary, "公开摘要");
    const withdraw = id(count-RESEARCH_BATCH);
    await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${withdraw}`;
    try {
      const second = await app.inject({ method:"GET", url:path+"&cursor="+first.nextBatch });
      assert.equal(second.json().items[0].id, id(count-RESEARCH_BATCH-1));
      assert.ok(!second.body.includes(withdraw));
    } finally {
      await sql`UPDATE publications SET visibility='public' WHERE article_id=${withdraw}`;
    }
    for (const extra of ["&cursor=not-valid", "&page=2", "&sort=priority", "&tab=relevance"]) {
      assert.equal((await app.inject({ method:"GET", url:path+extra })).statusCode, 400);
    }
  } finally { await app.close(); }
});
