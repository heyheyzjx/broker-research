import test from "node:test";
import assert from "node:assert/strict";
import { make, code, div, strategy, quote } from "./fixture.mjs";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { cutAt } from "../../assets/signal-lab/engine/common.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { timingCSV, timingResults } from "../../assets/signal-lab/ui/timing.js";

function stage(raw, req = strategy()) {
  const w = new Workspace();
  w.stage(raw);
  w.load(false);
  w.handle("run", req);
  return w;
}
function report(w, clock = "16:00") {
  return {
    view: "backtest",
    tab: "sensitivity",
    sensitivity: { kind: "timing" },
    result: w.result,
    timing: { view: "days", scope: "all", clock, data: w.handle("timing", { clock }) },
  };
}
function rows(s) {
  const [headers, ...body] = csvRows(timingCSV(s));
  assert.equal(headers.length, new Set(headers).size);
  return body.map((r) => {
    assert.equal(r.length, headers.length);
    return Object.fromEntries(r.map((v, i) => [headers[i], v]));
  });
}

test("arrival window is open at the earlier clock, closed at the later clock and bounded by the account", () => {
  const d = make(10);
  const at = (i, time) => cutAt(d.calendar[i], time);
  const later = (s) => s.replace(".000+", ".001+");
  d.bars[0].available_at = at(0, "16:01");
  d.bars[2].available_at = later(at(2, "16:00"));
  d.bars[3].available_at = d.calendar[3] + "T10:00:00Z";
  d.bars[4].available_at = later(at(4, "18:00"));
  d.bars[7].available_at = at(7, "16:01");
  for (const [i, name, target] of [
    [2, "local", code],
    [2, "world", "*"],
    [3, "hidden", "OTHER"],
  ]) {
    d.factors.push({
      code: target,
      name,
      date: d.calendar[i],
      value: i,
      published_at: at(i, "16:00"),
      available_at: at(i, "17:00"),
    });
  }
  d.instruments.push({ ...d.instruments[0], code: "OTHER" });
  d.bars.push(...d.bars.map((b) => ({ ...b, code: "OTHER" })));
  const w = stage(d, { ...strategy(), start: d.calendar[1], end: d.calendar[6] });
  const original = structuredClone(w.result);
  const s = report(w),
    t = s.timing.data;
  assert.deepEqual(
    t.releases.map((e) => e.name),
    ["收盘", "收盘", "world", "local", "收盘"],
  );
  assert.equal(t.warmup, 1);
  assert.deepEqual(
    t.days.map((x) => x.arrived),
    [0, 3, 1, 0, 0, 0],
  );
  assert.equal(t.totals.arrivals, 2);
  assert.equal(t.totals.unavailable, 3);
  assert.equal(t.totals.bar, 2);
  assert.equal(t.a.missing, 1);
  assert.equal(t.b.missing, 3);
  assert.equal(t.releases.at(-1).available, at(3, "18:00"));
  assert.deepEqual(original, w.result);
  assert.equal(w.full, w.result);
  s.timing.view = "records";
  assert.equal(rows(s).length, 5);
  s.timing.scope = "warmup";
  assert.equal(rows(s)[0]["可用交易日"], d.calendar[0]);
  s.timing.scope = "factor";
  delete d.factors[1].code;
  const omitted = report(stage(d, { ...strategy(), start: d.calendar[1], end: d.calendar[6] }));
  assert.deepEqual(omitted.timing.data.releases, t.releases);
  assert.deepEqual(
    rows(s).map((r) => r["范围"]),
    ["*", code],
  );
});

test("separate unavailable open, actual fills, signal transition, position and cumulative rather than terminal gaps", () => {
  const d = make(7);
  d.bars[1].available_at = cutAt(d.calendar[1], "17:30");
  const s = report(stage(d)),
    t = s.timing.data;
  assert.equal(t.a.missing, 0);
  assert.equal(t.b.missing, 1);
  assert.equal(t.b.endMissing, false);
  assert.equal(t.b.noOpen, 1);
  assert.deepEqual(t.days[0].a.order, t.days[0].b.order);
  assert.equal("status" in t.days[0].a.order, false);
  assert.equal(t.days[1].a.execution.status, "filled");
  assert.equal(t.days[1].b.execution.status, "unavailable");
  for (const k of ["review", "qualified", "fill", "position", "execution"]) assert.equal(t.first[k], d.calendar[1]);
  assert.equal(t.first.edge, d.calendar[2]);
  assert.equal(t.first.order, d.calendar[2]);
  assert.equal(t.first.equity, null);
  assert.equal(t.totals.equity, 0);
  assert.doesNotMatch(timingResults(s), /期末缺当日/);
  const csv = rows(s);
  assert.equal(csv.length, 14);
  assert.ok(Object.keys(csv[0]).length <= 50);
  assert.equal(csv[2]["账户"], "当前");
  assert.equal(csv[3]["账户"], "对照");
  assert.equal(
    csv.reduce((v, r) => v + Number(r["跨时点资料数"]), 0),
    1,
  );
  assert.equal(csv[2]["权益差（对照减当前）"], "");
  assert.equal(csv[3]["权益差（对照减当前）"], "0");
  assert.equal(csv[3]["执行结果"], "日线尚不可用");
  assert.equal(csv[3]["成交价"], "");
  assert.equal(csv[5]["累计缺线日"], "1");
  s.timing.scope = "fill";
  assert.equal(rows(s).length, 2 * t.totals.fill);
  s.timing.scope = "equity";
  assert.throws(() => rows(s), /没有记录/);
  const dry = report(stage(d), "15:59");
  assert.equal(dry.timing.data.b.endMissing, true);
  assert.match(timingResults(dry), /空仓结果不能衡量/);
  d.bars.at(-1).available_at = cutAt(d.calendar.at(-1), "17:59");
  assert.match(timingResults(report(stage(d))), /期末缺当日/);
});

