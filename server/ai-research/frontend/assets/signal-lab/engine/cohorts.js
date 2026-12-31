import { check, choice, integer, mean, median, round } from "./common.js?v=028d5d23d73b";
import { reviewOutcome } from "./analytics.js?v=f22181957f40";
import { layerKeys } from "./policy.js?v=9b6bbd1b296a";

export const horizons = [1, 5, 10, 20, 60];

// An unavailable verdict is neither a negative signal nor evidence about a future return.
// A completed layer may be decidable even if an individual rule in that layer was unknown.
function bucket(day, mode) {
  if (day.status === "unavailable" || day.status === "suspended") return ["unknown", day.status];
  const keys = mode === "raw" ? ["entry"] : layerKeys;
  const undecided = keys.find((k) => typeof day.checks[k].pass !== "boolean");
  if (undecided) return ["unknown", undecided];
  const failed = mode === "raw" ? (day.checks.entry.pass ? null : "entry") : day.rejection;
  return failed ? ["off", failed] : ["on", null];
}

function group(values) {
  const n = values.length;
  return {
    n,
    mean: round(mean(values)),
    median: round(median(values)),
    winRate: n ? round((100 * values.filter((v) => v > 0).length) / n) : null,
  };
}
function summary(rows) {
  const on = [],
    off = [];
  const counts = { unknown: 0, immature: 0, blocked: 0, missing: 0 };
  for (const r of rows) {
    if (r.status !== "mature") counts[r.status]++;
    else (r.bucket === "on" ? on : off).push(r.move);
  }
  return {
    total: rows.length,
    counts,
    on: group(on),
    off: group(off),
    diff: on.length && off.length ? round(mean(on) - mean(off)) : null,
  };
}

// Fix the phase before inspecting any verdict or subsequent quote. Skips cannot
// move later dates forward. Phase 0 describes the full, possibly overlapping series.
export function cohorts(result, { mode = "all", horizon = 20, phase = 0 } = {}) {
  choice(mode, ["all", "raw"], "对照信号");
  horizon = choice(integer(horizon, 1, 60, "观察窗口"), horizons, "观察窗口");
  const interval = integer(result.request.settings.interval, 1, 60, "复核间隔");
  const stride = Math.ceil(horizon / interval);
  phase = integer(phase, 0, stride, "对照起点");
  const offsets = Array.from({ length: stride }, () => []);
  const groups = new Map(),
    rows = [];
  let j = 0,
    last = null;
  for (const [i, d] of result.days.entries()) {
    if (!d.review) continue;
    check(last == null || i - last === interval, "复核间隔不一致，请重新计算");
    last = i;
    const index = j++ % stride;
    const [side, reason] = bucket(d, mode);
    const outcome = side === "unknown" ? { status: "unknown" } : reviewOutcome(result.days, i, horizon);
    const row = {
      date: d.date,
      phase: index + 1,
      bucket: side,
      reason,
      status: outcome.status,
      move: outcome.move ?? null,
      start: side === "unknown" ? null : (result.days[i + 1]?.date ?? null),
      until: outcome.until ?? null,
    };
    offsets[index].push(row);
    if (phase && phase !== row.phase) continue;
    const year = row.date.slice(0, 4);
    if (!groups.has(year)) groups.set(year, []);
    groups.get(year).push(row);
    rows.push(row);
  }
  const phases = offsets.map((days, i) => ({ phase: i + 1, first: days[0]?.date ?? null, ...summary(days) }));
  const years = [...groups].map(([year, days]) => ({ year, ...summary(days) }));
  const comparable = years.filter((r) => r.diff != null);
  return {
    mode,
    horizon,
    phase,
    interval,
    stride,
    phases,
    years,
    rows,
    overall: summary(rows),
    common: comparable.length,
    equalYears: round(mean(comparable.map((r) => r.diff))),
  };
}
