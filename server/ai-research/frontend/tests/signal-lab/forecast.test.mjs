import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, strategy, replay } from "./fixture.mjs";
import { calibrate } from "../../assets/signal-lab/engine/analytics.js";
import { scoreHistory, scoreSlice, matches } from "../../assets/signal-lab/engine/forecast.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { forecastCSV } from "../../assets/signal-lab/ui/forecast.js";
import { journalTable } from "../../assets/signal-lab/ui/journal.js";

function sample(n = 64) {
  const d = make(n);
  for (let i = 1; i < n; i++) quote(d, i, 9 + (i % 4) * 0.4);
  const req = strategy({ limitPct: 20, hold: 1 });
  const result = replay(d, req);
  const predict = { metric: "close", bounds: "10", min: "1", asOf: result.to, bucketEdges: "40,60,80" };
  const calibration = calibrate(result, { ...predict, bounds: [10], bucketEdges: [40, 60, 80] });
  return {
    result,
    predict,
    calibration,
    tab: "forecast",
    view: "review",
    info: { simulated: true },
    index: 0,
    page: 0,
  };
}
function rows(s) {
  const [head, ...lines] = csvRows(forecastCSV(s));
  return lines.map((line) => Object.fromEntries(head.map((name, i) => [name, line[i]])));
}

test("观察日或任何阈值编辑立即隔离旧结果、训练与导出", () => {
  const s = sample(24);
  assert.equal(s.calibration.scored, 9);
  assert.match(journalTable(s), /逐年预测误差/);
  for (const change of [
    { asOf: s.result.days[4].date },
    { metric: "open" },
    { min: 2 },
    { bounds: "12" },
    { bucketEdges: "40，60" },
    { min: "" },
  ]) {
    const draft = { ...s, predict: { ...s.predict, ...change } };
    assert.equal(matches(draft.predict, s.calibration), false);
    const html = journalTable(draft);
    assert.match(html, /重新复核/);
    assert.doesNotMatch(html, /data-act="training"|逐次预测|forecast-csv/);
    assert.throws(() => rows(draft), /当前参数/);
  }
  assert.throws(() => rows({ ...s, blind: true }));
  assert.doesNotMatch(journalTable({ ...s, blind: true }), /forecast-csv/);
});

test("跨年交易按平仓年计，近期窗口仅取可同时评分的二十笔，剔除年度不重训", () => {
  const s = sample(768),
    a = s.calibration;
  const r = scoreHistory(a);
  assert.equal(r.periods.length, 3);
  const resolved = a.events.filter((e) => e.loss != null && e.naive != null);
  assert.ok(resolved.some((e) => e.signal.slice(0, 4) !== e.exit.slice(0, 4)));
  const recent = rows({ ...s, forecastPeriod: "recent" });
  assert.deepEqual(
    recent.map((x) => x["信号日"]),
    resolved
      .slice(-20)
      .reverse()
      .map((e) => e.signal),
  );
  assert.equal(r.recent.n, 20);
  const best = r.periods.slice().sort((a, b) => b.total - a.total)[0];
  assert.equal(r.without.excluded, best.year);
  const keep = rows({ ...s, forecastPeriod: "without" });
  assert.equal(keep.length, r.overall.n - best.n);
  for (const year of r.periods) {
    const group = rows({ ...s, forecastPeriod: year.year });
    assert.equal(group.length, year.n);
    assert.ok(group.every((x) => x["平仓日"].startsWith(year.year)));
    assert.ok(Math.abs(group.reduce((v, x) => v + Number(x["误差改善"]), 0) - year.total) < 1e-9);
  }
  for (const row of keep) {
    const e = resolved.find((e) => e.signal === row["信号日"]);
    assert.equal(Number(row["同组样本"]), e.n);
    assert.equal(Number(row["同组估计(%)"]), e.rate);
    assert.equal(Number(row["误差改善"]), e.naive - e.loss);
    assert.ok(!e.exit.startsWith(best.year));
  }
  assert.ok(keep.length > 12);
});

test("待执行、尚未平仓、样本不足都不得把空值记作亏损", () => {
  const s = sample(12);
  const h = scoreHistory(s.calibration);
  assert.equal(h.recent, null);
  assert.equal(h.without, null);
  assert.throws(() => scoreSlice(h, "recent"));
  assert.throws(() => scoreSlice(h, "without"));
  assert.throws(() => scoreSlice(h, "2029"));
  const pending = rows({ ...s, forecastPeriod: "pending" });
  assert.ok(pending.length > 0);
  assert.equal(pending.length + h.overall.n, h.all.length);
  for (const row of pending) {
    assert.equal(row["误差改善"], "");
    assert.equal(row["分组误差"], "");
    if (!row["平仓日"]) assert.equal(row["是否盈利"], "");
  }
  const none = sample(2);
  assert.equal(scoreHistory(none.calibration).overall.improvement, null);
  assert.doesNotMatch(journalTable(none), /逐年预测误差/);
});

test("观察日后平仓、伪造误差或缺了一笔交易，均不导出", () => {
  const { calibration: a } = sample();
  for (const change of [
    (b) => b.events.reverse(),
    (b) => (b.events.find((e) => e.loss != null).exit = "2099-11-01"),
    (b) => (b.events.find((e) => e.loss != null).loss = 2),
    (b) => (b.events.find((e) => e.loss != null).priorLast = "2026-01-01"),
    (b) =>
      b.events.splice(
        b.events.findIndex((e) => e.loss != null),
        1,
      ),
    (b) => (b.baseline += 0.01),
  ]) {
    const b = structuredClone(a);
    change(b);
    assert.throws(() => scoreHistory(b));
  }
});
