import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, div, replay } from "./fixture.mjs";
import { study } from "../../assets/signal-lab/engine/analytics.js";
import { firstTouch } from "../../assets/signal-lab/engine/first-touch.js";
import { touchCSV, touchPane } from "../../assets/signal-lab/ui/first-touch.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";

function view(raw, opts = {}, change = {}) {
  const result = replay(raw);
  return {
    view: "study",
    tab: "events",
    result,
    eventTouch: true,
    events: study(result.days, { focus: 5, ...opts }),
    touch: { gain: 300, loss: 200, filter: "eligible", page: 0, date: "", ...change },
  };
}
const get = (s) => firstTouch(s.result.days, s.events, s.touch);
const rows = (s, path = false) => {
  const [head, ...records] = csvRows(touchCSV(s, path));
  assert.equal(new Set(head).size, head.length);
  return records.map((values) => {
    assert.equal(values.length, head.length);
    return Object.fromEntries(head.map((k, j) => [k, values[j]]));
  });
};

test("开盘已到任一界有先后，界内开盘双触不按收盘方向猜测", () => {
  for (const [open, side, phase] of [
    [10.3, "up", "open"],
    [9.8, "down", "open"],
    [10, "both", "range"],
  ]) {
    const d = make(8);
    quote(d, 2, open, 10.3, { high: 10.3, low: 9.8 });
    quote(d, 5, 10, open < 10 ? 10.1 : 9.9);
    const s = view(d);
    const r = get(s);
    const first = r.rows[0];
    assert.equal(r.n, 1);
    assert.equal(first.outcome, side);
    assert.equal(first.first.k, 2);
    assert.equal(first.first.phase, phase);
    assert.equal(first.flip, side !== "both");
    assert.equal(r.flips.up + r.flips.down, Number(first.flip));
    assert.equal(r.counts[side], 1);
    if (side === "both") assert.equal(r.counts.up + r.counts.down, 0);
    const full = get({ ...s, touch: { ...s.touch, date: d.calendar[0] } });
    assert.deepEqual(full.rows, r.rows);
    assert.equal(full.path[1], full.focus.first);
    assert.equal(full.path.length, 5);
  }
});

test("信号日本身不参与，首个可买开盘后用盘中高低点，之后的反向触及不覆盖首次", () => {
  const d = make(8);
  quote(d, 0, 20, 20, { low: 1, high: 40 });
  quote(d, 1, 10, 10, { low: 9.8 });
  quote(d, 2, 12);
  const s = view(d);
  assert.equal(get(s).rows[0].outcome, "down");
  assert.equal(get(s).rows[0].first.phase, "range");
  assert.equal(get(s).rows[0].first.date, d.calendar[1]);
  assert.equal(get(view(d, { focus: 1 })).rows[0].outcome, "down");
  assert.equal(get(view(d, { focus: 1 }, { loss: 201 })).rows[0].outcome, "neither");
});

test("开仓除息不享有，后续按权益计入，停牌参考价不能触线，复牌跳空先于日内", () => {
  const d = make(9);
  div(d, 1, 6, 1);
  div(d, 2, 7, 0.3);
  quote(d, 3, 8, 8, { status: "suspended", volume: 0 });
  quote(d, 4, 10, 9.6, { low: 9, high: 11 });
  const t = get(view(d, { separate: false }, { date: d.calendar[1] }));
  assert.deepEqual(
    t.path.slice(0, 3).map((x) => [x.phase, x.income]),
    [
      ["inside", 0],
      ["suspended", 0.3],
      ["open", 0.3],
    ],
  );
  assert.equal(t.focus.outcome, "up");
  assert.equal(t.focus.first.date, d.calendar[4]);
});

test("微小现金恰到阈值才算触及，不用显示精度比较", () => {
  const d = make(8);
  d.instruments[0].tick = 0.0001;
  for (let i = 0; i < 8; i++) quote(d, i, 0.01);
  div(d, 1, 5, 0.000001);
  assert.equal(get(view(d, {}, { gain: 2 })).rows[0].outcome, "neither");
  const row = get(view(d, {}, { gain: 1 })).rows[0];
  assert.equal(row.upper, 0.010001);
  assert.equal(row.first.k, 2);
  assert.equal(row.outcome, "up");
});

