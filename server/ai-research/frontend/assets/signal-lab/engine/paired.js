// Two independent accounts. Reset capital, orders and review phase on the first common date.
import { check, fields, codeOf, round } from "./common.js?v=028d5d23d73b";
import { layerKeys } from "./policy.js?v=019038348ccf";
import { pairAccounts } from "./timing.js?v=bf3969ba7ad6";

function classify(d) {
  const missing = d.rejection === "unavailable" || d.rejection === "suspended";
  const pending = layerKeys.filter((key) => d.checks[key].pass === null);
  return { rejection: d.rejection, pending, ready: !missing && !pending.length };
}

export function pairedStudy(lab, current, args) {
  return replayPair(lab, current, args).data;
}

// The worker may study the two same-date paths. Never expose the full accounts to the UI.
export function replayPair(lab, current, args) {
  fields(args, ["code", "runId"], "同区间对照");
  const code = codeOf(args.code, "对照标的");
  check(current.stamp.runId === args.runId && current.stamp.dataId === lab.info.dataId, "研究已变，请重新扫描");
  check(code !== current.code, "请选择另一标的");
  // The second range is constrained by the original study, including its cut-off.
  const plan = lab.request({ ...current.request, code });
  const a = lab.run({ ...current.request, start: plan.start, end: plan.end });
  const b = lab.run(plan);
  check(
    a.from === b.from &&
      a.to === b.to &&
      a.from >= current.from &&
      a.to <= current.to &&
      a.days.length === b.days.length &&
      a.stamp.ruleId === b.stamp.ruleId &&
      b.stamp.ruleId === current.stamp.ruleId,
    "标的的规则或共同交易日不一致",
  );
  const pair = pairAccounts(a, b, []);
  function describe(run, summary) {
    return {
      ...summary,
      code: run.code,
      preheat: run.preheat,
      sufficient: run.sufficient,
      baseline: run.stats.benchmark,
      qualified: run.days.filter((d) => d.review && d.qualified).length,
      entries: run.days.filter((d) => d.edge).length,
      held: run.days.filter((d) => d.qty > 0).length,
    };
  }
  const totals = { both: 0, left: 0, right: 0, neither: 0, gap: 0, fills: 0, decision: 0, position: 0 };
  const days = pair.days.map(({ date, review, a: left, b: right }, i) => {
    Object.assign(left, classify(a.days[i]));
    Object.assign(right, classify(b.days[i]));
    const bucket = !review
      ? "other"
      : !left.ready || !right.ready
        ? "gap"
        : left.qualified
          ? right.qualified
            ? "both"
            : "left"
          : right.qualified
            ? "right"
            : "neither";
    if (review) totals[bucket]++;
    // Across instruments, the same direction need not mean the same price, tick or lot size.
    const fill = (d) => (d.execution?.status === "filled" ? d.execution.side : null);
    const flags = {
      decision: left.decision !== right.decision,
      fills: fill(left) !== fill(right),
      position: left.qty > 0 !== right.qty > 0,
    };
    for (const key of Object.keys(flags)) if (flags[key]) totals[key]++;
    return { date, review, bucket, a: left, b: right, flags };
  });
  const union = totals.both + totals.left + totals.right;
  check(union + totals.neither + totals.gap === pair.reviews, "复核日分组未闭合");
  const data = {
    activeRun: current.stamp.runId,
    dataId: pair.dataId,
    ruleId: pair.ruleId,
    from: a.from,
    to: a.to,
    trimmed: current.days.length - days.length,
    simulated: pair.simulated,
    a: describe(a, pair.a),
    b: describe(b, pair.b),
    totals,
    union,
    overlap: union ? round((100 * totals.both) / union) : null,
    reviews: pair.reviews,
    days,
  };
  return { data, a, b };
}
