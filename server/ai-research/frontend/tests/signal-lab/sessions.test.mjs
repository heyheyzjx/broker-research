import { test } from "node:test";
import assert from "node:assert/strict";
import { make, div, replay, quote, strategy } from "./fixture.mjs";
import { cutAt } from "../../assets/signal-lab/engine/common.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { sessions, sessionTotals } from "../../assets/signal-lab/engine/sessions.js";
import { sessionCSV, sessionView } from "../../assets/signal-lab/ui/sessions.js";
import { Workspace } from "../../assets/signal-lab/engine/service.js";

function view(raw, settings = {}) {
  const w = new Workspace();
  w.handle("preview", raw);
  w.handle("accept");
  const result = w.handle("run", strategy(settings));
  const sessionReport = w.handle("sessions");
  return {
    view: "backtest",
    tab: "sessions",
    sessionReport,
    result,
    w,
    sessions: { scope: "all", account: "account", sort: "last", year: "all" },
  };
}
const cols = ["overnight", "intraday", "bridge", "income", "fee", "slip"];

test("隔夜只按昨仓，盘中只按今仓，卖出除息与到账分列", () => {
  const d = make(9);
  quote(d, 1, 9, 10);
  quote(d, 2, 10.5, 11);
  quote(d, 3, 10.8, 12);
  div(d, 2, 5);
  const s = view(d, { capital: 1000, interval: 7, hold: 2, limitPct: 0 });
  const { rows } = s.sessionReport;
  const [buy, hold, sell] = rows.map((r) => r.account);
  assert.deepEqual([buy.overnight, buy.intraday, buy.net], [0, 10000, 10000]);
  assert.deepEqual([hold.overnight, hold.intraday, hold.net], [5000, 5000, 10000]);
  assert.deepEqual([sell.overnight, sell.intraday, sell.income, sell.net], [-2000, 0, 2000, 0]);
  assert.equal(rows[2].base.intraday, 12000);
  assert.equal(rows[2].gap.net, -12000);
  assert.equal(rows[4].account.paid, 2000);
  assert.equal(rows[4].account.income, 0);
  assert.equal(rows[4].account.net, 0);
});

test("停牌和迟到资料不冒充开盘价，恢复首日区分之前缺口与盘中", () => {
  const d = make(9);
  quote(d, 2, 9, 9, { status: "suspended", volume: 0 });
  quote(d, 3, 9.1, 9.6);
  quote(d, 4, 10, 12);
  d.bars[4].available_at = cutAt(d.calendar[5], "09:00");
  quote(d, 5, 11, 10.5);
  const s = view(d, { capital: 1000, hold: 7 });
  const { rows } = s.sessionReport;
  assert.deepEqual(
    rows.slice(1, 5).map((r) => r.quality),
    ["suspended", "resumed", "missing", "resumed"],
  );
  assert.equal(rows[1].open, null);
  assert.equal(rows[1].account.bridge, -10000);
  assert.equal(rows[2].account.bridge, 1000);
  assert.equal(rows[2].account.intraday, 5000);
  assert.equal(rows[3].account.after, null);
  assert.equal(rows[4].account.overnight, 0);
  assert.equal(rows[4].account.intraday, -5000);
  assert.equal(rows[4].account.bridge, 14000);
});

test("当日首版停牌后修订为正常，参考开盘价不能拆出虚假的价差", () => {
  const d = make(6);
  quote(d, 2, 11, 11, { status: "suspended", volume: 0 });
  d.bars.push({
    ...d.bars[2],
    open: 9,
    close: 10,
    high: 10,
    low: 9,
    status: "normal",
    volume: 10000,
    revision: 2,
    published_at: cutAt(d.calendar[2], "16:01"),
    available_at: cutAt(d.calendar[2], "16:05"),
  });
  const s = view(d, { hold: 1 });
  const r = s.sessionReport.rows[1];
  assert.equal(s.result.days[2].status, "normal");
  assert.equal(s.result.orders[1].status, "suspended");
  assert.equal(r.quality, "suspended");
  assert.equal(r.open, null);
  assert.equal(r.account.action, "hold");
  assert.equal(r.account.net, 0);
  assert.equal(r.account.intraday, 0);
  assert.equal(r.account.overnight, 0);
  assert.equal(r.account.before, null);
});

test("无成交继续按原份额记账，佣金与滑点从开盘原价各扣一次，截短不改前值", () => {
  const d = make(22);
  quote(d, 1, 10, 11);
  quote(d, 2, 9, 9, { lower: 9, status: "down_locked" });
  quote(d, 3, 9.4, 11);
  const req = strategy({ minimum: 5, feeBps: 1, slipTicks: 2, limitPct: 2, capital: 1100, hold: 1, interval: 5 });
  const result = replay(d, req);
  const { rows } = sessions(result, d);
  assert.deepEqual(rows[1].account.action, "hold");
  assert.equal(rows[1].account.overnight, -20000);
  assert.equal(rows[1].account.fee, 0);
  assert.equal(rows[1].account.slip, 0);
  assert.equal(rows[0].account.fee, -500);
  assert.equal(rows[0].account.slip, -20);
  assert.equal(rows[2].account.overnight, 4000);
  assert.equal(rows[2].account.intraday, 0);
  const t = sessionTotals(rows);
  assert.equal(t.account.net, Math.round(result.days.at(-1).equity * 100) - 110000);
  assert.equal(t.gap.net, t.account.net - t.base.net);
  for (const row of [...rows, t])
    for (const k of ["account", "base", "gap"]) {
      assert.equal(
        row[k].net,
        cols.reduce((n, c) => n + row[k][c], 0),
      );
    }
  const partial = replay(d, { ...req, end: d.calendar[4] });
  assert.deepEqual(sessions(partial, d).rows, rows.slice(0, 4));
  const changed = structuredClone(result);
  changed.days[1].tradedOpen = 9.999;
  assert.throws(() => sessions(changed, d), /开盘/);
});

test("日期排序及筛选作用于所有页，每日导出三行，盲复盘和失效的方案不能导出", () => {
  const d = make(32);
  const s = view(d, { minimum: 1, limitPct: 2 });
  s.page = 1;
  assert.match(sessionView(s), /全部年份/);
  const [head, ...rows] = csvRows(sessionCSV(s, "days"));
  assert.equal(rows.length, 93);
  assert.ok(rows.every((r) => r.length === head.length));
  assert.equal(new Set(head).size, head.length);
  assert.equal(csvRows(sessionCSV(s, "summary")).length, 4);
  s.sessions.scope = "trade";
  const trades = csvRows(sessionCSV(s, "days")).slice(1);
  assert.equal(trades.length, 3 * s.result.orders.filter((r) => r.status === "filled").length);
  s.sessions.scope = "income";
  assert.throws(() => sessionCSV(s, "days"), /没有/);
  s.sessions.scope = "all";
  for (const change of [
    { blind: true },
    { dirty: true },
    { sessionReport: null },
    { sessions: { ...s.sessions, account: "toString" } },
    { sessionReport: { ...s.sessionReport, runId: "other" } },
  ])
    assert.throws(() => sessionCSV({ ...s, ...change }, "days"));
  s.w.handle("blind", { date: d.calendar[5] });
  assert.throws(() => s.w.handle("sessions"), /盲复盘/);
});
