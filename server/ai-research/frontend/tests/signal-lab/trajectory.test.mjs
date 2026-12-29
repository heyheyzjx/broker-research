import test from "node:test";
import assert from "node:assert/strict";
import { cohorts } from "../../assets/signal-lab/engine/cohorts.js";
import { trajectory } from "../../assets/signal-lab/engine/trajectory.js";
import { reviewOutcome } from "../../assets/signal-lab/engine/analytics.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { pathPanel, trajectoryCSV } from "../../assets/signal-lab/ui/trajectory.js";
import { cohortView } from "../../assets/signal-lab/ui/cohorts.js";
import { make, quote, replay, strategy, cond, div } from "./fixture.mjs";

function account() {
  const days = Array.from({ length: 21 }, (_, i) => ({
    date: new Date(Date.UTC(2023, 11, 20 + i)).toISOString().slice(0, 10),
    review: i % 5 === 0,
    status: "normal",
    tradedOpen: 100,
    canBuy: true,
    close: 100,
    values: { cash_div: 0 },
    checks: { entry: { pass: i % 10 === 0 } },
  }));
  for (const [i, delta] of [3, 1, -5, 1].entries()) days[5 * (i + 1)].close += delta;
  return {
    request: { settings: { interval: 5 } },
    days,
    code: "EX",
    to: days.at(-1).date,
    stamp: { runId: "r", ruleId: "p", dataId: "d", simulated: true },
  };
}
const config = { mode: "raw", horizon: 5, phase: 0, year: "", filter: "all" };

test("same set on every day, preserve original horizon stats, warn on reversals", () => {
  const result = account();
  result.days[12].status = "suspended";
  const copy = structuredClone(result);
  const r = cohorts(result, config);
  const { curve, sample, excluded } = trajectory(result, r, 1);
  assert.equal(r.overall.diff, -2);
  assert.equal(curve.at(-1).diff, 2);
  assert.equal(curve.length, 5);
  assert.deepEqual(excluded, { on: 1, off: 0 });
  assert.ok(curve.every((p) => p.on.n === 1 && p.off.n === 2));
  assert.equal(sample[2].gap, result.days[12].date);
  assert.equal(sample[2].move, undefined);
  assert.equal(sample[2].row.move, -5);
  assert.equal(sample.at(-1).row.status, "immature");
  assert.equal(sample.at(-1).date, undefined);
  assert.match(pathPanel({ result }, r), /方向反转/);
  assert.deepEqual(copy, result);
  assert.deepEqual(r, cohorts(copy, config));
});

test("use ex-date entitlement after the opening and a single next-open denominator", () => {
  const result = account();
  result.days[1].tradedOpen = 50;
  result.days[1].values.cash_div = 9;
  result.days[2].values.cash_div = 1.5;
  result.days[2].tradedOpen = 140;
  result.days[3].values.cash_div = 0.5;
  result.days[6].canBuy = false;
  result.days[16].close = null;
  const r = cohorts(result, config);
  const p = trajectory(result, r, 3);
  assert.deepEqual(
    p.curve.map((x) => x.on.mean),
    [50, 51.5, 52, 52, 52.5],
  );
  assert.ok(p.curve.every((x) => x.diff === null && x.off.mean === null));
  assert.equal(p.sample[0].move, 104);
  assert.equal(p.sample[0].cash, 2);
  assert.equal(p.sample[0].open, 50);
  assert.equal(p.sample[1].row.status, "blocked");
  assert.equal(p.sample[3].row.status, "missing");
  assert.equal(p.curve.at(-1).on.mean, r.overall.on.mean);
  assert.match(pathPanel({ result }, r), /仅有一组/);
});

test("selected phase fixes every denominator before the first point, cross-check all horizons against individual events", () => {
  const d = make(145);
  for (const [i] of d.calendar.entries()) quote(d, i, 10 + (i % 2), 10 + (i % 3));
  div(d, 16, 26, 0.05);
  const result = replay(d, strategy({ interval: 2 }, { entry: [cond("close", "gt", 10)] }));
  for (const horizon of [1, 5, 10, 20, 60])
    for (const phase of [0, 1]) {
      const r = cohorts(result, { ...config, horizon, phase });
      const { curve, excluded } = trajectory(result, r);
      assert.deepEqual(excluded, { on: 0, off: 0 });
      for (const k of ["on", "off"]) {
        const selected = r.rows.filter((row) => row.status === "mature" && row.bucket === k);
        for (const { day, [k]: value } of curve) {
          const moves = selected.map(
            (row) =>
              reviewOutcome(
                result.days,
                result.days.findIndex((d) => d.date === row.date),
                day,
              ).move,
          );
          assert.equal(value.n, moves.length);
          if (moves.length) {
            assert.ok(Math.abs(value.mean - moves.reduce((a, b) => a + b, 0) / moves.length) < 1e-6);
            assert.ok(Math.abs(value.winRate - (100 * moves.filter((x) => x > 0).length) / moves.length) < 1e-6);
          } else assert.equal(value.mean, null);
        }
      }
      assert.equal(curve.at(-1).diff, r.overall.diff);
    }
});

test("path exports disclose selection and focus, never use ledger filters or blind replay", () => {
  const result = account();
  result.days[12].status = "suspended";
  const state = { result, cohort: config, pathDay: 3 };
  const [head, ...samples] = csvRows(trajectoryCSV(state, true));
  assert.equal(samples.length, 5);
  assert.ok(samples.every((x) => x[head.indexOf("观察日序")] === "3" && x[head.indexOf("研究编号")] === "r"));
  assert.equal(samples[2][head.indexOf("首次缺口")], result.days[12].date);
  assert.equal(samples[2][head.indexOf("累计涨跌(%)")], "");
  assert.equal(samples[2][head.indexOf("窗口末涨跌(%)")], "-5");
  const [h, ...points] = csvRows(trajectoryCSV(state, false));
  assert.equal(points.length, 5);
  assert.ok(
    points.every(
      (x) => x[h.indexOf("原窗口末均值差(百分点)")] === "-2" && x[h.indexOf("完整路径末均值差(百分点)")] === "2",
    ),
  );
  assert.equal(
    trajectoryCSV({ ...state, cohort: { ...config, filter: "off", year: "2024" } }, true),
    trajectoryCSV(state, true),
  );
  const emptyState = { result, cohort: { ...config, horizon: 60 } };
  assert.match(cohortView(emptyState), /没有完整观察路径/);
  assert.throws(() => trajectoryCSV({ ...state, pathDay: 6 }, true), /观察日/);
  const wrong = cohorts(result, config);
  wrong.rows[0].move = 0;
  assert.throws(() => trajectory(result, wrong), /末值/);
  state.blind = true;
  assert.throws(() => trajectoryCSV(state, true), /盲复盘/);
  assert.throws(() => trajectoryCSV(state, false), /盲复盘/);
  assert.throws(() => pathPanel(state, wrong), /盲复盘/);
});
