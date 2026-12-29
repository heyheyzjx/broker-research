import { test } from "node:test";
import assert from "node:assert/strict";
import { make, div, replay, quote, strategy } from "./fixture.mjs";
import { cutAt } from "../../assets/signal-lab/engine/common.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { relative, contribution } from "../../assets/signal-lab/engine/relative.js";
import { relativeCSV, relativeView } from "../../assets/signal-lab/ui/relative.js";
const config = { hold: 2, interval: 6, minimum: 5, feeBps: 1, allocation: 50, slipTicks: 1, limitPct: 2 };
function paid(n = 8) {
  const d = make(n);
  div(d, 2, 4, 0.2);
  quote(d, 1, 10, 10.5);
  quote(d, 2, 10.5, 10.5);
  quote(d, 3, 10.3, 10.6);
  for (let i = 4; i < n; i++) quote(d, i, 10.7);
  return d;
}
const makeState = (result) => ({ result, page: 0, relative: { group: "directions", key: "", sort: "last" } });
const sum = (xs, k) => xs.reduce((a, r) => a + r[k], 0);
function sheet(s, detail) {
  const [keys, ...rows] = csvRows(relativeCSV(s, detail));
  assert.equal(new Set(keys).size, keys.length);
  if (detail) assert.equal(keys.length, 50);
  return rows.map((r) => {
    assert.equal(r.length, keys.length);
    return Object.fromEntries(keys.map((k, i) => [k, r[i]]));
  });
}

test("除息日开盘卖出，到账不产生新的超额。还原实际开盘金额并单列两侧成交成本", () => {
  const r = replay(paid(), strategy(config));
  const before = structuredClone(r);
  const { rows, all } = relative(r);
  assert.deepEqual(r, before);
  const buy = rows[0],
    ex = rows[2],
    pay = rows[3];
  assert.deepEqual(
    [buy.account.qty, buy.base.qty, buy.price, buy.slip, buy.fee, buy.gap],
    [400, 900, -25000, 50, 0, -24950],
  );
  assert.equal(ex.action, "sell");
  assert.equal(ex.account.atOpen, 412000);
  assert.equal(ex.account.income, 8000);
  assert.equal(ex.base.income, 18000);
  assert.deepEqual([ex.price, ex.income, ex.fee, ex.slip, ex.gap], [-17000, -10000, -500, -40, -27540]);
  assert.equal(pay.account.paid, 8000);
  assert.equal(pay.base.paid, 18000);
  assert.equal(pay.income, 0);
  assert.equal(pay.gap, -9000);
  assert.equal(rows.at(-1).action, "buy");
  assert.equal(all.gap, -62030);
  assert.equal(all.points, -6.203);
  assert.equal(r.stats.excess, all.points);
  assert.ok(r.days.at(-1).qty);
});

test("涨跌停、停牌、晚到行情和未成交只按实际账面变化归组", () => {
  const d = make(10);
  quote(d, 1, 10, 11);
  quote(d, 2, 9, 9, { lower: 9, status: "down_locked" });
  quote(d, 3, 9, 9, { status: "suspended", volume: 0 });
  quote(d, 4, 9.4, 11);
  d.bars[6].available_at = cutAt(d.calendar[7], "09:00");
  const { rows, actions, all } = relative(replay(d, strategy({ hold: 1, interval: 5 })));
  assert.equal(rows[1].account.status, "down_locked");
  assert.deepEqual(
    rows.slice(0, 4).map((x) => x.action),
    ["buy", "hold", "hold", "sell"],
  );
  assert.equal(rows[2].account.atOpen, 0);
  assert.equal(rows[2].account.fee, 0);
  assert.equal(rows[5].account.status, "unavailable");
  assert.equal(rows[5].stale, true);
  assert.equal(rows[5].action, "flat");
  assert.equal(all.unavailable, 1);
  assert.equal(sum(actions, "n"), all.n);
  const blocked = make(4);
  quote(blocked, 1, 11, 11, { upper: 11, status: "up_locked" });
  const {
    rows: [x],
  } = relative(replay(blocked));
  assert.equal(x.action, "flat");
  assert.equal(x.direction, "even");
  assert.equal(x.account.status, "up_locked");
  assert.equal(x.base.atOpen, 0);
});

test("手工对账逐日还原差额，跨年连续，截短后早期归因不变", () => {
  const data = paid(388);
  for (let i = 12; i < data.calendar.length; i++) quote(data, i, 10, 10 + ((i % 11) - 6) / 100);
  const req = strategy(config);
  const r = replay(data, req);
  const { all, rows, years, actions, directions } = relative(r);
  assert.equal(years.length, 2);
  for (const section of [rows, years, actions, directions]) {
    for (const line of section) {
      assert.equal(line.gap, line.price + line.income + line.fee + line.slip);
      assert.equal(line.gap, line.strategy - line.benchmark);
    }
    for (const k of ["gap", "price", "income", "fee", "slip"]) assert.equal(sum(section, k), all[k]);
  }
  const toCent = (x) => Math.round(x * 100);
  rows.forEach((row, i) => {
    const a = r.days[i + 1],
      b = r.benchmark.days[i + 1];
    assert.equal(row.cumulative, toCent(a.equity) - toCent(b.equity));
  });
  for (const j of [1, 2, 3, 14, 363, 364]) {
    const part = relative(replay(data, { ...req, end: data.calendar[j] }));
    assert.deepEqual(part.rows, rows.slice(0, j));
  }
});

