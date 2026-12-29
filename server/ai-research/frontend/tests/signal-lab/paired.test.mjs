import test from "node:test";
import assert from "node:assert/strict";
import { code, make, quote, strategy, replay, cond } from "./fixture.mjs";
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
