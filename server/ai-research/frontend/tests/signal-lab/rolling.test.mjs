import { test } from "node:test";
import assert from "node:assert/strict";
import { make, div, replay, quote, strategy, approx } from "./fixture.mjs";
import { cutAt } from "../../assets/signal-lab/engine/common.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { accountWindow } from "../../assets/signal-lab/engine/segments.js";
import { rolling } from "../../assets/signal-lab/engine/rolling.js";
import { rollingSpec, rollingCSV, rollingView } from "../../assets/signal-lab/ui/rolling.js";

function state(result) {
  return {
    result,
    tab: "rolling",
    view: "backtest",
    page: 0,
    rolling: { span: 5, offset: -1, quality: "daily", outcome: "all", year: "", sort: "last" },
  };
}
function sheet(s, detail) {
  const [fields, ...lines] = csvRows(rollingCSV(s, detail));
  assert.equal(new Set(fields).size, fields.length);
  return lines.map((line) => {
    assert.equal(fields.length, line.length);
    return Object.fromEntries(fields.map((k, i) => [k, line[i]]));
  });
}
function sample() {
  const d = make(21);
  d.bars[5].available_at = cutAt(d.calendar[6], "10:00");
  quote(d, 12, 10, 10, { status: "suspended", volume: 0 });
  return replay(d);
}

test("以基点收盘为分母，首个计入日保留前日委托。成本、跨窗分红与期末待执行沿用原账", () => {
  const d = make(27);
  div(d, 4, 8, 0.1);
  for (let i = 1; i < d.calendar.length; i++) quote(d, i, 10 + i / 100, 10 + (i % 6) * 0.1);
  const config = { hold: 4, allocation: 50, interval: 6, minimum: 5, feeBps: 1, slipTicks: 2 };
  const blocked = replay(d, strategy(config));
  assert.equal(blocked.orders[0].status, "limit");
  assert.equal(rolling(blocked, { span: 5 }).rows[0].net, 0);
  const early = replay(d, strategy({ ...config, limitPct: 8, hold: 3 }));
  assert.equal(early.days[4].qty, 0);
  assert.equal(early.days[5].income, 0);
  const r = replay(d, strategy({ ...config, limitPct: 8 }));
  assert.equal(r.days[4].qty, 400);
  assert.equal(r.days[5].income, 40);
  assert.equal(r.days[5].qty, 0);
  assert.equal(r.days[8].paid, 40);
  const copy = structuredClone(r);
  const s = state(r);
  const { rows, scope, groups } = rolling(r, s.rolling);
  assert.deepEqual([rows.length, scope.covered, scope.shared], [22, 26, 84]);
  assert.deepEqual(
    groups.map((x) => x.n),
    [5, 5, 4, 4, 4],
  );
  assert.equal(scope.ahead + scope.behind + scope.even, 22);
  assert.ok(r.days.some((x) => x.income) && r.days.some((x) => x.paid) && r.days.some((x) => x.slippage));
  assert.equal(r.days[1].execution, r.days[0].order);
  for (const [i, row] of rows.entries()) {
    const a = accountWindow(r, i + 1, i + 5);
    assert.deepEqual([row.anchor, row.from, row.until], [d.calendar[i], a.from, a.until]);
    approx(row.opening / 100, a.opening);
    approx(row.closing / 100, a.closing);
    approx(row.net, a.net);
    approx(row.benchmark, a.benchmark);
    approx(row.excess, a.excess);
    const spec = rollingSpec(s, String(i));
    assert.equal(spec.continuous, true);
    assert.equal(spec.request.start, r.from);
    const short = replay(d, spec.request);
    const repeat = accountWindow(short, i + 1);
    assert.equal(short.to, row.until);
    assert.deepEqual([repeat.from, repeat.net, repeat.excess, repeat.opening], [spec.from, a.net, a.excess, a.opening]);
  }
  assert.deepEqual(r, copy);
});

