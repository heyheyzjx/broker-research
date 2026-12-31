import { check, round } from "./common.js?v=028d5d23d73b";

// Decisions execute no earlier than the next session. The first close is
// therefore the initial capital. Neither this report nor its ranks feed signals.
export function drawdowns({ days }) {
  const rows = [];
  let peak = 0,
    trough = 0;
  function record(end, recovered) {
    rows.push({
      peak,
      trough,
      end,
      recovered,
      depth: (100 * (days[peak].equity - days[trough].equity)) / days[peak].equity,
      underwater: end - peak - Number(recovered),
      descent: trough - peak,
      recovery: recovered ? end - trough : null,
    });
  }
  for (let i = 1; i < days.length; i++) {
    if (days[i].equity >= days[peak].equity) {
      if (trough !== peak) record(i, true);
      // Use the last equal high. An account sitting in cash at a high is not underwater.
      peak = trough = i;
    } else if (days[i].equity < days[trough].equity) {
      trough = i;
    }
  }
  if (trough !== peak) record(days.length - 1, false);
  return rows;
}

// Both endpoints are closes. Fills, costs and time in the market belong
// to (start, end]. No projected fills and no additional exit costs.
export function phase({ days, orders }, start, end) {
  check(
    Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end < days.length,
    "请选择当前回测范围内的收盘区间",
  );
  const a = days[start],
    b = days[end];
  const change = (key) => round(b[key] - a[key], 2);
  const pct = (key) => (a[key] > 0 ? round(100 * (b[key] / a[key] - 1)) : null);
  let filled = 0,
    unfilled = 0,
    holding = 0;
  for (let i = start + 1; i <= end; i++) {
    const d = days[i];
    if (d.qty > 0) holding++;
    if (d.execution) {
      if (orders[d.execution - 1].status === "filled") filled++;
      else unfilled++;
    }
  }
  return {
    pnl: change("equity"),
    realized: change("realized"),
    floating: change("floating"),
    returnPct: pct("equity"),
    benchmark: pct("benchmark"),
    cost: round(change("fees") + change("slippage"), 2),
    holding,
    filled,
    unfilled,
    stale: b.stale - a.stale,
  };
}
