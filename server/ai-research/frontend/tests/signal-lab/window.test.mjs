import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, div, strategy, replay } from "./fixture.mjs";
import { clone, cutAt, idFor, round } from "../../assets/signal-lab/engine/common.js";
import { study, noteOutcomes, signalSample } from "../../assets/signal-lab/engine/analytics.js";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { eventsCSV } from "../../assets/signal-lab/ui/design.js";
import { walkCSV, segmentsCSV } from "../../assets/signal-lab/ui/comparisons.js";
import { evidenceState, evidenceCSV, windowSpec } from "../../assets/signal-lab/ui/evidence.js";
import { localBook } from "../../assets/signal-lab/ui/files.js";

function setup(data, request = strategy()) {
  const ws = new Workspace();
  ws.handle("preview", data);
  ws.handle("accept");
  const result = ws.handle("run", request);
  return { ws, result, notes: [] };
}
function records(csv) {
  const [head, ...rows] = csvRows(csv);
  assert.equal(new Set(head).size, head.length);
  return rows.map((row) => {
    assert.equal(row.length, head.length);
    return Object.fromEntries(head.map((key, i) => [key, row[i]]));
  });
}
const note = (date) => ({
  date,
  action: "avoid",
  mode: "blind",
  confidence: 67,
  thesis: "private thesis",
  review: "",
  saved: date,
});
const cfg = { train: 21, test: 9, min: 1, lower: 0, drawdown: 100 };

test("the observation denominator checks prices before overlap and keeps the full control group", () => {
  const data = make(18);
  quote(data, 2, 11, 11, { upper: 11, status: "up_locked" });
  quote(data, 5, 10, 10, { volume: 0, status: "suspended" });
  data.bars[9].available_at = cutAt(data.calendar[9], "20:00");
  const result = replay(data);
  const events = study(result.days, { horizons: [3], focus: 3 });
  const r = events.rows[0];
  assert.deepEqual(
    [r.triggered, r.observable, r.n, r.skipped, r.immature, r.blocked, r.missing, r.baseline.n],
    [16, 7, 4, 3, 3, 2, 4, 7],
  );
  assert.deepEqual(
    events.excluded.map((p) => data.calendar.indexOf(p.date)),
    [11, 12, 14],
  );
  for (const [filter, count] of Object.entries({
    "": 16,
    mature: 4,
    overlap: 3,
    blocked: 2,
    missing: 4,
    immature: 3,
  })) {
    const lines = records(eventsCSV({ result, events, filter, page: 1 }));
    assert.equal(lines.length, count);
    if (["blocked", "missing", "immature"].includes(filter)) assert.ok(lines.every((v) => v["标的含息涨跌(%)"] === ""));
  }
  assert.throws(() => eventsCSV({ result, events, blind: true }), /盲复盘/);
});

test("every signal and judgment has one status, pending review is a subset, never another observation", () => {
  const data = make(94);
  div(data, 12, 17);
  quote(data, 17, 11, 11, { upper: 11, status: "up_locked" });
  data.bars[64].available_at = cutAt(data.calendar[64], "20:00");
  const { days } = replay(data, strategy({ interval: 2 }));
  for (const mode of ["all", "raw", "edge"]) {
    const signals = days.filter(
      (d) => d.review && (mode === "edge" ? d.edge : mode === "all" ? d.qualified : d.checks.entry.pass),
    );
    const notes = signals.map((d, i) => ({ ...note(d.date), review: i % 3 ? "done" : "" }));
    for (const separate of [true, false]) {
      const results = study(days, { mode, separate });
      for (const r of results.rows) {
        const { counts: c, rows } = noteOutcomes(days, notes, { separate, horizon: r.h });
        assert.equal(r.triggered, signals.length);
        assert.equal(c.mature + c.overlap + c.missing + c.blocked + c.immature, notes.length);
        assert.equal(c.pending, rows.filter((x) => x.status === "mature" && !x.note.review).length);
        assert.deepEqual(
          [r.observable, r.n, r.skipped, r.missing, r.blocked, r.immature],
          [c.mature + c.overlap, c.mature, c.overlap, c.missing, c.blocked, c.immature],
        );
      }
    }
  }
});

