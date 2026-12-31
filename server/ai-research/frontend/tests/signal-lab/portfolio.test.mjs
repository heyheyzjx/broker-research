import test from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { code, make, quote, strategy, div, cond } from "./fixture.mjs";
import { cutAt, idFor } from "../../assets/signal-lab/engine/common.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { portfolioView, portfolioCSV } from "../../assets/signal-lab/ui/portfolio.js";

const other = "000Y";
const limits = { minimum: 4, entries: 1 };
function data(n = 18, both = true) {
  const d = make(n);
  for (let i = 2; i < n; i += 2) quote(d, i, 10.2);
  if (both) {
    d.instruments.unshift({ ...d.instruments[0], code: other, name: "Second" });
    d.bars.push(...d.bars.map((b) => ({ ...b, code: other })));
  }
  return d;
}

function run(d, cfg = {}, rule = limits, groups = {}) {
  const w = new Workspace();
  w.handle("preview", d);
  w.handle("accept");
  const result = w.handle("run", strategy({ hold: 1, ...cfg }, groups));
  const scan = w.handle("screen", rule);
  const before = structuredClone({ result, scan });
  const steps = [];
  const pool = w.handle("portfolio", { key: scan.key }, (now, total) => steps.push([now, total]));
  assert.deepEqual(steps.at(-1), [pool.rows.length + 2, pool.rows.length + 2]);
  assert.deepEqual({ result: w.result, scan }, before);
  return { w, scan, pool };
}

test("两份同日信号只能预留一份资金，代码顺序与文件顺序无关", () => {
  const d = data(9);
  const { scan, pool } = run(d);
  assert.deepEqual(
    scan.rows.map((r) => r.current.pending.budget),
    [10000, 10000],
  );
  assert.deepEqual(pool.days.at(-1).candidates, [code, other]);
  assert.equal(pool.orders.length, 1);
  assert.deepEqual([pool.orders[0].code, pool.orders[0].qty, pool.orders[0].status], [code, 900, "pending"]);
  assert.equal(pool.buys, 0);
  assert.equal(pool.stats.pending, 1);
  assert.equal(pool.stats.winRate, null);
  assert.equal(pool.conflictDays, 1);
  assert.equal(pool.firstConflict, d.calendar[8]);
  assert.equal(pool.days.at(-1).proof.lastExit, d.calendar[8]);
  d.instruments.reverse();
  d.bars.reverse();
  assert.deepEqual(run(d).pool, pool);
});

test("首选开盘未成交也不能递补其他 ETF，反序压力测试不会改写原委托", () => {
  for (const status of ["limit", "suspended", "up_locked", "unavailable"]) {
    const d = data(10);
    if (status === "limit") quote(d, 9, 11);
    else if (status === "unavailable") d.bars[9].available_at = cutAt(d.calendar[9], "21:00");
    else if (status === "up_locked") quote(d, 9, 10, 10, { status, upper: 10 });
    else Object.assign(d.bars[9], { status, volume: 0 });
    const { pool } = run(d);
    assert.equal(pool.alternate.buys, 1);
    assert.equal(pool.orders[0].code, code);
    assert.equal(pool.orders[0].status, status);
    assert.equal(pool.days[9].used, 0);
    assert.equal(pool.days[9].cash, 10000);
    assert.equal(pool.days[9].held, null);
    assert.equal(pool.buys, 0);
    assert.equal(pool.stats.unfilled, 1);
    assert.equal(pool.orders.filter((o) => o.status === "filled").length, 0);
  }
});

test("跨标的共用滚动上限。卖出时仍可退出，252 日边界可重新开仓", () => {
  const d = data(264);
  const { pool } = run(d);
  assert.deepEqual(
    pool.orders.filter((o) => o.side === "buy").map((o) => d.calendar.indexOf(o.execution)),
    [9, 261],
  );
  assert.equal(pool.days[9].held, code);
  assert.equal(pool.days[9].decision, "sell");
  assert.equal(pool.days[10].block, "quota");
  assert.equal(pool.days[259].used, 1);
  assert.equal(pool.days[260].used, 0);
  assert.equal(pool.days.slice(0, 261).filter((r) => r.block === "quota").length, 250);
  assert.deepEqual(
    pool.days.slice(261).map((r) => r.block),
    ["occupied", "quota", "quota"],
  );
  assert.equal(pool.quotaDays, 252);
  assert.equal(pool.buys, 2);
  assert.equal(pool.trades.length, 2);
  assert.equal(
    pool.stats.pnl,
    pool.trades.reduce((sum, t) => sum + t.pnl, 0),
  );
  assert.ok(pool.trimmed.withoutTop > 0 && pool.trimmed.withoutTop < pool.stats.pnl);
});

