import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, cond, div, replay, strategy } from "./fixture.mjs";
import { study } from "../../assets/signal-lab/engine/analytics.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { disposition } from "../../assets/signal-lab/engine/disposition.js";
import { executionCSV, executionPane } from "../../assets/signal-lab/ui/disposition.js";

const view = (result, opts = {}) => ({
  view: "study",
  tab: "events",
  page: 0,
  result,
  events: study(result.days, { focus: 5, ...opts }),
  eventExec: true,
  execFilter: { stage: "all", status: "all" },
});
const lines = (s) => {
  const [head, ...rows] = csvRows(executionCSV(s));
  return rows.map((row) => Object.fromEntries(head.map((k, i) => [k, row[i]])));
};

test("link the close decision to the next open and that exact round trip, even on the day an old trade closes", () => {
  const data = make(5);
  div(data);
  const result = replay(data);
  const s = view(result, { focus: 1 });
  const before = JSON.stringify(s);
  const report = disposition(result, s.events);
  const [first, prior, sale, repeat, last] = report.rows;
  assert.deepEqual(
    report.rows.map((r) => r.stage),
    ["closed", "occupied", "occupied", "open", "occupied"],
  );
  assert.equal(first.trade, result.trades[0]);
  assert.equal(first.trade.dividends, first.trade.qty * 0.2);
  assert.equal(first.trade.pnl, first.trade.dividends);
  assert.equal(prior.order, undefined);
  assert.equal(sale.reason, "hold");
  assert.equal(sale.order, undefined);
  assert.equal(repeat.date, first.trade.exit);
  assert.equal(repeat.order.id, 3);
  assert.equal(repeat.order.execution, last.date);
  assert.equal(repeat.trade, undefined);
  assert.deepEqual([report.submitted, report.filled, report.settled], [2, 2, 1]);
  const out = lines(s);
  assert.equal(out[1]["已平仓盈亏(元)"], "");
  assert.equal(out[1]["买入记录编号"], "3");
  assert.equal(out[2]["买入记录编号"], "");
  assert.equal(+out.at(-1)["已平仓盈亏(元)"], first.trade.pnl);
  assert.equal(JSON.stringify(s), before);
});

test("do not turn zero-quantity tickets, rejected buys or unavailable future opens into trades", () => {
  const data = make(7);
  const small = replay(data, strategy({ allocation: 1 }));
  const smallReport = disposition(small, study(small.days));
  assert.equal(smallReport.submitted, 0);
  assert.equal(smallReport.counts.small, 7);
  assert.ok(lines(view(small)).every((r) => r["委托数量"] === "0" && !r["执行日"]));
  quote(data, 1, 11);
  const r = replay(data, strategy({ hold: 1, cooldown: 1 }));
  const s = view(r);
  const report = disposition(r, s.events);
  assert.deepEqual(
    report.rows.map((x) => x.stage),
    ["failed", "closed", "occupied", "cooldown", "closed", "occupied", "cooldown"],
  );
  assert.equal(report.rows[0].order.status, "limit");
  assert.equal(report.rows[0].point.status, "mature");
  assert.equal(report.rows[1].point.status, "overlap");
  assert.equal(report.rows[4].point.status, "immature");
  assert.equal(report.submitted, 3);
  assert.equal(report.filled, 2);
  const pending = replay(make(4));
  const q = lines(view(pending));
  assert.equal(q[0]["成交去向"], "买单待执行");
  assert.equal(q[0]["执行日"], "");
  assert.equal(q[0]["已平仓盈亏(元)"], "");
  assert.equal(q.at(-1)["已平仓盈亏(元)"], "0");
});