test("11,000 daily judgment windows reconcile to the first-published demo bars and raw cash distributions", () => {
  const ws = new Workspace();
  const { result } = ws.handle("start");
  const data = ws.handle("snapshot");
  // All first releases in the demo arrive before that day's close decision. Corrections arrive later.
  const bars = data.bars.filter((b) => b.code === result.code && b.revision === 1);
  const payouts = data.dividends.filter((p) => p.code === result.code);
  assert.equal(bars.length, 1100);
  const notes = bars.map((b) => note(b.date));
  for (const horizon of [1, 5, 10, 20, 60]) {
    for (const separate of [true, false]) {
      const { rows, counts } = noteOutcomes(result.days, notes, { horizon, separate });
      assert.equal(rows.length, bars.length);
      const occupied = new Set();
      for (const [i, row] of rows.entries()) {
        const range = bars.slice(i + 1, i + horizon + 1);
        const entry = range[0],
          end = range.at(-1);
        assert.equal(row.date, bars[i].date);
        assert.equal(row.until, range.length === horizon ? end.date : null);
        if (range.length < horizon) assert.equal(row.status, "immature");
        else if (!entry.volume || entry.open === entry.upper) assert.equal(row.status, "blocked");
        else if (!end.volume) assert.equal(row.status, "missing");
        else {
          const cash = payouts
            .filter((p) => p.ex_date > entry.date && p.ex_date <= end.date)
            .reduce((total, p) => total + p.cash, 0);
          assert.ok(Math.abs(row.move - (100 * (end.close + cash - entry.open)) / entry.open) < 1e-6);
          const skipped = separate && range.some((b) => occupied.has(b.date));
          assert.equal(row.status, skipped ? "overlap" : "mature");
          if (!skipped) for (const b of range) occupied.add(b.date);
          continue;
        }
        assert.equal(row.move, null);
      }
      if (horizon === 20) assert.equal(counts.mature, separate ? 54 : 1069);
      assert.equal(counts.mature, counts.pending);
    }
  }
});

test("orders are attributed to execution, zero-lot rejections to the signal, and the last order stays pending", () => {
  const d = make(53);
  div(d, 2, 6);
  quote(d, 3, 11);
  quote(d, 10, 15);
  const s = setup(d, strategy({ minimum: 1, feeBps: 1, slipTicks: 1, limitPct: 3 }));
  const { ws, result } = s;
  s.segments = ws.handle("segments", { mode: "cut", cutoff: d.calendar[2] });
  const [a, b] = s.segments.rows;
  assert.equal(a.pending, 1);
  assert.equal(b.carried, 1);
  assert.equal(a.filled + b.filled, result.stats.filled);
  assert.equal(a.unfilled + b.unfilled, result.stats.unfilled);
  assert.equal(round(a.cost + b.cost, 2), result.stats.cost);
  assert.equal(records(segmentsCSV(s)).length, 2);
  const early = ws.handle("window", windowSpec(s, "segment~0"));
  assert.equal(early.result.orders.at(-1).status, "pending");
  assert.equal(early.result.orders.at(-1).execution, null);
  assert.notEqual(result.orders[early.result.orders.length - 1].status, "pending");
  for (const independent of [false, true]) {
    s.independent = independent;
    const spec = windowSpec(s, "segment~1");
    const replay = ws.handle("window", spec);
    const window = independent ? b.independent : b;
    for (const [k, actual] of Object.entries(replay.summary)) assert.deepEqual(actual, window[k], k);
    assert.equal(replay.summary.carried, independent ? 0 : 1);
    const stress = ws.lab.run({
      ...spec.request,
      settings: { ...spec.request.settings, feeBps: 2, minimum: 2, slipTicks: 2 },
    });
    const before = independent ? null : stress.days[2];
    assert.equal(
      replay.stress.net,
      round((stress.stats.equity / (before?.equity ?? stress.request.settings.capital) - 1) * 100),
    );
    assert.equal(replay.stress.cost, round(stress.stats.cost - (before?.fees ?? 0) - (before?.slippage ?? 0), 2));
    assert.equal(ws.result, result);
    assert.equal(result.request.settings.slipTicks, 1);
    const n = note(d.calendar[4]);
    s.notes = [{ ...n, review: "private review" }];
    s.evidence = evidenceState(spec, replay);
    const { sample } = window;
    for (const [filter, count] of Object.entries({
      signal: sample.triggered,
      mature: sample.n,
      overlap: sample.skipped,
      immature: sample.immature,
      missing: sample.missing,
      blocked: sample.blocked,
      filled: window.filled,
      failed: window.unfilled,
      closed: window.n,
      pending: window.pending,
      all: window.sessions,
      notes: 1,
    })) {
      Object.assign(s.evidence, { filter, page: 1 });
      const csv = evidenceCSV(s);
      assert.doesNotMatch(csv, /private/);
      const lines = records(csv);
      assert.equal(lines.length, count, filter);
      if (filter === "notes") assert.equal(lines[0]["个人判断"], "回避");
      if (filter === "closed" && !independent) assert.equal(lines.at(-1)["跨入委托"], "是");
    }
    assert.throws(() => evidenceCSV({ ...s, blind: true }), /盲复盘/);
  }
  const small = setup(d, strategy({ capital: 100, minimum: 600 }));
  const spec = { request: small.result.request, from: small.result.from, continuous: false };
  const { summary, stress, stressError } = small.ws.handle("window", spec);
  assert.equal(summary.unfilled, d.calendar.length);
  assert.equal(summary.sample.triggered, d.calendar.length);
  assert.deepEqual([summary.filled, summary.pending, summary.n, summary.enteringOrder, stress], [0, 0, 0, null, null]);
  assert.match(stressError, /最低佣金/);
});

