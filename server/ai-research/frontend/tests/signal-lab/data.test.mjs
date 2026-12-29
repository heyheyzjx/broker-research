import test from "node:test";
import assert from "node:assert/strict";
import { code, make, div, frame, quote, cond, strategy, replay, approx } from "./fixture.mjs";
import { historyId, inspectValue, manifest, normalize, tape } from "../../assets/signal-lab/engine/data.js";
import { cutAt, timeOf } from "../../assets/signal-lab/engine/common.js";
import { csv, csvRows, fromCSV, parseCSV, tableCSV } from "../../assets/signal-lab/engine/csv.js";
import { demonstration } from "../../assets/signal-lab/engine/demo.js";
import { model } from "../../assets/signal-lab/engine/policy.js";
test("BOM, escaped quotes, Chinese columns, leading zeros and formula-safe spreadsheet text", () => {
  const data = csv(
    ["代码", "名称"],
    [
      ["0012", 'A, "B"'],
      ["ABC", "=1+1"],
    ],
  );
  assert.deepEqual(parseCSV(data, "instruments"), [
    { code: "0012", name: 'A, "B"' },
    { code: "ABC", name: "'=1+1" },
  ]);
  assert.deepEqual(csvRows('a,b\n"one\nline",2\n'), [
    ["a", "b"],
    ["one\nline", "2"],
  ]);
  for (const raw of ['a,b\n"one,2', 'a,b\n"abc"z,2', 'a,b\na"bc,2']) assert.throws(() => csvRows(raw));
  assert.throws(() => parseCSV("日期,交易日", "calendar"), /重复/);
  assert.throws(() => parseCSV("日期,复权价", "bars"), /复权价/);
  assert.throws(() => parseCSV("日期,开盘", "bars"), /缺少/);
});
test("demo five-table round trip is deterministic across row order", () => {
  const d = normalize(demonstration(300));
  const files = Object.fromEntries(
    ["calendar", "bars", "dividends", "instruments", "factors"].map((k) => [k, tableCSV(d, k)]),
  );
  const q = normalize(fromCSV(files, { unadjusted: true, source: d.source, simulated: true }));
  assert.deepEqual({ ...q, warnings: d.warnings }, d);
  assert.deepEqual(normalize({ ...d, bars: [...d.bars].reverse() }), d);
  assert.equal(manifest(q).summaries[1].sessions, 300);
  assert.throws(() => fromCSV(files, {}), /未复权/);
});
test("a single original daily CSV flags unverified assumptions", () => {
  const bars = "交易日期,开盘价,最高价,最低价,收盘价,成交量\n2025-02-12,2.1,2.2,2,2,332";
  const d = normalize(fromCSV({ bars }, { unadjusted: true, code: "001006", name: "A" }));
  assert.equal(d.bars[0].code, "001006");
  assert.ok(d.warnings.length >= 5);
  assert.equal(d.bars[0].published_at, cutAt("2025-02-12", "15:30"));
  assert.throws(() => normalize({ ...d, price: "adjusted" }), /未复权/);
});
test("rejected samples name the suspect field", () => {
  const bad = [
    [(d) => d.bars.pop(), /缺少交易日/],
    [(d) => d.calendar.push(d.calendar[0]), /重复/],
    [(d) => (d.calendar[0] = "2023-02-29"), /日期/],
    [(d) => (d.bars[1].close = 10.0001), /最小变动/],
    [(d) => (d.bars[1].open = 11), /区间/],
    [(d) => (d.bars[1].low = 0), /应为/],
    [(d) => (d.bars[0].volume = 0), /成交量/],
    [(d) => (d.bars[0].upper = 9), /边界/],
    [(d) => (d.bars[0].status = "suspended"), /停牌/],
    [(d) => (d.bars[0].volume = Infinity), /应为/],
    [(d) => (d.bars[0].published_at = cutAt(d.calendar[0], "12:00")), /15:00/],
    [(d) => (d.bars[0].available_at = cutAt(d.calendar[0], "14:59")), /早于/],
    [(d) => d.bars.push({ ...d.bars[0] }), /重复版本/],
    [(d) => d.bars.push({ ...d.bars[0], revision: 2 }), /修订顺序/],
    [(d) => (d.bars[0].revision = 2), /首个/],
    [(d) => (d.bars[1].code = "ZZ"), /不在标的清单/],
    [
      (d) => {
        div(d);
        div(d);
      },
      /重复/,
    ],
    [(d) => div(d, 2, 1), /到账日/],
    [
      (d) => {
        div(d);
        d.dividends[0].available_at = cutAt(d.calendar[5], "16:00");
      },
      /登记日后/,
    ],
    [
      (d) => {
        div(d);
        d.dividends[0].cash = null;
      },
      /应为/,
    ],
  ];
  for (const [edit, pattern] of bad) {
    const d = make();
    edit(d);
    assert.throws(() => normalize(d), pattern);
  }
});
test("timezones and release timestamps do not depend on browser time", () => {
  assert.equal(timeOf("2025-02-03T20:25Z"), "2025-02-04T04:25:00.000+08:00");
  assert.equal(timeOf("2025-02-04 04:25:00.1"), "2025-02-04T04:25:00.100+08:00");
  assert.throws(() => timeOf("2025-02-03", "value"));
  const d = make();
  div(d);
  d.dividends[0].available_at = cutAt(d.calendar[2], "19:00");
  assert.throws(() => tape(normalize(d), code, "18:00"), /登记日决策/);
  assert.equal(tape(normalize(d), code, "20:00").days[2].register.cash, 0.2);
});
test("later macro releases and older revisions cannot displace newer observations", () => {
  const d = make();
  const f = (obs, value, pub, avail, revision = 1) => ({
    name: "宏观",
    date: d.calendar[obs],
    value,
    revision,
    published_at: cutAt(d.calendar[pub], "11:30"),
    available_at: cutAt(d.calendar[avail], "17:30"),
  });
  d.factors = [f(0, 7, 2, 3), f(0, 9, 4, 4, 2), f(3, 10, 5, 5), f(0, 99, 6, 6, 3)];
  const req = strategy({}, { entry: [cond("宏观", "gt", 8)] });
  const { metrics, states } = frame(d, req);
  assert.deepEqual(
    metrics.slice(0, 7).map((m) => m.values.宏观),
    [null, null, null, 7, 9, 10, 10],
  );
  assert.equal(inspectValue(normalize(d), code, d.calendar[4]).factors[0].revision, 2);
  assert.deepEqual(
    states.slice(0, 6).map((s) => s.qualified),
    [false, false, false, false, true, true],
  );
  assert.throws(() => normalize({ ...d, factors: [f(3, 10, 1, 1)] }), /早于观察/);
});
test("a quote revision can change a later moving average but cannot change yesterday's decision", () => {
  const d = make();
  const r = {
    ...d.bars[1],
    high: 11,
    close: 11,
    revision: 2,
    published_at: cutAt(d.calendar[3], "09:00"),
    available_at: cutAt(d.calendar[3], "10:00"),
  };
  const q = strategy({}, { entry: [cond("avg", "gt", 10)] }, [{ name: "avg", formula: "ma(close,3)" }]);
  const hash = historyId(normalize(d), code, d.calendar[2], "18:00");
  d.bars.push(r);
  const f = frame(d, q);
  assert.equal(historyId(normalize(d), code, d.calendar[2], "18:00"), hash);
  assert.equal(f.metrics[2].values.avg, 10);
  approx(f.metrics[3].values.avg, 31 / 3);
  assert.equal(f.states[2].qualified, false);
  assert.equal(f.states[3].qualified, true);
  const res = replay(d, q);
  assert.equal(res.days[1].close, 10);
  assert.equal(res.orders[0].signal, d.calendar[3]);
});
test("late bars cannot be traded retroactively and unavailable days suspend signals", () => {
  const d = make();
  d.bars[1].available_at = cutAt(d.calendar[2], "09:00");
  const q = strategy({}, {}, [{ name: "avg", formula: "ma(close,2)" }]);
  const r = replay(d, q);
  assert.equal(r.days[1].close, null);
  assert.equal(r.orders[0].status, "unavailable");
  assert.equal(r.days[1].rejection, "unavailable");
  assert.equal(r.days[1].values.avg, null);
  assert.equal(r.days[2].values.avg, 10);
  assert.ok(r.days[2].values.total === 100);
});
