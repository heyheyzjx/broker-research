import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, code, div, cond, frame, strategy, replay, approx } from "./fixture.mjs";
import { clone, cutAt, stable } from "../../assets/signal-lab/engine/common.js";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { template, templateNames } from "../../assets/signal-lab/engine/templates.js";
import { demonstration } from "../../assets/signal-lab/engine/demo.js";
import {
  wilson,
  tradeSummary,
  stability,
  study,
  rankIC,
  calibrate,
  noteOutcomes,
} from "../../assets/signal-lab/engine/analytics.js";
import { journalTable, noteEditor, outcomesCSV } from "../../assets/signal-lab/ui/journal.js";

test("Wilson intervals, ties and removed winners preserve the full transaction list", () => {
  const rows = [100, 40, 0, -60, -10].map((pnl, i) => ({ id: i + 1, pnl, days: 10, returnPct: pnl / 100 }));
  const stat = tradeSummary(rows, 1);
  assert.equal(stat.winRate, 40);
  assert.equal(stat.wins, 2);
  assert.equal(stat.flat, 1);
  assert.equal(stat.maxLossStreak, 2);
  assert.equal(stat.withoutTop, -30);
  assert.equal(stat.adjustedWin, 25);
  assert.equal(stat.pnl, 70);
  assert.deepEqual(stat.removedIds, [1]);
  assert.equal(rows.length, 5);
  assert.deepEqual(wilson(0, 0), null);
  approx(wilson(5, 5)[0], 56.551754);
  assert.equal(rankIC([1, 1, 1], [0, 1, 2]), null);
  assert.equal(rankIC([1, 2, 3], [3, 2, 1]), -1);
  assert.equal(rankIC([1, 2, 2, 3], [2, 4, 4, 6]), 1);
});
test("event studies use the next open and omit immature, locked, and overlapping samples", () => {
  const d = make(12);
  quote(d, 1, 10, 11);
  quote(d, 2, 11, 12);
  quote(d, 3, 11, 11, { upper: 11, status: "up_locked" });
  const r = replay(d, strategy({ hold: 9 }));
  const a = study(r.days, { horizons: [2], focus: 2 });
  assert.equal(a.points[0].move, 20);
  assert.equal(a.points[1].status, "blocked");
  assert.ok(a.rows[0].skipped > 0 && a.rows[0].immature > 0);
  const b = study(r.days, { horizons: [2], focus: 2, separate: false });
  assert.equal(b.rows[0].immature, 2);
  assert.equal(b.rows[0].n, 9);
  assert.ok(b.rows[0].n > r.trades.length);
});
test("observing as of an earlier date never discloses an eventual trade outcome", () => {
  const d = make(24);
  for (let i = 1; i < d.calendar.length; i++) quote(d, i, 9 + (i % 4) * 0.4);
  const cfg = { metric: "close", bounds: [10], min: 1 };
  const req = strategy({ limitPct: 20, hold: 1 });
  const run = replay(d, req);
  const all = calibrate(run, cfg);
  assert.ok(all.scored > 0);
  for (const [idx, asOf] of d.calendar.entries()) {
    const visible = calibrate(run, { ...cfg, asOf });
    const truncated = calibrate(replay(d, { ...req, end: asOf }), cfg);
    assert.deepEqual(visible, truncated);
    for (const ev of visible.events) {
      assert.ok(!ev.exit || ev.exit <= asOf);
      assert.ok(!ev.priorLast || ev.priorLast <= ev.signal);
      if (!ev.exit) assert.equal(ev.loss, null);
      if (ev.signal === asOf) assert.equal(ev.status, "pending");
    }
  }
  const groups = stability(run, { metric: "close", bounds: [9, 10, 11], trim: 2 });
  assert.equal(
    groups.bins.reduce((a, g) => a + g.n, 0),
    run.trades.length,
  );
  assert.throws(() => stability(run, { metric: "close", bounds: [10, 10] }), /严格递增/);
});
test("an old date carries a fixed pending size even if a same-day bar is corrected later", () => {
  const d = make(6);
  d.bars.push({ ...d.bars[1], revision: 2, open: 8, low: 8, available_at: cutAt(d.calendar[1], "17:40") });
  const r = replay(d);
  assert.equal(r.orders[0].open, 10);
  assert.equal(r.days[1].values.open, 8);
  assert.equal(r.orders[0].price, 10);
  assert.equal(r.orders[0].qty, 1000);
});
test("prefix replay on every day, with late revised bars, income and lagged factors", () => {
  const d = demonstration(225);
  const req = { code: "SAMPLE-1", ...template("score") };
  req.policy.layers.confirm.rules = [cond("广度", "gt", 35)];
  const lab = new Laboratory(d),
    long = lab.run(req);
  for (const [i, date] of d.calendar.entries()) {
    const short = lab.run({ ...req, end: date });
    assert.deepEqual(short.days.at(-1), long.days[i], date);
    assert.deepEqual(
      short.trades,
      long.trades.filter((t) => t.exit <= date),
    );
    assert.deepEqual(
      short.events,
      long.events.filter((t) => t.date <= date),
    );
    assert.deepEqual(
      short.orders.filter((o) => o.execution),
      long.orders.filter((o) => o.execution && o.execution <= date),
    );
  }
});
test("rule and sample freeze allows continuation without resetting a position or substituting history", () => {
  const d = make(30);
  div(d, 4, 7, 0.4);
  const req = { ...strategy({ hold: 6 }), end: d.calendar[4] };
  const lab = new Laboratory(d),
    seal = lab.freeze(req);
  const continued = lab.extend(seal);
  assert.deepEqual(continued.result, lab.run({ ...req, end: null }));
  assert.equal(continued.stats.entryQty, 1000);
  assert.equal(continued.stats.crossing, 1);
  assert.equal(continued.stats.later.n, continued.result.trades.length - 1);
  assert.throws(() => lab.extend({ ...seal, cutoff: d.calendar[2] }), /冻结记录/);
  assert.throws(() => lab.extend(seal, d.calendar[2]), /尚无/);
  const future = clone(d);
  quote(future, 16, 8);
  assert.equal(new Laboratory(future).extend(seal).stats.cutoff, req.end);
  const edited = clone(d);
  quote(edited, 2, 9);
  assert.throws(() => new Laboratory(edited).extend(seal), /冻结前/);
  const revision = {
    ...d.bars[1],
    high: 11,
    close: 11,
    revision: 2,
    published_at: cutAt(d.calendar[9], "15:00"),
    available_at: cutAt(d.calendar[9], "15:10"),
  };
  assert.equal(new Laboratory({ ...d, bars: d.bars.concat(revision) }).extend(seal).stats.cutoff, req.end);
});
test("rolling selection ignores future shocks, uses independently reproducible windows and can abstain", () => {
  const d = demonstration(480),
    lab = new Laboratory(d);
  const req = { code: "SAMPLE-1", ...template("score") };
  const cfg = {
    train: 200,
    test: 70,
    min: 1,
    drawdown: 100,
    lower: 0,
    models: [template("momentum"), template("rebound")],
  };
  const w = lab.walk(req, cfg);
  assert.equal(w.windows.length, 4);
  for (const r of w.windows) {
    assert.ok(r.until < r.testFrom);
    assert.notEqual(r.selected, null);
    for (const s of r.scores) {
      const direct = lab.run({ ...w.models[s.index], start: r.from, end: r.until });
      assert.deepEqual(s.stats, direct.stats);
    }
    assert.deepEqual(r.outcome, lab.run({ ...w.models[r.selected], start: r.testFrom, end: r.testUntil }).stats);
  }
  const noisy = clone(d);
  for (const bar of noisy.bars)
    if (bar.date >= w.windows[0].testFrom)
      Object.assign(bar, { open: 2, close: 2, low: 2, high: 2, upper: 2.2, lower: 1.8, volume: 1, status: "normal" });
  const b = new Laboratory(noisy).walk(req, cfg);
  assert.deepEqual(b.windows[0].scores, w.windows[0].scores);
  assert.equal(b.windows[0].selected, w.windows[0].selected);
  const none = lab.walk(req, { ...cfg, min: 200 });
  assert.equal(none.selected, 0);
  assert.ok(
    none.windows.every(
      (r) => r.skipped && r.outcome === null && r.scores.every((s) => s.failed.includes("平仓样本不足")),
    ),
  );
});
test("replayable parameter matrix, phases, cost stress, condition ablation and multi-asset portfolios", () => {
  const lab = new Laboratory(demonstration(280));
  const req = { code: "SAMPLE-1", ...template("trend") };
  for (const [kind, opts, count] of [
    ["phase", {}, 6],
    ["ablation", {}, 6],
    ["cost", {}, 5],
    ["models", { models: Object.keys(templateNames).map((k) => template(k)) }, 6],
    ["universe", { codes: ["SAMPLE-1", "SAMPLE-2", "SAMPLE-3"] }, 3],
    ["parameters", { axis: "param.fast", values: [12, 20], axis2: "hold", values2: [5, 8, 10] }, 7],
  ]) {
    const { results } = lab.experiment(req, { kind, ...opts });
    assert.equal(results.length, count);
    for (const variant of results) assert.deepEqual(lab.run(variant.request).stats, variant.stats);
  }
  assert.equal(req.policy.parameters.fast, 15);
});
test("funnel ties each opportunity to one decisive layer independently of position", () => {
  const d = make(16);
  for (let i = 0; i < 16; i++) quote(d, i, 10 + (i % 4));
  const r = replay(
    d,
    strategy(
      {},
      { regime: [cond("close", "gt", 10)], entry: [cond("close", "gt", 11)], veto: [cond("close", "gt", 12)] },
    ),
  );
  const f = r.counts;
  assert.deepEqual(
    f.layers.map((g) => g.block),
    [4, 4, 0, 4, 0],
  );
  assert.equal(f.qualified, 4);
  assert.equal(f.available, f.qualified + f.layers.reduce((s, g) => s + g.block, 0));
});