test("同日修订改变开盘时先标待核，后续触线不能补出先后，已确定的首触不受影响", () => {
  const d = make(10);
  quote(d, 2, 10, 10, { high: 11 });
  for (const j of [1, 3])
    d.bars.push({
      ...d.bars[j],
      available_at: d.bars[j].available_at.replace("16:00", "17:00"),
      open: 10.1,
      high: 10.1,
      revision: 2,
    });
  const r = get(view(d, { separate: false }, { date: d.calendar[0] }));
  assert.equal(r.focus.outcome, "gap");
  assert.equal(r.focus.first.k, 1);
  assert.equal(r.path[1].side, "up");
  assert.equal(r.rows[1].outcome, "up");
  assert.equal(r.rows[1].first.k, 1);
});

test("剔除重叠、期末停牌、缺失、次日封板和未满期不混入分母，提前触线也不例外", () => {
  const d = make(28);
  quote(d, 1, 10, 10, { high: 11 });
  quote(d, 5, 10, 10, { status: "suspended", volume: 0 });
  quote(d, 8, 10, 10, { upper: 10, status: "up_locked" });
  d.bars[15].available_at = d.bars[16].available_at;
  for (const mode of ["raw", "all", "edge"])
    for (const separate of [true, false]) {
      const s = view(d, { mode, separate }, { filter: "all" });
      const r = get(s);
      const base = s.events.rows.find((x) => x.h === 5);
      assert.equal(r.n, base.n);
      assert.equal(r.rows.length, base.triggered);
      assert.equal(r.counts.excluded, base.skipped + base.missing + base.blocked + base.immature);
      assert.equal(
        Object.values(r.counts).reduce((a, b) => a + b, 0),
        base.triggered,
      );
      assert.equal(r.rows[0].outcome, "excluded");
      assert.equal(r.rows[0].point.status, "missing");
      assert.ok(r.rows.filter((x) => x.outcome === "excluded").every((x) => !x.first));
      if (mode === "raw" && separate) {
        assert.ok(base.skipped && base.missing && base.immature && base.blocked);
        assert.equal(rows(s).length, r.rows.length);
      }
    }
});

test("筛选、路径和 CSV 均锁定研究与样本，拒绝盲复盘、脏草稿、失效明细及任意阈值", () => {
  const d = make(20);
  quote(d, 1, 10, 10, { high: 10.3 });
  quote(d, 5, 9.88);
  const s = view(d, {}, { date: d.calendar[0], filter: "flip" });
  const before = structuredClone(s);
  assert.match(touchPane(s, ""), /先触上界/);
  assert.match(touchPane(s, ""), /第 1 日 · 日内触上界 · 含息区间 10 至 10.3/);
  const [signal] = rows(s);
  assert.equal(signal.研究编号, s.result.stamp.runId);
  assert.equal(signal.数据编号, s.result.stamp.dataId);
  assert.equal(signal.规则编号, s.result.stamp.ruleId);
  assert.equal(signal.数据类型, "合成样本");
  assert.equal(signal.结果, "先触上界");
  assert.equal(signal.到期反向, "是");
  const path = rows(s, true);
  assert.equal(path.length, 5);
  assert.deepEqual(
    path.map((r) => r.交易日),
    d.calendar.slice(1, 6),
  );
  assert.equal(path.filter((r) => r.首次触及或待核 === "是").length, 1);
  assert.deepEqual(s, before);
  for (const patch of [{ blind: true }, { dirty: true }, { eventTouch: false }, { tab: "scan" }, { view: "review" }]) {
    assert.throws(() => touchCSV({ ...s, ...patch }));
    assert.throws(() => touchCSV({ ...s, ...patch }, true));
  }
  for (const change of [{ gain: 1 }, { filter: "__proto__" }, { filter: "down" }, { date: d.calendar[19] }])
    assert.throws(() => touchCSV({ ...s, touch: { ...s.touch, ...change } }, true));
  assert.throws(() => firstTouch(s.result.days, s.events, { gain: 0 }));
  assert.throws(() => firstTouch(s.result.days, s.events, { loss: 10000 }));
  assert.throws(() => firstTouch(s.result.days, s.events, { gain: 1.5 }));
  assert.throws(() => firstTouch(s.result.days.slice(1), s.events));
  const short = view(make(4));
  assert.equal(get(short).n, 0);
  assert.doesNotMatch(touchPane(short, ""), /NaN|Infinity|undefined/);
  assert.throws(() => touchCSV(short));
});
