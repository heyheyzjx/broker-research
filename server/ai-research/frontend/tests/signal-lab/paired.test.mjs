import test from "node:test";
import assert from "node:assert/strict";
import { matchedCSV, matchChange } from "../../assets/signal-lab/ui/matched.js";
import { code, make, quote, div, strategy, replay, cond } from "./fixture.mjs";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { pairedCSV, pairedView } from "../../assets/signal-lab/ui/paired.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";

const other = "000Y";
function both(source, second, start = 0, last = source.calendar.length - 1) {
  const r = structuredClone(source);
  r.instruments.push({ ...second.instruments[0], code: other, start: r.calendar[start], end: r.calendar[last] });
  r.bars.push(...second.bars.slice(start, last + 1).map((bar) => ({ ...bar, code: other })));
  return r;
}

function compare(data, req = strategy()) {
  const w = new Workspace();
  w.stage(data);
  w.load(false);
  const result = w.handle("run", req),
    copy = structuredClone(result);
  const scanned = w.handle("scan");
  const args = { code: other, runId: result.stamp.runId };
  const pair = w.handle("paired", args);
  assert.equal(w.result, result);
  assert.equal(w.full, result);
  assert.deepEqual(result, copy);
  assert.deepEqual(w.handle("scan"), scanned);
  const s = { result, view: "study", tab: "scan", paired: { data: pair, filter: "review" } };
  return { w, pair, s, args };
}

test("同区间独立开账，保留预热，不拿第一列原持仓或复核相位续接", () => {
  const src = make(),
    raw = both(src, src, 4, 12);
  const req = strategy({ interval: 3, offset: 1, hold: 11 });
  const { w, pair: t } = compare(raw, req);
  const start = raw.calendar[4],
    end = raw.calendar[12];
  assert.deepEqual([t.from, t.to, t.a.preheat, t.b.preheat, t.trimmed], [start, end, 4, 0, 6]);
  assert.equal(w.result.days[4].qty > 0, true);
  assert.equal(w.result.days[4].review, true);
  assert.equal(t.days[0].a.qty, 0);
  assert.equal(t.days[0].review, false);
  assert.deepEqual(
    t.days.filter((d) => d.review).map((d) => d.date),
    [5, 8, 11].map((i) => raw.calendar[i]),
  );
  for (const key of ["a", "b"]) {
    const standalone = replay(raw, { ...req, start, end, code: t[key].code });
    assert.equal(t[key].runId, standalone.stamp.runId);
    assert.equal(t[key].returnPct, standalone.stats.returnPct);
    assert.equal(t[key].baseline, standalone.stats.benchmark);
    assert.equal(t[key].excess, standalone.stats.excess);
    assert.deepEqual(
      t.days.map((d) => d[key].equity),
      standalone.days.map((d) => d.equity),
    );
  }
});

test("两侧复核交集与并集排除停牌、待定和缺资料，成交只按方向比较", () => {
  const a = make(8),
    b = make(8);
  for (let i = 0; i < 8; i++) {
    quote(a, i, 10, i % 2 ? 8 : 10);
    quote(b, i, 11, i % 4 < 2 ? 11 : 8);
  }
  quote(b, 4, 10, 10, { status: "suspended", volume: 0 });
  a.bars[7].available_at = "2023-01-15T16:00:00+08:00";
  const req = strategy({ hold: 6 }, { entry: [cond("close", "gt", 9)] });
  const { pair: t } = compare(both(a, b), req);
  assert.deepEqual(
    t.days.map((d) => d.bucket),
    ["both", "right", "left", "neither", "gap", "right", "left", "gap"],
  );
  assert.equal(t.union, 5);
  assert.equal(t.overlap, 20);
  assert.equal(t.reviews, 8);
  assert.equal(t.days[1].a.execution.status, "filled");
  assert.notEqual(t.days[1].a.execution.qty, t.days[1].b.execution.qty);
  assert.equal(t.days[1].flags.fills, false);
  assert.equal(t.days[4].b.rejection, "suspended");
  assert.equal(t.days[7].a.rejection, "unavailable");
});

