import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { make, quote, div, strategy } from "./fixture.mjs";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { packageReport, recipe } from "../../assets/signal-lab/engine/archive.js";

const cli = fileURLToPath(new URL("../../../research-lab/lab.mjs", import.meta.url));
const ledger = fileURLToPath(new URL("../../../research-lab/check_ledger.py", import.meta.url));
const text = (p) => readFileSync(p, "utf8");
function command(expected, binary, ...args) {
  const res = spawnSync(binary, args, { encoding: "utf8", timeout: 30000, env: process.env });
  if (res.error) throw res.error;
  assert.equal(res.status, expected, res.stderr);
  return expected ? res.stderr : JSON.parse(res.stdout);
}
const run = (...args) => command(0, process.execPath, cli, ...args);
const fails = (...args) => command(1, process.execPath, cli, ...args);
function paths(t) {
  const root = mkdtempSync(join(tmpdir(), "research-lab-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return (name) => join(root, name);
}

test("batch import, rule selection, freeze and continuation reproduce the same study without replacing files", (t) => {
  const p = paths(t);
  const demo = run("demo", p("inputs"));
  assert.equal(demo.simulated, true);
  const report = p("inputs/report.json");
  assert.equal(run("verify", report, "--step", "150").observations, 1100);
  const raw = p("inputs/snapshot.json");
  const snapshot = JSON.parse(text(raw));
  const dest = p("copy");
  assert.match(fails("csv", p("inputs"), dest, "--source", snapshot.source), /未复权/);
  assert.ok(!existsSync(dest));
  assert.equal(run("csv", p("inputs"), dest, "--source", snapshot.source, "--raw").simulated, true);
  assert.equal(text(p("copy/snapshot.json")), text(raw));
  assert.match(fails("run", raw, p("unclear")), /指定/);
  assert.match(
    fails("run", raw, p("run"), "--template", "trend", "--code", "SAMPLE-1", "--rule", p("inputs/trend.json")),
    /一种/,
  );
  const rule = run("run", raw, p("study"), "--rule", p("inputs/trend.json"));
  assert.equal(rule.run, demo.run);
  const frozen = p("snapshot-at.json");
  const day = snapshot.calendar[597];
  assert.equal(run("freeze", report, day, frozen).cutoff, day);
  assert.match(fails("freeze", report, day, frozen), /未覆盖/);
  const extended = run("extend", p("copy/snapshot.json"), frozen, p("extended"));
  assert.equal(extended.run, demo.run);
  assert.equal(text(p("extended/report.json")), text(report));
  assert.match(fails("extend", raw, frozen, p("extended")), /未覆盖/);
  assert.match(fails("verify", report, "--step", "0"), /正整数/);
});

test("independent Decimal ledger rejects altered accounts, commission, rights and fills", (t) => {
  const p = paths(t);
  const d = make(45);
  div(d, 2, 6);
  quote(d, 4, 11);
  const lab = new Laboratory(d);
  const r = lab.run(strategy());
  const raw = packageReport(lab, r);
  const conf = p("recipe.json");
  writeFileSync(conf, JSON.stringify(recipe(r)));
  writeFileSync(p("source.json"), JSON.stringify(lab.data));
  run("run", p("source.json"), p("output"), "--rule", conf);
  const report = p("output/report.json");
  const good = command(0, process.env.PYTHON || "python3", "-I", "-B", "-O", ledger, report);
  assert.ok(good.strategy.fills >= 2 && good.strategy.events >= 3);
  assert.ok(good.baseline.events >= 3);
  assert.equal(good.strategy.days, d.calendar.length);
  const bad = p("bad.json");
  for (const mutate of [
    (book) => (book.days[2].equity += 0.01),
    (book) => (book.orders[0].fee += 0.01),
    (book) => (book.benchmark.days[4].receivable += 0.01),
    (book) => (book.events[0].amount += 0.01),
    (book) => (book.orders[0].execution = book.orders[0].signal),
    (book) => (book.trades[0].pnl += 0.01),
  ]) {
    const copy = structuredClone(raw);
    mutate(copy.result);
    writeFileSync(bad, JSON.stringify(copy));
    assert.match(command(1, process.env.PYTHON || "python3", "-I", "-B", "-O", ledger, bad), /verification failed/);
  }
  assert.ok(fails("verify", bad).length > 0);
});

test("a restored continuous window verifies each closing ledger, dividends and the independent cost replay", (t) => {
  const p = paths(t);
  const data = make(47);
  div(data, 2, 6);
  quote(data, 4, 11);
  const lab = new Laboratory(data);
  const result = lab.run(strategy({ feeBps: 1, minimum: 1, slipTicks: 1, limitPct: 3 }));
  const analysis = lab.windowAnalysis(result, data.calendar[3], true);
  const packet = packageReport(lab, result, [], analysis);
  writeFileSync(p("window.json"), JSON.stringify(packet));
  const verified = run("verify", p("window.json"), "--step", "1");
  assert.equal(verified.checked, data.calendar.length);
  const books = command(0, process.env.PYTHON || "python3", "-I", "-B", ledger, p("window.json"));
  assert.equal(books.strategy.closed, result.trades.length);
  assert.equal(books.strategy.fills, result.stats.filled);
  assert.equal(books.strategy.events, result.events.length);
  assert.equal(books.baseline.events, result.benchmark.events.length);
  packet.analysis.stress.cost += 1;
  writeFileSync(p("changed.json"), JSON.stringify(packet));
  assert.match(fails("verify", p("changed.json")), /复算不一致/);
});
