import { options, recover } from '../scripts/wechat-body.ts';
import { tag } from './setup.ts';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, test } from 'node:test';
import { config } from '@aihot/backend/config';
import { sql, closeDb } from '@aihot/backend/db';
import { stopBoss } from '@aihot/backend/jobs/queue';
import { collectSource } from '@aihot/backend/sources/collect';
import { previewSource } from '@aihot/backend/admin/sources';

const T = tag();
let version = 1;
let archive = '';
let broken = false;
let redirectNew = false;
const requests: Array<{ path: string; etag?: string; modified?: string }> = [];
const modified = 'Mon, 28 Sep 2026 10:00:00 GMT';
const server = http.createServer((req, res) => {
  const path = req.url ?? '/';
  requests.push({ path, etag: req.headers['if-none-match'], modified: req.headers['if-modified-since'] });
  if (path === '/archive.xml') {
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end(archive);
    return;
  }
  if (path === '/redirect') { res.writeHead(302, { location: redirectNew ? '/new.xml' : '/old.xml' }); res.end(); return; }
  const etag = path === '/modified.xml' ? undefined : path === '/feed.xml' ? `"v${version}"` : '"shared"';
  if ((etag && req.headers['if-none-match'] === etag) || (!etag && req.headers['if-modified-since'] === modified)) {
    res.writeHead(304, { ...(etag ? { etag } : {}), 'last-modified': modified }); res.end(); return;
  }
  const entries = Array.from({ length: path === '/feed.xml' ? 40 : 1 }, (_, i) =>
    `<item><title>Entry ${i} ${path === '/feed.xml' && i === 0 ? version : path} ${T}</title><link>https://example.org/rss-conditional-${T}/${path.replaceAll('/', '')}/${i}</link><pubDate>${new Date(Date.now() - 1000 * i).toUTCString()}</pubDate></item>`).join('');
  res.writeHead(200, { 'content-type': 'application/rss+xml', ...(etag ? { etag } : {}), 'last-modified': modified });
  res.end(broken ? '<not-feed/>' : `<rss version="2.0"><channel><title>Feed</title>${entries}</channel></rss>`);
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
config.allowPrivateNetworkFetch = true;
after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); await stopBoss(); await closeDb(); });
async function source(id: string, path: string, initialized = true) {
  await sql`INSERT INTO sources (id,name,kind,config,tier,participation_mode,cursor,next_fetch_at)
    VALUES (${id},'RSS conditional test','rss',${sql.json({ feedUrl: base + path })},'T1','editorial',${initialized ? sql.json({ initializedAt: new Date().toISOString() }) : null},'2100-01-01')`;
}
const cursor = async (id: string) => (await sql`SELECT cursor FROM sources WHERE id=${id}`)[0]!.cursor;

test('RSS first backfill, ordinary window, 304, revision and config edits preserve collection behavior', async () => {
  const id = `rss-conditional-${T}`;
  await source(id, '/feed.xml', false);
  assert.equal((await collectSource(id)).created, 30);
  assert.equal((await cursor(id)).rss, undefined, 'the first backfill cap must not freeze the ordinary window');
  assert.equal((await collectSource(id)).created, 10);
  assert.equal((await cursor(id)).rss.etag, '"v1"');
  const third = await collectSource(id);
  assert.deepEqual([third.status, third.found, third.created, third.revised], ['ok', 0, 0, 0]);
  assert.equal(requests.at(-1)!.etag, '"v1"');
  const [run] = await sql`SELECT detail FROM fetch_runs WHERE source_id=${id} ORDER BY id DESC LIMIT 1`;
  assert.deepEqual({ notModified: run!.detail.notModified, httpStatus: run!.detail.httpStatus }, { notModified: true, httpStatus: 304 });
  const [healthy] = await sql`SELECT health,fail_count FROM sources WHERE id=${id}`;
  assert.deepEqual({ ...healthy }, { health: 'ok', fail_count: 0 });
  version = 2;
  assert.equal((await collectSource(id)).revised, 1, 'a changed feed is parsed and stored normally');
  await sql`UPDATE sources SET config=config || '{"summaryIsBody":true}'::jsonb WHERE id=${id}`;
  assert.equal((await collectSource(id)).status, 'ok');
  assert.equal(requests.at(-1)!.etag, undefined, 'config edits must reprocess unchanged bytes');
  await collectSource(id, { force: true });
  assert.equal(requests.at(-1)!.etag, undefined, 'manual recollection bypasses validation');
  const [saved] = await sql`SELECT id,kind,config,cursor FROM sources WHERE id=${id}`;
  assert.equal((await previewSource(saved as never)).count, 40, 'preview still returns items for an unchanged feed');
  assert.equal(requests.at(-1)!.etag, undefined);
  const beforeFailure = await cursor(id);
  version = 3; broken = true;
  assert.equal((await collectSource(id)).status, 'failed');
  assert.deepEqual(await cursor(id), beforeFailure, 'failed parsing never advances the success validator');
  broken = false;
  assert.equal((await collectSource(id)).revised, 1);
  assert.equal(requests.at(-1)!.etag, '"v2"');
});

