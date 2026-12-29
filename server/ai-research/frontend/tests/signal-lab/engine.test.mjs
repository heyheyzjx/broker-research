import test from "node:test";
import assert from "node:assert/strict";
import { code, make, div, quote, frame, cond, strategy, replay, approx } from "./fixture.mjs";
import { model, settings } from "../../assets/signal-lab/engine/policy.js";
import { performance, study } from "../../assets/signal-lab/engine/analytics.js";

test("arithmetic, forward references, lag, rolling statistics, RSI and crossings", () => {
  const d = make(6);
  [8, 9, 10, 10, 9, 11].forEach((p, i) => quote(d, i, p));
  const es = {
    标准化: "(close-mid)/波动",
    mid: "MA(close,n)",
    波动: "std(close,3)",
    diff: "close-ref(close,1)",
    strong: "rsi(close,3)",
    rank: "pctile(close,n)",
    上穿: "cross(close,mid)",
    down: "crossdown(close,mid)",
    high3: "hhv(high,3)",
    low3: "llv(low,3)",
    chg: "roc(close,n)",
    sumv: "sum(volume,3)",
    test: "min(max(2*3-1,3),abs(-21)/3)+.7",
    zero: "(1+1)/(close-close)",
  };
  const req = strategy(
    {},
    {},
    Object.entries(es).map(([name, formula]) => ({ name, formula })),
  );
  req.policy.parameters = { n: 3 };
  const v = frame(d, req).metrics.map((r) => r.values);
  assert.equal(v[0].mid, null);
  assert.equal(v[2].mid, 9);
  assert.equal(v[2].strong, null);
  approx(v[2].波动, Math.sqrt(2 / 3));
  approx(v[2].标准化, Math.sqrt(3 / 2));
  assert.equal(v[3].strong, 100);
  assert.equal(v[4].strong, 50);
  assert.equal(v[4].down, 1);
  assert.equal(v[5].上穿, 1);
  assert.equal(v[5].diff, 2);
  approx(v[4].rank, 100 / 3);
  approx(v[3].chg, 25);
  assert.deepEqual([v[3].high3, v[4].low3, v[4].sumv, v[0].test, v[5].zero], [10, 9, 150000, 5.7, null]);
});
test("formulas fail closed on unknown references, arbitrary code, negative lag, names, recursion", () => {
  for (const formula of [
    "this.x",
    "1+alert(1)",
    "foo",
    "ref(close,-1)",
    "ma(close,999)",
    "roc(close,1+1)",
    "sin(1)",
    "(abs(1)",
    "1e99",
    "a",
    "1;1",
    "__proto__.x",
    "async ()=>1",
    "1[0]",
  ]) {
    assert.throws(() => frame(make(), strategy({}, {}, [{ name: "a", formula }])), { name: "ResearchError" });
  }
  assert.throws(
    () =>
      frame(
        make(),
        strategy({}, {}, [
          { name: "a", formula: "b" },
          { name: "b", formula: "a" },
        ]),
      ),
    /循环/,
  );
  for (const key of ["close", "rsi", "toString", "constructor", "12.3"])
    assert.throws(() => frame(make(), strategy({}, {}, [{ name: key, formula: "2" }])));
  assert.throws(() => frame(make(), strategy({}, { entry: [] })), /入场条件/);
  assert.throws(() => settings({ offset: 5, interval: 5 }), /偏移/);
  assert.throws(() => settings({ hold: 1.1 }), /整数/);
});
test("three-valued logic, weighted scores, streaks and vetoes", () => {
  const d = make();
  quote(d, 3, 11);
  const req = strategy(
    {},
    {
      entry: { rules: [cond("close", "gt", 9, 2, 4), cond("slow", "gt", 9, 1, 3)], mode: "score", threshold: 60 },
      veto: [cond("close", "gt", 10)],
    },
    [{ name: "slow", formula: "ma(close,3)" }],
  );
  const { states } = frame(d, req);
  assert.equal(states[0].checks.entry.pass, null);
  assert.equal(states[1].checks.entry.pass, null);
  assert.equal(states[1].checks.entry.lines[0].streak, 2);
  assert.equal(states[2].qualified, true);
  assert.equal(states[3].rejection, "veto");
  req.policy.layers.entry.threshold = 55;
  assert.equal(frame(d, req).states[1].qualified, true);
  req.policy.layers.veto.rules = [cond("slow", "lt", 7)];
  assert.equal(frame(d, req).states[1].qualified, false);
  req.policy.layers.veto.rules = [cond("slow", "lt", 7), cond("close", "gt", 8)];
  assert.equal(frame(d, req).states[1].checks.veto.pass, true);
  req.policy.layers.veto.mode = "all";
  assert.equal(frame(d, req).states[1].checks.veto.pass, null);
});
test("preheat retains prior causal signals without investing before the start", () => {
  const d = make();
  const req = strategy({}, { entry: [cond("close", "gte", "avg", 2)] }, [{ name: "avg", formula: "ma(close,5)" }]);
  req.start = d.calendar[8];
  const r = replay(d, req);
  assert.equal(r.preheat, 8);
  assert.equal(r.days[0].values.avg, 10);
  assert.equal(r.days[0].qty, 0);
  assert.equal(r.days[0].order, 1);
  assert.equal(r.orders[0].execution, d.calendar[9]);
  assert.equal(r.days[0].equity, 10000);
});
test("orders use the prior close, fixed size, all-in budget and next open; end positions stay open", () => {
  const d = make(3);
  quote(d, 1, 9, 9.5);
  quote(d, 2, 11, 11);
  const r = replay(d, strategy({ feeBps: 1, minimum: 5, slipTicks: 1, limitPct: 2 }));
  assert.equal(r.orders[0].signal, d.calendar[0]);
  assert.equal(r.orders[0].qty, 900);
  assert.equal(r.orders[0].limit, 10.2);
  assert.equal(r.orders[0].price, 9.001);
  assert.equal(r.orders[0].fee, 5);
  assert.equal(r.days[1].cash, 1894.1);
  assert.equal(r.days.at(-1).equity, 11794.1);
  assert.equal(r.days.at(-1).floating, 1794.1);
  assert.equal(r.days.at(-1).realized, 0);
  assert.equal(r.orders[1].status, "pending");
  assert.equal(r.orders[1].side, "sell");
  assert.equal(r.stats.n, 0);
  assert.equal(r.stats.winRate, null);
});
test("one day means T+1 exit at the next open including both sides of costs", () => {
  const d = make(3);
  quote(d, 2, 10.5);
  const q = strategy({ hold: 1, feeBps: 2.5, minimum: 5, slipTicks: 2, limitPct: 1 });
  const r = replay(d, q);
  const t = r.trades[0];
  assert.equal(t.days, 1);
  assert.equal(t.buy, 10.002);
  assert.equal(t.sell, 10.498);
  assert.equal(t.commission, 10);
  assert.equal(t.slippage, 3.6);
  assert.equal(t.pnl, 436.4);
  assert.equal(r.stats.realized, 436.4);
  assert.equal(r.stats.equity, 10436.4);
  assert.equal(r.stats.volatility >= 0, true);
  assert.equal(r.stats.cost, 13.6);
});
test("failed buys expire without a hindsight resize, including gap, tick, limit and suspension", () => {
  for (const [p, extras, status] of [
    [10.23, {}, "limit"],
    [10.2, {}, "limit"],
    [11, { upper: 11 }, "up_locked"],
    [10, { volume: 0, status: "suspended" }, "suspended"],
    [10.2, { upper: 10.201 }, "price_band"],
  ]) {
    const d = make(4);
    quote(d, 1, p, p, extras);
    const r = replay(d, strategy({ limitPct: 2, slipTicks: 2, interval: 3 }));
    assert.equal(r.orders[0].status, status);
    assert.equal(r.days[2].qty, 0);
    assert.equal(r.days[3].order, 2);
    assert.equal(r.orders[1].status, "pending");
  }
  const short = replay(make(), strategy({ capital: 999 }));
  assert.equal(short.orders[0].status, "small");
  assert.equal(short.days.at(-1).equity, 999);
});
test("down limit and suspension preserve the exit intent across multiple sessions", () => {
  const d = make(6);
  quote(d, 2, 9, 9, { lower: 9, status: "down_locked" });
  quote(d, 3, 9, 9, { status: "suspended", volume: 0 });
  quote(d, 4, 9.4);
  const r = replay(d, strategy({ hold: 1, interval: 5 }));
  assert.deepEqual(
    r.orders.slice(1, 4).map((o) => o.status),
    ["down_locked", "suspended", "filled"],
  );
  assert.equal(r.trades[0].exitSignal, d.calendar[1]);
  assert.equal(r.trades[0].exit, d.calendar[4]);
  assert.equal(r.trades[0].pnl, -600);
  assert.equal(r.trades[0].reason, "hold");
});
test("on ex-date a prior holder books receivable before selling; payout does not double count", () => {
  const d = make(7);
  div(d, 2, 5, 0.1234);
  for (let j = 3; j < 7; j++) quote(d, j, 9.9);
  const r = replay(d, strategy({ interval: 10 }));
  assert.equal(r.days[2].equity, 10000);
  assert.equal(r.days[3].receivable, 123.4);
  assert.equal(r.days[3].cash, 9900);
  assert.equal(r.days[3].equity, 10023.4);
  assert.equal(r.trades[0].pnl, 23.4);
  assert.equal(r.trades[0].dividends, 123.4);
  assert.equal(r.days[5].receivable, 0);
  assert.equal(r.days[5].cash, 10023.4);
  assert.equal(r.days[5].equity, 10023.4);
  assert.deepEqual(
    r.events.map((e) => e.type),
    ["record", "ex", "pay"],
  );
  const late = replay(d, { ...strategy(), start: d.calendar[2] });
  assert.equal(late.days[3 - 2].qty > 0, true);
  assert.equal(late.stats.dividends, 0);
});
test("dividend cash scheduled after the end is still receivable, holding value reconciles", () => {
  const d = make(7);
  div(d, 2, 6, 0.5);
  quote(d, 3, 9.5);
  const r = replay(d, { ...strategy({ hold: 9 }), end: d.calendar[3] });
  assert.equal(r.stats.receivable, 500);
  assert.equal(r.stats.floating, 0);
  assert.equal(r.stats.equity, 10000);
  assert.equal(r.days[3].values.total, 100);
  assert.equal(r.benchmark.days.at(-1).receivable, 500);
});
test("review phase affects entries only; stop, profit, drawdown and cooldown are daily", () => {
  for (const [risk, price, key] of [
    [{ stop: 5 }, 9, "stop"],
    [{ take: 5 }, 11, "take"],
    [{ trail: 5 }, 9, "trail"],
  ]) {
    const d = make(9);
    quote(d, 3, 10, price);
    const r = replay(d, strategy({ interval: 4, offset: 1, hold: 30, cooldown: 2, ...risk }));
    assert.equal(r.days[0].order, null);
    assert.equal(r.orders[0].signal, d.calendar[1]);
    assert.equal(r.orders[1].signal, d.calendar[3]);
    assert.equal(r.trades[0].reason, key);
    assert.equal(r.days[5].reason, "cooldown");
    assert.equal(r.days[4].cooldown, 2);
    assert.equal(r.days[6].cooldown, 0);
  }
  const r = replay(make(), strategy({ hold: 1, trigger: "edge" }));
  assert.equal(r.trades.length, 1);
  assert.equal(r.days.at(-1).reason, "edge");
});
test("a delayed price estimate is labeled stale and the equity ledger still reconciles", () => {
  const d = make(7);
  d.bars[2].available_at = d.calendar[4] + "T17:30:00+08:00";
  const r = replay(d, strategy({ hold: 5 }));
  assert.equal(r.stats.stale, 1);
  assert.equal(r.days[2].close, null);
  assert.equal(r.days[2].mark, 10);
  assert.equal(r.days[2].market, 10000);
});
