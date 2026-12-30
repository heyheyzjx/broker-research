import { test } from "node:test";
import assert from "node:assert/strict";
import { make, quote, div, cond, strategy, replay } from "./fixture.mjs";
import { relativePeriods, relativeRisk } from "../../assets/signal-lab/engine/relative-risk.js";
import { cutAt } from "../../assets/signal-lab/engine/common.js";
import { drawdowns } from "../../assets/signal-lab/engine/drawdowns.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { riskView, ratioCSV } from "../../assets/signal-lab/ui/relative-risk.js";

const marks = (values) => values.map(([equity, benchmark]) => ({ equity, benchmark }));
const approx = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, a + " != " + b);
const noEntry = () => strategy({}, { entry: [cond("close", "gt", 100)] });
const controls = () => ({ state: "all", sort: "depth", selected: null, page: 0 });
const state = (result) => ({ result, risk: controls(), ratioRisk: controls(), riskMode: "ratio" });

function read(s, daily = false) {
  const [headers, ...rows] = csvRows(ratioCSV(s, daily));
  assert.equal(headers.length, new Set(headers).size);
  return rows.map((row) => {
    assert.equal(row.length, headers.length);
    return Object.fromEntries(headers.map((key, i) => [key, row[i]]));
  });
}

test("两账户同时盈利也有相对回撤，策略自身亏损时比值仍可能迭创新高", () => {
  const days = marks([
    [100, 100],
    [105, 120],
    [108, 120],
    [112, 138],
  ]);
  const { worst, periods, longest } = relativePeriods(days);
  assert.deepEqual(drawdowns({ days }), []);
  assert.equal(worst.peak, 0);
  assert.equal(worst.trough, 3);
  assert.equal(worst.recovery, null);
  assert.equal(worst.recovered, false);
  assert.equal(periods.length, 1);
  assert.equal(longest, 3);
  approx(worst.depth, (1 - 112 / 138) * 100);
  assert.equal(relativePeriods(days.slice(0, 2)).worst.depth, 12.5);
  const falling = marks([
    [100, 100],
    [90, 80],
    [88, 72],
    [90, 70],
  ]);
  assert.equal(drawdowns({ days: falling })[0].depth, 12);
  assert.equal(relativePeriods(falling).periods.length, 0);
});

test("同一比值取最后一次前高、首次谷底。收复越过前高后另起一段，截短不会提前收复", () => {
  const d = marks([
    [10, 10],
    [7, 7],
    [8, 16],
    [5, 10],
    [11, 11],
    [14, 10],
    [10, 10],
    [15, 10],
  ]);
  const before = structuredClone(d);
  const { periods, longest } = relativePeriods(d);
  assert.deepEqual(
    periods.map((p) => [p.peak, p.trough, p.end, p.underwater, p.recovery]),
    [
      [1, 2, 4, 2, 2],
      [5, 6, 7, 1, 1],
    ],
  );
  assert.equal(longest, 2);
  for (const [end, trough] of [
    [2, 2],
    [3, 2],
    [6, 6],
  ]) {
    const p = relativePeriods(d.slice(0, end + 1)).periods.at(-1);
    assert.equal(p.trough, trough);
    assert.equal(p.recovered, false);
    assert.equal(p.end, end);
  }
  assert.deepEqual(d, before);
});

test("浮点比值完全相同仍能区分两次极浅回撤，排序和最深区间按分交叉相乘", () => {
  const n = 10 ** 10;
  const d = marks([n, n + 1, n - 3, n - 2].map((i) => [i / 100, (i - 1) / 100]));
  assert.equal(new Set(d.map((x) => x.equity / x.benchmark)).size, 1);
  const { periods, worst, depthOrder } = relativePeriods(d);
  assert.equal(periods.length, 2);
  assert.ok(periods.every((p) => p.depth > 0 && p.loss === 1n));
  assert.equal(worst.peak, 2);
  assert.deepEqual(
    periods.sort(depthOrder).map((p) => p.peak),
    [2, 0],
  );
  const ties = relativePeriods(
    marks([
      [1, 1],
      [1, 2],
      [2, 2],
      [2, 4],
    ]),
  );
  assert.equal(ties.worst.peak, 0);
});

function paid() {
  const d = make(8);
  div(d, 2, 4, 0.2);
  quote(d, 1, 10, 10.5);
  quote(d, 2, 10.5);
  quote(d, 3, 10.3, 10.6);
  for (let i = 4; i < 8; i++) quote(d, i, 10.7);
  return replay(
    d,
    strategy({ hold: 2, interval: 6, minimum: 5, feeBps: 1, allocation: 50, slipTicks: 1, limitPct: 2 }),
  );
}

test("起止日均用收盘权益，按本段两侧期初权益折算。除息日计入分红，到账不重复，开盘交易各算一次", () => {
  const r = paid();
  const before = structuredClone(r);
  const risk = relativeRisk(r);
  const row = risk.path(0, 3).at(-1);
  approx(row.change, 100 * (10189.2 / 10714.1 - 1));
  for (const [key, amount] of Object.entries({ price: -420, income: -100, fee: -5, slip: 0.1 }))
    approx(row[key], (100 * amount) / 10714.1);
  approx(risk.path(3, 4)[1].income, 0);
  const partial = risk.path(2, 3)[1];
  const base = 10714.1 / 10444.1;
  approx(partial.income, (100 * (80 / 10194.6 - 180 / 10444.1)) / base);
  approx(partial.fee, -500 / 10194.6 / base);
  approx(partial.slip, -40 / 10194.6 / base);
  for (let i = 0; i < r.days.length; i++) {
    const a = r.days[i];
    for (const item of risk.path(i, r.days.length - 1)) {
      const b = r.days[item.index];
      approx(item.change, (b.equity / a.equity / (b.benchmark / a.benchmark) - 1) * 100);
      approx(item.change, item.price + item.income + item.fee + item.slip);
    }
  }
  assert.deepEqual(r, before);
});

