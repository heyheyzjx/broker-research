// The engine's own model: one OpenAI-compatible model (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL) runs every
// step of the analysis when nothing picks another one for a step.
import { Reply, stub, tag } from "./setup.ts";
import { z } from "zod";
import { createServer } from "node:http";
import { once } from "node:events";
import { analysisStep, SELECTING_SCORE, type AnalysisStep } from "./analysis-steps.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { analyzeArticle } from "@aihot/backend/editorial/analyze";
import { CAPABILITIES, modelFor, modelRoute, modelSources, type Capability } from "@aihot/backend/editorial/models";
import { chatJson, TEXT_GATEWAY } from "@aihot/backend/providers/llm";
import { ReceiptUnknownError } from "@aihot/backend/providers/receipts";
import { modelsOverview, switchModel } from "@aihot/backend/admin/models";
import { getBoss, stopBoss } from "@aihot/backend/jobs/queue";

// Nothing chosen per step: every capability falls back to the `default` model (a step the site
// gives a model of its own is sent back to it by its environment variable).
for (const c of Object.values(CAPABILITIES) as Capability[]) {
  if (c.default === "default") delete process.env[c.env];
  else process.env[c.env] = "default";
}

const T = tag();
const SOURCE = `test-default-model-${T}`;
const seen: Array<{ model: string; step: AnalysisStep }> = [];
const answer: Parameters<typeof stub>[0] = (_hit, req) => {
  if (req.body.includes("已能在手机应用上操作")) return { choices: [{ message: { content: JSON.stringify({ features: [
    { name: "合约批量展期", app: "", quote: "手机端支持合约批量展期" }, { name: "其他", app: "", quote: "不在原文中" }] }) } }] };
  const step = analysisStep(req.body);
  seen.push({ model: (JSON.parse(req.body) as { model: string }).model, step });
  const content =
    step === "prefilter" ? { label: "PASS", reason: "测试" }
    : step === "score" ? { attentionScore: req.body.includes("短稿测试") ? 5 : SELECTING_SCORE }
    : step === "understand" ? { itemType: "product_launch", authorRole: "principal", tags: ["产品更新"], editorialJudgment: "理由", titleZh: "一个模型的标题", summaryZh: "一个模型写的摘要。第二句。" }
    : step === "structure" ? { category: "ai-products", tags: ["产品更新"], subjects: [], fact: null }
    : "title_zh: 标题\nsummary_zh: 摘要。";
  return { id: `stub-${seen.length}`, choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
};
const provider = await stub(answer);
Object.assign(process.env, { LLM_BASE_URL: `${provider.url}/v1`, LLM_API_KEY: "test-key", LLM_MODEL: "one-model", MODEL_CALLS_ENABLED: "true" });

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES (${SOURCE}, 'Test default model', 'rss', 'T1', 'editorial', '2100-01-01')`;
});
after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
});

test("one model runs the prefilter, both scores, the writing and the structure", async () => {
  const { articleId } = await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/${T}`, title: `A product launch ${T}`, bodyText: `A company launched a product with pricing and availability. ${T} `.repeat(6),
    bodyStatus: "ok", via: "fetch", publishedAt: new Date(),
  } as never);
  const res = await analyzeArticle(articleId);
  assert.equal(res!.output!.selected, true);
  assert.equal(res!.output!.titleZh, "一个模型的标题");
  assert.deepEqual(seen.map((r) => r.step).sort(), ["prefilter", "score", "score", "structure", "understand"]);
  assert.ok(seen.every((r) => r.model === "one-model"), "every request names the configured model");
  const services = await sql<{ service: string }[]>`SELECT DISTINCT service FROM receipts WHERE subject LIKE ${`article:${articleId}%`}`;
  assert.deepEqual(services.map((s) => s.service), ["llm"]);
});

