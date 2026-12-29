import { test } from "node:test";
import assert from "node:assert/strict";
import { drawdowns, phase } from "../../assets/signal-lab/engine/drawdowns.js";
import { round } from "../../assets/signal-lab/engine/common.js";
import { performance } from "../../assets/signal-lab/engine/analytics.js";
import { make, quote, replay, strategy, div } from "./fixture.mjs";

import { drawdownCSV, pathCSV, drawdownView } from "../../assets/signal-lab/ui/drawdowns.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";

function account(values) {
  const days = values.map((equity, i) => ({
    date: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10),
    equity,
    benchmark: 100 + i,
    qty: 1,
    realized: 0,
    floating: equity - 100,
    fees: i * 0.03,
    slippage: i * 0.01,
    stale: 0,
  }));
  return { request: { settings: { capital: 100 } }, days, orders: [], trades: [] };
}

test("回撤以最近的等高点为起点，同底取第一次，回到原高点即收复", () => {
  const r = account([100, 100, 90, 90, 98, 100, 119, 118, 118]);
  const before = structuredClone(r);
  const [first, last] = drawdowns(r);
  assert.deepEqual(first, {
    peak: 1,
    trough: 2,
    end: 5,
    recovered: true,
    depth: 10,
    underwater: 3,
    descent: 1,
    recovery: 3,
  });
  assert.equal(last.peak, 6);
  assert.equal(last.trough, 7);
  assert.equal(last.end, 8);
  assert.equal(last.underwater, 2);
  assert.equal(last.recovered, false);
  assert.equal(last.recovery, null);
  assert.equal(round(last.depth), 0.840336);
  assert.deepEqual(r, before);
  assert.deepEqual(drawdowns(account([100, 100, 110, 110])), []);
  assert.deepEqual(drawdowns(account([100])), []);
});

test("权益低于前高的最后一日不提前收复，回升越过高点时只结束上一段", () => {
  const v = [100, 99.99, 110, 90, 92, 111, 95, 87, 87, 111];
  for (let i = 1; i <= v.length; i++) {
    const r = account(v.slice(0, i));
    const a = performance(r, 100);
    const periods = drawdowns(r);
    const worst = periods.slice().sort((x, y) => y.depth - x.depth)[0];
    assert.equal(round(worst?.depth ?? 0), a.drawdown);
    assert.equal(r.days[worst?.peak]?.date ?? null, a.top);
    assert.equal(r.days[worst?.trough]?.date ?? null, a.bottom);
    assert.equal(worst?.recovered ? r.days[worst.end].date : null, a.recovered);
    assert.equal(Math.max(0, ...periods.map((p) => p.underwater)), a.underwater);
    assert.ok(periods.every((p) => p.end < i));
    assert.ok(periods.slice(1).every((p, j) => periods[j].end <= p.peak));
  }
});

test("分段收盘对账从前高后首日开始，包含谷底或收复日成交，费用不重复扣减", () => {
  const r = account([100, 110, 99, 97, 109, 112]);
  r.orders = [{ status: "filled" }, { status: "suspended" }, { status: "filled" }];
  r.days[1].execution = 1;
  r.days[2].execution = 2;
  r.days[3].qty = 0;
  r.days[3].stale = 1;
  r.days[5].execution = 3;
  const [p] = drawdowns(r);
  const down = phase(r, p.peak, p.trough);
  assert.equal(down.pnl, -13);
  assert.equal(down.cost, 0.08);
  assert.equal(down.returnPct, -11.818182);
  assert.equal(down.benchmark, 1.980198);
  assert.equal(down.holding, 1);
  assert.equal(down.stale, 1);
  assert.equal(down.filled, 0);
  assert.equal(down.unfilled, 1);
  assert.equal(down.realized + down.floating, down.pnl);
  const up = phase(r, p.trough, p.end);
  assert.equal(up.filled, 1);
  assert.equal(up.pnl, 15);
  assert.equal(up.unfilled, 0);
  assert.equal(phase(r, p.peak, p.end).pnl, down.pnl + up.pnl);
  assert.equal(phase(r, 0, 0).returnPct, 0);
});

