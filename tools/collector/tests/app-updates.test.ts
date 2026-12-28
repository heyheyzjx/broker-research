import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { buildApp } from "../apps/api/src/app.ts";

const T = tag();
const IOS = `app-ios-${T}`;
const HW = `app-hw-${T}`;
const OTHER = `json-not-app-${T}`;
const app = await buildApp();

before(async () => {
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,config,next_fetch_at) VALUES
    (${IOS},'示例券商甲APP更新','json_list','T1','editorial',${sql.json({ url: "https://itunes.apple.com/cn/lookup?id=801000003" })},'2100-01-01'),
    (${HW},'示例券商甲APP更新','json_list','T1','editorial',${sql.json({ url: "https://appgallery.huawei.com/app/C80000001" })},'2100-01-01'),
    (${OTHER},'其他JSON','json_list','T1','editorial','{}','2100-01-01')`;
  for (const [version, date] of [["13.5.7", "2026-01-01T00:00:00Z"], ["13.5.8", "2026-02-01T00:00:00Z"]] as const) {
    await upsertMaterial({
      sourceId: IOS, url: `https://apps.apple.com/cn/app/id801000003?v=${version}`,
      title: `示例券商甲 v${version} 更新`, bodyText: "新增条件单", bodyStatus: "ok",
      publishedAt: new Date(date), via: "fetch",
    });
  }
  await upsertMaterial({
    sourceId: HW, url: "https://appgallery.huawei.com/app/C80000001?v=13.5.8&versionCode=130508",
    title: "示例券商甲 v13.5.8 更新", bodyText: "", bodyStatus: "ok",
    publishedAt: new Date("2026-03-01T00:00:00Z"), via: "fetch",
    raw: { store: "appgallery", platform: "android", versionName: "13.5.8", versionCode: "130508", appId: "C80000001", packageName: "com.example.cj" },
  });
  await upsertMaterial({ sourceId: OTHER, url: "https://example.com/not-app", title: "不是APP", via: "fetch" });
});

after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

test("APP feed is explicit, store-aware and paginates every public version", async () => {
  const first = await app.inject({ method: "GET", url: "/api/site/apps?limit=2&page=1" });
  assert.equal(first.statusCode, 200);
  const page1 = JSON.parse(first.body);
  assert.equal(page1.total, 3);
  assert.equal(page1.pageSize, 2);
  assert.equal(page1.pageCount, 2);
  assert.equal(page1.nextPage, 2);
  assert.equal(page1.items.length, 2);
  assert.equal(page1.items[0].store, "appgallery");
  assert.equal(page1.items[0].platform, "android");
  assert.equal(page1.items[0].version, "13.5.8");
  assert.equal(page1.items[0].versionCode, "130508");
  assert.equal(page1.items[0].storeAppId, "C80000001");
  assert.equal(page1.items[0].package, "com.example.cj");
  assert.equal(page1.items[0].appKey, HW);

  const second = await app.inject({ method: "GET", url: "/api/site/apps?limit=2&page=2" });
  const page2 = JSON.parse(second.body);
  assert.equal(page2.nextPage, null);
  assert.equal(page2.items.length, 1);
  const all = [...page1.items, ...page2.items];
  assert.equal(new Set(all.map((item: { id: string }) => item.id)).size, 3);
  assert.ok(all.every((item: { sourceId: string }) => item.sourceId !== OTHER));
  const ios = all.find((item: { store: string }) => item.store === "app_store");
  assert.equal(ios.platform, "ios");
  assert.equal(ios.storeAppId, "801000003");
  assert.ok(ios.version);
});

test("no-argument response keeps legacy fields and supplies pagination metadata", async () => {
  const res = await app.inject({ method: "GET", url: "/api/site/apps" });
  const body = JSON.parse(res.body);
  assert.equal(body.page, 1);
  assert.equal(body.pageSize, 1500);
  assert.ok(body.items[0].id);
  assert.ok(body.items[0].title);
  assert.ok("summary" in body.items[0]);
  assert.ok("publishedAt" in body.items[0]);
});