test("退出受阻占用仓位，重试成交后从该日开始执行冷却", () => {
  // The four warm-up exits also observe the two-session cooldown.
  const d = data(24);
  quote(d, 16, 10.2, 10.2, { status: "down_locked", lower: 10.2 });
  const { pool } = run(d, { cooldown: 2 }, { minimum: 4, entries: 5 });
  assert.equal(pool.orders[1].status, "down_locked");
  assert.equal(pool.days[16].held, code);
  assert.equal(pool.days[16].chosen, null);
  assert.equal(pool.days[16].reason, "retry");
  assert.equal(pool.orders[2].code, code);
  assert.equal(pool.orders[2].initial, d.calendar[15]);
  assert.equal(pool.orders[2].execution, d.calendar[17]);
  assert.equal(pool.days[17].held, null);
  assert.deepEqual(
    pool.days.slice(17, 19).map((r) => r.block),
    ["cooldown", "cooldown"],
  );
  assert.ok(pool.days[19].chosen);
});

test("原持仓除息日卖出后可在收盘选新标的，旧分红到账保留来源且不能提前动用", () => {
  const d = data(15);
  div(d, 9, 13, 0.2);
  quote(d, 10, 10.2, 9.5);
  const { pool } = run(d, {}, { minimum: 4, entries: 2 }, { entry: [cond("close", "gte", 10)] });
  assert.deepEqual(
    pool.trades.map((t) => t.code),
    [code, other],
  );
  assert.equal(pool.days[10].chosen, other);
  assert.deepEqual(
    pool.orders.slice(0, 4).map((o) => o.code),
    [code, code, other, other],
  );
  assert.equal(pool.orders[2].budget, pool.days[10].cash);
  assert.equal(pool.days[10].receivable, 180);
  assert.equal(pool.days[10].equity, 10360);
  assert.equal(pool.days[10].cash, 10180);
  assert.equal(pool.days[11].held, other);
  assert.equal(pool.days[13].paid, 180);
  assert.equal(pool.days[13].receivable, 0);
  assert.deepEqual(
    pool.events.map((e) => [e.type, e.code]),
    [
      ["record", code],
      ["ex", code],
      ["pay", code],
    ],
  );
  for (const day of pool.days) {
    assert.equal(day.equity, 10000 + day.realized + day.floating);
    assert.equal(day.equity, day.cash + day.market + day.receivable);
  }
});

test("单标的退化到既有筛选账簿，含冷却、滑点、最小佣金与分红", () => {
  for (const cfg of [
    {},
    { interval: 2, offset: 1, cooldown: 1 },
    { feeBps: 2, minimum: 5, slipTicks: 2, allocation: 67, limitPct: 1 },
    { trigger: "edge" },
  ]) {
    const d = data(84, false);
    div(d, 9, 14);
    const { scan, pool } = run(d, cfg, { minimum: 4, entries: 12 });
    const { focus } = scan;
    const plain = (row) => {
      const copy = { ...row };
      delete copy.code;
      return copy;
    };
    assert.deepEqual(pool.orders.map(plain), focus.orders);
    assert.deepEqual(pool.trades.map(plain), focus.trades);
    assert.deepEqual(pool.stats, focus.filtered);
    assert.deepEqual(
      pool.days.map((day) => day.equityPct),
      focus.curve.map((row) => row[1]),
    );
    assert.equal(pool.conflictDays, 0);
    assert.equal(pool.alternate.buys, pool.buys);
    assert.deepEqual(pool.alternate.stats, pool.stats);
  }
});