test("先固定起点组再剔除。缺日线含基点，停牌单列，空档后仍按原相位，去重不跨空档", () => {
  const r = sample();
  const each = (quality, offset = -1) => rolling(r, { span: 5, quality, offset });
  const a = each("daily");
  assert.deepEqual([a.all.total, a.all.n, a.all.excluded, a.all.covered, a.all.shared], [16, 10, 6, 14, 36]);
  assert.equal(a.rows[5].verdict, "missing");
  assert.equal(a.rows[6].gaps, 0);
  assert.equal(a.rows[7].stops, 1);
  assert.equal(each("ledger").all.n, 16);
  const b = each("active");
  assert.deepEqual([b.all.n, b.all.covered, b.all.shared], [4, 12, 8]);
  const u = each("active", 0);
  assert.deepEqual(
    u.rows.map((x) => x.index),
    [0, 5, 10, 15],
  );
  assert.deepEqual(
    u.rows.map((x) => x.verdict),
    ["missing", "missing", "suspended", "even"],
  );
  assert.equal(u.scope.n, 1);
  assert.equal(u.scope.shared, 0);
  assert.equal(u.scope.rate, 0);
  assert.equal(u.groups[2].rate, null);
  assert.equal(u.groups[2].median, null);
  assert.equal(u.groups[2].worst, null);
  assert.deepEqual(u.groups, b.groups);
  assert.equal(
    u.groups.reduce((sum, x) => sum + x.n, 0),
    b.all.n,
  );
});

function amounts(a, b, end, endBase) {
  const days = Array.from({ length: 6 }, (_, i) => ({
    date: i < 3 ? "2025-12-" + (29 + i) : "2026-01-0" + (i - 2),
    equity: (i < 5 ? a : end) / 100,
    benchmark: (i < 5 ? b : endBase) / 100,
    status: "normal",
  }));
  return { days, benchmark: { days: days.map((d) => ({ ...d, equity: d.benchmark })) } };
}

test("按期末年归属，先比两个账户收益率。净赚不一定跑赢，分母不同也可持平", () => {
  const calc = (...a) => rolling(amounts(...a), { span: 5 });
  const t = calc(2000, 1000, 2150, 1100);
  assert.deepEqual([t.scope.gains, t.scope.ahead, t.scope.behind, t.years[0].year], [1, 0, 1, "2026"]);
  assert.equal(t.scope.median, -2.5);
  assert.equal(calc(2100, 700, 2400, 800).scope.even, 1);
  const tiny = state(amounts(100000001, 100000000, 100000002, 100000001));
  assert.equal(rolling(tiny.result, tiny.rolling).scope.behind, 1);
  assert.match(rollingView(tiny), /−1\.00e-14/);
  assert.equal(calc(0, 1000, 100, 100).rows[0].verdict, "zero");
  assert.equal(calc(1000, 0, 100, 100).scope.rate, null);
  assert.equal(calc(200, 400, 0, 400).scope.median, -100);
});

test("明细跨页、排序、剔除和空集与口径一致。分组导出不受筛选影响，跨组与盲复盘禁用", () => {
  const s = state(sample());
  const all = sheet(s, false);
  assert.equal(all.length, 7);
  const rows = sheet(s, true);
  assert.equal(rows.length, 16);
  assert.equal(rows.at(-1)["纳入"], "否");
  assert.equal(rows.at(-1)["超额(百分点)"], "");
  s.page = 1;
  assert.deepEqual(rows, sheet(s, true));
  s.rolling.outcome = "skip";
  assert.equal(sheet(s, true).length, 6);
  assert.deepEqual(all, sheet(s, false));
  assert.throws(() => rollingSpec(s, "5"), /未纳入/);
  Object.assign(s.rolling, { offset: 1, sort: "low", outcome: "all", year: "2023" });
  const filtered = sheet(s, true);
  assert.ok(filtered.every((r) => r["起点错开(日)"] === "1"));
  assert.equal(filtered.at(-1)["纳入"], "否");
  assert.throws(() => rollingSpec(s, "10"));
  s.rolling.outcome = "behind";
  assert.equal(sheet(s, true).length, 0);
  s.blind = true;
  assert.throws(() => rollingView(s));
  assert.throws(() => rollingSpec(s, "11"));
  assert.throws(() => rollingCSV(s, true));
});

test("尾窗不足不缩期。基准不齐、账面损坏和非法口径都中止", () => {
  const r = replay(make(5));
  const s = state(r);
  assert.match(rollingView(s), /还没有完整区间/);
  assert.equal(rolling(r, s.rolling).scope.rate, null);
  for (const options of [{ span: 0 }, { span: 5, offset: 5 }, { offset: 1.1 }, { quality: "none" }])
    assert.throws(() => rolling(r, options));
  const copy = structuredClone(r);
  copy.days[2].equity = 0.001;
  assert.throws(() => rolling(copy));
  r.benchmark.days[1].date = r.days[0].date;
  assert.throws(() => rolling(r));
});