test("a later revision changes a mark without rewriting the opening price or earlier sessions", () => {
  const d = make(10);
  const stamp = cutAt(d.calendar[1], "17:00");
  d.bars.push({
    ...d.bars[1],
    open: 9.8,
    high: 10.5,
    low: 9.8,
    close: 10.5,
    revision: 2,
    published_at: stamp,
    available_at: stamp,
  });
  const settings = { minimum: 1, limitPct: 2 };
  const later = report(stage(d, strategy(settings)));
  const earlier = report(stage(d, strategy({ ...settings, clock: "16:00" })), "18:00");
  const t = later.timing.data,
    u = earlier.timing.data;
  assert.equal(t.releases[0].kind, "revision");
  assert.deepEqual(t.totals, u.totals);
  const second = t.days[1];
  assert.equal(second.flags.bar, true);
  assert.equal(second.flags.fill, false);
  assert.equal(second.a.open, 10);
  assert.equal(second.a.execution.price, 10);
  assert.equal(second.a.close, 10.5);
  assert.equal(second.b.close, 10);
  assert.equal(second.equityDelta, -second.a.qty * 0.5);
  assert.equal(t.first.equity, d.calendar[1]);
  for (const [i, v] of t.days.entries()) {
    assert.deepEqual(v.a, u.days[i].b);
    assert.deepEqual(v.b, u.days[i].a);
    assert.equal(v.equityDelta + u.days[i].equityDelta, 0);
    assert.equal(v.benchmarkDelta + u.days[i].benchmarkDelta, 0);
  }
  const prefix = report(stage(d, { ...strategy(settings), end: d.calendar[0] })).timing.data;
  assert.deepEqual(t.days[0], prefix.days[0]);
  assert.equal(prefix.releases.length, 0);
  earlier.timing.view = "records";
  assert.equal(rows(earlier)[0]["当日可见一侧"], "对照");
});

test("off-session arrivals do not count, zero-lot attempts do not become orders and non-review days cannot trigger", () => {
  const d = make(11);
  const gap = d.calendar.splice(5, 1)[0];
  d.bars.splice(5, 1);
  d.factors.push({
    name: "duringGap",
    date: gap,
    value: 3,
    published_at: cutAt(gap, "16:30"),
    available_at: cutAt(gap, "17:30"),
  });
  d.bars[1].available_at = cutAt(d.calendar[1], "17:45");
  const t = report(stage(d, strategy({ capital: 100, interval: 2 }))).timing.data;
  assert.equal(t.releases.length, 1);
  assert.equal(t.totals.qualified, 1);
  assert.equal(t.totals.review, 0);
  assert.equal(t.reviews, 5);
  assert.equal(t.totals.order, 0);
  assert.ok(t.days.every((d) => !d.a.order && !d.b.order));
});

test("separate release dates, dividend claims, escaped IDs and same-day registration guard", () => {
  const d = make(9);
  div(d);
  const item = d.dividends[0];
  item.id = "=1+2<em>";
  item.available_at = cutAt(d.calendar[1], "17:00");
  const s = report(stage(d));
  s.timing.view = "records";
  s.timing.scope = "dividend";
  const [x] = rows(s);
  assert.equal(x["可用交易日"], d.calendar[1]);
  assert.equal(x["观察日或登记日"], d.calendar[2]);
  assert.equal(x["名称或编号"], "'=1+2<em>");
  assert.match(timingResults(s), /&lt;em&gt;/);
  assert.doesNotMatch(timingResults(s), /1\+2<em>/);
  item.available_at = cutAt(item.record_date, "17:00");
  const w = stage(d);
  assert.throws(() => report(w), /登记日决策时点/);
  assert.equal(w.result, w.full);
});

test("blocked orders are not fills and users cannot export stale results, blind futures or malformed scopes", () => {
  const d = make(24);
  quote(d, 1, 11, 11, { status: "up_locked", upper: 11, available_at: cutAt(d.calendar[1], "17:30") });
  const w = stage(d);
  const s = report(w),
    t = s.timing.data;
  assert.equal(t.days[1].flags.execution, true);
  assert.equal(t.days[1].flags.fill, false);
  assert.equal(t.days[1].a.execution.status, "up_locked");
  assert.equal(t.days[1].b.execution.status, "unavailable");
  s.page = 1;
  assert.equal(rows(s).length, 48);
  for (const clock of ["14:59", "00:00", "24:00", "17:60", "18:00", "18:00:01", 0, null]) {
    assert.throws(() => report(w, clock), /时点|决策时间/);
  }
  s.dirty = true;
  assert.throws(() => rows(s), /重新对照/);
  assert.doesNotMatch(timingResults(s), /data-timing-results|timing-export/);
  s.dirty = false;
  assert.equal(rows(s).length, 48);
  s.timing.scope = "constructor";
  assert.throws(() => rows(s), /范围/);
  s.timing.scope = "all";
  s.timing.clock = "16:30";
  assert.throws(() => rows(s), /重新对照/);
  s.timing.clock = "16:00";
  s.blind = true;
  w.handle("blind", { date: d.calendar[7] });
  assert.throws(() => report(w), /盲复盘/);
  assert.throws(() => rows(s), /重新对照/);
  w.handle("back");
  s.blind = false;
  s.result = w.handle("run", strategy({ hold: 3 }));
  assert.throws(() => rows(s), /重新对照/);
});
