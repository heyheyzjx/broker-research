import { check, choice, integer, mean, median, own, round } from "./common.js?v=028d5d23d73b";
import { cohorts } from "./cohorts.js?v=141a0a384ef7";

export const lookbacks = [20, 60, 120, 250];
export const skipped = ["unknown", "other", "noValue", "early", "sparse", "immature", "blocked", "missing"];

function reading(day, key) {
  if (day.status === "suspended" || day.status === "unavailable") return null;
  return own(day.values, key) && Number.isFinite(day.values[key]) ? day.values[key] : null;
}

// Compare the signal only with the readings available on earlier closes inside
// this run. A gap takes a calendar slot. It must not shift the window left.
function history(days, values, i, n, minimum) {
  const start = Math.max(0, i - n),
    value = values[i];
  let count = 0,
    less = 0,
    same = 0;
  for (let j = start; j < i; j++) {
    const v = values[j];
    if (v === null) continue;
    count++;
    if (value === null) continue;
    if (v < value) less++;
    if (v === value) same++;
  }
  const issue = value === null ? "noValue" : i < n ? "early" : count < minimum ? "sparse" : null;
  const twice = 2 * less + same;
  return {
    value,
    count,
    priorFrom: i ? days[start].date : null,
    priorTo: i ? days[i - 1].date : null,
    less: value === null ? null : less,
    same: value === null ? null : same,
    percentile: issue ? null : round((50 * twice) / count),
    // Bucket on the exact fraction, before display rounding. 100% belongs to the final bin.
    level: issue ? null : Math.min(4, Math.floor((5 * twice) / (2 * count))),
    issue,
  };
}

function summarize(rows) {
  const counts = Object.fromEntries(skipped.map((k) => [k, 0]));
  const bands = Array.from({ length: 5 }, () => []);
  let usable = 0;
  for (const r of rows) {
    if (r.status !== "mature") counts[r.status]++;
    else {
      usable++;
      bands[r.level].push(r.move);
    }
  }
  const groups = bands.map((values, level) => ({
    level,
    n: values.length,
    mean: round(mean(values)),
    median: round(median(values)),
    up: values.length ? round((100 * values.filter((x) => x > 0).length) / values.length) : null,
  }));
  const diff = bands[4].length && bands[0].length ? round(mean(bands[4]) - mean(bands[0])) : null;
  return { total: rows.length, usable, counts, groups, diff };
}

export function levels(result, { metric = "close", lookback = 60, horizon = 20, phase = 0, signal = "any" } = {}) {
  const { days } = result;
  check(typeof metric === "string" && days.length && own(days[0].values, metric), "分层指标不存在");
  lookback = choice(integer(lookback, 20, 250, "历史长度"), lookbacks, "历史长度");
  choice(signal, ["any", "on", "off"], "复核日范围");
  // Fix the observation calendar before applying any filter, including the
  // metric's own availability. Keep the account, trigger and fill logic untouched.
  const grid = cohorts(result, { phase, horizon });
  const values = days.map((d) => reading(d, metric));
  const minimum = Math.ceil(lookback * 0.8);
  const byYear = new Map();
  let i = 0;
  const rows = grid.rows.map((r) => {
    while (i < days.length && days[i].date !== r.date) i++;
    check(i < days.length, "分层复核日与结果不一致");
    const { issue, ...position } = history(days, values, i, lookback, minimum);
    i++;
    const status =
      r.bucket === "unknown" ? "unknown" : signal !== "any" && signal !== r.bucket ? "other" : issue || r.status;
    const row = { ...r, ...position, status, move: status === "mature" ? r.move : null };
    const year = row.date.slice(0, 4);
    if (!byYear.has(year)) byYear.set(year, []);
    byYear.get(year).push(row);
    return row;
  });
  const years = [...byYear].map(([year, members]) => ({ year, ...summarize(members) }));
  const comparable = years.filter((y) => y.diff != null);
  return {
    metric,
    lookback,
    minimum,
    signal,
    horizon: grid.horizon,
    phase: grid.phase,
    interval: grid.interval,
    stride: grid.stride,
    phases: grid.phases.map(({ phase, first }) => ({ phase, first })),
    rows,
    overall: summarize(rows),
    years,
    comparable: comparable.length,
    positive: comparable.filter((y) => y.diff > 0).length,
  };
}