test("新行情和次日能否成交均不能改变已经做出的决定", () => {
  const d = data(24);
  quote(d, 9, 11.2);
  quote(d, 17, 10, 10.1);
  const { pool } = run(d, {}, { minimum: 4, entries: 6 });
  for (const end of [7, 8, 9, 10, 11, 16, 18, 21]) {
    const cut = structuredClone(d);
    cut.calendar = d.calendar.slice(0, end + 1);
    cut.bars = cut.bars.filter((b) => b.date <= d.calendar[end]);
    const earlier = run(cut, {}, { minimum: 4, entries: 6 }).pool;
    assert.deepEqual(earlier.days, pool.days.slice(0, end + 1));
    assert.deepEqual(
      earlier.trades,
      pool.trades.filter((t) => t.exit <= d.calendar[end]),
    );
  }
});

test("不足一手不能把额度给同日其他标的，次日再独立判断", () => {
  const d = data(14);
  // The reference can still build its sample on cheaper earlier closes.
  for (let i = 0; i < 8; i++) quote(d, i, i > 0 && i % 2 === 0 ? 2.04 : 2);
  quote(d, 8, 2.04, 10);
  for (let i = 0; i < 14; i++) quote(d, 14 + i, i > 0 && i % 2 === 0 ? 2.04 : 2);
  const { pool } = run(d, { capital: 510 });
  assert.equal(pool.orders[0].status, "small");
  assert.equal(pool.orders[0].code, code);
  assert.equal(pool.orders[0].qty, 0);
  assert.equal(pool.buys, 0);
  assert.equal(pool.rows[1].chosen, 0);
  assert.equal(pool.alternate.buys, 1);
  assert.equal(pool.days.at(-1).used, 0);
});

test("只读取同一筛选中区间对齐的代码，不接收外部订单、替换优先级或盲复盘", () => {
  const d = data(10);
  d.instruments.push({ ...d.instruments[0], code: "LATER", start: d.calendar[1] });
  d.bars.push(...d.bars.slice(1, 10).map((b) => ({ ...b, code: "LATER" })));
  const { w, scan, pool } = run(d);
  assert.equal(scan.rows.length, 3);
  assert.deepEqual(
    pool.rows.map((r) => r.code),
    [code, other],
  );
  const html = portfolioView({
    result: w.result,
    view: "screen",
    info: { simulated: true },
    screen: { ...scan, portfolio: pool, pooled: true, ledger: "days" },
  });
  assert.match(html, /幸存者偏差/);
  assert.match(html, /LATER/);
  const { key } = scan;
  for (const invalid of [{ orders: [] }, { codes: [other, code] }, { entries: 100 }, { rule: limits }])
    assert.throws(() => w.handle("portfolio", { key, ...invalid }), /字段/);
  w.handle("screen", { ...limits, entries: 2 });
  assert.throws(() => w.handle("portfolio", { key }), /变化/);
  w.handle("blind", { date: d.calendar[8] });
  assert.throws(() => w.handle("portfolio", { key }), /盲复盘/);
});

test("账簿按全量日期导出，执行结果不得回填信号日，保留紧接着换仓的资金流", () => {
  const d = data(19);
  d.instruments[0].name = '<svg onload="bad()">';
  quote(d, 10, 10.2, 9.5);
  div(d, 9, 13);
  const { w, scan, pool } = run(d, {}, { minimum: 4, entries: 2 }, { entry: [cond("close", "gte", 10)] });
  const s = {
    result: w.result,
    screen: { ...scan, portfolio: pool, pooled: true, ledger: "trades" },
    view: "screen",
    page: 2,
    info: { simulated: true },
  };
  const html = portfolioView(s);
  assert.match(html, /合成示例/);
  assert.match(html, /&lt;svg/);
  assert.doesNotMatch(html, /<svg onload/);
  function sheet(kind) {
    const [header, ...rows] = csvRows(portfolioCSV(s, kind));
    assert.equal(new Set(header).size, header.length);
    assert.ok(rows.every((row) => row.length === header.length));
    return rows.map((r) => Object.fromEntries(header.map((k, i) => [k, r[i]])));
  }
  const days = sheet("days");
  assert.equal(days.length, d.calendar.length);
  assert.equal(days[8]["执行结果"], "");
  assert.equal(days[9]["执行结果"], "已成交");
  assert.equal(days[10]["选中代码"], other);
  assert.equal(days[10]["账户权益"], "10360");
  assert.equal(days[10]["应收分红"], "180");
  assert.equal(days[13]["分红到账"], "180");
  assert.deepEqual(
    sheet("orders").map((row) => row["委托编号"]),
    ["1", "2", "3", "4"],
  );
  assert.deepEqual(
    sheet("trades").map((row) => row["代码"]),
    [code, other],
  );
  assert.throws(() => portfolioCSV(s, "unknown"), /未知/);
  for (const altered of [
    { blind: true },
    { dirty: true },
    { view: "backtest" },
    { screen: { ...s.screen, key: "stale" } },
    { screen: null },
  ])
    assert.throws(() => portfolioCSV({ ...s, ...altered }, "orders"), /重新/);
});

