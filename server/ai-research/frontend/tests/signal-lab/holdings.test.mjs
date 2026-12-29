import { test } from "node:test";
import assert from "node:assert/strict";
import { make, quote, div, replay, strategy } from "./fixture.mjs";
import { positionPaths } from "../../assets/signal-lab/engine/holdings.js";
import { ledgerFiles, orderStatus } from "../../assets/signal-lab/engine/archive.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { holdingsView, holdingCSV, holdingLocation } from "../../assets/signal-lab/ui/holdings.js";
import { tradeCard } from "../../assets/signal-lab/ui/journal.js";

const view = (result, opts = {}) => ({ result, index: 0, page: 0, holdings: { filter: "all", key: "", ...opts } });
const net = (r) =>
  Math.round(r.move * 100) + Math.round(r.income * 100) - Math.round(r.commission * 100) - Math.round(r.slippage * 100);

test("ex-date sale owns the entitlement, payment during the next position is just a transfer", () => {
  const raw = make(6);
  div(raw);
  const r = replay(raw, strategy({ slipTicks: 1, limitPct: 1, minimum: 1, feeBps: 1 }));
  const before = structuredClone(r);
  const [closed, open] = positionPaths(r);
  assert.deepEqual(r, before);
  assert.equal(closed.first.date, raw.calendar[2]);
  assert.deepEqual(
    [closed.end.move, closed.end.income, closed.end.commission, closed.end.slippage, closed.end.net],
    [0, 180, 2, 1.8, 176.2],
  );
  assert.equal(closed.afterSignal, 178.1);
  assert.equal(closed.best, closed.end);
  assert.equal(open.sell, null);
  assert.equal(open.first.date, raw.calendar[5]);
  assert.equal(open.failures, 0);
  assert.equal(open.afterSignal, 0);
  assert.equal(r.days[4].paid, 180);
  assert.deepEqual(
    open.rows.map((r) => [r.income, r.net]),
    [
      [0, -1.9],
      [0, -1.9],
    ],
  );
  assert.equal(open.best, null);
  assert.equal(open.worst.date, raw.calendar[4]);
  assert.equal(open.giveback, 1.9);
  assert.equal(open.rows[0].price, 10);
  assert.equal(closed.end.exit, null);
  assert.equal(open.buy.signal, closed.sell.execution);
});

test("locked and suspended openings count once, first signal and closing fill stay distinct", () => {
  const raw = make(7);
  quote(raw, 1, 10, 11);
  quote(raw, 2, 9, 9, { lower: 9, status: "down_locked" });
  quote(raw, 3, 9, 9, { status: "suspended", volume: 0 });
  quote(raw, 4, 9.4, 11);
  const r = replay(raw, strategy({ hold: 1, interval: 5 }));
  const [p] = positionPaths(r);
  assert.equal(p.first.date, raw.calendar[1]);
  assert.equal(p.failures, 2);
  assert.equal(p.best, p.first);
  assert.equal(p.worst.date, raw.calendar[2]);
  assert.equal(p.giveback, 1600);
  assert.equal(p.afterSignal, -1600);
  assert.equal(p.end.net, -600);
  assert.equal(p.end.price, 9.4);
  assert.equal(p.sell.execution, raw.calendar[4]);
  assert.equal(p.rows.length, 4);
  const { holdings, ...rest } = view(r);
  const s = { ...rest, holdings: { ...holdings, filter: "blocked" } };
  assert.match(holdingsView(s), /受阻 2 次/);
  assert.equal(csvRows(holdingCSV(s)).length, 2);
  assert.match(holdingCSV(s, true), /开盘跌停/);
  assert.match(holdingCSV(s, true), /卖单顺延/);
});

test("same raw status has two economic meanings, shown consistently in order and path exports", () => {
  const raw = make(6);
  for (let i of [3, 4]) quote(raw, i, 0.01);
  const r = replay(raw, strategy({ minimum: 10, limitPct: 1 }));
  const s = view(r);
  assert.equal(r.orders[1].status, "small");
  assert.equal(orderStatus(r.orders[1]), "卖出金额未超过佣金");
  assert.match(holdingCSV(s, true), /卖出金额未超过佣金/);
  assert.match(ledgerFiles(r)["委托.csv"], /卖出金额未超过佣金/);
  assert.match(tradeCard(s, 1), /卖出金额未超过佣金/);
  assert.doesNotMatch(tradeCard(s, 1), /预算不足一手/);
  assert.equal(positionPaths(r)[0].failures, 2);
  const short = replay(make(), strategy({ capital: 999 }));
  assert.equal(orderStatus(short.orders[0]), "预算不足一手");
  assert.deepEqual(positionPaths(short), []);
  assert.match(holdingsView(view(short)), /没有买入成交/);
  assert.throws(() => holdingCSV(view(short)), /没有持仓/);
});

