import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, code, div, strategy } from "./fixture.mjs";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { Laboratory, ablations } from "../../assets/signal-lab/engine/research.js";
import { segments } from "../../assets/signal-lab/engine/segments.js";
import { clone } from "../../assets/signal-lab/engine/common.js";
import { demonstration } from "../../assets/signal-lab/engine/demo.js";
import { template } from "../../assets/signal-lab/engine/templates.js";
import {
  ledgerFiles,
  recipe,
  readRecipe,
  packageReport,
  verifyReport,
  sourceFiles,
} from "../../assets/signal-lab/engine/archive.js";
import { columns, fromCSV, csvRows } from "../../assets/signal-lab/engine/csv.js";

function run(raw = make(45), spec = strategy()) {
  const ws = new Workspace();
  ws.handle("preview", raw);
  ws.handle("accept");
  const r = ws.handle("run", spec);
  return { ws, r };
}
const oneNote = (date) => ({
  date,
  mode: "blind",
  thesis: "检验入场",
  action: "buy",
  confidence: 50,
  review: "",
  saved: "2026-01-01",
});

test("a bad or cancelled preview preserves the preceding study and cannot replay an older import", () => {
  const { ws, r } = run();
  ws.handle("preview", make(10));
  assert.throws(() => ws.handle("preview", { format: "lab-data/1", price: "adjusted" }));
  assert.throws(() => ws.handle("accept"), /预览/);
  assert.equal(ws.handle("report").result, r);
  ws.handle("preview", make(18));
  ws.handle("discard");
  assert.throws(() => ws.handle("accept"), /预览/);
  assert.throws(() => ws.handle("run", { ...strategy(), code: "missing" }));
  assert.equal(ws.handle("report").result, r);
});

test("a blind session is recomputed at every reveal and cannot export the underlying history", () => {
  const d = make(31);
  div(d, 5, 8);
  const { ws, r } = run(d);
  for (const i of [2, 3, 4, 12, 29]) {
    const date = d.calendar[i];
    const view = ws.handle("blind", { date });
    assert.deepEqual(view.days, r.days.slice(0, i + 1));
    assert.deepEqual(
      view.orders.filter((o) => o.signal === date).map((o) => o.execution),
      view.orders.filter((o) => o.signal === date).map(() => null),
    );
    for (const action of [
      "report",
      "snapshot",
      "tables",
      "recipe",
      "sources",
      "extend",
      "run",
      "accept",
      "preview",
      "experiment",
      "walk",
      "scan",
      "start",
    ])
      assert.throws(() => ws.handle(action), /盲复盘/);
    assert.throws(() => ws.handle("vintage", { date: d.calendar[i + 1] }), /交易日/);
    const estimate = ws.handle("estimate", { metric: "close", bounds: [], min: 1 });
    assert.equal(estimate.asOf, date);
    assert.ok(estimate.events.every((e) => e.exit === null || e.exit <= date));
  }
  assert.deepEqual(ws.handle("back"), r);
  assert.equal(ws.handle("snapshot").calendar.length, 31);
});

test("research package reload recalculates the full ledger, validates journal days and rejects changed data", () => {
  const { ws, r } = run();
  const lab = ws.lab;
  const notes = [oneNote(r.from)];
  const file = clone(ws.handle("report", { notes }));
  assert.deepEqual(verifyReport(lab, file), { result: r, notes });
  assert.throws(() => packageReport(lab, r, [notes[0], notes[0]]), /重复/);
  assert.throws(() => packageReport(lab, r, [oneNote("2000-02-02")]), /日期/);
  for (const change of [
    (rec) => rec.result.days[1].equity++,
    (rec) => rec.manifest.bars++,
    (rec) => rec.data.bars[2].volume++,
    (rec) => rec.result.request.settings.capital++,
    (rec) => rec.result.orders[0].qty++,
    (rec) => rec.result.trades[0].pnl++,
    (rec) => rec.result.benchmark.days[0].cash++,
    (rec) => (rec.stamp.runId = "fake"),
    (rec) => (rec.notes[0].date = "2020-01-01"),
  ]) {
    const invalid = clone(file);
    change(invalid);
    assert.throws(() => ws.handle("preview", invalid));
    assert.deepEqual(ws.result, r);
  }
  assert.equal(ws.handle("preview", file).verified, true);
  assert.deepEqual(ws.handle("accept").notes, notes);
  const rule = clone(recipe(r));
  assert.deepEqual(readRecipe(rule), r.request);
  rule.request.settings.hold++;
  assert.throws(() => readRecipe(rule), /变更/);
});