test("空仓报价缺口按日期去重，与停牌分列，不因当天无买单而漏报", () => {
  const d = data(8);
  for (const i of [1, 9, 3]) d.bars[i].available_at = cutAt(d.bars[i].date, "21:00");
  for (const i of [11, 5, 13]) Object.assign(d.bars[i], { status: "suspended", volume: 0 });
  const { pool } = run(d);
  assert.equal(pool.buys, 0);
  assert.equal(pool.stats.stale, 2);
  assert.equal(pool.suspendedDays, 2);
  assert.deepEqual(
    pool.days.map((r) => r.stale),
    [0, 1, 1, 2, 2, 2, 2, 2],
  );
  assert.equal(pool.days[1].missing, 2);
  assert.equal(pool.days[3].missing, 1);
  assert.equal(pool.days[3].suspended, 1);
  assert.equal(pool.days[5].reason, "suspended");
  const only = data(8, false);
  only.bars[2].available_at = cutAt(only.calendar[2], "22:00");
  const single = run(only);
  assert.deepEqual(single.pool.stats, single.scan.focus.filtered);
});

function freeze({ w, scan }) {
  return JSON.parse(JSON.stringify(w.handle("savePool", { key: scan.key })));
}
function extend({ w, scan }, file) {
  return w.handle("extendPool", { key: scan.key, file });
}

test("共用账户在冻结日的买单跨期成交，保留原排序和买入额度，不算新信号", () => {
  const file = freeze(run(data(9)));
  assert.equal(file.primary.pending.code, code);
  assert.equal(file.reverse.pending.code, other);
  const next = run(data(19), { feeBps: 10 }, { minimum: 4, entries: 12 });
  const before = structuredClone(next.w.result);
  const report = extend(next, file);
  assert.equal(report.sameSettings, false);
  assert.deepEqual(next.w.result, before);
  assert.equal(report.primary.carried.code, code);
  assert.equal(report.reverse.carried.code, other);
  assert.ok(report.quota > 0);
  for (const account of [report.primary, report.reverse]) {
    assert.equal(account.window.carried, 1);
    assert.equal(account.sample.n, 0);
    assert.equal(account.entries.filled, 0);
    assert.deepEqual(account.attributionCents, { held: 0, queued: 18000, fresh: 0 });
    assert.equal(account.window.pnl, 180);
  }
});

test("新同日竞争出现在冻结日之后，不能把未来顺序带回旧账", () => {
  const file = freeze(run(data(8)));
  assert.deepEqual(file.primary, file.reverse);
  const d = data(16);
  quote(d, 9, 11);
  const report = extend(run(d), file);
  // The first order missed its limit. The next close still has its opening slot.
  assert.deepEqual(report.conflicts, [d.calendar[8], d.calendar[9]]);
  assert.equal(report.primary.entries.failed, 1);
  assert.equal(report.primary.entries.filled, 1);
  for (const account of [report.primary, report.reverse]) {
    assert.equal(account.window.sample, null);
    assert.equal(account.sample.n, 1);
  }
  assert.equal(report.primary.closed[0].signal, d.calendar[9]);
  assert.equal(report.reverse.entries.filled, 1);
  assert.equal(report.reverse.closed[0].code, other);
  assert.ok(report.reverse.closed[0].signal > file.request.end);
  assert.equal(report.reverse.attributionCents.fresh, 18000);
});

