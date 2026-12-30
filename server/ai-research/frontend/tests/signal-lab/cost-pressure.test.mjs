import test from "node:test";
import assert from "node:assert/strict";
import { make, strategy, quote, div } from "./fixture.mjs";
import { candidates, Laboratory } from "../../assets/signal-lab/engine/research.js";
import { pressureDifference, pressureAccount } from "../../assets/signal-lab/engine/cost-pressure.js";
import { pressureReport, pressureCSV, pressureView } from "../../assets/signal-lab/ui/cost-pressure.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";

function page(settings, data = make(20)) {
  const lab = new Laboratory(data),
    req = strategy(settings);
  const result = lab.run(req),
    ticks = [];
  const experiment = lab.experiment(req, { kind: "cost" }, (i, n) => ticks.push([i, n]));
  assert.deepEqual(
    ticks,
    Array.from({ length: 5 }, (_, i) => [i + 1, 5]),
  );
  return { view: "backtest", tab: "sensitivity", sensitivity: { kind: "cost" }, result, experiment };
}
function read(s) {
  const [head, ...rows] = csvRows(pressureCSV(s));
  return rows.map((r) => {
    assert.equal(r.length, head.length);
    return Object.fromEntries(head.map((h, i) => [h, r[i]]));
  });
}

test("半档按整数最小单位取整，参数相同的档位说明重合，五档仍可逐一重放", () => {
  const s = page({ feeBps: 0.7, minimum: 0.15, slipTicks: 1 });
  assert.deepEqual(pressureReport(s).rows[2].terms, { feeBps: 1.1, minimum: 0.23, slipTicks: 2 });
  assert.deepEqual(pressureReport(s).rows[3].terms, { feeBps: 1.4, minimum: 0.3, slipTicks: 2 });
  const original = page({ feeBps: 0, minimum: 0, slipTicks: 0 });
  assert.equal(pressureReport(original).distinct, 1);
  assert.match(pressureView(original), /实际有 1 组不同参数/);
  const lines = read(original);
  assert.equal(lines.length, 5);
  assert.ok(lines.every((r) => r["单边滑点(档)"] === "0" && r["期末权益差(元)"] === "0"));
  assert.ok(lines.slice(1).every((r) => r["相同参数的首档"] === "当前方案"));
  const ticks = read(page({ slipTicks: 1 }));
  assert.equal(ticks[3]["相同参数的首档"], ticks[2]["方案"]);
  for (const units of [1, 3, 7, 15, 19, 33, 65, 71, 251, 499, 999]) {
    const q = strategy({ feeBps: units / 10, minimum: units / 100 });
    const terms = candidates(q, { kind: "cost" })[1].request.settings;
    assert.equal(terms.feeBps, Math.floor((units * 3 + 1) / 2) / 10);
    assert.equal(terms.minimum, Math.floor((units * 3 + 1) / 2) / 100);
  }
});

test("某个费用档越界仅报告该档。基础非法、异常数据或运行错误仍整体拒绝", () => {
  for (const [key, configured, caption] of [
    ["minimum", 400, "最低佣金"],
    ["feeBps", 40, "单边佣金"],
    ["slipTicks", 40, "单边滑点"],
  ]) {
    const s = page({ [key]: configured });
    const rows = pressureReport(s).rows;
    assert.equal(rows.length, 5);
    assert.ok(rows.slice(0, 4).every((r) => r.request && r.stats && !r.skipped));
    assert.equal(rows[4].request, undefined);
    assert.ok(rows[4].skipped.includes(caption));
    const exported = read(s);
    assert.equal(exported[4]["未执行原因"], rows[4].skipped);
    assert.equal(exported[4]["期末权益差(元)"], "");
    assert.equal(exported[4]["收益率%"], "");
    assert.ok(pressureView(s).includes(rows[4].skipped));
  }
  const high = page({ feeBps: 100, minimum: 1000, slipTicks: 100 });
  assert.equal(high.experiment.results.filter((r) => r.skipped).length, 3);
  assert.match(high.experiment.results[2].skipped, /单边佣金.*最低佣金.*单边滑点/);
  assert.throws(() => new Laboratory(make(12)).experiment(strategy({ minimum: 1001 }), { kind: "cost" }), /最低佣金/);
  const lab = new Laboratory(make(12)),
    quick = lab.quick.bind(lab);
  lab.quick = (q) => {
    if (q.settings.minimum > 5) throw Error("unexpected");
    return quick(q);
  };
  assert.throws(() => lab.experiment(strategy({ minimum: 5 }), { kind: "cost" }), /unexpected/);
});

test("交易日与方向完全相同，整手份额仍会改变价格盈亏、分红与费用。按分核算，不重复扣滑点", () => {
  const data = make(7);
  quote(data, 4, 11, 11);
  div(data, 2, 5, 0.13);
  const s = page({ capital: 10005, minimum: 5, limitPct: 0, hold: 3 }, data);
  const r = pressureReport(s).rows[2];
  assert.equal(r.difference, null);
  assert.deepEqual(r.first, { date: data.calendar[1], base: 1000, trial: 900 });
  assert.deepEqual(r.delta, { price: -10000, income: -1300, fee: -750, slip: 0, net: -12050 });
  const row = read(s)[2];
  assert.equal(row["与原方案首个交易路径差异"], "");
  assert.equal(row["首次份额不同日"], data.calendar[1]);
  assert.equal(row["期末权益差(元)"], "-120.5");
  const x = page({ capital: 10000, slipTicks: 2, limitPct: 3, allocation: 50 });
  const zero = pressureReport(x).rows[1];
  assert.equal(zero.different, 0);
  assert.ok(zero.delta.slip > 0);
  assert.equal(zero.delta.net, zero.delta.slip);
  assert.equal(zero.delta.fee, 0);
  const fail = page({ slipTicks: 1, limitPct: 0 });
  assert.ok(pressureReport(fail).rows[1].difference);
});

test("无法与原账户对账、串页、盲复盘以及过期结果都不可展示或导出", () => {
  const s = page({ minimum: 5 });
  for (const edit of [
    (v) => (v.blind = true),
    (v) => (v.tab = "compare"),
    (v) => (v.view = "study"),
    (v) => (v.sensitivity.kind = "timing"),
    (v) => v.result.request.settings.capital++,
    (v) => v.experiment.results[1].request.settings.interval++,
    (v) => v.experiment.results[2].pressure.delta.slip++,
    (v) => v.experiment.results[3].stats.equity++,
    (v) => v.experiment.results[1].pressure.terms.feeBps++,
  ]) {
    const copy = structuredClone(s);
    edit(copy);
    assert.throws(() => pressureCSV(copy));
    assert.throws(() => pressureView(copy));
  }
  const capital = s.result.request.settings.capital;
  const a = pressureAccount(s.result, capital),
    b = structuredClone(a);
  b.days[1].date = b.days[0].date;
  assert.throws(() => pressureDifference(a, b), /交易日/);
  s.result.days[1].qty++;
  assert.throws(() => pressureAccount(s.result, capital), /份额/);
});