test("first release of a new factor and its subsequent correction are visible on the right day", () => {
  const d = make(9),
    { ws } = run(d);
  const lines =
    "指标名,日期,数值,发布时间,可用时间,版本\n宏观,2023-01-02,46,2023-01-04 09:00,2023-01-04 09:00,1\n宏观,2023-01-02,51,2023-01-06 09:00,2023-01-06 19:30,2";
  const preview = ws.handle("preview", { format: "factors", csv: lines });
  assert.equal(preview.info.observations, 2);
  assert.equal(ws.handle("manifest").observations, 0);
  const { result } = ws.handle("accept", { keep: true });
  assert.deepEqual(
    result.days.slice(0, 6).map((d) => d.values.宏观),
    [null, null, 46, 46, 46, 51],
  );
  const newSpec = strategy({}, { entry: [{ left: "宏观", op: "gt", right: 50 }] });
  assert.equal(ws.handle("run", newSpec).orders[0].signal, d.calendar[5]);
  assert.throws(() => ws.handle("preview", { format: "factors", csv: lines }), /重复/);
  assert.equal(ws.handle("manifest").observations, 2);
});

test("a round trip via editable CSV preserves the demonstration warning without relying on a checkbox", () => {
  const lab = new Laboratory(demonstration(250));
  const files = sourceFiles(lab.data, lab.info);
  const parts = Object.fromEntries(Object.keys(columns).map((k) => [k, files[k + ".csv"]]));
  const data = new Laboratory(fromCSV(parts, { unadjusted: true, source: lab.data.source }));
  assert.equal(data.info.simulated, true);
  assert.deepEqual(data.data, lab.data);
  const result = data.run({ code: "SAMPLE-1", ...template("trend") });
  const books = ledgerFiles(result, [oneNote(result.from)]);
  for (const fn of Object.keys(books)) {
    if (!fn.endsWith(".csv")) continue;
    const [head, ...rows] = csvRows(books[fn]);
    assert.ok(
      rows.every((r) => r.length === head.length),
      fn,
    );
  }
});

test("continuous segments keep receivables, pending orders and holdings, fresh periods reset them", () => {
  const d = make(50);
  div(d, 2, 6);
  quote(d, 3, 11);
  quote(d, 4, 10);
  const { ws, r } = run(d, strategy({ hold: 2, feeBps: 1, minimum: 1, slipTicks: 1, limitPct: 3 }));
  const res = ws.handle("segments", { mode: "cut", cutoff: d.calendar[2] });
  assert.equal(res.rows.length, 2);
  const [a, b] = res.rows;
  assert.ok(a.qty > 0);
  assert.equal(b.startQty, a.qty);
  assert.equal(b.opening, a.closing);
  assert.ok(b.income > 0 && b.enteringOrder);
  assert.equal(b.carried, 1);
  assert.ok(b.fresh !== b.net);
  for (const next of [res, ...["quarter", "year", "month"].map((mode) => segments(ws.lab, r, { mode }))]) {
    const rows = next.rows;
    assert.ok(Math.abs(rows.reduce((f, g) => f * (1 + g.net / 100), 1) - (1 + r.stats.returnPct / 100)) < 1e-7);
    assert.equal(
      rows.reduce((x, b) => x + b.sessions, 0),
      d.calendar.length,
    );
    assert.equal(
      rows.reduce((x, b) => x + b.n, 0),
      r.trades.length,
    );
    for (const row of rows) {
      const reset = new Laboratory(d).run({ ...r.request, start: row.from, end: row.until });
      assert.equal(reset.stats.returnPct, row.fresh);
      assert.equal(reset.stats.benchmark, row.freshBenchmark);
      assert.ok(Math.abs(row.realized + row.floatingChange - row.pnl) < 0.001);
    }
  }
  assert.throws(() => ws.handle("segments", { mode: "cut", cutoff: r.to }), /分界日/);
});

test("ablating the only enabled entry cannot exceed the condition limit", () => {
  const req = strategy();
  for (let i = 0; i < 11; i++)
    req.policy.layers.entry.rules.push({ ...req.policy.layers.entry.rules[0], enabled: false });
  const lab = new Laboratory(make(40)),
    normalized = lab.request(req);
  const variants = ablations(normalized);
  assert.equal(variants.length, 1);
  assert.ok(lab.run(variants[0].request).trades.length);
});

test("scanning evaluates each asset once, returns its actual interval and leaves the active run in place", () => {
  const d = demonstration(340);
  const ws = new Workspace();
  ws.handle("preview", d);
  const { result } = ws.handle("accept");
  const lab = ws.lab;
  const original = lab.quick.bind(lab);
  const seen = [];
  lab.quick = (request, ...args) => {
    seen.push(request.code);
    return original(request, ...args);
  };
  const rows = ws.handle("scan");
  assert.deepEqual(seen, ["SAMPLE-1", "SAMPLE-2", "SAMPLE-3"]);
  for (const row of rows) {
    const run = lab.run(row.request);
    assert.deepEqual(row.stats, run.stats);
    assert.equal(row.decision, run.days.at(-1).decision);
    assert.equal(row.reason, run.days.at(-1).reason);
    assert.equal(row.qualified, run.days.filter((d) => d.qualified && d.review).length);
    assert.deepEqual([row.start, row.end], [run.from, run.to]);
  }
  assert.equal(ws.result, result);
});
