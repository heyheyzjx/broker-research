import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { historyCoverage } from "@aihot/backend/admin/history-coverage";
import { inventory } from "../scripts/history-worker.ts";

after(closeDb);

test("historical material coverage counts current revisions separately from attempts and withholds private text", async () => {
  const id = "sample-" + tag(), wx = id + "-wx", web = id + "-web", app = "app-" + id;
  await sql`INSERT INTO sources(id,name,kind,participation_mode,config) VALUES
    (${wx},'松屿证券融资融券','rss','editorial','{"feedUrl":"https://private.invalid/?token=secret"}'),
    (${web},'https://internal.invalid/p?key=private','web_list','editorial','{}'),
    (${app},'终端版本','rss','editorial','{}')`;
  const add = async (n: number, source = web, status = "unconfirmed") => {
    const key = id + n;
    const url = source === wx ? "https://mp.weixin.qq.com/s/" + key : "https://example.invalid/secret/" + key;
    const when = n===9 ? new Date("2026-12-23T00:00:00.000Z") : new Date("2026-11-23T00:00:00Z");
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,created_at,discovered_at,timeline_at,body_status)
              VALUES (${key},${source},${key},${url},'新增担保品查询私有标题',${when},${when},${when},${status})`;
    return key;
  };
  const title = await add(0, wx, "pending");
  const summary = await add(1, wx, "pending");
  const done = await add(2);
  const overridden = await add(3);
  const stale = await add(4);
  const ready = await add(5, web, "ok");
  const listed = await add(6);
  await add(7, app);
  await add(9);
  await sql`UPDATE articles SET excerpt='内部摘要' WHERE id=${summary}`;
  await sql`UPDATE articles SET body_text='未公开的正文' WHERE id=${ready}`;
  await sql`UPDATE articles SET revision=2 WHERE id=${stale}`;
  for (const article of [done, overridden, stale]) {
    await sql`INSERT INTO analyses(article_id,input_revision,origin,output)
      VALUES (${article},1,'model','{"history":{"version":"history-d-v1"}}')`;
  }
  await sql`INSERT INTO editorial_overrides(article_id) VALUES (${overridden})`;
  for (const article of [done, listed]) {
    await sql`INSERT INTO publications(article_id,title,source_id,channel,url,eligible,discovered_at,timeline_at,sort_at)
      VALUES (${article},'内部标题',${web},'news','https://example.invalid/',true,now(),now(),now())`;
  }
  await sql`INSERT INTO audit_log(actor,action,subject,reason) VALUES
    ('test','history.reclassify',${done},'history-d-v1'), ('test','history.reclassify',${done},'history-d-v1')`;
  const [receipt] = await sql`INSERT INTO receipts(logical_key,service,purpose,status,error)
    VALUES ('feature:history-d-v1:score-2','stub','score_article','failed','HTTP 429 private-key') RETURNING id`;
  await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,status,usage) VALUES
    (${receipt.id},1,'stub','received','{"total_tokens":35}'),
    (${receipt.id},2,'stub','failed','{"total_tokens":"ignored"}')`;
  await sql`WITH r AS (INSERT INTO receipts(logical_key,service,purpose,status)
    VALUES ('feature:history-d-v10','stub','score_article','received') RETURNING id)
    INSERT INTO receipt_attempts(receipt_id,attempt,service,status,usage)
    SELECT r.id,1,'stub','received','{"total_tokens":999}' FROM r`;
  const data = await historyCoverage();
  const items = await inventory("articles", data.cutoff);
  assert.equal(data.total, items.length);
  assert.equal(data.pending, items.filter(a=>!a.done && !a.protected).length);
  assert.deepEqual([data.total,data.protected,data.done,data.pending,data.pool,data.picked],[7,1,1,5,1,0]);
  assert.deepEqual([data.calls,data.metered,data.tokens,data.recent,data.reason],[2,1,35,1,"limit"]);
  assert.equal(data.gaps.reduce((sum,row)=>sum+row.focus,0),5);
  const feed = data.gaps.find(row=>row.kind==="wechat")!;
  assert.deepEqual([feed.name, feed.route, feed.title, feed.excerpt, feed.material],["松屿证券融资融券","feed",1,1,0]);
  assert.deepEqual(data.gaps.map(row=>row.route).sort(),["analysis","feed","listed","page"]);
  assert.doesNotMatch(JSON.stringify(data),/private|秘密|内部|未公开|私有标题|example|invalid|cookie|secret/);
  assert.equal((await sql`SELECT revision FROM articles WHERE id=${title}`)[0].revision,1);
});
