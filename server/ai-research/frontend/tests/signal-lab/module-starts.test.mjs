import test from "node:test";
import assert from "node:assert/strict";
import { indicatorGrids, cohorts } from "../../assets/signal-lab/engine/cohorts.js";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { demonstration } from "../../assets/signal-lab/engine/demo.js";
import { createRecipe } from "../../assets/signal-lab/engine/modules.js";
import { screen } from "../../assets/signal-lab/engine/screen.js";
import { reviewCSV, reviewPanel } from "../../assets/signal-lab/ui/module-starts.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";

function series(n, interval = 5) {
  const days = Array.from({ length: n }, (_, i) => ({
    date: new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10),
    review: i % interval === 0,
    status: "normal",
    tradedOpen: 100,
    canBuy: true,
    close: 100,
    values: { cash_div: 0 },
    checks: { entry: { pass: Math.floor(i / 5) % 2 === 0 } },
  }));
  return { days, request: { settings: { interval } } };
}

test("同一条件推迟一天可令结论反向，平盘、单边和小样本有不同口径", () => {
  const data = series(105);
  for (let i = 0; i < 100; i++) {
    const day = data.days[i];
    data.days[i + 5].close = 100 + (day.checks.entry.pass ? 1 : -1) * [2, -3, 0, 1, 1][i % 5];
    if (i % 5 === 3) day.checks.entry.pass = true;
  }
  data.days[4].status = "suspended";
  const fixed = cohorts(data, { mode: "raw", horizon: 5, phase: 1 });
  const g = indicatorGrids(data, 5);
  assert.deepEqual(g.overall, fixed.overall);
  assert.deepEqual(g.rows, fixed.rows);
  assert.deepEqual(g.sensitivity.rates, { higher: 1, equal: 1, lower: 1, middle: 0 });
  assert.deepEqual(g.sensitivity.returns, { higher: 1, equal: 1, lower: 1, middle: 0 });
  const { starts } = g.sensitivity;
  assert.deepEqual(
    starts.map((x) => x.diff),
    [4, -6, 0, null, 2],
  );
  assert.deepEqual(
    starts.map((x) => x.rateGap),
    [100, -100, 0, null, 100],
  );
  assert.equal(starts[4].counts.unknown, 1);
  assert.equal(starts[4].on.n, 9);
  assert.equal(starts[4].enough, false);
  assert.equal(starts[4].first, data.days[4].date);
});

test("按交易日平移，非整除的复核间隔覆盖全部偏移，拒买和分红不提前", () => {
  const data = series(194, 7);
  data.days[3].canBuy = false;
  data.days[6].values.cash_div = 1;
  data.days[10].values.cash_div = 0.5;
  for (const h of [5, 20, 60]) {
    const g = indicatorGrids(data, h);
    assert.equal(g.step, Math.ceil(h / 7) * 7);
    assert.equal(g.sensitivity.usable, h === 5 ? 7 : 0);
    assert.equal(g.sensitivity.rates.middle, h === 5 ? 0 : null);
    assert.equal(
      g.sensitivity.starts.reduce((n, s) => n + s.total, 0),
      194,
    );
    for (const s of g.sensitivity.starts) {
      const moves = { on: [], off: [] };
      assert.equal(s.first, data.days[s.offset].date);
      assert.equal(s.counts.blocked, s.offset === 2 ? 1 : 0);
      for (let i = s.offset; i + h < 194; i += g.step) {
        if (i === 2) continue;
        const amount = (i + 1 < 6 && i + h >= 6 ? 1 : 0) + (i + 1 < 10 && i + h >= 10 ? 0.5 : 0);
        moves[data.days[i].checks.entry.pass ? "on" : "off"].push(amount);
      }
      for (const key of ["on", "off"]) {
        const values = moves[key];
        assert.equal(s[key].n, values.length);
        if (values.length) assert.ok(Math.abs(s[key].mean - values.reduce((a, b) => a + b, 0) / values.length) < 1e-6);
        else assert.equal(s[key].mean, null);
      }
    }
  }
});

test("组合复核逐组对齐完整回测、重建低频样本，保留当前账户和盲复盘边界", () => {
  const raw = demonstration(650),
    ws = new Workspace(),
    other = new Laboratory(raw);
  ws.handle("preview", raw);
  const { result } = ws.handle("accept");
  const scope = { code: "SAMPLE-2", start: raw.calendar[64], end: raw.calendar[645] };
  const recipe = { ...createRecipe("pullback"), interval: 7 };
  const limits = { minimum: 4, rate: 50, floor: 0, drawdown: 100, entries: 15 };
  const args = { scope, recipe, limits };
  const before = structuredClone({ result, args });
  const report = ws.handle("testCombination", args);
  const calls = [];
  const rows = ws.handle("reviewStarts", args, (...v) => calls.push(v));
  assert.equal(rows.length, 7);
  assert.deepEqual(rows[0].filtered, report.filtered);
  assert.deepEqual(rows[0].base, report.base);
  for (const [i, row] of rows.entries()) {
    const main = other.run({ ...report.request, settings: { ...report.request.settings, offset: i } });
    const expectation = screen(other, main, limits).focus;
    assert.equal(row.first, raw.calendar[64 + i]);
    assert.deepEqual(calls[i], [i + 1, 7]);
    for (const k of ["base", "filtered", "tested", "passed"]) assert.deepEqual(row[k], expectation[k]);
  }
  assert.deepEqual({ result: ws.result, args }, before);
  assert.throws(() => ws.handle("reviewStarts", { ...args, limits: { minimum: 3 } }));
  assert.throws(() => ws.handle("reviewStarts", { ...args, scope: { ...scope, code: "513500" } }));
  calls.length = 0;
  const tiny = ws.handle("reviewStarts", { ...args, scope: { ...scope, end: raw.calendar[65] } }, (...v) =>
    calls.push(v),
  );
  assert.deepEqual(calls, [
    [1, 2],
    [2, 2],
  ]);
  assert.equal(tiny.length, 2);
  const empty = { ...report, recipe, starts: tiny };
  assert.match(reviewPanel(empty), /未成交/);
  assert.doesNotMatch(reviewPanel(empty), /NaN|Infinity|0 \/ 0/);
  const [head, ...ledger] = csvRows(reviewCSV(empty, { dataId: "fake", simulated: true }));
  assert.equal(ledger.length, 4);
  for (const row of ledger) assert.equal(row[head.indexOf("胜率%")], "");
  tiny[0].base = { ...tiny[0].base, filled: 1, qty: 100 };
  assert.match(reviewPanel(empty), /未平仓/);
  ws.handle("blind", { date: raw.calendar[65] });
  assert.throws(() => ws.handle("reviewStarts", args), /盲复盘/);
});