test("rolling and expanding selections reproduce at their own cutoff even if every later price changes", () => {
  const data = make(50);
  for (const [i] of data.calendar.entries()) quote(data, i, 10 + (i % 7) * 0.25);
  const request = strategy({ minimum: 1, feeBps: 2.5, slipTicks: 1, limitPct: 5 });
  const alternate = strategy({ hold: 5, limitPct: 10, capital: 9999, clock: "19:30" });
  alternate.policy.name = "对照";
  const lab = new Laboratory(data);
  for (const mode of ["rolling", "expanding"]) {
    const gates = { ...cfg, models: [alternate], mode };
    const walk = lab.walk(request, gates);
    assert.equal(walk.selected, 3);
    assert.equal(walk.unused, 2);
    assert.match(walk.omitted.reason, /尾段/);
    for (const k of ["capital", "clock", "feeBps", "minimum", "slipTicks"])
      assert.equal(walk.models[0].settings[k], walk.models[1].settings[k]);
    for (const [i, w] of walk.windows.entries()) {
      for (const score of w.scores) {
        const direct = lab.run({ ...walk.models[score.index], start: w.from, end: w.until });
        assert.deepEqual(score.stats, direct.stats);
        assert.deepEqual(score.sample, signalSample(direct.days));
      }
      const direct = lab.run({ ...walk.models[w.selected], start: w.testFrom, end: w.testUntil });
      assert.deepEqual(w.outcome, direct.stats);
      assert.deepEqual(w.sample, signalSample(direct.days));
      const noisy = clone(data);
      for (const [j, date] of noisy.calendar.entries()) if (date >= w.testFrom) quote(noisy, j, 30 + (j % 5));
      const revised = new Laboratory(noisy).walk(request, gates);
      assert.deepEqual(revised.windows.slice(0, i), walk.windows.slice(0, i));
      assert.deepEqual(revised.windows[i].scores, w.scores);
      assert.equal(revised.windows[i].selected, w.selected);
      assert.notDeepEqual(revised.windows[i].outcome, w.outcome);
    }
  }
});

test("skipped and incomplete tests keep dates and reasons without inventing flat performance", () => {
  const d = make(32);
  const s = setup(d);
  const none = s.ws.handle("walk", { ...cfg, min: 200 });
  assert.match(none.windows[0].skipReason, /无合格候选/);
  assert.equal(none.windows[0].outcome, null);
  const rows = records(walkCSV({ ...s, walk: none }));
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r["样本外净收益%"] === "" && r["跳过原因"]));
  assert.equal(rows[1]["检验或跳过起始日"], d.calendar[30]);
  const short = s.ws.handle("walk", { ...cfg, train: 30 });
  assert.equal(short.windows.length, 0);
  assert.match(short.omitted.reason, /数据不足/);
  assert.equal(short.omitted.required, 39);
  for (const b of d.bars.slice(21)) b.available_at = cutAt(b.date, "20:00");
  const noQuotes = new Laboratory(d).walk(strategy(), cfg);
  assert.equal(noQuotes.selected, 1);
  assert.equal(noQuotes.evaluated, 0);
  const missing = noQuotes.windows[0];
  assert.equal(missing.selected, 0);
  assert.equal(missing.benchmark, null);
  assert.equal(missing.outcome, null);
  assert.match(missing.skipReason, /检验期无可用日线/);
  for (const b of d.bars.slice(0, 21)) b.available_at = cutAt(b.date, "20:00");
  assert.match(new Laboratory(d).walk(strategy(), cfg).windows[0].skipReason, /训练期无可用日线/);
});

