import { check } from "./common.js?v=028d5d23d73b";
import { relative } from "./relative.js?v=77381a6d95a6";

function cents(n) {
  const amount = Math.round(n * 100);
  check(Number.isSafeInteger(amount) && amount > 0 && amount / 100 === n, "相对回撤需要两边都有按分记录的正权益");
  return BigInt(amount);
}

function percent(change, basis) {
  return Number(change * 100n) / Number(basis);
}

// Compare the ratios before converting to numbers. Even a non-zero fall
// can disappear when two large, nearby account ratios round to the same double.
const difference = (a, b) => a.strategy * b.hold - b.strategy * a.hold;
const depthOrder = (a, b) => {
  const gap = a.loss * b.basis - b.loss * a.basis;
  return gap === 0n ? a.peak - b.peak : gap > 0n ? -1 : 1;
};

export function relativePeriods(days) {
  check(days.length > 0, "缺少回测交易日");
  const points = days.map((d) => ({ strategy: cents(d.equity), hold: cents(d.benchmark) }));
  const periods = [];
  let peak = 0,
    trough = 0,
    worst = null,
    longest = 0;
  function record(end, recovered) {
    const loss = difference(points[peak], points[trough]);
    const basis = points[peak].strategy * points[trough].hold;
    const p = {
      peak,
      trough,
      end,
      recovered,
      loss,
      basis,
      depth: percent(loss, basis),
      underwater: end - peak - Number(recovered),
      recovery: recovered ? end - trough : null,
    };
    if (!worst || depthOrder(p, worst) < 0) worst = p;
    longest = Math.max(longest, p.underwater);
    periods.push(p);
  }
  for (const [i, point] of points.entries()) {
    if (difference(point, points[peak]) >= 0n) {
      if (trough !== peak) record(i, true);
      peak = trough = i;
    } else if (difference(point, points[trough]) < 0n) {
      trough = i;
    }
  }
  if (trough !== peak) record(points.length - 1, false);
  return { points, periods, worst, longest, depthOrder };
}

// A and B are the strategy and buy-and-hold accounts. The change in
// A/B from a to b is (ΔA * B[a] - ΔB * A[a]) / (A[a] * B[b]) relative
// to its starting ratio. Attribute each cent on this SAME interval basis.
// Day-to-day percentages with changing denominators are never added.
export function relativeRisk(result) {
  const report = relativePeriods(result.days);
  const { points } = report;
  const { rows } = relative(result);
  function path(start, end) {
    check(
      Number.isInteger(start) && start >= 0 && Number.isInteger(end) && end >= start && end < points.length,
      "请选择本次回测中的相对回撤区间",
    );
    const a = points[start];
    const totals = { price: 0n, income: 0n, fee: 0n, slip: 0n };
    let missing = 0;
    const trail = [];
    for (let i = start; i <= end; i++) {
      const row = i > start ? rows[i - 1] : null;
      if (row) {
        if (row.stale) missing++;
        for (const k of Object.keys(totals)) {
          const weighted = BigInt(row.account[k]) * a.hold - BigInt(row.base[k]) * a.strategy;
          totals[k] += k === "fee" || k === "slip" ? -weighted : weighted;
        }
      }
      const b = points[i];
      const basis = a.strategy * b.hold;
      const gap = difference(b, a);
      const { price, income, fee, slip } = totals;
      check(price + income + fee + slip === gap, "相对回撤与两账户逐分变动不符", result.days[i].date);
      trail.push({
        index: i,
        change: percent(gap, basis),
        strategy: percent(b.strategy - a.strategy, a.strategy),
        hold: percent(b.hold - a.hold, a.hold),
        price: percent(price, basis),
        income: percent(income, basis),
        fee: percent(fee, basis),
        slip: percent(slip, basis),
        missing,
      });
    }
    return trail;
  }
  return { ...report, path };
}