test("相同持仓的价差和盈亏差都为零。空组不报贡献，只有初始日时不虚增持平天数", () => {
  const one = replay(make(1));
  const base = relative(one);
  assert.equal(base.all.n, 0);
  assert.equal(base.all.points, null);
  assert.match(relativeView(makeState(one)), /只有初始日/);
  const r = replay(make(25), strategy({ hold: 50 }));
  const s = makeState(r);
  const a = relative(r);
  assert.ok(a.rows.every((x) => x.gap === 0));
  assert.equal(a.all.points, 0);
  const totals = sheet(s, false);
  assert.equal(totals.find((x) => x.分项 === "基准上涨")["对全期超额贡献(百分点)"], "");
  assert.equal(totals.find((x) => x.分项 === "基准持平")["对全期超额贡献(百分点)"], "0.00000000");
});

test("损坏或错位的账本拒绝拆解。盲复盘和有改动未重算时禁止导出", () => {
  const r = replay(paid(80), strategy(config));
  for (const mutate of [
    (q) => (q.days[1].equity += 0.01),
    (q) => q.days[1].qty++,
    (q) => (q.days[3].income -= 0.01),
    (q) => (q.days[4].paid += 0.01),
    (q) => (q.benchmark.days[4].date = q.days[5].date),
    (q) => q.benchmark.days.pop(),
    (q) => (q.orders[0].gross += 0.01),
    (q) => (q.orders[1].fee += 0.01),
    (q) => (q.orders[0].slip += 0.01),
    (q) => q.benchmark.orders.splice(0, 1),
  ]) {
    const q = structuredClone(r);
    mutate(q);
    assert.throws(() => relative(q));
  }
  const s = makeState(r);
  assert.throws(() => relativeView({ ...s, blind: true }), /盲复盘/);
  for (const detail of [true, false]) {
    assert.throws(() => relativeCSV({ ...s, blind: true }, detail), /盲复盘/);
    assert.throws(() => relativeCSV({ ...s, dirty: true }, detail), /回测/);
  }
  s.page = 2;
  s.relative = { group: "actions", key: "buy", sort: "gain" };
  const trades = sheet(s, true);
  assert.equal(trades.length, r.orders.filter((x) => x.side === "buy" && x.status === "filled").length);
  assert.ok(trades.every((x) => x.策略动作 === "买入日" && x.筛选范围 === "按策略持仓 · 买入日"));
  for (const row of trades) {
    const cents = (name) => Math.round(Number(row[name + "(元)"]) * 100);
    assert.equal(cents("策略收盘权益") - cents("基准收盘权益"), cents("截至当日全期累计差"));
  }
  assert.ok(trades.every((t, i) => i === 0 || +t["超额金额(元)"] <= +trades[i - 1]["超额金额(元)"]));
});

test("大本金保留一分钱对应的百分点，按有理数舍入，空分组与零分开", () => {
  assert.equal(contribution(1, 10000000000), "0.00000001");
  assert.equal(contribution(-1653799950, 10000000000), "-16.53799950");
  assert.equal(contribution(1, 30000), "0.00333333");
  assert.equal(contribution(-2, 30000), "-0.00666667");
  assert.equal(contribution(1, 51200), "0.00195313");
  assert.equal(contribution(-1, 51200), "-0.00195312");
  assert.equal(contribution(0, 51200), "0.00000000");
  assert.throws(() => contribution(5, 0));
  const result = replay(paid(), strategy(config));
  assert.equal(sheet(makeState(result), false)[0]["对全期超额贡献(百分点)"], "-6.20300000");
});

test("单独导出的买入、持有、卖出、空仓日可还原两侧市值和盈亏，无须查找前一行", () => {
  const r = replay(paid(80), strategy(config));
  const s = makeState(r);
  for (const key of ["buy", "hold", "sell", "flat"]) {
    s.relative = { group: "actions", key, sort: "loss" };
    const records = sheet(s, true);
    assert.ok(records.length > 0);
    for (const row of records) {
      const c = (label) => Math.round(+row[label + "(元)"] * 100);
      assert.equal(r.days[r.days.findIndex((d) => d.date === row.交易日) - 1].date, row.前一交易日);
      for (const side of ["策略", "基准"]) {
        const flow = Math.sign(row[side + "收盘份额"] - row[side + "前收盘份额"]) * c(side + "按开盘价成交额");
        const price = c(side + "收盘市值") - c(side + "前收盘市值") - flow;
        assert.equal(price, c(side + "价格损益"));
        const pnl = price + c(side + "除息收入") - c(side + "佣金") - c(side + "滑点");
        assert.equal(pnl, c(side + "收盘权益") - c(side + "前收盘权益"));
        assert.equal(pnl, c(side + "盈亏"));
      }
    }
  }
});