test("a window report restores only recomputed values, the legacy report and active study remain intact", () => {
  const { result, ws } = setup(make(45), strategy({ feeBps: 2.5, limitPct: 5 }));
  const spec = {
    request: { ...result.request, end: result.days[35].date },
    from: result.days[7].date,
    continuous: true,
  };
  const original = ws.handle("window", spec);
  const packet = clone(ws.handle("window", { ...spec, report: true }));
  assert.equal(packet.analysis.format, "lab-window/1");
  assert.deepEqual(packet.notes, []);
  for (const change of [
    (p) => (p.analysis.summary.from = result.days[6].date),
    (p) => (p.analysis.summary.until = result.days[36].date),
    (p) => (p.analysis.continuous = false),
    (p) => p.analysis.stress.fees++,
    (p) => p.analysis.summary.sample.n++,
    (p) => p.result.request.settings.feeBps++,
    (p) => p.result.request.policy.layers.entry.rules[0].right++,
    (p) => (p.analysis.format = "lab-window/2"),
    (p) => delete p.windowId,
    (p) => delete p.analysis,
  ]) {
    const invalid = clone(packet);
    change(invalid);
    assert.throws(() => ws.handle("preview", invalid));
    assert.throws(() => ws.handle("accept"), /预览/);
    assert.equal(ws.result, result);
  }
  assert.throws(
    () => ws.handle("window", { ...spec, request: { ...spec.request, settings: { clock: "21:00" } } }),
    /决策时间/,
  );
  ws.handle("blind", { date: result.from });
  for (const type of ["window", "events", "segments", "walk", "report"])
    assert.throws(() => ws.handle(type, spec), /盲复盘/);
  ws.handle("back");
  assert.equal(ws.handle("preview", packet).verified, true);
  const loaded = ws.handle("accept");
  assert.deepEqual(loaded.analysis, packet.analysis);
  assert.notEqual(loaded.analysis, packet.analysis);
  assert.deepEqual(loaded.result, original.result);
  assert.deepEqual(clone(ws.handle("report", { analysis: loaded.analysis })), packet);
  const legacy = setup(make(17)).ws.handle("report");
  delete legacy.analysis;
  assert.equal(idFor(legacy.result), "75da8c3928b747b1"); // Unchanged research-1.0 ledger.
  assert.equal(ws.handle("preview", legacy).verified, true);
  assert.equal(ws.handle("accept").analysis, null);
});

test("frozen pending buys, sells and unpaid income all reconcile to one continuous ledger", () => {
  const d = make(50);
  div(d, 2, 6);
  const { ws, result } = setup(d);
  for (const i of [0, 2, 3]) {
    const cutoff = result.days[i];
    if (i === 3) assert.ok(cutoff.receivable > 0);
    else assert.equal(result.orders[cutoff.order - 1].side, i ? "sell" : "buy");
    const file = ws.handle("freeze", { date: cutoff.date });
    const continued = ws.handle("extend", { file });
    assert.deepEqual(continued.result, result);
    const window = continued.stats.window;
    assert.equal(window.opening, cutoff.equity);
    assert.equal(window.n, continued.stats.crossing + continued.stats.later.n);
    assert.equal(window.filled, result.orders.filter((o) => o.status === "filled" && o.execution > cutoff.date).length);
    const spec = windowSpec({ result, extension: continued.stats }, "extension");
    assert.deepEqual(ws.handle("window", spec).summary, window);
  }
});

test("blind judgments cannot be replaced through a stale tab or another local identity", (t) => {
  const storage = new Map();
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) },
  });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior);
    else delete globalThis.localStorage;
  });
  const a = localBook("admin-11"),
    b = localBook("admin-17"),
    offline = localBook("offline");
  const first = note("2023-01-02");
  const id = "test-run";
  a.write(id, [first]);
  assert.deepEqual(b.notes(id), []);
  assert.deepEqual(offline.notes(id), []);
  b.write(id, [{ ...first, action: "sell" }]);
  assert.throws(() => a.write(id, [{ ...first, action: "sell" }]), /未覆盖/);
  assert.throws(() => a.write(id, []), /未覆盖/);
  a.write(id, [{ ...first, review: "已复核" }]);
  assert.deepEqual(a.notes(id), [{ ...first, review: "已复核" }]);
  assert.equal(b.notes(id)[0].action, "sell");
});