test("history refresh updates current classifications without duplicating an article or sending it as breaking news", async () => {
  const { inventory, replay, skipAtSnapshot } = await import("../scripts/history-worker.ts");
  await getBoss();
  const cutoff = new Date(Date.now() + 3000);
  const url = "https://mp.weixin.qq.com/s/" + T;
  const { articleId } = await upsertMaterial({ sourceId: SOURCE, url, title: "信用账户办理升级",
    bodyText: "手机端支持合约批量展期。".repeat(20), bodyStatus: "ok", via: "fetch",
    publishedAt: new Date("2026-01-01T08:00Z") } as never);
  await sql`UPDATE articles SET grouping_status='complete' WHERE id=${articleId}`;
  const get = async () => (await inventory("wechat", cutoff, sql, articleId))[0]!;
  const initial = await get();
  assert.equal(initial.done, false);
  assert.equal(await replay(initial, "wechat", cutoff), "pass");
  const count = seen.length;
  assert.equal(skipAtSnapshot(await get()), "done");
  assert.equal(await replay(await get(), "wechat", cutoff), "done");
  assert.equal(seen.length, count);
  const [p] = await sql`SELECT p.selected,p.timeline_at,a.output->'history'->'features' clues FROM publications p
    JOIN analyses a ON a.id=p.analysis_id WHERE p.article_id=${articleId}`;
  assert.equal(p!.selected, true);
  assert.equal(p!.timeline_at.toISOString(), "2026-01-01T08:00:00.000Z");
  assert.equal(p!.clues.length, 1);
  assert.equal(p!.clues[0].name, "合约批量展期");
  assert.equal(p!.clues[0].quote, undefined);
  assert.equal((await sql`SELECT id FROM pgboss.job WHERE name='notify.selected' AND data->>'articleId'=${articleId}`).length, 0);
  await sql`INSERT INTO editorial_overrides(article_id) VALUES(${articleId})`;
  assert.equal((await get()).protected, true);
});

test("routine notices stay out of picks even on high scores, and manual changes take precedence", async () => {
  const { inventory, replay } = await import("../scripts/history-worker.ts");
  const cutoff = new Date(Date.now() + 3000);
  const { articleId } = await upsertMaterial({ sourceId: SOURCE, url: "https://mp.weixin.qq.com/s/routine" + T,
    title: "关于担保品及标的证券调整的提醒", bodyText: "例行调整，详情请看名单。".repeat(15),
    bodyStatus: "ok", via: "fetch", publishedAt: new Date() } as never);
  await sql`UPDATE articles SET grouping_status='complete' WHERE id=${articleId}`;
  const [row] = await inventory("wechat", cutoff, sql, articleId);
  assert.equal(await replay(row!, "wechat", cutoff), "pass");
  const [post] = await sql`SELECT selected,eligible FROM publications WHERE article_id=${articleId}`;
  assert.equal(post!.eligible, true);
  assert.equal(post!.selected, false);
  const [prior] = await inventory("wechat", cutoff, sql, articleId);
  await sql`INSERT INTO editorial_overrides(article_id,visibility) VALUES(${articleId},'withdrawn')`;
  assert.equal(await replay(prior!, "wechat", cutoff), "changed");
  assert.equal((await inventory("wechat", new Date(0), sql, articleId)).length, 0);
});

test("failed publication rolls back analysis and processing state", async () => {
  const { articleId } = await upsertMaterial({ sourceId: SOURCE, url: "https://mp.weixin.qq.com/s/rollback" + T,
    title: "历史复核事务测试", bodyText: "证券金融服务创新。".repeat(15), bodyStatus: "ok", via: "fetch", publishedAt: new Date() } as never);
  const [before] = await sql`SELECT revision,processing_state FROM articles WHERE id=${articleId}`;
  await assert.rejects(analyzeArticle(articleId, { history: {
    revision: before!.revision, receiptIds: [], detail: {}, excludeSelection: false,
    async guard() {}, async publish() { throw new Error("transaction test"); },
  } }), /transaction test/);
  assert.equal((await sql`SELECT id FROM analyses WHERE article_id=${articleId}`).length, 0);
  assert.equal((await sql`SELECT processing_state FROM articles WHERE id=${articleId}`)[0]!.processing_state, before!.processing_state);
});

