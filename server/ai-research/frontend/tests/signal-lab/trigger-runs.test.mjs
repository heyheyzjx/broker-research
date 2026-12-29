import { test } from "node:test";
import assert from "node:assert/strict";
import { cohorts } from "../../assets/signal-lab/engine/cohorts.js";
import { triggerRuns } from "../../assets/signal-lab/engine/trigger-runs.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { cohortView } from "../../assets/signal-lab/ui/cohorts.js";
import { runCSV } from "../../assets/signal-lab/ui/trigger-runs.js";
import { make, replay, strategy, cond } from "./fixture.mjs";

function state(verdicts, values = []) {
  const days = Array.from(verdicts + "-", (letter, i) => {
    const pass = letter === "?" ? null : letter === "+";
    return {
      date: new Date(Date.UTC(2024, 11, 29 + i)).toISOString().slice(0, 10),
      review: i < verdicts.length,
      status: "normal",
      tradedOpen: 100,
      canBuy: true,
      close: 100 + (values[i - 1] || 0),
      values: { cash_div: 0 },
      rejection: pass ? null : "entry",
      checks: {
        regime: { pass: true },
        entry: { pass },
        confirm: { pass: true },
        veto: { pass: false },
        exit: { pass: false },
      },
    };
  });
  return {
    view: "study",
    tab: "cohorts",
    runs: { kind: "all" },
    cohort: { horizon: 1, mode: "all", phase: 0 },
    result: {
      days,
      request: { settings: { interval: 1 } },
      stamp: { runId: "sample-run", ruleId: "rule", dataId: "data", simulated: true },
      code: "sample",
      to: days.at(-1).date,
    },
  };
}

test("完整复核序列先定组，起点不明、跨年与未纳入窗口不能把下次触发抬成首次", () => {
  const s = state("++?-++?+++-+");
  const days = s.result.days;
  days[5].canBuy = false;
  days[9].tradedOpen = null;
  days.pop();
  const saved = structuredClone(s);
  const r = triggerRuns(s.result, s.cohort);
  assert.deepEqual(
    r.rows.map((x) => x.kind),
    ["edge", "repeat", "unknown", "off", "first", "repeat", "unknown", "edge", "repeat", "repeat", "off", "first"],
  );
  assert.deepEqual(
    r.rows.map((x) => x.length),
    [1, 2, 0, 0, 1, 2, 0, 1, 2, 3, 0, 1],
  );
  assert.equal(r.rows[5].firstSeen, days[4].date);
  assert.ok(r.rows[5].confirmed);
  assert.equal(r.rows[9].firstSeen, days[7].date);
  assert.equal(r.rows[9].confirmed, false);
  assert.equal(r.groups.first.blocked, 1);
  assert.equal(r.groups.first.immature, 1);
  assert.equal(r.groups.first.gap, null);
  assert.equal(r.groups.repeat.missing, 1);
  assert.equal(r.groups.unknown.unknown, 2);
  assert.equal(r.groups.on.n, r.groups.edge.n + r.groups.first.n + r.groups.repeat.n);
  for (const g of Object.values(r.groups)) assert.equal(g.total, g.n + g.blocked + g.missing + g.immature + g.unknown);
  assert.deepEqual(s, saved);
  const full = triggerRuns(s.result, { horizon: 5 });
  for (let phase = 1; phase <= 5; phase++) {
    const subset = triggerRuns(s.result, { phase, horizon: 5 });
    assert.deepEqual(
      subset.rows,
      full.rows.filter((row) => row.phase === phase),
    );
  }
  assert.throws(() => triggerRuns(s.result, { horizon: 1, phase: 2 }));
});

test("首次与全部方向可相反，差值从两侧未舍入均值计算，缺对照不补零", () => {
  const s = state("-+++-+", [0, -2, 8, 6, 0, -2]);
  const { groups, repeatShare } = triggerRuns(s.result, s.cohort);
  assert.equal(groups.on.gap, 2.5);
  assert.equal(groups.first.gap, -2);
  assert.equal(groups.repeat.gap, 7);
  assert.equal(groups.repeat.median, 7);
  assert.equal(groups.repeat.winRate, 100);
  assert.equal(repeatShare, 50);
  assert.match(cohortView(s), /方向反转/);
  const raw = state("-+-+-+", [0, 0.000001, 0, 0.000001, 0.000001, 0]);
  assert.equal(triggerRuns(raw.result, raw.cohort).groups.first.gap, 0);
  for (const verdict of ["++", "??", "--", ""]) {
    const s = state(verdict);
    const r = triggerRuns(s.result, s.cohort);
    assert.equal(r.groups.first.gap, null);
    assert.equal(r.groups.on.gap, null);
    if (!r.groups.on.n) assert.equal(r.repeatShare, null);
    assert.doesNotMatch(cohortView(s), /NaN|undefined|Infinity/);
  }
});