test("账户始终空仓时也能切入相对回撤，全页导出，逐日路径、截止、筛选和独立选择保持一致", () => {
  const d = make(25);
  for (let i = 1; i < 25; i++) quote(d, i, 10, i % 2 ? 10 : 11 + i / 10);
  const s = state(replay(d, noEntry()));
  const rows = read(s);
  assert.equal(rows.length, 12);
  assert.equal(rows[0]["前高日"], d.calendar[23]);
  assert.equal(rows[0]["收复日"], "");
  assert.equal(rows[0]["谷底至收复交易日"], "");
  const path = read(s, true);
  assert.equal(path.length, 2);
  assert.equal(path[0]["自前高权益比变动(%)"], "0");
  assert.equal(path[1]["节点"], "谷底、期末");
  assert.equal(path[1]["策略份额"], "0");
  assert.equal(path[1]["持有份额"], "1000");
  assert.equal(path[1]["自前高分红贡献(百分点)"], "0");
  approx(Number(path[1]["自前高价格贡献(百分点)"]), -Number(rows[0]["相对回撤深度(%)"]));
  assert.match(riskView(s), /策略持平/);
  Object.assign(s.ratioRisk, { selected: 1, page: 1 });
  assert.equal(read(s, true)[0]["日期"], d.calendar[1]);
  assert.deepEqual(read(s), rows);
  s.riskMode = "account";
  assert.match(riskView(s), /回测区间内没有回撤/);
  assert.deepEqual(s.risk, controls());
  s.riskMode = "ratio";
  assert.match(riskView(s), /收复比值前高/);
  Object.assign(s.ratioRisk, { selected: null, page: 0, state: "closed", sort: "latest" });
  assert.equal(read(s).length, 11);
  assert.equal(read(s)[0]["前高日"], d.calendar[21]);
  Object.assign(s.ratioRisk, { state: "open", sort: "duration" });
  assert.deepEqual(read(s), [rows[0]]);
});

test("缺价格的起点与段中行都标明，空筛选没有逐日路径，禁止盲复盘或过期方案导出", () => {
  const d = make(7);
  quote(d, 3, 10, 13);
  for (const i of [2, 4]) d.bars[i].available_at = cutAt(d.calendar[i], "23:00");
  const s = state(replay(d, noEntry()));
  assert.equal(read(s)[0]["含起点缺行情天数"], "2");
  assert.equal(read(s, true).filter((p) => p["当日缺行情"] === "是").length, 2);
  assert.match(riskView(s), /含起点共有 2 个交易日/);
  s.ratioRisk.state = "open";
  assert.equal(read(s).length, 0);
  assert.match(riskView(s), /没有符合筛选/);
  assert.throws(() => read(s, true), /请选择/);
  s.blind = true;
  for (const test of [() => read(s), () => read(s, true), () => riskView(s)]) assert.throws(test, /盲复盘/);
  s.blind = false;
  s.dirty = true;
  for (const daily of [true, false]) assert.throws(() => read(s, daily), /修改/);
});

test("基准资金不足与晚建仓分开说明，两种导出均保留首个实际建仓日", () => {
  const noLot = make(15);
  for (let i = 0; i < 15; i++) quote(noLot, i, 20 + i);
  const flat = state(replay(noLot, strategy({ capital: 1000 })));
  assert.match(riskView(flat), /持有基准全期未建仓/);
  assert.doesNotMatch(riskView(flat), /权益比未跌破/);
  const delayed = make(9);
  delayed.bars[1].available_at = cutAt(delayed.calendar[1], "23:00");
  quote(delayed, 4, 10, 11);
  const s = state(replay(delayed, noEntry()));
  assert.match(riskView(s), /持有基准在 2023-01-05 首次建仓/);
  assert.match(riskView(s), /策略全期未建仓/);
  for (const daily of [true, false]) {
    const [row] = read(s, daily);
    assert.equal(row["策略首次建仓"], "未建仓");
    assert.equal(row["持有基准首次建仓"], delayed.calendar[3]);
  }
});

test("一个交易日、无回撤、除数异常、账户日期错位、费用损坏均不得制造相对回撤", () => {
  assert.equal(relativePeriods(marks([[10, 10]])).periods.length, 0);
  const flat = state(replay(make(), noEntry()));
  assert.match(riskView(flat), /权益比未跌破/);
  for (const value of [null, -1, 0, NaN, Infinity, 10.011, 1e15])
    for (const key of ["equity", "benchmark"])
      assert.throws(() => relativePeriods([{ equity: 10, benchmark: 10, [key]: value }]), /正权益/);
  const r = paid();
  for (const args of [
    [-1, 1],
    [2, 3.4],
    [4, 3],
    [0, 9],
  ])
    assert.throws(() => relativeRisk(r).path(...args));
  for (const change of [
    (x) => (x.benchmark.days[3].date = x.days[4].date),
    (x) => (x.days[4].benchmark += 1),
    (x) => (x.days[2].fees += 0.01),
    (x) => (x.days[2].equity = 0),
  ]) {
    const s = state(structuredClone(r));
    change(s.result);
    assert.throws(() => read(s));
    assert.match(riskView(s), /无法核对相对回撤/);
  }
});
