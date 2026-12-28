// A paused external source must not accept new reports or look healthy after a rejected push.
import "./setup.ts";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { REPO_ROOT } from "@aihot/backend/config";
import { updateSource } from "@aihot/backend/admin/sources";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { IngestError, ingestItems } from "@aihot/backend/ingest/items";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { tag } from "./setup.ts";

after(async () => {
  await stopBoss();
  await closeDb();
});

test("a paused external source rejects pushed items without recording a successful fetch", async () => {
  const sourceId = `test-paused-ingest-${tag()}`;
  const lastOkAt = new Date("2026-09-01T00:00:00Z");
  await sql`
    INSERT INTO sources (id, name, kind, config, tier, participation_mode, enabled, health, last_ok_at)
    VALUES (${sourceId}, 'Paused external source', 'external', '{}'::jsonb, 'T2', 'editorial', false, 'paused', ${lastOkAt})`;

  await assert.rejects(
    ingestItems({ sourceId, items: [{ title: "New report", url: `https://example.org/${sourceId}` }] }),
    (error: unknown) => error instanceof IngestError && error.status === 409,
  );

  const [source] = await sql<{ last_ok_at: Date }[]>`SELECT last_ok_at FROM sources WHERE id = ${sourceId}`;
  const [articles] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM articles WHERE source_id = ${sourceId}`;
  assert.equal(source!.last_ok_at.toISOString(), lastOkAt.toISOString());
  assert.equal(articles!.count, 0);

  await sql`UPDATE sources SET enabled = true WHERE id = ${sourceId}`;
  assert.deepEqual(await ingestItems({ sourceId, items: [{ title: "New report", url: `https://example.org/${sourceId}` }] }), { ok: true, created: 1 });
});

test("an externally reported calendar day stays date-only through storage", async () => {
  const sourceId = `test-date-ingest-${tag()}`;
  await ingestItems({ sourceId, items: [{ title: "Calendar day", url: `https://example.org/${sourceId}`, publishedAt: "2026-10-13" }] });
  const [row] = await sql`SELECT publication_time, published_at_claim FROM articles WHERE source_id=${sourceId}`;
  assert.equal(row!.publication_time, "2026-10-13");
  assert.equal(row!.published_at_claim.toISOString(), "2026-10-13T00:00:00.000Z");
});

test("concurrent first reports register the isolated source once and keep its history when renamed and paused", async () => {
  const sourceId = `test-register-${tag()}`;
  const submit = (n: number) => ingestItems({ sourceId, sourceName: "Initial source", items: [
    { title: "External report", url: `https://example.org/${sourceId}/${n}`, raw: { extra: "not-for-source-audit" } },
  ] });
  await Promise.all([submit(1), submit(2)]);
  const [source] = await sql<{ updated_at: Date }[]>`SELECT updated_at FROM sources WHERE id = ${sourceId}`;
  await updateSource(sourceId, { patch: { enabled: false, name: "Retired source" }, version: source!.updated_at.toISOString() }, "test");
  await assert.rejects(submit(3), (error: unknown) => error instanceof IngestError && error.status === 409);
  const edits = await sql`SELECT action, reason, before, after FROM audit_log WHERE subject = ${"source:" + sourceId} ORDER BY id`;
  assert.deepEqual(edits.map((r) => r.action), ["source.create", "source.update"]);
  assert.equal(edits[0]!.reason, "ingest");
  assert.equal(edits[0]!.after.name, "Initial source");
  assert.equal(edits[0]!.after.participation_mode, "isolated");
  assert.equal(JSON.stringify(edits).includes("not-for-source-audit"), false);
  assert.equal(edits[1]!.before.enabled, true);
  assert.equal(edits[1]!.after.enabled, false);
  const stored = await sql`SELECT r.article_id FROM articles a JOIN article_revisions r
    ON (r.article_id, r.revision) = (a.id, a.revision) WHERE a.source_id = ${sourceId}`;
  assert.equal(stored.length, 2);
});

test("seeding twice records initial source identities once without copying collector config", async () => {
  const { sources } = JSON.parse(readFileSync(`${REPO_ROOT}/industry/sources.json`, "utf8")) as { sources: { id: string }[] };
  for (let i = 0; i < 2; i++) execFileSync(process.execPath, ["scripts/seed.ts"], { cwd: REPO_ROOT });
  const registrations = await sql`SELECT subject, after FROM audit_log WHERE action = 'source.create' AND reason = 'seed'`;
  assert.deepEqual(registrations.map((r) => r.subject).sort(), sources.map((s) => `source:${s.id}`).sort());
  assert.ok(registrations.every((r) => r.after.name && !Object.hasOwn(r.after, "config")));
});