test("没有任何一侧达标、没有复核日或预热不足时不显示零重合度", () => {
  const raw = both(make(), make());
  const none = compare(raw, strategy({}, { entry: [cond("close", "gt", 30)] }));
  assert.equal(none.pair.overlap, null);
  assert.equal(none.pair.totals.neither, 15);
  assert.match(pairedView(none.s), /没有可比达标日/);
  const waiting = compare(raw, strategy({}, { entry: [cond("close", "gt", 0, 3)] }));
  assert.equal(waiting.pair.totals.gap, 2);
  assert.deepEqual(waiting.pair.days[0].b.pending, ["entry"]);
  const empty = compare(both(make(), make(), 10, 10), strategy({ interval: 5, offset: 1 }));
  assert.equal(empty.pair.reviews, 0);
  assert.equal(empty.pair.overlap, null);
  assert.equal(csvRows(pairedCSV(empty.s)).length, 1);
  assert.match(pairedView(empty.s), /没有记录/);
});

test("同区间导出按日两行，全量大于一页，空筛选与缺失不混", () => {
  const a = make(30),
    b = make(30);
  quote(b, 0, 8, 8);
  quote(b, 3, 9, 9, { status: "suspended", volume: 0 });
  const { s, pair: t } = compare(both(a, b), strategy({ interval: 2 }, { entry: [cond("close", "gt", 9)] }));
  const dump = (filter) => {
    s.paired.filter = filter;
    const [head, ...rows] = csvRows(pairedCSV(s));
    assert.equal(head.length, new Set(head).size);
    assert.ok(head.length <= 50);
    return rows.map((r) => {
      assert.equal(r.length, head.length);
      return Object.fromEntries(r.map((v, i) => [head[i], v]));
    });
  };
  assert.equal(dump("all").length, 60);
  assert.equal(dump("review").length, 30);
  assert.equal(dump("gap").length, 0);
  assert.equal(dump("both").length, 28);
  assert.deepEqual(
    dump("left").map((i) => i["账户"]),
    ["甲", "乙"],
  );
  assert.equal(dump("different")[1]["标的"], other);
  assert.equal(dump("all")[0]["回放标识"], t.a.runId);
  assert.equal(dump("all")[1]["回放标识"], t.b.runId);
  for (const f of ["fills", "position", "decision"]) assert.equal(dump(f).length, t.totals[f] * 2);
  assert.throws(() => dump("constructor"));
});

test("不允许用旧回放、另一规则、盲复盘或无重合日期的素材取得对照结果", () => {
  const { w, args, s } = compare(both(make(), make(), 5, 11));
  for (const patch of [
    { code },
    { runId: "old" },
    { code: "OUTSIDE" },
    { settings: {} },
    { start: make().calendar[4] },
  ]) {
    assert.throws(() => w.handle("paired", { ...args, ...patch }));
  }
  for (const patch of [{ view: "review" }, { dirty: true }, { blind: true }, { tab: "events" }]) {
    assert.throws(() => pairedCSV({ ...s, ...patch }));
  }
  const next = w.handle("run", { ...strategy(), end: make().calendar[4] });
  assert.throws(() => pairedView({ ...s, result: next }));
  assert.throws(() => w.handle("paired", args));
  assert.throws(() => w.handle("paired", { ...args, runId: next.stamp.runId }), /没有交集/);
  assert.equal(w.result, next);
  w.handle("blind", { date: next.to });
  assert.throws(() => w.handle("paired", args), /盲复盘/);
});

function matched(raw, req = strategy({}, { entry: [cond("close", "gt", 9)] })) {
  const { w, pair, args, s } = compare(raw, req);
  const input = { ...args, first: pair.a.runId, second: pair.b.runId };
  const before = pairedCSV(s);
  const report = w.handle("matched", input);
  assert.equal(w.result, s.result);
  assert.equal(pairedCSV(s), before);
  assert.deepEqual(w.handle("paired", args), pair);
  s.paired.match = { report, group: "all", outcome: "all", days: 1, sample: "current" };
  return { s, w, report, input };
}

test("只有一侧达标时按达标侧减对侧，次日不可买、未满和当日停牌分别处理", () => {
  const a = make(8), b = make(8);
  [10, 8, 10, 8, 10, 10, 10, 8].forEach((v, i) => quote(a, i, 10, v));
  [8, 10, 11, 8, 8, 10, 8, 12].forEach((v, i) => quote(b, i, 10, v));
  quote(b, 5, 10, 10, { status: "suspended", volume: 0 });
  quote(b, 7, 12, 12, { status: "up_locked", upper: 12 });
  const { report: r } = matched(both(a, b));
  assert.deepEqual(r.rows.map((d) => d.i), [0, 1, 4, 6, 7]);
  assert.deepEqual(r.rows.map((d) => d.moves[0].gap), [-20, 10, null, null, null]);
  assert.deepEqual(r.rows.map((d) => d.moves[0].y.status), ["mature", "mature", "blocked", "blocked", "immature"]);
  assert.deepEqual(r.stats.all[0].current, { mean: -5, n: 2, ahead: 1, behind: 1, overlap: 0, equal: 0 });
  assert.equal(r.stats.right[0].current.mean, 10);
  assert.equal(r.stats.left[0].current.mean, -20);
  assert.equal(r.stats.all[0].common.mean, null);
});

