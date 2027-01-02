// Sensitivity to observations sharing a trading date. Neither alter the tape
// nor pretend these are independent shocks. Keep the original review grid.
import { check, choice, dateOf } from "./common.js?v=028d5d23d73b";
import { horizons } from "./cohorts.js?v=ccdf753c4769";

function group() {
  return { on: 0, off: 0, sumOn: 0n, sumOff: 0n };
}

function count(g, r, sign) {
  g[r.bucket] += sign;
  g[r.bucket === "on" ? "sumOn" : "sumOff"] += sign === 1 ? r.units : -r.units;
}

// Observed moves are already stored in millionths of a percentage point.
// Round the difference once, at that precision. Exact halves round toward +infinity.
function gap(all, omit = group()) {
  const n = BigInt(all.on - omit.on), m = BigInt(all.off - omit.off);
  if (!n || !m) return null;
  const top = (all.sumOn - omit.sumOn) * m - (all.sumOff - omit.sumOff) * n;
  const den = n * m;
  const twice = 2n * (top < 0n ? -top : top);
  const units = (twice + den - (top < 0n ? 1n : 0n)) / (2n * den);
  return Number(top < 0n ? -units : units) / 1e6;
}

function classify(before, after) {
  if (after == null) return "missing";
  if (before === after) return "equal";
  if (!before || !after) return "zero";
  return Math.sign(before) === Math.sign(after) ? "same" : "flip";
}

export function windowImpact(days, report) {
  const horizon = choice(report.horizon, horizons, "观察窗口");
  const index = new Map();
  let last = "";
  for (const [i, d] of days.entries()) {
    dateOf(d.date, "交易日");
    check(d.date > last, "交易日须递增且不能重复");
    index.set(d.date, i);
    last = d.date;
  }
  const all = group(), observations = [];
  let previous = -1;
  for (const row of report.rows) {
    const i = index.get(row.date);
    check(i > previous, "复核日期未对齐");
    previous = i;
    if (row.status !== "mature") {
      choice(row.status, ["unknown", "immature", "blocked", "missing"], "观察状态");
      check(row.move == null, "未纳入的观察不应有涨幅");
      continue;
    }
    choice(row.bucket, ["on", "off"], "样本分组");
    check(i + horizon < days.length && days[i + 1].date === row.start && days[i + horizon].date === row.until,
      "观察起止日与窗口不符");
    check(Number.isFinite(row.move) && Math.abs(row.move) < 1e21 &&
      Number(row.move.toFixed(6)) === row.move, "观察涨幅应使用原记录精度");
    const r = { start: i + 1, end: i + horizon, row, bucket: row.bucket,
      units: BigInt(row.move.toFixed(6).replace(".", "")) };
    count(all, r, 1);
    observations.push(r);
  }
  check(all.on === report.overall.on.n && all.off === report.overall.off.n, "纳入次数不一致");
  const original = gap(all);
  const spans = [], omit = group();
  let first = 0, next = 0, covered = 0, changed = 0, flips = 0, unavailable = 0, peak = 0;
  let min = null, max = null;
  // Every valid observation has the same horizon. Enter and leave once in
  // chronological order. Coalesce only while the exact set of rows is unchanged.
  for (let i = 0; i < days.length; i++) {
    while (first < next && observations[first].end < i) count(omit, observations[first++], -1);
    while (next < observations.length && observations[next].start === i) count(omit, observations[next++], 1);
    if (first === next) continue;
    covered++;
    peak = Math.max(peak, next - first);
    const prev = spans.at(-1);
    if (prev && prev.first === first && prev.next === next) {
      prev.through = days[i].date;
      prev.days++;
      continue;
    }
    const after = gap(all, omit);
    spans.push({
      from: days[i].date, through: days[i].date, days: 1, first, next,
      on: omit.on, off: omit.off, leftOn: all.on - omit.on, leftOff: all.off - omit.off,
      after, status: classify(original, after),
    });
  }
  let weight = 0;
  for (const s of spans) {
    weight += s.days * (s.on + s.off);
    if (s.after == null) unavailable += s.days;
    else {
      if (min == null || s.after < min.after) min = s;
      if (max == null || s.after > max.after) max = s;
      if (s.status === "flip") {
        flips++;
        changed += s.days;
      }
    }
  }
  check(weight === observations.length * horizon, "覆盖窗口与观察天数不符");
  return { on: all.on, off: all.off, original, covered, peak, changed, flips, unavailable, min, max,
    spans, samples: observations.map((o) => o.row) };
}
