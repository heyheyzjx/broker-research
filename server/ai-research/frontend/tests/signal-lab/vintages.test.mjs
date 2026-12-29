import test from "node:test";
import assert from "node:assert/strict";
import { make, code, quote, div, strategy } from "./fixture.mjs";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { compareRevisions } from "../../assets/signal-lab/engine/vintages.js";
import { cutAt } from "../../assets/signal-lab/engine/common.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { revisionCSV, revisionsView } from "../../assets/signal-lab/ui/vintages.js";

function stage(d, req = strategy()) {
  const w = new Workspace();
  w.stage(d);
  w.load(false);
  w.handle("run", req);
  return w;
}
function report(w, scope = "both") {
  return {
    view: "backtest",
    tab: "sensitivity",
    sensitivity: { kind: "revisions" },
    result: w.result,
    page: 0,
    vintages: { scope, filter: "all", view: "days", data: w.handle("revisions", { scope }) },
  };
}
function rows(s) {
  const [names, ...data] = csvRows(revisionCSV(s));
  assert.equal(names.length, new Set(names).size);
  return data.map((row) => {
    assert.equal(names.length, row.length);
    return Object.fromEntries(row.map((v, i) => [names[i], v]));
  });
}
function factor(d, i, revision, value, available, target = "*") {
  d.factors.push({
    code: target,
    name: "观察",
    date: d.calendar[i],
    revision,
    value,
    published_at: available,
    available_at: available,
  });
}
const above = (left, right) => ({ entry: [{ left, op: "gt", right }] });

test("修订到达用决策截止，含预热、同刻、隔日、同批多版和被更新观察期覆盖的外部指标", () => {
  const d = make(13);
  // No session on the seventh. A revision on that date reaches both accounts on the eighth.
  const holiday = d.calendar.splice(5, 1)[0];
  d.bars.splice(5, 1);
  const at = (i) => cutAt(d.calendar[i], "18:00");
  const late = (i) => at(i).replace(".000+", ".001+");
  factor(d, 0, 1, 0, at(0));
  factor(d, 0, 2, 1, at(1));
  factor(d, 0, 3, 2, late(3));
  factor(d, 3, 1, 0, at(3));
  factor(d, 3, 2, 0, cutAt(holiday, "17:00"));
  factor(d, 3, 3, 7, late(8));
  d.bars.push(
    { ...d.bars[4], revision: 3, available_at: late(4), high: 11, close: 11 },
    { ...d.bars[4], revision: 7, available_at: at(5), high: 12, close: 12 },
    { ...d.bars[4], revision: 8, available_at: late(8), high: 11, close: 11 },
  );
  d.instruments.push({ ...d.instruments[0], code: "OTHER" });
  d.bars.push(...d.bars.map((b) => ({ ...b, code: "OTHER" })));
  d.bars.reverse();
  d.factors.reverse();
  const w = stage(d, { ...strategy(), start: d.calendar[2], end: d.calendar[8] });
  const before = structuredClone(w.result),
    raw = structuredClone(w.lab.data);
  const s = report(w),
    t = s.vintages.data;
  assert.deepEqual(
    t.releases.map((r) => [r.revision, r.day, r.superseded, r.warmup]),
    [
      [2, d.calendar[1], false, true],
      [3, d.calendar[4], true, false],
      [3, d.calendar[5], true, false],
      [2, d.calendar[5], false, false],
      [7, d.calendar[5], false, false],
    ],
  );
  assert.equal(t.unchanged, 1);
  assert.equal(t.superseded, 2);
  assert.equal(t.warmup, 1);
  assert.equal(t.totals.arrivals, 2);
  assert.equal(t.days[3].arrived, 3);
  assert.equal(t.first.values, d.calendar[2]);
  assert.deepEqual(t.releases.at(-1).diff, [
    ["high", 10, 12],
    ["close", 10, 12],
  ]);
  s.vintages.view = "records";
  for (const [filter, n] of Object.entries({ all: 5, bar: 2, factor: 3, warmup: 1, superseded: 2, unchanged: 1 })) {
    s.vintages.filter = filter;
    assert.equal(rows(s).length, n);
  }
  assert.equal(rows(s)[0]["相对首版改动的字段（首版 → 本版）"], "取值相同");
  assert.equal(report(w, "factors").vintages.data.releases.length, 3);
  assert.equal(report(w, "bars").vintages.data.releases.length, 2);
  assert.deepEqual(w.result, before);
  assert.deepEqual(w.lab.data, raw);
});

