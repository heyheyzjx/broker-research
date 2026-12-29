import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, replay, div, strategy, cond } from "./fixture.mjs";
import { compareDecisions, focus, bands } from "../../assets/signal-lab/engine/decisions.js";
import { noteOutcomes } from "../../assets/signal-lab/engine/analytics.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { decisionsCSV, decisionsView } from "../../assets/signal-lab/ui/decisions.js";
import { journalTable } from "../../assets/signal-lab/ui/journal.js";

const options = { horizon: 1, mode: "blind", view: "compare" };
const note = (day, action = "watch", confidence = 80, mode = "blind", review = "") => ({
  date: day.date,
  action,
  confidence,
  mode,
  thesis: "do-not-leak",
  review,
});

test("按判断日意图比较，次日买单超限价、卖单停牌不改变当时分组", () => {
  const raw = make(12);
  quote(raw, 1, 11);
  quote(raw, 4, 10, 10, { volume: 0, status: "suspended" });
  const r = replay(raw);
  const notes = [
    note(r.days[0], "buy"),
    note(r.days[1], "sell"),
    note(r.days[2], "hold"),
    note(r.days[3], "hold"),
    note(r.days[4], "avoid"),
    note(r.days[5]),
    note(r.days.at(-1), "avoid"),
  ];
  const outcome = compareDecisions(r.days, [...notes].reverse(), options);
  const sorted = [...outcome.visible].reverse();
  assert.deepEqual(
    sorted.map((x) => x.pair),
    ["bothIn", "reduce", "bothIn", "add", "bothOut", "watch", "reduce"],
  );
  assert.deepEqual(
    sorted.map((x) => x.actual),
    [false, true, true, true, false, true, null],
  );
  assert.deepEqual(
    sorted.map((x) => x.reached),
    [false, true, true, false, true, true, null],
  );
  assert.deepEqual(
    sorted.map((x) => x.pending),
    [false, true, false, false, false, false, false],
  );
  assert.equal(sorted[3].status, "blocked");
  assert.equal(outcome.counts.missed, 2);
  assert.equal(outcome.counts.awaiting, 1);
  assert.equal(outcome.different.total, 3);
  assert.equal(outcome.different.included, 1);
  assert.equal(outcome.different.missed, 1);
  assert.equal(outcome.different.awaiting, 1);
  assert.equal(outcome.different.pending, 1);
  assert.equal(compareDecisions(r.days, notes, options, "pending").visible[0].date, r.days[1].date);
  assert.equal(compareDecisions(r.days, notes, options, "missed").visible.length, 2);
  assert.equal(sorted[4].decision, "sell");
  assert.equal(r.days[5].decision, "buy"); // A new order on the same execution date is not a position.
});

test("所有方向按标的含息涨跌，观察不计入分歧，事后笔记另算", () => {
  const raw = make(12);
  div(raw, 2, 5, 0.5);
  quote(raw, 5, 10, 9.5);
  quote(raw, 7, 10, 9);
  quote(raw, 8, 10, 9);
  const { days } = replay(raw, strategy({}, { entry: [cond("close", "gt", 999)] }));
  const notes = [
    note(days[0], "avoid"),
    note(days[1], "hold"),
    note(days[2], "buy"),
    note(days[3], "buy", 80, "blind", "saved privately"),
    note(days[4]),
    note(days[5], "sell", 25, "review"),
  ];
  const report = compareDecisions(days, notes, { ...options, horizon: 5, separate: false });
  assert.deepEqual(
    report.visible.map((r) => r.move),
    [0, -10, -10, 5, 0],
  );
  assert.deepEqual(
    report.visible.map((r) => r.pair),
    ["watch", "add", "add", "add", "bothOut"],
  );
  assert.equal(report.different.mean, -5);
  assert.equal(report.different.median, -10);
  assert.equal(report.different.pending, 2);
  assert.equal(report.counts.down, 2);
  assert.equal(report.counts.flat, 2);
  assert.equal(report.counts.up, 1);
  assert.equal(compareDecisions(days, notes, { ...options, mode: "review" }).counts.total, 1);
});