test("续验不吸收新成员，即便其按代码应获最高优先级，当前策略与基准也不覆盖原文件", () => {
  const file = freeze(run(data(8)));
  const d = data(18);
  d.instruments.push({ ...d.instruments[0], code: "000A" });
  d.bars.push(...d.bars.filter((b) => b.code === code).map((b) => ({ ...b, code: "000A" })));
  const next = run(d);
  assert.equal(next.pool.orders[0].code, "000A");
  const { w } = next;
  w.handle("run", { ...strategy({ hold: 3 }), code: "000A", start: d.calendar[3] });
  const report = extend({ w, scan: w.handle("screen", {}) }, file);
  assert.deepEqual(report.outside, ["000A"]);
  assert.equal(report.sameSettings, false);
  assert.equal(report.primary.closed[0].code, code);
  assert.deepEqual(report.primary, extend(run(data(18)), file).primary);
  assert.equal(w.result.code, "000A");
});

test("共用账户不悄悄去掉缺席、提前终止或早期行情变更的成员", () => {
  const file = freeze(run(data(9)));
  assert.throws(() => extend(run(data(15, false)), file), /缺少冻结成员 000Y/);
  const early = data(15);
  early.instruments.find((r) => r.code === other).end = early.calendar[10];
  early.bars = early.bars.filter((b) => b.code !== other || b.date <= early.calendar[10]);
  assert.throws(() => extend(run(early), file), /000Y.*无法覆盖/);
  const changed = data(15);
  quote(changed, 15, 10.01);
  assert.throws(() => extend(run(changed), file), /成员资料/);
});

test("冻结日前仓位卖出、旧分红到账和后续换仓按分相符", () => {
  const d = data(19);
  div(d, 9, 13, 0.2);
  quote(d, 10, 10.2, 9.5);
  const cfg = strategy({ hold: 1 }, { entry: [cond("close", "gte", 10)] });
  const options = { minimum: 4, entries: 3 };
  const { w } = run(d);
  for (const i of [9, 10, 11, 12, 13]) {
    w.handle("run", { ...cfg, end: d.calendar[i] });
    const file = freeze({ w, scan: w.handle("screen", options) });
    w.handle("run", cfg);
    const result = extend({ w, scan: w.handle("screen", options) }, file);
    assert.ok(result.sameSettings);
    for (const key of ["primary", "reverse"]) {
      const r = result[key];
      assert.equal(r.window.opening, file[key].equity);
      assert.equal(
        Math.round(r.window.pnl * 100),
        Object.values(r.attributionCents).reduce((x, y) => x + y, 0),
      );
      assert.ok(r.closed.every((t) => t.signal > file.request.end));
    }
    if (i === 9) {
      assert.equal(file.primary.held, code);
      assert.equal(file.primary.pending.side, "sell");
      assert.equal(result.primary.closed[0].code, other);
      assert.equal(result.primary.attributionCents.held, 36000);
    }
    if (i === 10) {
      assert.equal(file.primary.receivable, 180);
      assert.equal(file.primary.pending.code, other);
      assert.equal(result.primary.window.income, 0);
    }
  }
});

test("共用文件的成员次序、反序资金记录和日期都复算，拒绝错用单只文件、盲复盘与过期结果", () => {
  const start = run(data(9));
  const file = freeze(start);
  const next = run(data(18));
  const {
    w,
    scan: { key },
  } = next;
  assert.throws(() => extend(start, file), /截止日/);
  assert.throws(() => extend(next, w.handle("saveScreen", { key, code })), /字段/);
  assert.throws(() => extend(next, { ...file, id: "changed" }), /完整/);
  const { id, ...base } = file;
  for (const change of [
    { codes: [other, code] },
    { codes: [code, code] },
    { reverse: { ...base.reverse, cash: 0 } },
    { simulated: false },
  ]) {
    const body = { ...base, ...change };
    assert.throws(() => extend(next, { ...body, id: idFor(body) }), /顺序|成员资料/);
  }
  assert.throws(() => w.handle("savePool", { key, codes: [other] }), /字段/);
  w.handle("screen", { minimum: 10 });
  assert.throws(() => extend(next, file), /已变化/);
  w.handle("blind", { date: w.result.days[8].date });
  for (const type of ["savePool", "extendPool"]) assert.throws(() => w.handle(type, { key, file }), /盲复盘/);
});