test("同日修订不能改写模拟开盘，成交在下一交易日确认，观察日的收盘差不等于成交差", () => {
  const d = make(15);
  d.bars.push({
    ...d.bars[2],
    revision: 2,
    open: 11,
    close: 11,
    high: 11,
    available_at: cutAt(d.calendar[2], "18:00"),
  });
  quote(d, 3, 10, 11);
  div(d, 4, 7, 0.02);
  const s = report(stage(d, strategy({ hold: 4, minimum: 5 }, above("close", 10))), "bars");
  const t = s.vintages.data,
    day = t.days[2];
  assert.equal(day.a.open, 10);
  assert.equal(day.b.open, 10);
  assert.equal(day.b.close, 11);
  assert.deepEqual(day.layers, [["entry", false, true]]);
  assert.equal(day.b.order.side, "buy");
  assert(!("status" in day.b.order));
  assert.equal(t.first.review, day.date);
  assert.equal(t.first.decision, day.date);
  assert.equal(t.first.fill, d.calendar[3]);
  assert.equal(t.first.position, d.calendar[3]);
  assert.equal(day.equityDelta, 0);
  assert(day.benchmarkDelta > 0);
  assert.equal(t.days[3].equityDelta, 895);
  const gap = Math.max(...t.days.map((d) => Math.abs(d.equityDelta)));
  assert.equal(t.peakGap.date, t.days.find((d) => Math.abs(d.equityDelta) === gap).date);
  s.page = 1;
  const exportRows = rows(s);
  assert.equal(exportRows.length, 30);
  assert.equal(exportRows[4]["账户"], "首版侧");
  assert.equal(exportRows[4]["到达修订条数"], "");
  assert.equal(exportRows[5]["到达修订条数"], "1");
  assert.equal(exportRows[5]["实际成交不同"], "否");
  assert.equal(exportRows[7]["权益差（正常减首版）"], "895");
  assert.equal(exportRows[7]["实际成交不同"], "是");
  assert.equal(exportRows[7]["成交佣金"], "5");
  for (const key of ["fill", "decision", "order", "layers", "bar", "qualified", "edge", "review", "equity"]) {
    s.vintages.filter = key;
    assert.equal(rows(s).length, t.totals[key] * 2);
  }
});

test("迟到的修订从当前窗口起改变信号。冻结日线、冻结外部指标互相独立", () => {
  const d = make(14);
  const stamp = (i) => cutAt(d.calendar[i], "17:45");
  const correction = { ...d.bars[3], revision: 2, high: 12, close: 12, available_at: stamp(5) };
  d.bars.push(correction);
  factor(d, 1, 1, -1, stamp(1), code);
  factor(d, 1, 2, 1, stamp(7), code);
  const req = strategy({ hold: 2 }, above("均价", 10), [{ name: "均价", formula: "ma(close,3)" }]);
  const w = stage(d, req),
    both = report(w).vintages.data;
  const bars = report(w, "bars").vintages.data,
    factors = report(w, "factors").vintages.data;
  assert.equal(bars.first.qualified, d.calendar[5]);
  assert.equal(bars.first.fill, d.calendar[6]);
  assert.equal(bars.totals.values, 1);
  assert.equal(factors.first.values, d.calendar[7]);
  assert.equal(factors.totals.fill, 0);
  assert.equal(factors.totals.layers, 0);
  assert.equal(both.totals.values, 8);
  assert.equal(both.days[3].b.close, 10);
  assert.equal(both.totals.bar, 0);
  assert.equal(both.totals.fill, bars.totals.fill);
  assert.equal(both.peakGap, null);
  const a = stage(d, { ...req, end: d.calendar[4] });
  const t = report(a).vintages.data;
  assert.deepEqual(t.days, both.days.slice(0, 5));
  assert.equal(t.releases.length, 0);
  assert.equal(t.a.runId, t.b.runId);
});