test('Last-Modified works without ETag and changing redirect targets cannot accept an unrelated 304', async () => {
  const lm = `rss-modified-${T}`;
  await source(lm, '/modified.xml');
  assert.equal((await collectSource(lm)).created, 1);
  assert.equal((await collectSource(lm)).found, 0);
  assert.equal(requests.at(-1)!.modified, modified);
  const redirect = `rss-redirect-${T}`;
  await source(redirect, '/redirect');
  assert.equal((await collectSource(redirect)).created, 1);
  redirectNew = true;
  assert.equal((await collectSource(redirect)).created, 1, 'new destination is fetched without old destination validators');
  assert.equal(requests.at(-1)!.path, '/new.xml');
  assert.equal(requests.at(-1)!.etag, undefined);
});

test('historical WeChat recovery matches issue identity, never an image, title or summary alone', async () => {
  const src = `restore-${T}`;
  await source(src, '/archive.xml');
  await sql`UPDATE sources SET config=config || '{"summaryIsBody":true}'::jsonb WHERE id=${src}`;
  const link = (n: number) => `https://mp.weixin.qq.com/s?__biz=publisher&mid=234&idx=${n}&sn=old`;
  const id = (n: number) => `${src}-post-${n}`;
  for (let n=1; n<=10; n++) {
    const date = n === 8 ? '2026-12-24' : '2026-11-04';
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,published_at,discovered_at,timeline_at,created_at,body_status)
      VALUES (${id(n)},${src},${id(n)},${link(n)},'两融课堂','2026-11-04',${date},${date},${date},'pending')`;
  }
  await sql`INSERT INTO editorial_overrides(article_id) VALUES (${id(9)})`;
  await sql`INSERT INTO analyses(article_id,input_revision,origin,output)
    VALUES (${id(10)},1,'model','{"history":{"version":"history-d-v1"}}'::jsonb)`;
  for (const n of [1,2,3]) {
    const media = [{ kind:'image', url:'https://example.org/common?token=' + (n === 1 ? 'one' : 'two') }];
    await sql`UPDATE articles SET media=${sql.json(media)} WHERE id=${id(n)}`;
  }
  const body = '信用账户合约展期申请步骤。'.repeat(30);
  const entry = (n: number, content: string, title = '两融课堂') =>
    `<item><title>${title}</title><pubDate>2026-11-04</pubDate>
      <link><![CDATA[https://mp.weixin.qq.com/s?sn=new&idx=${n}&mid=234&__biz=publisher]]></link>
      ${content}</item>`;
  const full = `<content:encoded><![CDATA[<p>${body}</p><script>trap()</script>]]></content:encoded>`;
  archive = '<rss><channel>' + [
    entry(1, full), entry(2, `<description>${body}</description>`),
    entry(3, '<enclosure type="image/png" url="https://example.org/poster.png"/>'),
    entry(4, full), entry(4, full), entry(5, full, '其他内容'), entry(6, full).replace('2026-11-04','2026-11-03'),
    entry(8, full), entry(9, full), entry(10, full),
  ].join('') + '</channel></rss>';
  const before = requests.length;
  const initial = await cursor(src);
  const saved = process.env.COLLECT_ENABLED;
  try {
    process.env.COLLECT_ENABLED = 'false';
    const inventory = await recover(options([]));
    assert.deepEqual([inventory.pending,inventory.withImage,inventory.uniqueImageUrl,inventory.uniqueImagePath], [7,3,1,0]);
    await assert.rejects(recover(options(['--probe'])), /disabled/);
    assert.equal(requests.length, before);
    assert.throws(() => options(['--apply','yes']));
    process.env.COLLECT_ENABLED = 'true';
    const report = await recover(options(['--probe']));
    assert.equal(requests.length, before + 1);
    assert.deepEqual(report.results, { ready:1, insufficient:1, imageReview:1, ambiguous:1, metadataMismatch:2, outsideFeed:1 });
    assert.ok(report.digest);
    assert.doesNotMatch(JSON.stringify(report), /publisher|两融课堂|archive\.xml|信用账户/);
    const apply = options(['--apply', report.digest]);
    const prior = archive;
    const [configRow] = await sql`SELECT config FROM sources WHERE id=${src}`;
    await sql`UPDATE sources SET config=${sql.json({ feedUrl:base + '/redirect' })} WHERE id=${src}`;
    const attempts = requests.length;
    await assert.rejects(recover(apply), /plan changed/);
    assert.equal(requests.length, attempts + 1, 'a redirect must not fetch a second URL');
    await sql`UPDATE sources SET config=${sql.json(configRow!.config)} WHERE id=${src}`;
    await sql`INSERT INTO grouping_overrides(article_id,mode) VALUES (${id(1)},'standalone')`;
    await assert.rejects(recover(apply), /plan changed/);
    await sql`DELETE FROM grouping_overrides WHERE article_id=${id(1)}`;
    archive = archive.replace(body, body + '变更');
    await assert.rejects(recover(apply), /plan changed/);
    assert.equal((await sql`SELECT 1 FROM articles WHERE source_id=${src} AND revision<>1`).length, 0);
    archive = prior;
    assert.equal((await recover(apply)).applied, 1);
    const [row] = await sql`SELECT body_html,body_text,revision,body_status,url FROM articles WHERE id=${id(1)}`;
    assert.equal(row.body_status,'ok');
    assert.equal((await sql`SELECT processing_state FROM articles WHERE id=${id(1)}`)[0].processing_state,'skipped');
    assert.equal(row.revision,2);
    assert.equal(row.body_text,body);
    assert.doesNotMatch(row.body_html, /script|trap/);
    assert.equal(row.url,link(1));
    assert.equal((await sql`SELECT 1 FROM article_revisions WHERE article_id=${id(1)} AND revision=2`).length, 1);
    assert.equal((await sql`SELECT 1 FROM audit_log WHERE subject=${'content:'+id(1)} AND action='history.restore-body'`).length, 1);
    assert.equal((await recover(options(['--probe']))).planned,0);
    await assert.rejects(recover(apply), /plan changed/);
    assert.equal((await sql`SELECT 1 FROM articles WHERE source_id=${src} AND body_status='pending'`).length,9);
    assert.deepEqual(await cursor(src), initial);
    assert.equal((await sql`SELECT 1 FROM fetch_runs WHERE source_id=${src}`).length,0);
    const other = src+"-two";
    await source(other, '/archive.xml');
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,published_at,discovered_at,timeline_at,created_at,body_status)
      VALUES (${other},${other},${other},${link(25)},'普通栏目','2026-11-04','2026-11-04','2026-11-04','2026-11-04','pending')`;
    const first = await recover(options(['--probe','--sources','1']));
    assert.equal(first.examined,6);
    assert.ok(first.next);
    assert.throws(() => options(['--probe','--after','not-a-page']));
    const last = await recover(options(['--probe','--sources','1','--after',first.next]));
    assert.equal(last.next,null);
    assert.equal(last.examined,1);
    assert.deepEqual(last.results,{outsideFeed:1});
  } finally {
    if (saved === undefined) delete process.env.COLLECT_ENABLED;
    else process.env.COLLECT_ENABLED = saved;
  }
});

test('a sealed original can be verified in many offline batches without re-reading the subscription', async () => {
  const area = await mkdtemp(join(tmpdir(),'rss-verified-'));
  const file = join(area,'originals.json');
  const prior = process.env.COLLECT_ENABLED;
  const src = 'snapshot-'+T;
  try {
    await sql`UPDATE sources SET enabled=false WHERE id LIKE ${'%'+T+'%'}`;
    await source(src,'/archive.xml');
    const initial = await cursor(src);
    const link = (n:number) => `https://mp.weixin.qq.com/s?__biz=sourceFixture&mid=1005&idx=${n}&sn=private`;
    const body = '券商手机端支持信用合约批量展期。'.repeat(25);
    const entries = [];
    for(let i=1;i<=4;i++) {
      const title = i===1?'信用账户办理流程':'学习园地';
      await sql`INSERT INTO articles(id,source_id,identity_key,url,title,published_at,discovered_at,timeline_at,created_at,body_status)
        VALUES (${src+i},${src},${src+i},${link(i)},${title},'2026-12-10','2026-12-10','2026-12-10','2026-12-10','pending')`;
      const tag = i===3?'description':'content:encoded';
      entries.push(`<item><link><![CDATA[${link(i)}]]></link><title>${title}</title><pubDate>2026-12-10</pubDate>
         <${tag}><![CDATA[<p>${body}${i}</p><img src="https://image.invalid/token"><script>trap()</script>]]></${tag}></item>`);
    }
    await sql`INSERT INTO editorial_overrides(article_id) VALUES (${src+4})`;
    archive = '<rss><channel>'+entries.join('')+'</channel></rss>';
    const before = requests.length;
    process.env.COLLECT_ENABLED='true';
    const result = await recover(options(['--probe','--sources','1','--limit','1','--archive',file]));
    assert.equal(requests.length,before+1);
    assert.ok(result.digest && result.seal);
    assert.deepEqual([result.archived,result.ready,result.planned,result.applied],[2,2,1,0]);
    const raw = await readFile(file,'utf8');
    assert.doesNotMatch(raw,/sourceFixture|private|image.invalid|trap|archive.xml|http:|学习园地/);
    assert.doesNotMatch(JSON.stringify(result),/信用合约|sourceFixture|学习园地/);
    assert.equal((await stat(file)).mode & 0o777,0o600);
    const args=['--archive',file,'--seal',result.seal,'--limit','1'];
    const apply=options([...args,'--apply',result.digest]);
    for (const bad of [args.slice(0,2), ['--probe',...args],['--sources','3',...args],['--seal',result.seal]]) {
      assert.throws(()=>options(bad));
    }
    archive = '<rss><channel/></rss>';
    process.env.COLLECT_ENABLED='false';
    assert.equal((await recover(options(args))).digest,result.digest);
    await assert.rejects(recover(apply),/disabled/);
    process.env.COLLECT_ENABLED='true';
    await writeFile(file,raw+' ');
    await assert.rejects(recover(apply),/snapshot changed/);
    await writeFile(file,raw);
    await sql`UPDATE sources SET enabled=false WHERE id=${src}`;
    await assert.rejects(recover(apply),/plan changed/);
    await sql`UPDATE sources SET enabled=true WHERE id=${src}`;
    await sql`INSERT INTO editorial_overrides(article_id) VALUES (${src+1})`;
    await assert.rejects(recover(apply),/plan changed/);
    await sql`DELETE FROM editorial_overrides WHERE article_id=${src+1}`;
    assert.equal((await recover(apply)).applied,1);
    assert.equal((await sql`SELECT revision FROM articles WHERE id=${src+1}`)[0].revision,2);
    await assert.rejects(recover(apply),/plan changed/);
    const second = await recover(options(args));
    assert.ok(second.digest && second.digest!==result.digest);
    assert.equal((await recover(options([...args,'--apply',second.digest]))).applied,1);
    assert.equal((await recover(options(args))).planned,0);
    const rows=await sql`SELECT revision,body_text,body_html,processing_state FROM articles WHERE source_id=${src} ORDER BY id`;
    assert.deepEqual(rows.map(r=>r.revision),[2,2,1,1]);
    for(const r of rows.slice(0,2)){
      assert.equal(r.processing_state,'skipped');
      assert.ok(r.body_text.includes(body));
      assert.doesNotMatch(r.body_html,/image.invalid|<script|<img/);
    }
    assert.equal((await sql`SELECT id FROM audit_log WHERE action='history.restore-body' AND after->>'archive'=${result.seal}`).length,2);
    assert.equal(requests.length,before+1);
    assert.deepEqual(await cursor(src),initial);
  } finally {
    if(prior===undefined) delete process.env.COLLECT_ENABLED;
    else process.env.COLLECT_ENABLED=prior;
    await rm(area,{recursive:true,force:true});
  }
});
