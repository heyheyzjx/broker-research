// Review performance only after a point-in-time disagreement. No labels or orders flow back to a run.
import { check, fields } from "./common.js?v=028d5d23d73b";
import { horizons } from "./cohorts.js?v=ccdf753c4769";
import { reviewOutcome } from "./analytics.js?v=f22181957f40";
import { replayPair } from "./paired.js?v=b84f48252d2b";

function observe(days, i, span) {
  const { status, move } = reviewOutcome(days, i, span);
  if (status !== "mature") return { status };
  check(Number.isFinite(move) && Number(move.toFixed(6)) === move, "观察涨跌精度不符");
  // The opening day's ex-date belongs to the previous holder.
  let dividend = 0;
  for (let j = i + 2; j <= i + span; j++) dividend += days[j].values.cash_div;
  return { status, move, open: days[i + 1].tradedOpen, close: days[i + span].close, dividend };
}

const units = (n) => BigInt(n.toFixed(6).replace(".", ""));
const decimal = (n) => Number(n) / 1e6;
function average(sum, count) {
  if (!count) return null;
  const n = BigInt(count);
  // Nearest micro-point, with exact ties rounded towards positive infinity.
  return decimal(sum >= 0n ? (2n * sum + n) / (2n * n) : -((-2n * sum + n - 1n) / (2n * n)));
}

function tally() {
  return { total: 0n, n: 0, ahead: 0, equal: 0, behind: 0, overlap: 0, end: -1 };
}

function add(t, gap, i, horizon) {
  t.total += gap;
  t.n++;
  if (gap > 0n) t.ahead++;
  else if (gap < 0n) t.behind++;
  else t.equal++;
  if (i < t.end) t.overlap++;
  t.end = i + horizon;
}

function result({ total, end, ...rest }) {
  return { ...rest, mean: average(total, rest.n) };
}

function summarize(rows) {
  return horizons.map((horizon, k) => {
    const current = tally(), common = tally();
    for (const row of rows) {
      const item = row.moves[k];
      if (item.gap == null) continue;
      add(current, item.gap, row.i, horizon);
      if (row.shared) add(common, item.gap, row.i, horizon);
    }
    return { horizon, current: result(current), common: result(common) };
  });
}

export function matchedStudy(lab, current, args) {
  fields(args, ["code", "runId", "first", "second"], "分歧日对照");
  const { data, a, b } = replayPair(lab, current, { code: args.code, runId: args.runId });
  check(data.a.runId === args.first && data.b.runId === args.second, "两个标的的共同区间已变");
  const rows = [];
  for (const [i, day] of data.days.entries()) {
    if (day.bucket !== "left" && day.bucket !== "right") continue;
    const moves = horizons.map((h) => {
      const x = observe(a.days, i, h), y = observe(b.days, i, h);
      if (x.status !== "mature" || y.status !== "mature") return { x, y, gap: null };
      const diff = units(x.move) - units(y.move);
      return { x, y, gap: day.bucket === "left" ? diff : -diff };
    });
    rows.push({ i, date: day.date, bucket: day.bucket, moves, shared: moves.every((r) => r.gap != null) });
  }
  check(rows.length === data.totals.left + data.totals.right, "分歧日数量不符");
  const stats = {
    all: summarize(rows),
    left: summarize(rows.filter((r) => r.bucket === "left")),
    right: summarize(rows.filter((r) => r.bucket === "right")),
  };
  for (const r of rows) for (const item of r.moves) if (item.gap != null) item.gap = decimal(item.gap);
  return { runId: data.activeRun, first: data.a.runId, second: data.b.runId, rows, stats };
}
