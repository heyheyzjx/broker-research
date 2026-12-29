import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, div, strategy } from "./fixture.mjs";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { carryLedger } from "../../assets/signal-lab/engine/carry.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { carryCSV, carryView } from "../../assets/signal-lab/ui/carry.js";

function extend(data, cut, settings = {}, through) {
  const lab = new Laboratory(data);
  const file = lab.freeze({ ...strategy(settings), end: data.calendar[cut] });
  const { result, stats } = lab.extend(file, through);
  return { result, extension: stats, page: 0 };
}
const report = (s) => carryLedger(s.result, s.extension);
const settings = { minimum: 1, feeBps: 1, slipTicks: 1, limitPct: 1 };

test("冻结日拒绝零手委托，当天有订单号但续验没有跨期委托", () => {
  const data = make(2);
  quote(data, 0, 260);
  const state = extend(data, 0);
  assert.equal(state.result.orders[0].qty, 0);
  assert.equal(state.result.orders[0].status, "small");
  assert.ok(state.result.days[0].order);
  assert.equal(state.extension.pending, null);
  assert.equal(state.extension.window.enteringOrder, null);
  const ledger = report(state);
  assert.equal(ledger.carried, null);
  assert.deepEqual([ledger.total.lots, ledger.total.net, ledger.rows[0].key], [0, 0, "cash"]);
  assert.match(carryView(state), /没有持仓/);
  assert.equal(csvRows(carryCSV(state)).length, 2);
});

test("冻结日买单只归入后续实际成交的持仓，失败重发按新买单判断", () => {
  const data = make(5);
  const short = extend(data, 0, settings, data.calendar[1]);
  const made = report(short);
  assert.equal(made.carried.id, short.extension.pending);
  assert.deepEqual([made.groups.queued.lots, made.total.closed, made.total.net], [1, 0, -190]);
  assert.equal(made.rows[0].key, "queued");
  const all = extend(data, 0, settings);
  assert.equal(all.extension.crossing, 1);
  assert.equal(report(all).groups.queued.closed, 1);
  quote(data, 1, 10, 10, { status: "up_locked", upper: 10 });
  const blocked = extend(data, 0, settings);
  const b = report(blocked);
  assert.equal(b.carried.status, "up_locked");
  assert.deepEqual([b.groups.queued.lots, b.groups.fresh.lots, b.rows[0].key], [0, 1, "cash"]);
  assert.match(carryView(blocked), /开盘涨停/);
  assert.equal(b.rows[1].signal, data.calendar[1]);
});

test("计入跨期隔夜变动，剔除冻结前浮盈和佣金，新持仓收到旧分红不重复计入", () => {
  const data = make(7);
  quote(data, 1, 10, 11);
  div(data);
  quote(data, 6, 11);
  const state = extend(data, 1, settings);
  const prior = structuredClone(state);
  const ledger = report(state);
  const { held, fresh, queued } = ledger.groups;
  assert.deepEqual([held.net, held.fee, held.slip, held.move, held.income], [-72190, 100, 90, -90000, 18000]);
  assert.equal(ledger.rows[2].paid, 180);
  assert.equal(ledger.rows[2].income, 0);
  assert.equal(ledger.rows[2].key, "fresh");
  assert.deepEqual([fresh.net, fresh.lots, queued.lots, ledger.total.net], [89620, 1, 0, 17430]);
  const table = csvRows(carryCSV(state));
  const col = (field) => table.slice(1).map((r) => r[table[0].indexOf(field)]);
  assert.deepEqual(col("买入来源"), ["原有持仓", "原有持仓", "续验期新信号", "续验期新信号", "续验期新信号"]);
  assert.deepEqual(col("当日盈亏(元)"), ["-900", "178.1", "-1.9", "0", "898.1"]);
  assert.deepEqual(col("冻结编号"), Array(5).fill(state.extension.id));
  assert.match(carryView(state), /贡献（百分点）/);
  assert.deepEqual(state, prior);
});

test("冻结时待卖单受阻，后续顺延平仓仍对应原有持仓", () => {
  const data = make(8);
  quote(data, 3, 9, 9, { status: "down_locked", lower: 9 });
  const state = extend(data, 2),
    ledger = report(state);
  assert.equal(ledger.carried.side, "sell");
  assert.equal(ledger.carried.status, "down_locked");
  assert.equal(ledger.groups.held.closed, 1);
  assert.equal(ledger.lots[0].sold, data.calendar[4]);
  assert.equal(ledger.rows[0].net, -100000);
  assert.equal(ledger.rows[1].net, 100000);
  assert.equal(ledger.groups.queued.lots, 0);
});

test("逐日明细截短重算，收盘发单状态不会泄露次日能否成交", () => {
  const data = make(9);
  quote(data, 3, 9, 9, { status: "down_locked", lower: 9 });
  const end = csvRows(carryCSV(extend(data, 0)));
  const n = end[0].indexOf("续验截止日"),
    day = end[0].indexOf("日期");
  assert.ok(n >= 0 && day === n + 1);
  for (let i = 1; i < data.calendar.length; i++) {
    const early = csvRows(carryCSV(extend(data, 0, {}, data.calendar[i])));
    assert.deepEqual(
      early.map((r) => r.slice(day)),
      end.slice(0, i + 1).map((r) => r.slice(day)),
    );
  }
});

test("盲复盘、错配续验边界或明细与总账冲突均不得输出", () => {
  const state = extend(make(12), 1);
  for (const method of [carryCSV, carryView]) {
    assert.throws(() => method({ ...state, blind: true }), /冻结续验/);
    assert.throws(() => method({ ...state, extension: null }), /冻结续验/);
    assert.throws(() => method({ ...state, extension: { ...state.extension, opening: 0 } }), /边界/);
    assert.throws(() => method({ ...state, extension: { ...state.extension, crossing: 99 } }), /账户/);
  }
  state.result.days[2].fees = 1;
  assert.throws(() => report(state), /逐日/);
});