test("含分红与费用的撮合路径逐段对账，截断日不会看到将来收复", () => {
  const d = make(11);
  [10, 10.5, 9.4, 9.1, 9.6, 9.8, 10.4, 11, 10, 9.8, 9.9].forEach((v, i) => quote(d, i, 10, v));
  div(d, 2, 5, 0.3);
  const req = strategy({ hold: 30, minimum: 5, feeBps: 1 });
  const r = replay(d, req);
  const [first, pending] = drawdowns(r);
  assert.equal(first.end, 6);
  assert.equal(first.recovered, true);
  assert.equal(round(pending.depth), r.stats.drawdown);
  assert.equal(r.stats.recovered, null);
  assert.equal(pending.recovered, false);
  const stopped = replay(d, { ...req, end: r.days[first.end - 1].date });
  assert.equal(drawdowns(stopped)[0].recovered, false);
  for (const p of [first, pending]) {
    const x = phase(r, p.peak, p.end);
    const y = r.days[p.end].equity - r.days[p.peak].equity;
    assert.equal(Math.round(100 * x.pnl), Math.round(100 * y));
    assert.equal(Math.round(100 * (x.realized + x.floating)), Math.round(100 * y));
  }
});

const state = (result) => ({
  result: {
    ...result,
    stamp: { runId: "x", ruleId: "r", dataId: "d", simulated: true },
    stats: performance(result, 100),
  },
  risk: { state: "all", sort: "depth", page: 0, selected: null },
});
function read(csv) {
  const [columns, ...records] = csvRows(csv);
  return records.map((line) => {
    assert.equal(line.length, columns.length);
    return Object.fromEntries(columns.map((k, i) => [k, line[i]]));
  });
}

test("逐日 CSV 的前高行只作基准，区间涨跌、费用和成交直接求和即可核对", () => {
  const r = account([100, 110, 105, 103, 112]);
  r.orders = [
    { status: "filled", side: "buy" },
    { status: "filled", side: "sell" },
  ];
  r.days[1].execution = 1;
  r.days[4].execution = 2;
  const s = state(r);
  const rows = read(pathCSV(s));
  for (const key of ["当日盈亏", "当日成本", "执行结果"]) assert.equal(rows[0][key], "");
  assert.equal(rows.length, 4);
  assert.equal(rows[0]["日期"], r.days[1].date);
  assert.equal(rows.at(-1)["执行结果"], "已成交");
  const metrics = phase(r, 1, 4);
  for (const [k, n] of [
    ["当日盈亏", metrics.pnl],
    ["当日成本", metrics.cost],
  ]) {
    assert.equal(
      rows.reduce((sum, row) => sum + Math.round(+row[k] * 100), 0),
      Math.round(n * 100),
    );
  }
});

test("区间导出涵盖所有匹配页，未收复日期与修复时长留空，盲复盘阻断显示和导出", () => {
  const s = state(account(Array.from({ length: 42 }, (_, i) => (i % 2 ? 99 : 100))));
  s.risk.page = 2;
  assert.equal(read(drawdownCSV(s)).length, 21);
  assert.equal(read(pathCSV(s))[0]["前高日"], s.result.days[32].date);
  s.risk = { state: "open", sort: "duration", page: 0 };
  const rows = read(drawdownCSV(s));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]["收复日"], "");
  assert.equal(rows[0]["谷底至收复交易日"], "");
  assert.equal(rows[0]["统计至"], s.result.days.at(-1).date);
  assert.match(drawdownView(s), /尚未收复/);
  s.blind = true;
  for (const action of [drawdownView, drawdownCSV, pathCSV]) assert.throws(() => action(s), /盲复盘/);
  const none = state(account([100, 100]));
  assert.match(drawdownView(none), /没有回撤/);
  assert.throws(() => pathCSV(none), /区间/);
});

test("回撤比较使用未四舍五入的权益变化，极小的非零损失不会被当成未回撤", () => {
  const r = account([1e7, 1e7 - 0.01, 1e7, 1e7 - 0.02, 1e7]);
  const s = state(r);
  const rows = read(drawdownCSV(s));
  assert.equal(rows[0]["谷底日"], r.days[3].date);
  assert.ok(+rows[0]["回撤深度(%)"] > +rows[1]["回撤深度(%)"]);
  assert.match(drawdownView(s), /小于 0.01%/);
});
