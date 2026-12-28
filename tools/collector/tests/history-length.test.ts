import { Reply, stub, tag } from "./setup.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { sql, closeDb } from "@aihot/backend/db";
import { chatJson } from "@aihot/backend/providers/llm";
import { ModelOutputError, ProviderRejectedError, ReceiptUnknownError } from "@aihot/backend/providers/receipts";

let throttles = 0;
const calls: number[] = [];
const provider = await stub((_hit, req) => {
  const max = JSON.parse(req.body).max_tokens;
  calls.push(max);
  if (max === 8192 && req.body.includes("throttle") && throttles++ < 2) return new Reply(throttles === 1 ? 429 : 503, { error: "slow down" });
  const valid = req.body.includes("valid-first") || (max === 8192 && !req.body.includes("never"));
  return { choices: [{ finish_reason: req.body.includes("malformed") || (valid && max === 8192) ? "stop" : "length",
    message: { content: valid ? '{"value":1}' : '{"value":' } }] };
});
Object.assign(process.env, { LLM_BASE_URL: provider.url, LLM_API_KEY: "stub", LLM_MODEL: "test-history", HISTORY_RETRY_MODEL: "test-history",
  MODEL_CALLS_ENABLED: "true", LLM_REASONING_TOKENS: "2048" });
after(async () => { await provider.close(); await closeDb(); });
const request = (name: string) => ({
  model: "default", purpose: "structure_article", subject: tag(), system: "test", user: name,
  schema: z.object({ value: z.number() }), maxTokens: 1200, promptVersion: "test", attemptTag: "history-d-v1:structure",
});

test("history buys one longer answer on truncation and reuses it after restart", async () => {
  const opts = request("retry");
  const first = await chatJson(opts);
  assert.equal(first.data.value, 1);
  assert.equal((await chatJson(opts)).receiptId, first.receiptId);
  assert.deepEqual(calls.splice(0), [3248, 8192]);
  await sql`UPDATE receipts SET status='unknown' WHERE id=${first.receiptId}`;
  await assert.rejects(chatJson(opts), ReceiptUnknownError);
  assert.equal(calls.length, 0);
});

test("a saved short failure resumes at 8192, and a second truncation stays deferred", async () => {
  const opts = { ...request("never"), purpose: "score_article", maxTokens: 1024, attemptTag: "history-d-v1:score-2" };
  const other = { ...opts, attemptTag: "prior" };
  await assert.rejects(chatJson(other), ModelOutputError);
  await sql`UPDATE receipts SET logical_key=replace(logical_key, ':prior', ':history-d-v1:score-2') WHERE subject=${opts.subject}`;
  await assert.rejects(chatJson(opts), ModelOutputError);
  await assert.rejects(chatJson(opts), ModelOutputError);
  assert.deepEqual(calls.splice(0), [3072, 8192]);
});

test("valid length responses, other malformed answers and live calls do not trigger expansion", async () => {
  assert.equal((await chatJson(request("valid-first"))).data.value, 1);
  await assert.rejects(chatJson(request("malformed")), ModelOutputError);
  await assert.rejects(chatJson({ ...request("live"), attemptTag: "structure" }), ModelOutputError);
  assert.deepEqual(calls.splice(0), [3248, 3248, 3248]);
});

test("combo throttling waits half an hour per rejection, resumes extended request and reuses success", async () => {
  const { HistoryAttempts } = await import("../scripts/history-worker.ts");
  const opts = request("throttle");
  const delays: number[] = [];
  const logs: string[] = [];
  const attempts = new HistoryAttempts(async ms => { delays.push(ms); });
  const state = await attempts.process(async () => {
    assert.equal((await chatJson(opts)).data.value, 1);
    return "pass";
  }, line => logs.push(line));
  assert.equal(state, "pass");
  assert.deepEqual(delays, [1800000, 1800000]);
  assert.deepEqual(logs.map(line => line.split(" ")[0]), ["HISTORY_WAIT", "HISTORY_RESUME", "HISTORY_WAIT", "HISTORY_RESUME"]);
  assert.ok(!logs.join("").includes("slow down"));
  assert.equal((await chatJson(opts)).reused, true);
  assert.deepEqual(calls.splice(0), [3248, 8192, 8192, 8192]);
});

test("a disconnected socket is held, then a refused connection waits and resumes the next article", async () => {
  const { HistoryAttempts } = await import("../scripts/history-worker.ts");
  const delays: number[] = [];
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const attempts = new HistoryAttempts(async ms => { delays.push(ms); });
  let first = 0, second = 0;
  assert.equal(await attempts.process(async () => {
    first++;
    throw new ReceiptUnknownError(27520, "private", { cause: new TypeError("fetch failed", { cause: { code: "UND_ERR_SOCKET" } }) });
  }, log), "unknown");
  assert.equal(await attempts.process(async () => {
    if (++second === 1) throw new ProviderRejectedError("connect failed: private", null, true);
    return "block";
  }, log), "block");
  assert.deepEqual([first, second], [1, 2]);
  assert.deepEqual(delays, [1800000]);
  assert.match(logs[1]!, /"reason":"connect"/);
  assert.doesNotMatch(logs.join(""), /private/);
});

test("access and unclassified errors do not enter the rate limit loop", async () => {
  const { HistoryAttempts } = await import("../scripts/history-worker.ts");
  const attempts = new HistoryAttempts(async () => assert.fail("unexpected wait"));
  for (const status of [401, 403, 429, 501, null]) {
    const error = new ProviderRejectedError("refusal", status, status === 501 || status === null, status !== 501 && status !== null);
    await assert.rejects(attempts.process(async () => { throw error; }), e => e === error);
  }
});
