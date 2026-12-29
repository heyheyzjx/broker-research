import { test } from "node:test";
import assert from "node:assert/strict";
import { cohorts, horizons } from "../../assets/signal-lab/engine/cohorts.js";
import { study } from "../../assets/signal-lab/engine/analytics.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { cohortView, cohortCSV } from "../../assets/signal-lab/ui/cohorts.js";
import { make, quote, replay, strategy, cond, div } from "./fixture.mjs";

function account(values, first = "2024-01-01") {
  const days = [...values, 0].map((v, i) => ({
    date: new Date(Date.parse(first) + 86400000 * i).toISOString().slice(0, 10),
    review: i < values.length,
    status: "normal",
    canBuy: true,
    tradedOpen: 100,
    close: 100 + (values[i - 1] ?? 0),
    values: { cash_div: 0 },
    qualified: !(i % 2),
    rejection: i % 2 ? "entry" : null,
    checks: {
      regime: { pass: true },
      entry: { pass: !(i % 2) },
      confirm: { pass: true },
      veto: { pass: false },
      exit: { pass: false },
    },
  }));
  return { days, request: { settings: { interval: 1 } } };
}

test("无法判断的复核日及观察失败不进入任一组，否决和退出保留其原因", () => {
  const r = account([3, 4, 8, 9, 7, 6, 0, 2, 0, 5]);
  const d = r.days;
  d[0].checks.confirm.pass = null;
  d[1].checks.veto.pass = null;
  d[2].status = "suspended";
  d[3].status = "unavailable";
  d[5].canBuy = false;
  d[6].tradedOpen = null;
  d[7].checks.entry.pass = true;
  d[7].checks.exit.pass = true;
  d[7].rejection = "exit";
  d[9].checks.entry.pass = true;
  d[9].checks.veto.pass = true;
  d[9].rejection = "veto";
  const saved = structuredClone(r);
  const c = cohorts(r, { horizon: 1 });
  assert.deepEqual(c.overall.counts, { unknown: 4, missing: 1, blocked: 1, immature: 0 });
  assert.equal(c.rows.length, 10);
  assert.deepEqual(
    c.rows.slice(0, 4).map((x) => x.reason),
    ["confirm", "veto", "suspended", "unavailable"],
  );
  assert.ok(c.rows.slice(0, 6).every((r) => r.move == null));
  assert.deepEqual(c.overall.on, { n: 2, mean: 0, median: 0, winRate: 0 });
  assert.deepEqual(c.overall.off, { n: 2, mean: 3.5, median: 3.5, winRate: 100 });
  assert.equal(c.overall.diff, -3.5);
  const raw = cohorts(r, { horizon: 1, mode: "raw" });
  assert.equal(raw.overall.counts.unknown, 2);
  assert.equal(raw.rows[0].bucket, "on");
  assert.equal(raw.rows[7].bucket, "on");
  assert.equal(raw.rows[9].bucket, "on");
  assert.deepEqual(r, saved);
});

test("复核年按信号日归属，各年等权避免单边年份补零", () => {
  const r = account([6, 2, 4, -1, 3, 8, 100], "2023-12-29");
  const c = cohorts(r, { horizon: 1 });
  assert.deepEqual(
    c.years.map((x) => [x.year, x.diff]),
    [
      ["2023", 3],
      ["2024", 48],
    ],
  );
  assert.equal(c.rows[2].until, "2024-01-01");
  assert.equal(c.equalYears, 25.5);
  assert.equal(c.common, 2);
  assert.notEqual(c.equalYears, c.overall.diff);
  const lone = cohorts(account([10, 6], "2023-12-31"), { horizon: 1 });
  assert.equal(lone.overall.diff, 4);
  assert.equal(lone.common, 0);
  assert.equal(lone.equalYears, null);
  assert.equal(lone.years[0].off.mean, null);
  assert.equal(lone.years[1].diff, null);
});

test("剔除缺失、不可买与未到期的日期时不起补位作用，各起点内日期窗口不重叠", () => {
  const r = account(Array.from({ length: 63 }, (_, i) => (i % 4) - 1));
  r.request.settings.interval = 3;
  for (const [i, d] of r.days.entries()) d.review = i % 3 === 2;
  r.days[2].checks.entry.pass = null;
  r.days[6].canBuy = false;
  const c = cohorts(r, { horizon: 10 });
  assert.equal(c.stride, 4);
  assert.deepEqual(
    c.rows.slice(0, 5).map((x) => [x.phase, x.status]),
    [
      [1, "unknown"],
      [2, "blocked"],
      [3, "mature"],
      [4, "mature"],
      [1, "mature"],
    ],
  );
  for (const h of horizons) {
    const a = cohorts(r, { horizon: h });
    const partition = [];
    for (const p of a.phases) {
      const sel = cohorts(r, { horizon: h, phase: String(p.phase) });
      partition.push(...sel.rows);
      assert.equal(sel.rows.length, p.total);
      const accepted = sel.rows.filter((x) => x.status === "mature");
      for (let i = 1; i < accepted.length; i++) assert.ok(accepted[i].start > accepted[i - 1].until);
    }
    assert.deepEqual(
      partition.sort((x, y) => x.date.localeCompare(y.date)),
      a.rows,
    );
    assert.deepEqual(cohorts(r, { phase: "0", horizon: String(h) }), a);
  }
  assert.throws(() => cohorts(r, { horizon: 10, phase: 5 }));
  assert.throws(() => cohorts(r, { horizon: 2 }));
  assert.throws(() => cohorts(r, { mode: "edge" }));
  r.days[5].review = false;
  assert.throws(() => cohorts(r), /间隔不一致/);
});