test("前置外部指标修订改变委托，权益差按分核算且绝对值相等时取最早日", () => {
  const d = make(11);
  const at = (i) => cutAt(d.calendar[i], "17:00");
  factor(d, 1, 1, -1, at(1));
  factor(d, 1, 2, 1, at(2));
  factor(d, 4, 1, 1, at(4));
  const s = report(stage(d, strategy({ feeBps: 3 }, above("观察", 0))));
  const t = s.vintages.data;
  assert.deepEqual(t.peakGap, { date: d.calendar[6], gap: -5.4 });
  assert.equal(t.days[3].equityDelta, -2.7);
  assert.match(revisionsView(s, ""), /绝对差最大日/);
  s.vintages.filter = "values";
  assert.match(rows(s)[1]["指标值（首版侧 → 正常侧）"], /观察 -1 → 1/);
});

test("全期无当日行情的空仓与零星缺线后的期末估值必须分别提示", () => {
  const d = make(10);
  const empty = report(stage(d, strategy({ clock: "15:12" })));
  assert.match(revisionsView(empty, ""), /无法用空仓结果/);
  assert.equal(empty.vintages.data.totals.unavailable, 10);
  d.bars[4].available_at = cutAt(d.calendar[5], "15:59");
  const recovered = report(stage(d));
  assert.match(revisionsView(recovered, ""), /共 1 个交易日.+截止日已收到/);
  recovered.vintages.filter = "unavailable";
  assert.equal(rows(recovered).length, 2);
  assert.equal(rows(recovered)[1]["收盘价"], "");
  d.bars[9].available_at = cutAt(d.calendar[9], "20:00");
  assert.match(revisionsView(report(stage(d)), ""), /共 2 个交易日.+截止日也缺线/);
});

test("盲复盘全程禁用，筛选变更或新账户不能借用旧的对照", () => {
  const d = make(24),
    w = stage(d),
    s = report(w);
  assert.equal(s.vintages.data.totals.values, 0);
  assert.match(revisionsView(s, ""), /没有可见的修订/);
  for (const date of [d.calendar[5], d.calendar.at(-1)]) {
    w.handle("blind", { date });
    assert.throws(() => report(w), /盲复盘/);
    w.handle("back");
  }
  for (const scope of ["*", "constructor", "other"]) assert.throws(() => report(w, scope), /冻结范围/);
  assert.throws(() => w.handle("revisions", { legacy: "on" }), /首版对照/);
  for (const change of [{ dirty: true }, { blind: true }, { tab: "walk" }, { sensitivity: { kind: "timing" } }])
    assert.throws(() => rows({ ...s, ...change }), /重新/);
  s.vintages.filter = "constructor";
  assert.throws(() => rows(s), /范围/);
  s.vintages.filter = "arrival";
  assert.throws(() => rows(s), /范围/);
  s.vintages.filter = "arrivals";
  assert.throws(() => rows(s), /没有记录/);
  s.vintages.filter = "all";
  s.vintages.scope = "bars";
  assert.throws(() => rows(s), /重新/);
  s.vintages.scope = "both";
  s.result = w.handle("run", strategy({ hold: 4 }));
  assert.throws(() => rows(s), /重新/);
  assert.throws(() => compareRevisions(stage(make(10)).lab, s.result), /数据已变化/);
});
