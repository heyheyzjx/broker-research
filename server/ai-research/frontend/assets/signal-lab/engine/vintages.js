// Freeze selected series at first release, never substitute a final value into the past.
import { check, choice, cmp, fields, stable } from "./common.js?v=028d5d23d73b";
import { tape } from "./data.js?v=8b84e139099c";
import { layerKeys } from "./policy.js?v=019038348ccf";
import { Laboratory } from "./research.js?v=a3092d413290";
import { pairAccounts } from "./timing.js?v=bf3969ba7ad6";

const quoteFields = ["open", "high", "low", "close", "volume", "status", "upper", "lower"];

function firstDecision(days, available) {
  let lo = 0,
    hi = days.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (days[mid].limit < available) lo = mid + 1;
    else hi = mid;
  }
  return days[lo];
}

// Normalization orders revisions by code, field, observation date and increasing availability.
// A revision may already be superseded by a newer vintage or a more recent factor observation.
function releases(data, req, scope) {
  const { days } = tape(data, req.code, req.settings.clock, req.end);
  const out = [];
  function collect(list, factor) {
    let first;
    for (const [i, r] of list.entries()) {
      if (r.code !== req.code && !(factor && r.code === "*")) continue;
      if (r.revision === 1) {
        first = r;
        continue;
      }
      const day = firstDecision(days, r.available_at);
      if (!day) continue;
      const next = list[i + 1];
      const superseded = factor
        ? day.factors[r.name] !== r
        : next?.code === r.code && next.date === r.date && next.available_at <= day.limit;
      const diff = (factor ? ["value"] : quoteFields)
        .filter((key) => first[key] !== r[key])
        .map((key) => [key, first[key], r[key]]);
      out.push({
        day: day.date,
        date: r.date,
        kind: factor ? "factor" : "bar",
        code: r.code,
        name: r.name || "",
        revision: r.revision,
        firstAvailable: first.available_at,
        published: r.published_at,
        available: r.available_at,
        warmup: day.date < req.start,
        superseded,
        diff,
      });
    }
  }
  if (scope !== "factors") collect(data.bars, false);
  if (scope !== "bars") collect(data.factors, true);
  return out.sort((a, b) => cmp(a.available, b.available) || cmp(a.date, b.date));
}

export function compareRevisions(lab, current, args = {}) {
  fields(args, ["scope"], "首版对照");
  const scope = choice(args.scope ?? "both", ["both", "bars", "factors"], "冻结范围");
  const { request, code } = current;
  check(lab.info.dataId === current.stamp.dataId, "数据已变化，请重新回测");
  const changes = releases(lab.data, request, scope);
  const data = lab.data;
  // Preserve first-release latency, calendars, corporate actions and initial conditions.
  // No edits to the active tape, account, rule or journal.
  const control = changes.length
    ? new Laboratory({
        ...data,
        bars: scope === "factors" ? data.bars : data.bars.filter((r) => r.code !== code || r.revision === 1),
        factors:
          scope === "bars"
            ? data.factors
            : data.factors.filter((r) => (r.code !== code && r.code !== "*") || r.revision === 1),
      }).run(request)
    : current;
  check(
    stable(control.request) === stable(request) &&
      control.code === code &&
      control.from === current.from &&
      control.to === current.to &&
      control.days.length === current.days.length,
    "首版对照须沿用相同的交易日、复核时间、规则、资金与成本",
  );
  const report = pairAccounts(control, current, changes);
  report.scope = scope;
  report.dataId = current.stamp.dataId;
  report.a.resultId = control.stamp.resultId;
  report.b.resultId = current.stamp.resultId;
  report.superseded = changes.filter((r) => r.superseded).length;
  report.unchanged = changes.filter((r) => !r.diff.length).length;
  report.peakGap = null;
  for (const k of ["values", "layers"]) {
    report.first[k] = null;
    report.totals[k] = 0;
  }
  for (const [i, day] of report.days.entries()) {
    const left = control.days[i],
      right = current.days[i];
    day.values = Object.keys(left.values)
      .filter((n) => left.values[n] !== right.values[n])
      .map((n) => [n, left.values[n], right.values[n]]);
    day.layers = layerKeys
      .filter((k) => left.checks[k].pass !== right.checks[k].pass)
      .map((k) => [k, left.checks[k].pass, right.checks[k].pass]);
    for (const k of ["values", "layers"]) {
      day.flags[k] = day[k].length > 0;
      if (day.flags[k]) {
        report.totals[k]++;
        report.first[k] ??= day.date;
      }
    }
    if (Math.abs(day.equityDelta) > Math.abs(report.peakGap?.gap ?? 0))
      report.peakGap = { date: day.date, gap: day.equityDelta };
  }
  return report;
}
