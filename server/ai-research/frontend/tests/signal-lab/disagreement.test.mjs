import test from "node:test";
import assert from "node:assert/strict";
import { disagreement, scopes } from "../../assets/signal-lab/engine/disagreement.js";
import { compareDecisions } from "../../assets/signal-lab/engine/decisions.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { disagreementView, disagreementCSV } from "../../assets/signal-lab/ui/disagreement.js";
import { journalTable } from "../../assets/signal-lab/ui/journal.js";
import { make, quote, replay, div, strategy, cond } from "./fixture.mjs";

const one = { view: "disagreement", mode: "blind", horizon: 1 };
const note = (d, action, mode = "blind", confidence = 80) => ({
  date: d.date,
  action,
  confidence,
  mode,
  thesis: "private-thesis",
  review: "",
});

function sample(moves, sides = []) {
  const result = replay(make(Math.max(10, moves.length + 1)));
  const notes = moves.map((move, i) => {
    const d = result.days[i];
    d.decision = sides[i] === "out" ? "hold" : "wait";
    Object.assign(result.days[i + 1], { tradedOpen: 100, close: 100 + move, canBuy: true });
    return note(d, sides[i] === "out" ? "avoid" : "hold");
  });
  return { result, notes, info: { simulated: true }, page: 0, index: 0, outcomes: one, tab: "outcomes", filter: "" };
}

test("分歧复核按取向配对，含持平，空仓零收益，逐笔去掉不改样本", () => {
  const {
    result: { days },
    notes,
  } = sample([5, -3, -2, 12, 0], ["in", "in", "out", "out", "out"]);
  const state = JSON.stringify({ days, notes });
  const r = disagreement(days, notes, one);
  const seq = [...r.visible].reverse();
  assert.deepEqual(
    seq.map((x) => x.outcome),
    ["stayed", "slipped", "avoided", "missed", "flat"],
  );
  assert.deepEqual(
    seq.map((x) => x.gap),
    [5, -3, 2, -12, 0],
  );
  assert.deepEqual(r.all, { total: 5, n: 5, mine: 2, plan: 2, flat: 1, mean: -1.6 });
  assert.deepEqual(r.add, { total: 2, n: 2, mine: 1, plan: 1, flat: 0, mean: 1 });
  assert.deepEqual(r.reduce, { total: 3, n: 3, mine: 1, plan: 1, flat: 1, mean: -10 / 3 });
  assert.deepEqual(
    seq.map((x) => x.without),
    [-3.25, -1.25, -2.5, 1, -2],
  );
  assert.equal(r.lowest.date, days[0].date);
  assert.equal(r.highest.date, days[3].date);
  assert.equal(r.changes, 1);
  const changes = disagreement(days, notes, one, "changes");
  assert.deepEqual(changes.visible, [seq[3]]);
  assert.deepEqual(changes.all, r.all);
  assert.equal(JSON.stringify({ days, notes }), state);
});

test("一致、仅观察和低信心笔记占用原窗口，不能先选分歧再排除重叠", () => {
  const {
    result: { days },
    notes,
  } = sample(Array(19).fill(1));
  notes.length = 15;
  notes[0].action = "watch";
  notes[5].action = "avoid";
  notes[10].confidence = 15;
  const options = { ...one, horizon: 5, band: "high", separate: true };
  const r = disagreement(days, notes, options);
  assert.equal(r.candidates, 14);
  assert.equal(r.watching, 1);
  assert.equal(r.all.total, 12);
  assert.equal(r.all.mean, null);
  assert.equal(r.lowest, null);
  assert.ok(r.visible.every((x) => x.move === 1 && x.status === "overlap" && x.outcome === null && x.gap === null));
  assert.equal(disagreement(days, notes, { ...options, separate: false }).all.n, 12);
  const rest = disagreement(days, notes, { ...options, band: "low" });
  assert.equal(rest.all.n, 1);
  assert.equal(rest.highest, null);
  assert.equal(rest.visible[0].without, null);
  assert.equal(rest.visible[0].changed, null);
});

test("含息口径沿用判断复核，未成交不改取向，观察不全不给结果", () => {
  const raw = make(17);
  div(raw, 2, 5, 0.5);
  quote(raw, 7, 11);
  quote(raw, 10, 10, 10, { status: "suspended", volume: 0 });
  const result = replay(raw, strategy({}, { entry: [cond("close", "gt", 999)] }));
  const notes = [0, 4, 6, 9, 16].map((i) => note(result.days[i], "buy"));
  const r = disagreement(result.days, notes, { ...one, separate: false, horizon: 5 });
  const seq = [...r.visible].reverse();
  assert.equal(seq[0].gap, 5);
  assert.equal(seq[1].gap, 0); // No cash granted on the observation's first day.
  assert.equal(seq.at(-1).status, "immature");
  assert.ok(!seq[3].included && seq[3].gap === null);
  result.days[6].decision = "buy";
  notes[2].action = "avoid";
  Object.assign(result.days[7], { qty: 0, tradedOpen: 11, canBuy: true, close: 10 });
  const missed = disagreement(result.days, notes, one).visible.find((x) => x.date === result.days[6].date);
  assert.equal(missed.reached, false);
  assert.equal(missed.outcome, "avoided");
  assert.ok(missed.gap > 9);
});