test("先排除重叠再按信心和分歧筛选，边界不取整，零涨跌和无样本分开", () => {
  const { days } = replay(make(18));
  const notes = [
    note(days[0], "watch", 49.99),
    note(days[1], "sell", 80),
    note(days[5], "buy", 50),
    note(days[7], "sell", 79.999),
    note(days[10], "buy", 100),
    note(days[16], "sell", 0),
  ];
  const base = { ...options, horizon: 5 };
  const high = compareDecisions(days, notes, { ...base, band: "high" });
  assert.deepEqual(
    high.visible.map((x) => x.status),
    ["mature", "overlap"],
  );
  assert.equal(high.counts.total, 2);
  assert.equal(high.counts.included, 1);
  assert.equal(high.counts.mean, 0);
  assert.equal(high.different.mean, null);
  assert.equal(high.different.total, 1);
  assert.equal(high.different.pending, 0);
  assert.equal(compareDecisions(days, notes, { ...base, band: "high", separate: false }).different.pending, 1);
  for (const band of ["low", "mid", "high"])
    assert.equal(compareDecisions(days, notes, { ...base, band }).counts.total, 2);
  assert.equal(compareDecisions(days, notes, { ...base, band: "mid" }, "watch").visible.length, 0);
});

test("导出每页所有命中，复核与空值保持原口径，盲复盘拒绝读取", () => {
  const result = replay(make(46));
  const notes = result.days.map((d, i) =>
    note(d, ["buy", "hold", "watch", "sell", "avoid"][i % 5], i * 2, "blind", i % 4 === 0 ? "private-review" : ""),
  );
  const s = {
    result,
    notes,
    filter: "",
    tab: "outcomes",
    outcomes: options,
    index: 30,
    page: 1,
    info: { simulated: true },
  };
  assert.match(journalTable(s), /判断与策略对照/);
  const text = decisionsCSV(s);
  assert.doesNotMatch(text, /private-review|do-not-leak/);
  const [header, ...rows] = csvRows(text);
  assert.equal(rows.length, 46);
  assert.ok(rows.every((r) => r.length === header.length));
  assert.equal(rows[0][header.indexOf("次日实际仓位")], "");
  assert.equal(rows[0][header.indexOf("次日是否达到策略目标")], "尚无次日");
  assert.equal(rows.at(-1)[header.indexOf("标的含息涨跌(%)")], "0");
  assert.equal(rows.at(-1)[header.indexOf("信心(%)")], "0");
  for (const filter of Object.keys(focus)) {
    s.filter = filter;
    const [, ...output] = csvRows(decisionsCSV(s));
    const target = compareDecisions(result.days, notes, options, filter).visible;
    assert.deepEqual(
      output.map((row) => row[header.indexOf("判断日")]),
      target.map((r) => r.date),
    );
  }
  s.blind = true;
  for (const fn of [decisionsView, decisionsCSV, journalTable]) assert.throws(() => fn(s), /结束盲复盘/);
});

test("全窗口与旧判断复核严格对齐，各分组守恒，非法输入拒绝", () => {
  const { days } = replay(make(87));
  const notes = days.map((d, i) => note(d, ["hold", "sell", "watch"][i % 3], i % 2 === 0 ? 80 : 0));
  const snapshot = JSON.stringify([days, notes]);
  for (const horizon of [1, 5, 10, 20, 60])
    for (const separate of [true, false]) {
      const options = { horizon, separate };
      const expected = noteOutcomes(days, notes, options);
      for (const band of Object.keys(bands)) {
        const report = compareDecisions(days, notes, { ...options, band });
        for (const x of report.visible) {
          const source = expected.rows.find((r) => r.date === x.date);
          assert.equal(x.status, source.status);
          assert.equal(x.move, source.move);
        }
        for (const key of ["total", "included", "missed", "awaiting", "pending", "up", "flat", "down"])
          assert.equal(
            report.groups.reduce((n, g) => n + g[key], 0),
            report.counts[key],
          );
        assert.equal(report.counts.up + report.counts.down + report.counts.flat, report.counts.included);
      }
    }
  assert.equal(JSON.stringify([days, notes]), snapshot);
  assert.throws(() => compareDecisions(days, notes, { band: "?" }));
  assert.throws(() => compareDecisions(days, notes, {}, "unknown"));
  assert.throws(() => compareDecisions(days, [note(days[0], "watch", -1)]));
  assert.throws(() => compareDecisions(days, [note(days[0], "other")]));
  assert.throws(() => compareDecisions([days[0], { ...days[1], qty: null }], [notes[0]]));
  assert.throws(() => compareDecisions([{ ...days[0], decision: "?" }], [notes[0]]));
});
