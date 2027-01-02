import { cohorts } from "./cohorts.js?v=ccdf753c4769";
import { integer, mean, median, round } from "./common.js?v=028d5d23d73b";

function describe(rows, baseline) {
  const values = rows.filter((row) => row.status === "mature").map((row) => row.move);
  const n = values.length;
  const avg = mean(values);
  const count = (status) => rows.filter((row) => row.status === status).length;
  return {
    total: rows.length,
    n,
    mean: round(avg),
    median: round(median(values)),
    winRate: n ? round((100 * values.filter((x) => x > 0).length) / n) : null,
    gap: baseline != null && n ? round(avg - baseline) : null,
    unknown: count("unknown"),
    blocked: count("blocked"),
    missing: count("missing"),
    immature: count("immature"),
  };
}

// A run is identified from review verdicts only. A blocked trade or absent
// future quote must never promote the next review to a first trigger.
export function triggerRuns(result, { mode, horizon, phase = 0 } = {}) {
  const full = cohorts(result, { mode, horizon });
  phase = integer(phase, 0, full.stride, "对照起点");
  const rows = [];
  let prev = null,
    firstSeen = null,
    confirmed = false,
    length = 0;
  for (const row of full.rows) {
    const on = row.bucket === "on";
    if (!on) {
      length = 0;
      confirmed = false;
      firstSeen = null;
    } else {
      if (!length) {
        firstSeen = row.date;
        confirmed = prev?.bucket === "off";
      }
      length++;
    }
    const kind = !on ? row.bucket : length > 1 ? "repeat" : confirmed ? "first" : "edge";
    if (!phase || phase === row.phase) {
      rows.push({
        ...row,
        kind,
        previous: prev?.date ?? null,
        prior: prev?.bucket ?? null,
        length,
        firstSeen,
        confirmed,
      });
    }
    prev = row;
  }

  const on = rows.filter((r) => r.bucket === "on");
  const off = rows.filter((r) => r.bucket === "off");
  const baseline = mean(off.filter((r) => r.status === "mature").map((r) => r.move));
  // Decompose all minus first against the same off group. Subtract before
  // rounding and keep an unknown start separate from a known repeat.
  const accepted = on.filter((r) => r.status === "mature");
  const initial = mean(accepted.filter((r) => r.kind === "first").map((r) => r.move));
  const change = (kind) => {
    if (initial == null || baseline == null) return null;
    const sample = kind ? accepted.filter((r) => r.kind === kind) : accepted;
    if (!sample.length) return null;
    return round(sample.reduce((sum, r) => sum + (r.move - initial), 0) / accepted.length);
  };
  const group = (kind) =>
    describe(
      rows.filter((r) => r.kind === kind),
      baseline,
    );
  const groups = {
    on: describe(on, baseline),
    first: group("first"),
    repeat: group("repeat"),
    edge: group("edge"),
    off: describe(off, null),
    unknown: describe(
      rows.filter((r) => r.kind === "unknown"),
      null,
    ),
  };
  return {
    mode: full.mode,
    horizon: full.horizon,
    interval: full.interval,
    stride: full.stride,
    phases: full.phases,
    phase,
    rows,
    groups,
    change: { on: change(), repeat: change("repeat"), edge: change("edge") },
    repeatShare: groups.on.n ? round((100 * groups.repeat.n) / groups.on.n) : null,
  };
}