test("共同样本要求每一档都能比较，次日开盘的除息不属于新持有人", () => {
  const a = make(67), b = make(67);
  b.calendar.forEach((_, i) => quote(b, i, 9));
  quote(b, 5, 9, 9, { status: "suspended", volume: 0 });
  div(a, 1, 5, 0.2);
  div(a, 2, 6, 0.3);
  const { s, report: r } = matched(both(a, b));
  const [first, next] = r.rows;
  assert.equal(first.moves[1].y.status, "missing");
  assert.equal(first.moves.at(-1).gap, 5);
  assert.equal(first.shared, false);
  assert.equal(next.shared, true);
  assert.equal(next.moves[0].gap, 0);
  assert.deepEqual(next.moves[1].x, { status: "mature", open: 10, close: 10, dividend: 0.3, move: 3 });
  assert.deepEqual(r.rows.filter((d) => d.shared).map((d) => d.i), [1, 2, 3, 6]);
  assert.equal(r.stats.all[4].current.n, 5);
  assert.equal(r.stats.all[4].common.overlap, 3);
  assert.equal(r.stats.all[0].common.overlap, 0);
  assert.equal(r.stats.right[0].current.mean, null);
  assert.match(pairedView(s), /五档共同/);
  const m = s.paired.match;
  const table = () => csvRows(matchedCSV(s, false)).slice(1);
  const overview = matchedCSV(s, true);
  assert.equal(csvRows(overview).length, 11);
  assert.equal(table().length, 66);
  assert.ok(matchChange(m, "sample", "common"));
  assert.ok(matchChange(m, "days", "5"));
  assert.ok(matchChange(m, "outcome", "used"));
  assert.equal(table().length, 4);
  assert.ok(matchChange(m, "outcome", "single"));
  assert.equal(table().length + 4, r.stats.all[1].current.n);
  assert.equal(matchedCSV(s, true), overview);
  assert.ok(matchChange(m, "group", "right"));
  assert.equal(m.outcome, "all");
  assert.equal(table().length, 0);
  assert.equal(matchChange(m, "sample", "constructor"), false);
  assert.equal(matchChange(m, "days", "7"), false);
  assert.equal(matchChange(m, "__proto__", "prototype"), false);
});

test("同日分歧为空时不补零，盲复盘、错版、错位及未运行草稿拒绝计算或导出", () => {
  const { w, input, s, report } = matched(both(make(), make()));
  assert.equal(report.rows.length, 0);
  assert.equal(report.stats.all[1].common.mean, null);
  assert.match(pairedView(s), /没有分歧日/);
  for (const key of ["runId", "first", "second", "horizon"])
    assert.throws(() => w.handle("matched", { ...input, [key]: "x" }));
  for (const change of [{ dirty: true }, { blind: true }, { tab: "cohorts" }, { view: "review" }])
    assert.throws(() => matchedCSV({ ...s, ...change }, true));
  w.handle("blind", { date: w.result.to });
  assert.throws(() => w.handle("matched", input), /盲复盘/);
  report.first = "another";
  assert.throws(() => matchedCSV(s, false));
  const b = make();
  quote(b, 0, 9);
  const otherPair = matched(both(make(), b));
  otherPair.report.rows[0].date = b.calendar[1];
  assert.throws(() => matchedCSV(otherPair.s, true), /对齐/);
});

test("差值只有百万分之一个百分点时，明细中两侧原值仍可直接相减核对", () => {
  const a = make(5), b = make(5);
  a.calendar.forEach((_, i) => {
    quote(a, i, 99999.999, i === 1 ? 100000 : 99999.999, { upper: 100000, lower: 1 });
    quote(b, i, 99999.999, i ? 99999.999 : 99999, { upper: 100000, lower: 1 });
  });
  const { s, report } = matched(both(a, b), strategy({}, { entry: [cond("close", "gt", 99999.5)] }));
  assert.equal(report.rows[0].moves[0].gap, 0.000001);
  const details = pairedView(s).split('class="pair-day"')[1];
  assert.match(details, /[+]0[.]000001%/);
  assert.match(details, />0[.]000000%/);
  assert.match(details, /[+]0[.]000001</);
});