test("trigger modes and raw gate rejections are independent of price overlap and actual trading", () => {
  const r = replay(make(40), strategy({ trigger: "edge" }, { confirm: [cond("close", "gt", 11)] }));
  assert.deepEqual(lines(view(r)), []);
  const raw = view(r, { mode: "raw" });
  assert.equal(lines(raw).length, 40);
  assert.ok(lines(raw).every((x) => x["成交去向"] === "其他条件未通过" && x["决策原因"] === "确认未通过"));
  const remain = replay(make(40), strategy({ trigger: "edge" }));
  assert.equal(lines(view(remain, { mode: "edge" })).length, 1);
  assert.ok(lines(view(remain)).some((x) => x["成交去向"] === "等待重新触发"));
  const full = replay(make(51));
  const s = view(full);
  const all = lines(s);
  const together = lines(view(full, { separate: false }));
  const long = lines(view(full, { focus: 60 }));
  const identity = (rows) => rows.map((r) => [r["信号日"], r["成交去向"], r["交易编号"], r["已平仓盈亏(元)"]]);
  assert.deepEqual(identity(all), identity(together));
  assert.deepEqual(identity(all), identity(long));
  assert.ok(long.every((r) => r["观察状态"] === "观察期未满"));
  s.execFilter = { stage: "occupied", status: "overlap", page: 1 };
  assert.deepEqual(
    lines(s),
    all.filter((r) => r["成交去向"] === "已有持仓" && r["观察状态"] === "重叠已排除"),
  );
  assert.ok(lines(s).length > 12);
  assert.match(executionPane(s, ""), /已有持仓/);
  s.execFilter = { stage: "small", status: "all" };
  assert.deepEqual(lines(s), []);
  assert.match(executionPane(s, ""), /没有匹配的触发日/);
});

test("stay inside the study view, reject duplicate signals and inconsistent account links", () => {
  const s = view(replay(make(12)));
  for (const change of [
    { blind: true },
    { eventExec: false },
    { tab: "editor" },
    { view: "review" },
    { execFilter: { stage: "toString", status: "all" } },
  ]) {
    assert.throws(() => executionCSV({ ...s, ...change }));
    assert.throws(() => executionPane({ ...s, ...change }, ""));
  }
  for (const corrupt of [
    (s) => s.events.excluded.push(s.events.points[0]),
    (s) => (s.result.days[1].execution = 9),
    (s) => (s.result.trades[0].sellOrder = 3),
    (s) => s.result.trades.shift(),
    (s) => (s.result.days[0].order = 2),
    (s) => s.result.trades.push(s.result.trades[0]),
  ]) {
    const copy = structuredClone(s);
    corrupt(copy);
    assert.throws(() => executionCSV(copy));
  }
});

test("a locked buy, a suspension and a rolled sale are distinct even though all have unfilled tickets", () => {
  const data = make(10);
  quote(data, 1, 12, 12, { upper: 12, status: "up_locked" });
  quote(data, 2, 10, 10, { volume: 0, status: "suspended" });
  quote(data, 5, 8, 8, { lower: 8, status: "down_locked" });
  const r = replay(data, strategy({ hold: 1 })),
    s = view(r, { focus: 1 });
  const { rows } = disposition(r, s.events);
  assert.deepEqual(
    rows.slice(0, 2).map((x) => [x.stage, x.order.status, x.point.status]),
    [
      ["failed", "up_locked", "blocked"],
      ["failed", "suspended", "blocked"],
    ],
  );
  assert.equal(rows[2].trade.exitSignal, data.calendar[4]);
  assert.equal(rows[2].trade.exit, data.calendar[6]);
  assert.equal(rows[4].reason, "retry");
  assert.equal(rows[4].stage, "occupied");
  assert.equal(rows[4].order, undefined);
  assert.equal(rows[5].date, rows[2].trade.exit);
  assert.notEqual(rows[5].trade, rows[2].trade);
  const out = lines(s).find((x) => x["信号日"] === data.calendar[3]);
  assert.equal(out["卖出成交日"], data.calendar[6]);
  assert.equal(out["退出信号日"], data.calendar[4]);
});
