import { check } from "./common.js?v=028d5d23d73b";
import { triggerRuns } from "./trigger-runs.js?v=704a0639d6e8";
import { signalRoutes } from "./disposition.js?v=e4b8a256dc83";

const filled = (row) => row.stage === "closed" || row.stage === "open";

function summarize(rows, next) {
  const first = rows[0];
  const buys = rows.filter(filled);
  return {
    start: first.date,
    end: rows.at(-1).date,
    prior: first.point.previous,
    confirmed: first.point.confirmed,
    following: next?.date ?? null,
    boundary: next?.bucket ?? "end",
    startHeld: first.stage === "occupied",
    occupied: rows.filter((r) => r.stage === "occupied").length,
    pending: rows.at(-1).stage === "pending",
    fills: buys.length,
    firstBuy: buys[0] ?? null,
    rows,
  };
}

// Keep the whole history even when returning from a sampled price comparison.
// A segment owns decisions made at its closes, including a fill after its last review.
export function episodes(result, { mode, horizon } = {}) {
  const series = triggerRuns(result, { mode, horizon });
  const signals = series.rows.filter((r) => r.bucket === "on");
  const routes = signalRoutes(result, signals, series.mode);
  const groups = [];
  let current = [],
    cursor = 0;
  for (const point of series.rows) {
    if (point.bucket !== "on") {
      if (current.length) groups.push(summarize(current, point));
      current = [];
      continue;
    }
    const row = routes[cursor++];
    check(row.point === point && point.length === current.length + 1, "连续触发日期无法核对", point.date);
    current.push(row);
  }
  if (current.length) groups.push(summarize(current));
  const count = (matches) => groups.filter(matches).length;
  return {
    mode: series.mode,
    interval: series.interval,
    horizon: series.horizon,
    groups,
    triggers: signals.length,
    confirmed: count((g) => g.confirmed),
    startHeld: count((g) => g.startHeld),
    traded: count((g) => g.fills > 0),
    multiple: count((g) => g.fills > 1),
    pending: count((g) => g.pending),
    delayed: count((g) => g.firstBuy && g.firstBuy.date !== g.start),
    fills: routes.filter(filled).length,
  };
}