const memo = (days, index, action = "watch", mode = "blind", review = "") => ({
  date: days[index].date,
  action,
  mode,
  confidence: 65,
  thesis: "private thesis",
  review,
});

test("judgment review separates note provenance and does not treat an avoided move as a trade", () => {
  const raw = make(13);
  quote(raw, 1, 10, 11);
  quote(raw, 5, 9);
  div(raw, 2, 7, 0.2);
  const result = replay(raw, strategy({ interval: 3, hold: 2 }));
  const days = result.days;
  const notes = [memo(days, 5, "watch", "blind", "done"), memo(days, 1, "sell", "review"), memo(days, 0, "avoid")];
  const before = stable({ notes, result });
  const report = noteOutcomes(days, notes, { horizon: 5 });
  assert.deepEqual(
    report.rows.map((r) => r.date),
    [days[0].date, days[5].date],
  );
  assert.equal(report.rows[0].start, days[1].date);
  assert.equal(report.rows[0].until, days[5].date);
  assert.equal(report.rows[0].move, -8);
  assert.equal(report.rows[0].decision, days[0].decision);
  assert.equal(report.rows[0].order, days[0].order);
  assert.equal(report.rows[1].move, 0);
  assert.equal(report.groups[0].action, "avoid");
  assert.equal(report.groups[0].median, -8);
  assert.equal(report.counts.mature, 2);
  assert.equal(report.counts.pending, 1);
  assert.equal(noteOutcomes(days, notes, { mode: "review", horizon: 5 }).rows[0].note.action, "sell");
  assert.equal(noteOutcomes(days, [memo(days, 2)], { horizon: 5 }).rows[0].move, 0); // Next open is ex-date.
  assert.equal(stable({ notes, result }), before);
});
test("judgment windows count overlap once, in chronological order, independently of the displayed status filter", () => {
  const { days } = replay(make(11));
  const notes = [10, 6, 5, 4, 3, 0].map((i) => memo(days, i, "buy"));
  const data = noteOutcomes(days, notes, { horizon: 5 });
  assert.deepEqual(
    data.rows.map((x) => x.status),
    ["mature", "overlap", "overlap", "mature", "immature", "immature"],
  );
  assert.equal(data.rows.at(-1).until, null);
  assert.equal(data.rows.at(-1).move, null);
  assert.equal(data.rows[1].move, 0);
  assert.equal(data.groups[0].n, 2);
  assert.equal(data.groups[0].wins, 0);
  assert.equal(data.counts.pending, 2);
  assert.equal(noteOutcomes(days, notes, { horizon: 5, separate: false }).groups[0].n, 4);
  assert.throws(() => noteOutcomes(days, notes, { mode: "all" }), /笔记类型/);
  assert.throws(() => noteOutcomes(days, notes, { horizon: 0 }), /观察窗口/);
  assert.throws(() => noteOutcomes(days, [...notes, notes[1]]), /同日/);
  assert.throws(() => noteOutcomes(days.slice(0, -1), notes), /范围/);
});
test("insufficient price, suspended close and a locked next open never become flat returns", () => {
  const raw = make(13);
  quote(raw, 1, 12, 12, { upper: 12, status: "up_locked" });
  quote(raw, 3, 10, 10, { volume: 0, status: "suspended" });
  raw.bars[5].available_at = cutAt(raw.calendar[5], "20:00");
  quote(raw, 8, 10, 10, { volume: 0, status: "suspended" });
  const { days } = replay(raw);
  const recs = [0, 2, 4].map((i) => memo(days, i));
  const rep = noteOutcomes(days, recs, { horizon: 1 });
  assert.deepEqual(
    rep.rows.map((r) => r.status),
    ["blocked", "blocked", "missing"],
  );
  assert.ok(rep.rows.every((x) => x.move === null));
  assert.equal(rep.groups[0].mean, null);
  assert.equal(rep.groups[0].winRate, null);
  assert.equal(rep.counts.mature, 0);
  assert.equal(noteOutcomes(days, [memo(days, 3)], { horizon: 5 }).rows[0].status, "missing");
  assert.equal(noteOutcomes(days, [memo(days, 3)], { horizon: 5 }).rows[0].move, null);
  assert.equal(noteOutcomes(days, [memo(days, 3)], { horizon: 5 }).counts.pending, 0);
  const suspended = make(10);
  quote(suspended, 5, 10, 10, { volume: 0, status: "suspended" });
  const suspend = replay(suspended);
  assert.equal(noteOutcomes(suspend.days, [memo(suspend.days, 0)], { horizon: 5 }).rows[0].status, "missing");
});
test("note review export is filtered across pages, omits private free text and is inaccessible during blind review", () => {
  const result = replay(make(31));
  const { days } = result;
  const notes = days.map((_, i) => memo(days, i, "buy", "blind", i === 2 ? "private reason" : ""));
  const s = {
    result,
    notes,
    tab: "outcomes",
    outcomes: { horizon: 1 },
    info: { simulated: true },
    filter: "pending",
    index: 1,
    page: 1,
  };
  const lines = outcomesCSV(s).trim().split("\r\n");
  assert.equal(lines.length, 30);
  assert.ok(lines[1].includes("合成样本") && lines[1].includes(result.stamp.runId));
  assert.ok(!lines.some((row) => row.includes("private")));
  assert.ok(!lines.some((row) => row.includes("," + days[2].date + ",模拟买入")));
  assert.match(journalTable(s), /29 条/);
  s.filter = "immature";
  assert.equal(outcomesCSV(s).trim().split("\r\n").length, 2);
  s.blind = true;
  assert.throws(() => outcomesCSV(s), /结束盲复盘/);
  assert.throws(() => journalTable(s), /结束盲复盘/);
  s.notes = [];
  assert.doesNotMatch(noteEditor(s), /data-form="note"/);
  assert.match(noteEditor({ ...s, index: 30 }), /data-form="note"/);
});

test("all five review windows reproduce the event study, and future callbacks never mature a truncated run", () => {
  const raw = make(73);
  for (let i = 0; i < 73; i++) quote(raw, i, 9 + (i % 4), 8 + (i % 6));
  div(raw, 10, 14, 0.23);
  const { days } = replay(raw);
  const notes = days.map((_, i) => memo(days, i, i % 2 ? "hold" : "sell"));
  for (const h of [1, 5, 10, 20, 60]) {
    const forward = study(days, { mode: "raw", horizons: [h], focus: h, separate: false });
    const feedback = noteOutcomes(days, notes, { horizon: h, separate: false });
    assert.equal(feedback.counts.mature, days.length - h);
    assert.equal(feedback.counts.immature, h);
    assert.deepEqual(
      feedback.rows.map((x) => x.move),
      forward.points.map((x) => x.move ?? null),
    );
    const limited = noteOutcomes(days.slice(0, h), notes.slice(0, h), { horizon: h });
    assert.equal(limited.counts.immature, h);
    assert.ok(limited.rows.every((x) => x.move === null && x.until === null));
  }
});
