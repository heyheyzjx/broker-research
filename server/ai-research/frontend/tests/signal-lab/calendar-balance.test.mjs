import { test } from "node:test";
import assert from "node:assert/strict";
import { calendarBalance } from "../../assets/signal-lab/engine/calendar-balance.js";
import { cohorts } from "../../assets/signal-lab/engine/cohorts.js";
import { balanceView, balanceCSV } from "../../assets/signal-lab/ui/calendar-balance.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { make, replay } from "./fixture.mjs";

function times(prefix, on, off) {
  return [...on, ...off].map((move, i) => ({
    date: prefix + "-" + String(i + 1).padStart(2, "0"),
    bucket: i < on.length ? "on" : "off",
    status: "mature",
    move,
  }));
}
const first = times("2024-01", [10, 10, 10], [11]);
const second = times("2024-02", [-3], [-2, -2, -2]);

test("两期内的差值全为负，合并样本可反向，统一日历权重后保留期内符号", () => {
  const data = calendarBalance([...first, ...second], { grain: "month" });
  assert.equal(data.pooled, 5.5);
  assert.equal(data.restricted, 5.5);
  assert.equal(data.adjusted, -1);
  assert.equal(data.low, -1);
  assert.equal(data.high, -1);
  assert.deepEqual(
    data.entries.map((x) => x.weight),
    [1, 1],
  );
  assert.equal(calendarBalance([...first, ...second]).adjusted, 5.5);
});

test("两组次数门槛改变可比样本，较小组次数加权保留另一组全部观察", () => {
  const third = times("2024-07", [2, 3, 7], [1, 3]);
  const fourth = times("2024-10", [90], []);
  const source = [...first, ...second, ...third, ...fourth];
  const d = calendarBalance(source, { grain: "month", weighting: "smaller" });
  assert.equal(d.common.on, 7);
  assert.equal(d.common.off, 6);
  assert.equal(d.all.on, 8);
  assert.equal(d.mass, 4);
  assert.equal(d.adjusted, 0.5);
  assert.deepEqual(
    d.entries.map((e) => e.without),
    [1, 1, -1, null],
  );
  assert.equal(d.entries.at(-1).reason, "缺未触发组");
  assert.equal(d.entries.at(-1).gap, null);
  assert.ok(Math.abs(d.restricted - (39 / 7 - 9 / 6)) < 1e-6);
  const blocked = calendarBalance(source, { grain: "month", minimum: 3 });
  assert.equal(blocked.eligible, 0);
  assert.equal(blocked.restricted, null);
  assert.equal(blocked.adjusted, null);
  assert.equal(blocked.entries[1].gap, -1);
  assert.equal(blocked.entries[1].weight, 0);
});

test("跨年观察按复核日分组，未满期、不可买、无法判断和缺行情保留原位置", () => {
  const rows = [
    ...times("2023-12", [0], [0]),
    ...["unknown", "immature", "blocked", "missing"].map((status, i) => ({
      date: "2024-01-0" + (i + 1),
      bucket: i ? "off" : "unknown",
      move: null,
      status,
    })),
  ];
  rows[1].until = "2024-01-02";
  const r = calendarBalance(rows);
  assert.equal(r.adjusted, 0);
  assert.equal(r.low, null);
  assert.equal(r.high, null);
  assert.deepEqual(
    r.entries.map((e) => [e.key, e.rows.length, e.without]),
    [
      ["2023-Q4", 2, null],
      ["2024-Q1", 4, null],
    ],
  );
  assert.equal(r.entries[1].reason, "无有效样本");
  assert.equal(calendarBalance([]).pooled, null);
});

test("逐期剔除按余下样本重算，不让大值淹没其他时段", () => {
  const data = calendarBalance(
    [...times("2022-11", [1], [0]), ...times("2022-12", [1e18], [0]), ...times("2023-01", [3], [0])],
    { grain: "month" },
  );
  assert.equal(data.entries[1].without, 2);
});

test("拒绝无效时间、重复复核、伪造收益和非法时期参数", () => {
  for (const rows of [
    [...first, ...first],
    [...first].reverse(),
    [{ ...first[0], date: "2024-02-30" }],
    [{ ...first[0], bucket: "unknown" }],
    [{ ...first[0], move: Infinity }],
    [{ ...first[0], status: "missing" }],
  ]) {
    assert.throws(() => calendarBalance(rows));
  }
  for (const options of [{ grain: "day" }, { weighting: "on" }, { minimum: 0 }, { minimum: 2 }, { minimum: "1" }]) {
    assert.throws(() => calendarBalance(first, options));
  }
});

test("同一信号与取样起点沿用日历，列表选中月份不改变全量导出，盲复盘拒绝读取", () => {
  const result = replay(make(240));
  const cohort = { mode: "all", horizon: 5, phase: 0, filter: "off", year: "1998" };
  const state = {
    result,
    cohort,
    balance: { minimum: 1, grain: "month", weighting: "equal", selected: "" },
    view: "study",
    tab: "cohorts",
  };
  const r = cohorts(result, cohort);
  const d = calendarBalance(r.rows, state.balance);
  assert.equal(d.pooled, r.overall.diff);
  assert.match(balanceView(state, r, "", ""), /同期加权差/);
  const days = balanceCSV(state, true);
  const parsed = csvRows(days);
  assert.equal(parsed.length, r.rows.length + 1);
  assert.equal(csvRows(balanceCSV(state, false)).length, d.entries.length + 1);
  state.balance.selected = d.entries[0].key;
  assert.match(balanceView(state, r, "", ""), /本期复核日/);
  assert.equal(balanceCSV(state, true), days);
  assert.throws(() => balanceCSV({ ...state, blind: true }, true));
  assert.throws(() => balanceCSV({ ...state, tab: "other" }, false));
  assert.throws(() => balanceCSV({ ...state, balance: { ...state.balance, selected: "2099-12" } }, true));
});