test("与原持有期研究逐日核对，次日除息不享受，之后按除息日计入", () => {
  const raw = make(65);
  div(raw, 1, 5, 0.1);
  div(raw, 3, 8, 0.2);
  for (let i = 12; i < 60; i += 2) quote(raw, i, 10, 9);
  const r = replay(raw, strategy({ offset: 0, interval: 1 }, { entry: [cond("close", "gt", 9)] }));
  const c = cohorts(r, { horizon: 5 });
  assert.deepEqual(
    c.rows.slice(0, 4).map((x) => x.move),
    [3, 2, 2, 0],
  );
  for (const h of horizons) {
    const control = cohorts(r, { horizon: h });
    const e = study(r.days, { horizons: [h], focus: h, separate: false });
    assert.deepEqual(
      control.rows.filter((x) => x.bucket === "on").map((x) => [x.date, x.status, x.move]),
      e.points.map((x) => [x.date, x.status, x.move ?? null]),
    );
    assert.equal(control.overall.on.n + control.overall.off.n, e.rows[0].baseline.n);
    assert.equal(control.overall.on.mean, e.rows[0].mean);
  }
});

test("截止日、未知、空样本与单边样本不产生虚构差异", () => {
  const r = account([5, 1, 4, 7, 2, 8, 3, 4]);
  const full = cohorts(r, { horizon: 5 });
  r.days = r.days.slice(0, 6);
  const cut = cohorts(r, { horizon: 5 });
  assert.deepEqual(cut.rows[0], full.rows[0]);
  assert.deepEqual(
    cut.rows.map((x) => x.phase),
    full.rows.slice(0, 6).map((x) => x.phase),
  );
  assert.equal(cut.overall.counts.immature, 5);
  assert.equal(cut.overall.diff, null);
  assert.ok(cut.rows.slice(1).every((x) => x.move == null && x.until == null));
  for (const d of r.days) d.review = false;
  const empty = cohorts(r);
  assert.equal(empty.overall.total, 0);
  assert.equal(empty.overall.diff, null);
  assert.equal(empty.equalYears, null);
});

test("明细导出覆盖全页且不影响汇总，盲复盘无法显示或导出未来结果", () => {
  const raw = make(72);
  for (let i = 0; i < 70; i += 2) quote(raw, i, 10, 9);
  const result = replay(raw, strategy({ interval: 1 }, { entry: [cond("close", "gt", 9)] }));
  const s = { result, page: 1, cohort: { mode: "raw", horizon: 5, phase: 0, year: "", filter: "all" } };
  const all = cohortCSV(s, false);
  s.cohort.filter = "off";
  const [columns, ...records] = csvRows(cohortCSV(s, true));
  assert.equal(records.length, 34);
  assert.ok(
    records.every(
      (row) =>
        row.length === columns.length &&
        row[columns.indexOf("信号")] === "未触发" &&
        row[columns.indexOf("研究编号")] === result.stamp.runId &&
        row[columns.indexOf("观察状态")] === "已纳入",
    ),
  );
  assert.equal(cohortCSV(s, false), all);
  assert.match(cohortView(s), /复核日明细/);
  s.blind = true;
  assert.throws(() => cohortView(s), /盲复盘/);
  for (const detail of [true, false]) assert.throws(() => cohortCSV(s, detail), /盲复盘/);
});

test("无样本、只缺一组和年度可比性在图表与汇总文件中口径一致", () => {
  for (const [entry, h, expected] of [
    [true, 20, "无样本"],
    [true, 1, "缺未触发组"],
    [false, 1, "缺触发组"],
  ]) {
    const s = {
      result: replay(make(7), strategy({}, { entry: [cond("close", "gt", entry ? 8 : 11)] })),
      cohort: { mode: "raw", horizon: h, filter: "all", year: "", phase: 0 },
    };
    const [header, full, year] = csvRows(cohortCSV(s, false));
    assert.equal(full[header.indexOf("样本情况")], expected);
    assert.equal(year[header.indexOf("样本情况")], expected);
    assert.equal(full[header.indexOf("可比年数")], "0");
    assert.equal(full[header.indexOf("各年等权差(百分点)")], "");
    assert.match(cohortView(s), new RegExp('class="cohort-gap">' + expected + "<"));
  }
});