test("复核阶段先后独立于成交和未来，截短重放只改变当时看不到的涨跌结果", () => {
  const s = state("-++++-++");
  s.result.days[2].checks.confirm.pass = null;
  const all = triggerRuns(s.result, s.cohort);
  const raw = triggerRuns(s.result, { ...s.cohort, mode: "raw" });
  assert.equal(all.rows[3].kind, "edge");
  assert.equal(raw.rows[3].kind, "repeat");
  const identity = ({ date, kind, firstSeen, previous, prior, confirmed, length }) => ({
    date,
    kind,
    firstSeen,
    previous,
    prior,
    confirmed,
    length,
  });
  for (let i = 1; i <= all.rows.length; i++) {
    const r = triggerRuns({ ...s.result, days: s.result.days.slice(0, i) }, s.cohort);
    assert.deepEqual(r.rows.map(identity), all.rows.slice(0, i).map(identity));
  }
});

test("重放真实复核节奏，全部触发与原对照一致，分页筛选不改汇总，盲复盘不可读取", () => {
  const s = state("");
  s.result = replay(make(95), strategy({ interval: 2 }, { entry: [cond("close", "gt", 8)] }));
  s.cohort.horizon = 5;
  for (const phase of [0, 1, 2, 3]) {
    s.cohort.phase = phase;
    const base = cohorts(s.result, s.cohort);
    const r = triggerRuns(s.result, s.cohort);
    assert.equal(r.groups.on.gap, base.overall.diff);
    for (const key of ["n", "mean", "median", "winRate"]) {
      assert.equal(r.groups.on[key], base.overall.on[key]);
      assert.equal(r.groups.off[key], base.overall.off[key]);
    }
    assert.deepEqual(
      r.rows.map((x) => x.date),
      base.rows.map((x) => x.date),
    );
  }
  s.cohort.phase = 0;
  s.page = 1;
  const saved = runCSV(s, false);
  s.runs.kind = "repeat";
  const [head, ...rows] = csvRows(runCSV(s, true));
  assert.ok(rows.length > 12);
  for (const row of rows) {
    assert.equal(row.length, head.length);
    assert.equal(row[head.indexOf("分组")], "连续触发");
    assert.equal(row[head.indexOf("上次判断")], "触发");
    assert.equal(row[head.indexOf("研究编号")], s.result.stamp.runId);
  }
  assert.equal(runCSV(s, false), saved);
  for (const override of [
    { blind: true },
    { view: "review" },
    { tab: "events" },
    { balance: {} },
    { runs: { kind: "__proto__" } },
  ]) {
    const other = { ...s, ...override };
    assert.throws(() => cohortView(other));
    for (const mode of [true, false]) assert.throws(() => runCSV(other, mode));
  }
});

test("分项按全部纳入触发作分母，连续与起点不明的作用可相互抵消", () => {
  const s = state("++-++-+", [10, -1, 1, 2, -5, 1, 2]);
  const r = triggerRuns(s.result, s.cohort);
  assert.deepEqual(r.change, { on: -0.4, repeat: -2, edge: 1.6 });
  const [fields, ...lines] = csvRows(runCSV(s, false));
  assert.deepEqual(
    lines.map((r) => r[fields.indexOf("相对首次的变化或分项(百分点)")]),
    ["-0.4", "", "-2", "1.6", "", ""],
  );
  const noEdge = state("-++", [1, 3, 1]);
  assert.deepEqual(triggerRuns(noEdge.result, noEdge.cohort).change, { on: -1, repeat: -1, edge: null });
  const noFirst = state("++-", [1, 3, 1]);
  assert.deepEqual(triggerRuns(noFirst.result, noFirst.cohort).change, { on: null, repeat: null, edge: null });
});