test("a paused history pass can finish grouping without a second analysis", async () => {
  const { inventory, replay } = await import("../scripts/history-worker.ts");
  const cutoff = new Date(Date.now() + 5000);
  const { articleId } = await upsertMaterial({ sourceId: SOURCE, url: "https://mp.weixin.qq.com/s/restart" + T,
    title: "归组恢复", bodyText: "测试材料。".repeat(30), bodyStatus: "ok", via: "fetch", publishedAt: new Date() } as never);
  await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,title_zh,summary_zh,selected,output)
    VALUES(${articleId},1,'model','pass','归组恢复','测试摘要',false,
      '{"history":{"version":"history-d-v1"},"scope":"unsupported"}')`;
  const { publishArticle } = await import("@aihot/backend/publication/publish");
  await publishArticle(articleId);
  const [row] = await inventory("wechat", cutoff, sql, articleId);
  assert.equal(row!.eligible,true);
  assert.equal((await import("../scripts/history-worker.ts")).skipAtSnapshot(row!), null);
  const prior = seen.length;
  assert.equal(await replay(row!, "wechat", cutoff), "regrouped");
  assert.equal(seen.length,prior);
  assert.equal((await inventory("wechat", cutoff, sql, articleId))[0]!.grouped,"complete");
});

test("history triage counts unresolved evidence once, omits private details and notices new material on rescan", async () => {
  const { inventory, materialPlan, skipAtSnapshot } = await import("../scripts/history-worker.ts");
  const prefix = `gaps-${T}`;
  const cutoff = new Date("2025-05-01T00:00Z");
  const before = seen.length;
  const web = prefix + "-web", feed = prefix + "-mp", hidden = prefix + "-hidden";
  await sql`INSERT INTO sources (id,name,kind,participation_mode,config) VALUES
    (${web}, 'private name', 'web_list', 'editorial','{}'),
    (${feed}, 'public feed', 'rss', 'editorial', '{"feedUrl":"https://example.org/private-feed"}'),
    (${hidden}, 'hidden', 'web_list','isolated','{}')`;
  const add = async (name: string, src = web, excerpt: string | null = null, text: string | null = null) => {
    const id = prefix + "-" + name;
    const url = src === feed ? "https://mp.weixin.qq.com/s/" + id : "https://example.org/" + id + (name === "doc" ? ".PDF?k=1" : "");
    await sql`INSERT INTO articles (id,source_id,identity_key,title,url,created_at,discovered_at,timeline_at,body_status,revision,excerpt,body_text)
      VALUES (${id},${src},${id},'private title',${url},'2025-01-01','2025-01-01','2025-01-01',
        ${text ? "ok" : src === feed ? "pending" : "unconfirmed"},2,${excerpt},${text})`;
    return id;
  };
  const page = await add("page");
  const old = await add("old");
  await add("empty",feed);
  await add("doc");
  await add("hidden",hidden);
  const html = await add("html");
  await sql`UPDATE articles SET body_html='<p>local copy</p>' WHERE id=${html}`;
  const excerpt = await add("excerpt", feed, "短摘要");
  const body = await add("body", web, null, "exact content");
  await sql`INSERT INTO article_revisions(article_id,revision,title,body_text) VALUES
    (${old},1,'private title','private contents'),(${page},1,'another title','unrelated contents')`;
  await sql`INSERT INTO receipts(logical_key,subject,status,purpose,service,error) VALUES
    (${prefix + ":a:history-d-v1:structure"},${"article:" + body + "@2"},'failed','structure_article','llm','private finish_reason=length'),
    (${prefix + ":b:history-d-v1"},${"article:" + excerpt + "@2"},'unknown','history_app_features','llm','private'),
    (${prefix + ":c:history-d-v1"},${"article:" + page + "@1"},'unknown','history_app_features','llm','private'),
    (${prefix + ":d:history-d-v10"},${"article:" + page + "@2"},'failed','history_app_features','llm','private')`;
  const report = () => sql.begin("isolation level repeatable read read only", async (tx) => {
    const rows = (await inventory("articles",cutoff,tx)).filter(r => r.id.startsWith(prefix));
    return { rows, plan: await materialPlan(rows,tx) };
  });
  const { rows, plan } = await report();
  assert.equal(rows.length,8);
  assert.deepEqual(plan,{
    pending:7, material:{title:5,excerpt:1,body:1,post:0}, replayChecks:2,
    review:{webPage:1,storedHtml:1,analysisReview:1,document:1,priorRevision:1,wechatFeed:2},
    lastReceipt:{length:1,unknown:1,none:5},
  });
  assert.equal(skipAtSnapshot(rows.find(r => r.id === page)!), "noMaterial");
  assert.equal(skipAtSnapshot(rows.find(r => r.id === excerpt)!), null);
  assert.equal(skipAtSnapshot(rows.find(r => r.protected)!), "protected");
  await sql`UPDATE articles SET revision=revision+1, body_text='new evidence', body_status='ok' WHERE id=${page}`;
  assert.equal((await report()).plan.replayChecks, 3);
  assert.equal(seen.length,before);
  assert.equal((await materialPlan([],sql)).pending,0);
});

test("all-source replay includes ordinary reports and reuses discovery only on matched WeChat identity and text", async () => {
  const { inventory, previousFeatures } = await import("../scripts/history-worker.ts");
  const { sha256 } = await import("@aihot/backend/lib/ids");
  const { articleId } = await upsertMaterial({ sourceId: SOURCE, url: "https://example.org/news/" + T,
    title: "其他券商动态", bodyText: "普通稿件。".repeat(15), bodyStatus: "ok", via: "fetch", publishedAt: new Date() } as never);
  const cutoff = new Date(Date.now() + 5000);
  assert.equal((await inventory("wechat", cutoff, sql, articleId)).length, 0);
  assert.equal((await inventory("articles", cutoff, sql, articleId)).length, 1);
  const url = "https://mp.weixin.qq.com/s?__biz=a&mid=738&idx=2&sn=x";
  const body = "📈支持批量展期";
  const ledger = new Map([[sha256('["a", "738", "2"]') + ":" + sha256(body), '[["展期","甲",1,6]]']]);
  assert.equal(previousFeatures(ledger, url, body)?.[0]?.name, "展期");
  assert.equal(previousFeatures(ledger, url.replace("idx=2", "idx=1"), body), undefined);
  assert.equal(previousFeatures(ledger, url, body + "。"), undefined);
  assert.equal(previousFeatures(ledger, url.replace("mp.weixin.qq.com", "example.org"), body), undefined);
});

test("history defers uncertain requests without resending or logging private error text", async () => {
  const { HistoryAttempts } = await import("../scripts/history-worker.ts");
  const { ReceiptUnknownError, BudgetExceededError } = await import("@aihot/backend/providers/receipts");
  const waits: number[] = [];
  const attempts = new HistoryAttempts(async ms => { waits.push(ms); });
  const lines: string[] = [];
  let calls = 0;
  const attempt = (held = false) => attempts.process(async () => {
    calls++;
    throw new ReceiptUnknownError(1234, "private", held ? {} : { cause: new DOMException("private", "TimeoutError") });
  }, msg => lines.push(msg));
  for (let i = 0; i < 4; i++) assert.equal(await attempt(true), "unknown");
  assert.equal(await attempt(), "unknown");
  assert.equal(await attempt(), "unknown");
  assert.equal(await attempts.process(async () => "pass"), "pass");
  assert.equal(await attempt(), "unknown");
  assert.equal(await attempts.process(async () => "done"), "done");
  assert.equal(await attempt(), "unknown");
  assert.equal(await attempt(), "unknown");
  assert.deepEqual(waits, [1800000]);
  assert.equal(calls, 9);
  assert.equal(lines.length, 11);
  assert.match(lines[10]!, /HISTORY_RESUME unknown/);
  assert.match(lines[0]!, /"reason":"held"/);
  assert.match(lines[8]!, /"receipt":1234,"reason":"timeout","consecutive":3/);
  const socket = new HistoryAttempts();
  for (const code of ["private", "UND_ERR_SOCKET"]) {
    const cause = new TypeError("fetch failed", { cause: { code } });
    await socket.process(async () => { throw new ReceiptUnknownError(1235, "private", { cause }); }, msg => lines.push(msg));
  }
  assert.match(lines.at(-1)!, /UND_ERR_SOCKET/);
  assert.doesNotMatch(lines.join(""), /private/);
  await assert.rejects(attempts.process(async () => { throw new BudgetExceededError("llm", "day", 3600); }), BudgetExceededError);
});

test("a short report with no usable summary stays pending and does not stop history", async () => {
  const { inventory, replay, HistoryAttempts } = await import("../scripts/history-worker.ts");
  const cutoff = new Date(Date.now() + 3000);
  const { articleId } = await upsertMaterial({ sourceId: SOURCE, url: "https://example.org/short-" + T,
    title: "短稿测试", excerpt: "短稿测试，详见原文", via: "fetch", publishedAt: new Date() } as never);
  await sql`UPDATE articles SET body_status='pending', body_text='短稿测试', excerpt=NULL WHERE id=${articleId}`;
  const get = async () => (await inventory("articles", cutoff, sql, articleId))[0]!;
  const initial = await get();
  const attempts = new HistoryAttempts();
  const before = seen.length;
  assert.equal(await attempts.process(() => replay(initial, "articles", cutoff)), "incomplete");
  assert.deepEqual(seen.slice(before).map(x => x.step).sort(), ["prefilter", "score", "score", "structure"]);
  assert.deepEqual(await get(), initial);
  const calls = seen.length;
  assert.equal(await attempts.process(() => replay(initial, "articles", cutoff)), "incomplete");
  assert.equal(seen.length, calls);
  assert.equal(await attempts.process(async () => "pass"), "pass");
  await assert.rejects(attempts.process(async () => { throw new Error("history conflict"); }), /history conflict/);
});

test("a second text endpoint is opt-in per capability and keeps the original receipt and budget rules", async () => {
  const steps = ["prefilter", "score", "understand", "summarize", "wording", "structure", "group", "groupReview"] as const;
  const otherRoutes = () => Promise.all(["report", "digest", "translate", "feedback"].map(step => modelRoute(step)));
  const others = await otherRoutes();
  const original = provider.hits();
  const paths: string[] = [];
  const gateway = await stub((hit, req) => {
    paths.push(req.url);
    if (req.body.includes("simulate-404")) return new Reply(404, { error: "no route" });
    if (req.body.includes("simulate-cut")) return { choices: [{ finish_reason: "length", message: { content: "" } }] };
    return answer(hit, req);
  });
  const config = {
    TEXT_LLM_BASE_URL: `${gateway.url}/v1`, TEXT_LLM_API_KEY: "test-gateway-only", TEXT_LLM_MODEL: "reader",
    TEXT_LLM_REASONING_TOKENS: "2048",
  };
  const keys = [...Object.keys(config), ...steps.map(step => CAPABILITIES[step].env)];
  const old = keys.map(key => [key, process.env[key]] as const);
  const makeRequest = async () => ({
    ...await modelRoute("prefilter"), purpose: "prefilter_article", subject: `test-route:${T}`,
    promptVersion: "sample", system: "text", user: "simulate-404", schema: z.object({}),
  });
  try {
    delete process.env.TEXT_LLM_MODEL;
    assert.ok(!(await modelsOverview()).choices.some(c => c.key === TEXT_GATEWAY));
    await assert.rejects(switchModel("prefilter", TEXT_GATEWAY, "test", "admin"), /not configured/);
    Object.assign(process.env, config);
    assert.equal(await modelFor("prefilter"), "default");
    for (const step of steps) process.env[CAPABILITIES[step].env] = TEXT_GATEWAY;
    const overview = await modelsOverview();
    assert.ok(!JSON.stringify(overview).includes(config.TEXT_LLM_API_KEY));
    assert.ok(overview.choices.some(c => c.key === TEXT_GATEWAY && !c.vision));
    for (const step of steps) {
      assert.deepEqual(await modelRoute(step), { model: TEXT_GATEWAY, fallbackModel: undefined });
      assert.deepEqual(overview.capabilities.find(c => c.key === step)?.current, { model: TEXT_GATEWAY, source: "env" });
    }
    assert.deepEqual(await otherRoutes(), others);
    await switchModel("prefilter", "default", "test override", "admin");
    assert.deepEqual((await modelSources()).prefilter, { model: "default", source: "admin" });
    await switchModel("prefilter", null, "test restore", "admin");
    const { articleId } = await upsertMaterial({
      sourceId: SOURCE, url: `https://example.com/text-${T}`, title: `Another launch ${T}`,
      bodyText: `Details about a new product and pricing. ${T} `.repeat(9), bodyStatus: "ok", via: "fetch", publishedAt: new Date(),
    } as never);
    const before = seen.length;
    assert.equal((await analyzeArticle(articleId))!.output!.selected, true);
    assert.deepEqual(seen.slice(before).map(r => r.step).sort(), ["prefilter", "score", "score", "structure", "understand"]);
    assert.ok(seen.slice(before).every(r => r.model === "reader"));
    assert.deepEqual(paths, Array(5).fill("/v1/chat/completions"));
    await analyzeArticle(articleId);
    assert.equal(gateway.hits(), 5);
    const rows = await sql`SELECT service, model, request FROM receipts WHERE subject LIKE ${`article:${articleId}@%`}`;
    assert.equal(rows.length, 5);
    assert.ok(rows.every(r => r.service === "llm" && r.model === "reader" && r.request.maxTokens >= 2560));
    assert.ok(!JSON.stringify(rows).includes(config.TEXT_LLM_API_KEY));
    for (const key of ["TEXT_LLM_API_KEY", "TEXT_LLM_MODEL", "TEXT_LLM_BASE_URL"] as const) {
      process.env[key] = "   ";
      await assert.rejects(chatJson(await makeRequest()), /not configured/);
      process.env[key] = config[key];
    }
    for (const bad of ["invalid", "file:///local", `http://sample@127.0.0.1/private`, gateway.url + "/v1?key=value", gateway.url + "/v1#page"]) {
      process.env.TEXT_LLM_BASE_URL = bad;
      await assert.rejects(chatJson(await makeRequest()), /not configured/);
    }
    process.env.TEXT_LLM_BASE_URL = config.TEXT_LLM_BASE_URL;
    for (const bad of ["-1", "1.1", "9".repeat(60)]) {
      process.env.TEXT_LLM_REASONING_TOKENS = bad;
      await assert.rejects(chatJson(await makeRequest()), /TEXT_LLM_REASONING_TOKENS/);
    }
    process.env.TEXT_LLM_REASONING_TOKENS = config.TEXT_LLM_REASONING_TOKENS;
    await assert.rejects(chatJson({ ...await makeRequest(), user: [{ type: "image_url", image_url: { url: "https://example.com/test" } }] }), /cannot process images/);
    assert.equal(gateway.hits(), 5);
    await assert.rejects(chatJson(await makeRequest()), /HTTP 404/);
    await assert.rejects(chatJson({ ...await makeRequest(), user: "simulate-cut" }), /finish_reason=length.*TEXT_LLM_REASONING_TOKENS/);
    assert.equal(gateway.hits(), 7);
    let redirected = 0;
    const redirect = createServer((_req, res) => {
      redirected++;
      res.writeHead(307, { location: `${gateway.url}/redirect` });
      res.end();
    });
    redirect.listen(0, "127.0.0.1");
    try {
      await once(redirect, "listening");
      const address = redirect.address();
      assert.ok(address && typeof address !== "string");
      process.env.TEXT_LLM_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
      const request = { ...await makeRequest(), user: "simulate-redirect" };
      await assert.rejects(chatJson(request), ReceiptUnknownError);
      await assert.rejects(chatJson(request), ReceiptUnknownError);
      assert.equal(redirected, 1);
      const held = await sql`SELECT attempts FROM receipts WHERE subject=${request.subject} AND status='unknown'`;
      assert.deepEqual(held.map(r => r.attempts), [1]);
      assert.equal(gateway.hits(), 7);
    } finally {
      redirect.close();
    }
    assert.equal(provider.hits(), original);
  } finally {
    for (const [key, value] of old) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await gateway.close();
  }
});