test("去掉一笔可变为或离开持平，近零与极值保留准确偏向，并列按最早判断日", () => {
  for (const [moves, changes, sign] of [
    [[0.1, 0.2, -0.3], 3, 0],
    [[5, -5, -9], 1, -1],
    [[1e11, 0.000001, 0], 0, 1],
    [[1e11, -0.000001, 0], 1, 1],
    [[2, 2, 2], 0, 1],
  ]) {
    const s = sample(moves);
    const r = disagreement(s.result.days, s.notes.reverse(), one);
    assert.equal(Math.sign(r.all.mean), sign);
    assert.equal(r.changes, changes);
    assert.equal(r.lowest.date, s.result.days[moves.indexOf(Math.max(...moves))].date);
    assert.equal(r.highest.date, s.result.days[moves.indexOf(Math.min(...moves))].date);
    if (moves[0] === 1e11) assert.equal(r.lowest.without, moves[1] / 2);
  }
});

test("导出按分歧范围包含所有页，原始判断与复核文字不出现在表中，盲复盘隔离", () => {
  const s = sample(Array.from({ length: 50 }, (_, i) => (i % 5) - 2));
  s.page = 1;
  s.notes[3].review = "private-review";
  s.notes[1].mode = "review";
  const json = JSON.stringify(s.result);
  assert.match(journalTable(s), /逐笔查分歧/);
  assert.equal((journalTable(s).match(/pair-summary/g) || []).length, 2);
  assert.match(journalTable(s), /其余判断的平均方向差|单独改变全组偏向/);
  for (const scope of Object.keys(scopes)) {
    s.filter = scope;
    const [header, ...rows] = csvRows(disagreementCSV(s));
    assert.equal(new Set(header).size, header.length);
    const r = disagreement(s.result.days, s.notes, s.outcomes, scope);
    assert.equal(rows.length, r.visible.length);
    assert.ok(rows.every((row) => row.length === header.length && row[header.indexOf("全组已纳入")] === "49"));
    assert.doesNotMatch(JSON.stringify(rows) + journalTable(s), /private-review|private-thesis/);
    if (!scope) assert.equal(rows.length, 49);
    if (scope === "open") assert.equal(rows.length, 48);
  }
  assert.equal(JSON.stringify(s.result), json);
  assert.throws(() => disagreement(s.result.days, s.notes, one, "bad"));
  s.blind = true;
  for (const f of [disagreementCSV, disagreementView, journalTable]) assert.throws(() => f(s), /结束盲复盘/);
});

test("五种窗口逐日核对原有分歧，不让明细、信心与回避改变观察窗口", () => {
  const { days } = replay(make(93));
  const notes = days.map((d, i) =>
    note(
      d,
      ["hold", "sell", "watch", "buy", "avoid"][i % 5],
      i % 6 === 5 ? "review" : "blind",
      [5, 50, 79.999, 80, 100][i % 5],
    ),
  );
  for (const horizon of [1, 5, 10, 20, 60])
    for (const separate of [true, false])
      for (const band of ["all", "low", "mid", "high"])
        for (const mode of ["blind", "review"]) {
          const options = { horizon, separate, band, mode };
          const r = disagreement(days, notes, options);
          const original = compareDecisions(days, notes, options, "different");
          assert.equal(r.all.total, original.visible.length);
          assert.equal(r.all.n, original.different.included);
          assert.equal(r.add.n + r.reduce.n, r.all.n);
          assert.equal(r.all.mine + r.all.flat + r.all.plan, r.all.n);
          for (const [i, row] of r.visible.entries()) {
            const { outcome, gap, without, changed, ...same } = row;
            assert.deepEqual(same, original.visible[i]);
            assert.equal(gap === null, !same.included);
            assert.equal(outcome === null, !same.included);
            if (!same.included || r.all.n === 1) {
              assert.equal(without, null);
              assert.equal(changed, null);
            } else {
              const left = original.visible.filter((x) => x.included && x.date !== row.date);
              assert.ok(
                Math.abs(without - left.reduce((a, x) => a + (x.mine ? x.move : -x.move), 0) / left.length) < 1e-8,
              );
            }
          }
        }
});
