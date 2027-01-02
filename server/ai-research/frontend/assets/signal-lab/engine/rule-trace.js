import { check, fields, integer } from "./common.js?v=028d5d23d73b";
import { layerKeys, ruleLabel, rightValue } from "./policy.js?v=019038348ccf";
import { ablations } from "./research.js?v=4d2b709920c0";
import { pairAccounts } from "./timing.js?v=bf3969ba7ad6";

// Rebuild the chosen experiment, never accept a replacement request from the UI.
export function ruleTrace(lab, current, args) {
  fields(args, ["slot", "runId"], "逐项停用");
  check(args.runId === current.stamp.runId && lab.info.dataId === current.stamp.dataId, "账户已变化，请重新检验条件");
  const { request } = current;
  const variants = ablations(request);
  check(Number.isSafeInteger(args.slot), "选择停用条件的序号");
  const slot = integer(args.slot, 1, variants.length, "停用条件序号");
  const enabled = [];
  for (const key of layerKeys)
    request.policy.layers[key].rules.forEach((r, i) => {
      if (r.enabled) enabled.push({ key, index: i });
    });
  const { key, index } = enabled[slot - 1];
  const group = request.policy.layers[key];
  const original = group.rules[index];
  const fallback = key === "entry" && group.rules.filter((r) => r.enabled).length === 1;
  const changed = variants[slot - 1];
  const without = lab.run(changed.request);
  check(
    current.from === without.from &&
      current.to === without.to &&
      current.code === without.code &&
      current.days.length === without.days.length &&
      current.stamp.history === without.stamp.history,
    "条件检验须使用相同可见历史、标的和日期",
  );
  const report = pairAccounts(current, without, []);
  const condition = {
    slot,
    key,
    number: index + 1,
    label: ruleLabel(original),
    left: original.left,
    op: original.op,
    right: original.right,
    mode: group.mode,
    threshold: group.threshold,
    weight: original.weight,
    days: original.days,
    fallback,
    title: changed.title,
  };
  const counts = {};
  const first = {};
  for (const [i, row] of report.days.entries()) {
    const left = current.days[i],
      right = without.days[i];
    const checkLayer = (d) => {
      const { pass, score, potential } = d.checks[key];
      return { pass, score, potential, rejection: d.rejection, undecided: d.checks[d.rejection]?.pass === null };
    };
    row.a.layer = checkLayer(left);
    row.b.layer = checkLayer(right);
    row.line = {
      ...left.checks[key].lines[index],
      left: left.values[original.left] ?? null,
      right: rightValue(original, left.values, request.policy.parameters) ?? null,
    };
    const f = row.flags;
    check(!f.bar && row.benchmarkDelta === 0, "停用条件改变了行情或基准", row.date);
    f.layer = row.a.layer.pass !== row.b.layer.pass;
    f.unknown = row.line.pass === null;
    f.added = f.qualified && row.b.qualified;
    f.removed = f.qualified && row.a.qualified;
    f.unchanged = f.layer && !f.qualified;
    f.action = f.decision || f.order || row.a.reason !== row.b.reason;
    f.path = f.action || f.execution || f.position;
    // Positions can continue to differ after a layer agrees again.
    f.later = !f.layer && f.path;
    f.changed = f.layer || f.path || f.edge;
    for (const [name, hit] of Object.entries(f)) {
      counts[name] = (counts[name] ?? 0) + Number(hit);
      first[name] ??= hit ? row.date : null;
    }
  }
  return {
    ...report,
    condition,
    totals: counts,
    first,
    resultId: current.stamp.resultId,
    otherRuleId: without.stamp.ruleId,
  };
}
