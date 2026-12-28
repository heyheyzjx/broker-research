import { tag } from "./setup.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { closeDb, sql } from "@aihot/backend/db";
import { capture, pagePlan } from "../scripts/history-pages.ts";

const id = "archives-" + tag();
const folder = await mkdtemp(join(tmpdir(), "history-pages-test-"));
const origin = "https://broker.example.org";
const title = "信用账户担保品管理";
const text = "测试原文只在隔离目录。投资者可以通过手机端打开信用账户，按证券筛选历史划转流水，查看最新办理进度和详细记录。".repeat(8);
const page = (name: string, day = "2026-12-10T10:00:00+08:00", heading = title) => `<!doctype html>
<html lang="zh"><head><title>${heading}</title><link rel="canonical" href="${origin}/${name}">
<meta property="article:published_time" content="${day}"></head>
<body><article><h1>${heading}</h1><p>${text}</p></article></body></html>`;
const save = (name: string, html: string) => writeFile(join(folder, name + ".html"), html);

after(async () => {
  await closeDb();
  await rm(folder, { recursive: true, force: true });
});

test("archived pages require the original title, publication day, source, canonical link and readable text", async () => {
  for (const kind of ["web_list", "rss"] as const) {
    await sql`INSERT INTO sources(id,name,kind,config)
      VALUES(${id + kind},'资讯',${kind},${sql.json({ url:origin,feedUrl:origin + "/feed",denyUrlPrefixes:[origin+"/blocked"] })})`;
  }
  const add = async (name: string, kind = "web_list", url = origin + "/" + name) => {
    const key = id + name.replaceAll(".", "-");
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,revision,published_at,discovered_at,timeline_at,created_at,body_status)
      VALUES(${key},${id + kind},${key},${url},${title},2,'2026-12-10T00:00:00Z','2026-12-11','2026-12-11','2026-12-11','unconfirmed')`;
    return key;
  };
  const good = await add("good");
  await add("rss", "rss");
  await add("blocked");
  await add("new.pdf");
  await add("wrongTitle");
  await add("wrongDay");
  await add("other", "rss", "https://broker.example.org.invalid/other");
  await add("deleted");
  await add("captcha");
  await add("paywall");
  await add("tiny");
  await add("missing");
  await add("conflict");
  await add("invalid");
  await add("login");
  const prior = await add("prior");
  const known = await add("known");
  await sql`INSERT INTO article_revisions(article_id,revision,title,body_text)
    VALUES (${prior},1,${title},'不同内容'),(${known},1,${title},'唯一的一段旧正文')`;
  const html = await add("html");
  await sql`UPDATE articles SET body_html='<p>未验证</p>' WHERE id=${html}`;
  const protect = await add("protect");
  await sql`INSERT INTO editorial_overrides(article_id) VALUES(${protect})`;
  const visible = await add("published");
  await sql`INSERT INTO publications(article_id,title,source_id,channel,url,eligible,discovered_at,timeline_at,sort_at)
    SELECT id,title,source_id,'news',url,true,discovered_at,timeline_at,timeline_at FROM articles WHERE id=${visible}`;
  await add("wechat", "rss", "https://mp.weixin.qq.com/s/xyz");
  const tooLate = await add("late");
  await sql`UPDATE articles SET created_at='2026-12-23T00:00:00.000Z' WHERE id=${tooLate}`;
  const initial = await pagePlan();
  assert.equal(initial.total,18);
  assert.equal(initial.examined,0);
  assert.equal(initial.counts.priorRevision,2);
  assert.equal(initial.counts.storedHtml,1);
  assert.equal(initial.counts.document,1);
  assert.equal(initial.counts.listingReview,1);
  assert.equal(initial.counts.sourceReview,1);
  for (const name of ["good","blocked","prior","protect","published","late","login"]) await save(name, page(name));
  await save("rss",page("rss","2026-12-09T20:00:00Z"));
  await save("a",page("wrongDay","2026-12-10T23:00:00Z"));
  await save("b",page("wrongTitle",undefined,title+"更新"));
  await save("c",page("deleted").replace(text,"内容已被删除"+text));
  await save("d",page("captcha").replace("<title>"+title,"<title>Access denied"));
  await save("e",page("tiny").replace(text,"太短"));
  await save("f",page("paywall").replace(text,'<input type="password">'+text));
  await save("g",page("conflict").replace("</head>",`<meta property="og:url" content="${origin}/dead"></head>`));
  await save("h",page("invalid").replace(text,"x".repeat(2*1024*1024)));
  await symlink(join(folder,"good.html"),join(folder,"link.html"));
  const result = await pagePlan(folder);
  assert.equal(result.total,initial.total);
  assert.equal(result.rejected,3);
  assert.equal(result.unmatched,3);
  assert.equal(result.counts.candidate,2,JSON.stringify(result.counts));
  assert.equal(result.priority.candidate,2);
  assert.equal(result.counts.titleConflict,1);
  assert.equal(result.counts.dateConflict,1);
  assert.equal(result.counts.insufficient,1);
  assert.equal(result.counts.unavailable,2);
  assert.equal(result.counts.revisionConflict,1);
  assert.equal(result.counts.urlConflict,1);
  assert.equal(result.records.filter(r => r.proof).length,2);
  assert.doesNotMatch(JSON.stringify(result),/信用账户|测试原文|broker.example|archives-|feedUrl|good.html/);
  assert.deepEqual(await pagePlan(folder),result);
  assert.ok(result.batchDigest);
  assert.equal(result.applied,0);
  await assert.rejects(pagePlan(folder,26), /limit/);
  await assert.rejects(pagePlan(folder,1,result.batchDigest), /changed plan/);
  await save("good",page("good").replace(text,text+"新段落"));
  await assert.rejects(pagePlan(folder,10,result.batchDigest), /changed plan/);
  await save("good",page("good"));
  await sql`INSERT INTO editorial_overrides(article_id) VALUES(${good})`;
  await assert.rejects(pagePlan(folder,10,result.batchDigest), /changed plan/);
  await sql`DELETE FROM editorial_overrides WHERE article_id=${good}`;
  await save("dup",page("good"));
  const repeated = await pagePlan(folder);
  assert.equal(repeated.counts.candidate,1);
  assert.equal(repeated.counts.ambiguous,1);
  assert.notEqual(result.digest,repeated.digest);
  await save("badAlias",page("good").replace("</head>",`<meta property="og:url" content="${origin}/rss"></head>`));
  const aliases = await pagePlan(folder);
  assert.equal(aliases.counts.candidate,undefined);
  assert.equal(aliases.counts.urlConflict,3);
  await rm(join(folder,"badAlias.html"));
  await sql`UPDATE sources SET enabled=false WHERE id=${id + "rss"}`;
  assert.equal((await pagePlan(folder)).counts.candidate,undefined);
  assert.deepEqual(await sql`SELECT revision,body_status FROM articles WHERE id=${good}`.then(r=>r[0]),{revision:2,body_status:"unconfirmed"});
  await sql`UPDATE sources SET enabled=true WHERE id=${id + "rss"}`;
  await rm(join(folder,"dup.html"));
  // Simulate a failure after one revision. The first revision and audit must roll back with the second.
  await sql`INSERT INTO article_revisions(article_id,revision,title,body_text) VALUES(${id+"rss"},3,${title},'占用')`;
  await assert.rejects(pagePlan(folder,10,result.batchDigest), /duplicate key/);
  assert.equal((await sql`SELECT 1 FROM articles WHERE revision<>2 AND source_id IN (${id+"rss"},${id+"web_list"})`).length,0);
  assert.equal((await sql`SELECT 1 FROM audit_log WHERE action='history.restore-body'`).length,0);
  await sql`DELETE FROM article_revisions WHERE article_id=${id+"rss"} AND revision=3`;
  const one = await pagePlan(folder,1);
  assert.equal(one.planned,1);
  assert.equal((await pagePlan(folder,1,one.batchDigest!)).applied,1);
  await assert.rejects(pagePlan(folder,1,one.batchDigest!), /changed plan/);
  const second = await pagePlan(folder);
  assert.equal(second.planned,1);
  assert.equal((await pagePlan(folder,10,second.batchDigest!)).applied,1);
  assert.equal((await pagePlan(folder)).planned,0);
  const saved = await sql`SELECT id,revision,processing_state,body_text,body_status FROM articles WHERE id IN (${good},${id+"rss"})`;
  assert.equal(saved.length,2);
  for (const row of saved) {
    assert.equal(row.body_status,"ok");
    assert.equal(row.processing_state,"skipped");
    assert.equal(row.revision,3);
    assert.ok(row.body_text.includes(text));
  }
  const audits = await sql`SELECT subject,after FROM audit_log WHERE action='history.restore-body'`;
  assert.equal(audits.length,2);
  assert.deepEqual(new Set(audits.map(r => r.after.digest)),new Set([one.batchDigest,second.batchDigest]));
  assert.doesNotMatch(JSON.stringify(audits),/测试原文|broker.example|good.html/);
  assert.equal((await sql`SELECT 1 FROM publications WHERE article_id IN (${good},${id+"rss"})`).length,0);
  assert.equal((await sql`SELECT count(*)::int AS n FROM receipts WHERE subject LIKE ${"article:"+id+"%"}`)[0].n,0);
});

test("public capture is bounded, obeys denials, and stages only verified public originals for offline use", async () => {
  await sql`UPDATE sources SET enabled=false WHERE id IN (${id+"web_list"},${id+"rss"})`;
  const sid = id+"capture";
  const source = "https://sample.example.org";
  const saveTo = join(folder,"probe");
  const prior = process.env.COLLECT_ENABLED;
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${sid},'消息','web_list',${sql.json({url:source+"/news"})})`;
  for (const name of ["article","denied","post?token=secret","auth/private","wrong","media.pdf","http","client"]) {
    const ref = id+"-"+name.split(/[?./]/)[0];
    const link = name === "http" ? "http://sample.example.org/x" : source+"/"+name;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,published_at,discovered_at,timeline_at,created_at,body_status)
      VALUES (${ref},${sid},${ref},${link},${title},'2026-12-10','2026-12-11','2026-12-11','2026-12-11','unconfirmed')`;
  }
  await sql`UPDATE articles SET processing_queued_at=now() WHERE id=${id+"-client"}`;
  const requested: string[] = [];
  const request: NonNullable<Parameters<typeof capture>[3]> = async (url,opts) => {
    requested.push(url);
    assert.equal(opts?.maxRedirects,0);
    assert.ok(!opts?.privateFeedHost);
    const robots = url.endsWith("/robots.txt");
    const raw = robots ? "User-Agent: *\nDisallow: /denied\n" :
      page(url.endsWith("/article") ? "article" : "mistaken").replace(origin,source);
    return {status:200,url,body:Buffer.from(raw),headers:new Headers({"Content-Type":robots?"text/plain":"text/html"}),
      text:()=>raw,truncated:false};
  };
  try {
    process.env.COLLECT_ENABLED="false";
    await assert.rejects(capture(saveTo,10,"",request),/disabled/);
    assert.deepEqual(requested,[]);
    process.env.COLLECT_ENABLED="true";
    await assert.rejects(capture(saveTo,26,"",request),/limit/);
    await assert.rejects(capture(saveTo,1,"leak",request),/cursor/);
    const result = await capture(saveTo,10,"",request);
    assert.deepEqual(result,{examined:3,reads:2,results:{saved:1,urlConflict:1,policyReview:1},next:null});
    assert.deepEqual(requested.sort(),["/article","/robots.txt","/wrong"].map(path=>source+path));
    assert.equal((await readdir(saveTo)).length,1);
    assert.equal((await stat(saveTo)).mode & 0o077,0);
    await assert.rejects(capture(saveTo,1,"",request),/EEXIST/);
    const plan = await pagePlan(saveTo);
    assert.equal(plan.planned,1);
    assert.equal(plan.applied,0);
    assert.doesNotMatch(JSON.stringify(plan),/secret|example.org|信用账户/);
    const forbidden = async (url:string) => ({...await request(url),status:403});
    const first = await capture(join(folder,"first"),2,"",forbidden);
    assert.equal(first.results.policyReview,2);
    assert.ok(first.next);
    const last = await capture(join(folder,"last"),2,first.next,forbidden);
    assert.equal(last.results.policyReview,1);
    assert.equal(last.next,null);
    assert.equal((await sql`SELECT 1 FROM articles WHERE source_id=${sid} AND revision<>1`).length,0);
  } finally {
    if (prior === undefined) delete process.env.COLLECT_ENABLED;
    else process.env.COLLECT_ENABLED=prior;
  }
});

test("issuer metadata and one declared JSON-LD article bind original bodies, never recommendations or paid text", async () => {
  const sid = id+"structured", base = "https://original.example.org";
  const files = await mkdtemp(join(folder,"structured-"));
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${sid},'公告','web_list',${sql.json({url:base+"/news"})})`;
  const ld = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
  const add = async (name: string, head: string, body = text) => {
    const ref = sid + name;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,published_at,discovered_at,timeline_at,created_at,body_status)
      VALUES (${ref},${sid},${ref},${base+"/"+name},${title},'2026-12-10','2026-12-11','2026-12-11','2026-12-11','unconfirmed')`;
    const html = `<!doctype html><html lang="zh"><head><title>${title}</title>${head}</head>
      <body><article><h1>${title}</h1><p>${body}</p></article></body></html>`;
    await writeFile(join(files,name+".html"),html);
  };
  const story = (name:string) => ({ "@type":"NewsArticle", headline:title,
    datePublished:"2026-12-09T22:11:20Z", mainEntityOfPage:{"@id":base+"/"+name} });
  const cms = (name:string) => `<meta name="ArticleTitle" content="${title}"><meta name="PubDate" content="2026-12-10">
    <meta name="ArticleUrl" content="${base}/${name}">`;
  await add("issuer",cms("issuer"));
  await add("news",ld({"@context":"https://schema.org","@graph":[{"@type":"Organization",url:base},story("news")]}));
  await add("wrongTitle",cms("wrongTitle")+ld({...story("wrongTitle"),headline:title+"续"}));
  await add("wrongDate",cms("wrongDate")+ld({...story("wrongDate"),datePublished:"2026-12-11"}));
  await add("wrongUrl",cms("wrongUrl")+ld({...story("wrongUrl"),url:"https://original.example.org/other"}));
  await add("unrelated",ld({...story("unrelated"),"@type":"WebPage"}));
  await add("dateOnly",ld({"@type":"Article", headline:title,url:base+"/dateOnly",dateModified:"2026-12-10"}));
  await add("paid",ld({...story("paid"),isAccessibleForFree:false}));
  await add("part",ld({...story("part"),hasPart:[{isAccessibleForFree:"False"}]}));
  await add("excerpt",ld({...story("excerpt"),articleBody:text}),"摘要很短");
  await add("list",ld([story("list"),{"@type":"Article",headline:title,datePublished:"2026-12-10"}]));
  const plan = await pagePlan(files);
  assert.equal(plan.planned,2,JSON.stringify(plan.counts));
  assert.equal(plan.counts.titleConflict,1);
  assert.equal(plan.counts.dateConflict,2);
  assert.equal(plan.counts.urlConflict,2);
  assert.equal(plan.counts.unavailable,2);
  assert.equal(plan.counts.insufficient,1);
  assert.ok(plan.batchDigest);
  assert.doesNotMatch(JSON.stringify(plan), /original.example|信用账户|articleBody/);
  assert.equal((await pagePlan(files,10,plan.batchDigest)).applied,2);
  const done = await sql`SELECT id,body_text,processing_state FROM articles WHERE source_id=${sid} AND revision=2 ORDER BY id`;
  assert.deepEqual(done.map(r=>r.id), [sid+"issuer",sid+"news"]);
  assert.ok(done.every(r=>r.processing_state==="skipped" && r.body_text.includes(text)));
});