test("path stops at the cutoff even when the next exit would be impeded", () => {
  const raw = make(7);
  quote(raw, 3, 9, 9, { lower: 9, status: "down_locked" });
  const s = replay(raw, { ...strategy(), end: raw.calendar[2] });
  const p = positionPaths(s)[0];
  assert.equal(p.sell, null);
  assert.equal(p.first.exit.status, "pending");
  assert.equal(p.failures, 0);
  assert.doesNotMatch(holdingCSV(view(s), true), /跌停/);
  assert.match(holdingsView(view(s)), /等待卖出/);
  const q = positionPaths(replay(raw, { ...strategy(), end: raw.calendar[3] }))[0];
  assert.equal(q.failures, 1);
  assert.equal(q.end.exit.status, "pending");
  const live = positionPaths(replay(raw, { ...strategy(), end: raw.calendar[1] }))[0];
  assert.equal(live.first, null);
  assert.equal(live.afterSignal, null);
  assert.equal(live.rows.length, 1);
  assert.equal(live.best, null);
  assert.equal(live.worst, null);
});

test("filter, explicit selection, pagination, and blind or isolated windows", () => {
  const r = replay(make(50), strategy({ hold: 15 }));
  const paths = positionPaths(r);
  const s = view(r, { key: paths[0].key });
  s.page = 1;
  assert.match(holdingsView(s), new RegExp(paths[0].rows[12].date));
  assert.equal(csvRows(holdingCSV(s)).length, paths.length + 1);
  const days = csvRows(holdingCSV(s, true));
  assert.equal(days.length, 17);
  assert.equal(holdingLocation(s, paths[0].rows[11].date), 0);
  assert.equal(holdingLocation(s, paths[0].rows[12].date), 1);
  assert.throws(() => holdingLocation(s, paths[1].end.date), /当前持仓/);
  assert.ok(days.slice(1).every((row) => row[6] === "1"));
  assert.equal(csvRows(holdingCSV(view(r, { filter: "open" }))).length, 2);
  assert.match(holdingsView(view(r, { filter: "gain" })), /没有持仓/);
  assert.match(tradeCard(s, 1), /查看持仓路径/);
  assert.doesNotMatch(tradeCard({ ...s, evidence: {} }, 1), /查看持仓路径/);
  s.blind = true;
  assert.doesNotMatch(tradeCard(s, 1), /查看持仓路径/);
  assert.throws(() => holdingsView(s), /盲复盘/);
  for (const mode of [true, false]) assert.throws(() => holdingCSV(s, mode), /盲复盘/);
});

test("invalid equity, floating P&L, trade amount, quantity and a missing fill cannot silently pass", () => {
  const raw = make(6);
  for (const edit of [
    (r) => (r.days[1].equity += 0.01),
    (r) => (r.days[1].floating -= 0.01),
    (r) => (r.trades[0].pnl += 0.01),
    (r) => r.days[1].qty--,
    (r) => (r.days[1].execution = null),
    (r) => r.trades.pop(),
  ]) {
    const r = replay(raw);
    edit(r);
    assert.throws(() => positionPaths(r), /持仓|买入/);
  }
});

test("many changes, slippage, fees and distributions reconcile in cents to both trade and account", () => {
  const raw = make(120);
  for (let i = 0; i < 120; i++) quote(raw, i, 9.8 + ((i * 13) % 22) / 100, 9.8 + ((i * 17) % 24) / 100);
  for (let i = 3; i < 110; i += 6) div(raw, i, i + 3, 0.013417);
  for (const hold of [1, 2, 5, 16, 25, 125]) {
    const r = replay(raw, strategy({ hold, feeBps: 2.7, minimum: 1, slipTicks: 3, limitPct: 5 }));
    const paths = positionPaths(r);
    assert.ok(paths.length);
    for (const p of paths) {
      let paid = 0;
      for (const row of p.rows) {
        paid += Math.round(row.change * 100);
        assert.equal(paid, net(row));
        assert.equal(paid, Math.round(row.net * 100));
      }
    }
    assert.equal(
      paths.reduce((sum, p) => sum + net(p.end), 0),
      Math.round((r.days.at(-1).equity - r.days[0].equity) * 100),
    );
  }
});
