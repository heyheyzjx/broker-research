import test from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { screenCSV } from "../../assets/signal-lab/ui/screen.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { make, quote, strategy } from "./fixture.mjs";

function account(settings, n = 61, rule = { minimum: 4, entries: 6 }) {
  const data = make(n);
  for (let i = 2; i < n; i += 2) quote(data, i, 10.01);
  const w = new Workspace();
  w.handle("preview", data);
  w.handle("accept");
  const result = w.handle("run", strategy({ hold: 1, ...settings }));
  const screen = w.handle("closingScreen", rule);
  return { w, screen, result, input: { key: screen.key, code: screen.focus.code } };
}

test("费用改变原策略已平仓样本及后续放行。逐档对照从头重跑的原策略和低频账户", () => {
  const { w, screen, input } = account({ feeBps: 1, minimum: 0, slipTicks: 3 });
  const saved = w.handle("saveScreen", input), ticks = [];
  const { rows } = w.handle("screenCosts", input, (i, n) => ticks.push([i, n]));
  assert.deepEqual(ticks, rows.map((_, i) => [i + 1, 7]));
  assert.equal(rows[0].passed, 6);
  assert.equal(rows[1].terms.slipTicks, 4);
  assert.equal(rows[1].passed, 0);
  assert.equal(rows[1].winRate, null);
  assert.equal(rows[1].first.base.wins, 4);
  assert.equal(rows[1].first.trial.wins, 0);
  assert.deepEqual(rows[1].first.trial.fails, ["rate", "floor", "profit"]);
  assert.ok(rows[1].position.date > rows[1].first.date);
  for (const row of rows) {
    const other = account(row.terms).screen.focus;
    const { filtered: p, decisions } = other;
    const dates = new Map(screen.focus.decisions.map(d => [d.date, d]));
    const both = decisions.filter(d => dates.has(d.date));
    const differences = both.filter(d => Boolean(d.fails.length) !== Boolean(dates.get(d.date).fails.length));
    assert.equal(row.common, both.length);
    assert.equal(row.changed, differences.length);
    assert.equal(row.first?.date, differences[0]?.date);
    assert.equal(row.status, other.current.status);
    assert.equal(row.tested, other.tested);
    assert.equal(row.passed, other.passed);
    assert.equal(row.entries, p.n + Number(p.qty > 0));
    assert.equal(row.closed, p.n);
    for (const k of ["wins", "winRate", "interval", "cost", "equity", "drawdown", "returnPct", "realized", "floating"]) {
      assert.deepEqual(row[k], p[k], k);
    }
    assert.equal(row.delta, Math.round(100 * (p.equity - screen.focus.filtered.equity)));
  }
  assert.deepEqual(w.handle("saveScreen", input), saved);
  assert.deepEqual(w.handle("closingDetail", input), screen.focus);
});

test("零成本也提供独立滑点对照，合并重合档位，越界不能冒充零回报", () => {
  const zero = account({ feeBps: 0, minimum: 0, slipTicks: 0 });
  const report = zero.w.handle("screenCosts", zero.input);
  assert.equal(report.rows.filter(r => !r.same).length, 3);
  assert.ok(report.rows.slice(3).every(r => r.same === report.rows[0].title));
  const high = account({ feeBps: 100, minimum: 1000, slipTicks: 100 });
  const { rows } = high.w.handle("screenCosts", high.input);
  assert.equal(rows.filter(r => r.skipped).length, 5);
  assert.ok(rows.filter(r => r.skipped).every(r => r.equity === undefined && r.skipped.includes("上限")));
  assert.throws(() => high.w.handle("screenCosts", { ...high.input, settings: {} }));
  assert.throws(() => high.w.handle("screenCosts", { ...high.input, code: "UNKNOWN" }));
  high.w.handle("closingScreen", { minimum: 7 });
  assert.throws(() => high.w.handle("screenCosts", high.input));
});

test("导出保留费用假设、分歧与跳过原因，空平仓留空。失效筛选、共用账户和盲复盘不导出", () => {
  for (const cfg of [{ feeBps: 1, minimum: 0, slipTicks: 3 }, { slipTicks: 100 }]) {
    const { w, screen, input } = account(cfg);
    const s = { result: w.full, info: w.lab.info, view: "screen", screen };
    const run = () => screenCSV(s, "costs");
    assert.throws(run);
    const costs = screen.focus.costs = w.handle("screenCosts", input);
    const [head, ...rows] = csvRows(run());
    assert.equal(head.length, new Set(head).size);
    assert.equal(rows.length, costs.rows.length);
    assert.ok(rows.every(row => row.length === head.length));
    const field = k => rows[1][head.indexOf(k)];
    assert.equal(field("单边滑点(档)"), String(cfg.slipTicks + 1));
    if (cfg.slipTicks === 100) {
      assert.match(field("未计算原因"), /上限/);
      assert.equal(field("期末权益差(元)"), "");
      assert.equal(field("平仓笔数"), "");
    } else {
      assert.equal(field("首次放行分歧"), costs.rows[1].first.date);
      assert.equal(field("当日当前设置"), "放行");
      assert.match(field("当日该组"), /胜率偏低/);
      assert.equal(field("平仓笔数"), "0");
      assert.equal(field("扣费后胜率%"), "");
      assert.equal(field("95%下限%"), "");
    }
    for (const invalid of [{ blind: true }, { dirty: true }, { view: "replay" }, { screen: { ...screen, pooled: true } }]) {
      assert.throws(() => screenCSV({ ...s, ...invalid }, "costs"));
    }
    screen.focus.costs = { ...costs, code: "OTHER" };
    assert.throws(run);
    screen.focus.costs = { ...costs, key: "STALE" };
    assert.throws(run);
  }
});

test("延长区间不改变已出现的分歧，未平仓浮动盈亏不计入胜率", () => {
  const study = n => {
    const { w, input } = account({ feeBps: 1, minimum: 0, slipTicks: 3 }, n);
    return w.handle("screenCosts", input).rows;
  };
  const full = study(61);
  const prior = study(10), signal = study(11), short = study(12);
  assert.equal(prior[1].first, null);
  assert.deepEqual(signal[1].first, full[1].first);
  assert.equal(signal[1].position, null);
  assert.equal(signal[0].status, "buy");
  assert.equal(signal[0].entries, 0);
  assert.deepEqual(short[1].first, full[1].first);
  assert.deepEqual(short[1].position, full[1].position);
  assert.equal(short[0].entries, 1);
  assert.equal(short[0].closed, 0);
  assert.equal(short[0].winRate, null);
  assert.equal(short[0].interval, null);
  assert.ok(short[0].floating);
  assert.equal(short[0].realized, 0);
});
