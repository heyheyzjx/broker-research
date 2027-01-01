import test from "node:test";
import assert from "node:assert/strict";
import { defaults, evidenceReader, exitBoundary, limits, sampleSize } from "../../assets/signal-lab/engine/screen.js";

const trade = (c, id) => ({ id, entry: "2025-01-02", exit: "2025-01-03", pnl: c / 100, days: 1, returnPct: 0 });
const easy = limits({ minimum: 4, rate: 50, floor: 0 });
const edge = (values, rule = easy, cents = 0) => exitBoundary(values.map(trade), rule, cents);

test("the rolling boundary uses net cents, excludes one largest winner, and counts a flat close as a non-win", () => {
  assert.equal(edge([100, 100, -50]).minimum, -49);
  assert.equal(edge([100, 100, -99]).minimum, 0);
  assert.equal(edge([100, 100, -100]).minimum, 1);
  assert.equal(edge([100, 100, -150]).minimum, 51);
  assert.equal(edge([100, 100, -50], limits({ ...easy, rate: 51 })).minimum, 1);
  assert.equal(edge([100, 100, -50], limits({ ...easy, floor: 20 })).minimum, 1);
  assert.equal(edge([100, 100, -50], limits({ ...easy, floor: 40 })).minimum, null);
  assert.deepEqual(edge([]).best.fails, ["minimum", "profit"]);
  assert.deepEqual(edge([100, 100, -200], easy, 1e8).trial.fails, ["profit"]);
  assert.equal(edge([100, 100, -200]).minimum, null);
  const dropped = edge([5000, ...Array(10).fill(1), ...Array(9).fill(-2)]);
  assert.equal(dropped.dropped.pnl, 50);
  assert.equal(dropped.trial.n, sampleSize);
  assert.equal(dropped.minimum, null);
});

test("one-close trials agree with a fresh decision at both sides of every calculated boundary", () => {
  for (const rule of [defaults, easy, limits({ floor: 60 }), limits({ rate: 100 })]) {
    for (let i = 0; i <= sampleSize; ++i) {
      const sample = Object.freeze(Array.from({ length: i }, (_, j) => Object.freeze(trade(
        (j % 4 === 0 ? -65 : j % 3 === 0 ? 0 : 117) * (j + 1), j))));
      const { minimum } = exitBoundary(sample, rule);
      for (const c of [-1e6, -1, 0, 1, 1e6, ...(minimum == null ? [] : [minimum - 1, minimum, minimum + 1])]) {
        const trades = [...sample, trade(c, i)];
        const days = [{ closed: i + 1, drawdown: 0 }];
        const actual = evidenceReader({ days, trades }, rule)(0, 0);
        const { trial } = exitBoundary(sample, rule, c);
        for (const key of ["wins", "n", "interval", "fails"]) assert.deepEqual(trial[key], actual[key]);
        // Floating point sums in the reference may round to negative zero.
        assert.ok(trial.withoutTop === actual.withoutTop);
        assert.equal(actual.fails.length === 0, minimum !== null && c >= minimum);
      }
    }
  }
  assert.throws(() => edge([1, 2, 3], easy, 0.5));
  assert.throws(() => edge(Array(21).fill(10)));
  assert.equal(edge([1e14, -1e14, 1]), null);
});
