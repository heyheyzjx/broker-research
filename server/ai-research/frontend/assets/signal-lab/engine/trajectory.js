import { check, integer, round } from "./common.js?v=028d5d23d73b";

// Condition on reaching the chosen horizon *before* measuring any shorter period.
// This is a retrospective sample only. Never feed complete-case membership into a decision.
export function trajectory(result, report, focus = null) {
  const { rows, horizon } = report;
  if (focus != null) focus = integer(focus, 1, horizon, "路径观察日");
  const byDate = new Map(result.days.map((d, i) => [d.date, i]));
  const day = () => ({ n: 0, sum: 0, up: 0 });
  const sums = Array.from({ length: horizon }, () => ({ on: day(), off: day() }));
  const excluded = { on: 0, off: 0 };
  const sample = [];
  for (const row of rows) {
    const eligible = row.status === "mature";
    const detail = focus == null ? null : { row, included: false };
    if (detail) sample.push(detail);
    if (!eligible) continue;
    const i = byDate.get(row.date);
    const { days } = result;
    const side = row.bucket;
    check(days[i + horizon]?.date === row.until && days[i + 1]?.date === row.start, "复核日与观察窗口不一致");
    // A suspended interim close may be a carried valuation. It cannot be an
    // observable horizon in its own right. Drop the whole path, not just that point.
    let gap;
    for (let h = 1; h <= horizon; h++) {
      const d = days[i + h];
      if (d.status === "suspended" || d.status === "unavailable" || d.close == null) {
        gap = d.date;
        break;
      }
    }
    if (gap) {
      excluded[side]++;
      if (detail) detail.gap = gap;
      continue;
    }
    const open = days[i + 1].tradedOpen;
    let cash = 0,
      move;
    for (let h = 1; h <= horizon; h++) {
      const d = days[i + h];
      // An ex-date on the entry open belongs to the previous holder.
      if (h > 1) cash += d.values.cash_div;
      move = round(100 * ((d.close + cash) / open - 1));
      check(move != null, "观察涨跌无法计算", d.date);
      const tally = sums[h - 1][side];
      tally.n++;
      tally.sum += move;
      if (move > 0) tally.up++;
      if (detail && h === focus)
        Object.assign(detail, { included: true, date: d.date, open, close: d.close, cash, move });
    }
    check(move === row.move, "逐日观察与窗口末值不一致", row.date);
  }
  const stats = (r) => ({
    n: r.n,
    mean: r.n ? round(r.sum / r.n) : null,
    winRate: r.n ? round((100 * r.up) / r.n) : null,
  });
  const curve = sums.map(({ on, off }, i) => ({
    day: i + 1,
    on: stats(on),
    off: stats(off),
    diff: on.n && off.n ? round(on.sum / on.n - off.sum / off.n) : null,
  }));
  for (const k of ["on", "off"]) {
    check(curve[0][k].n + excluded[k] === report.overall[k].n, "路径分组数量与复核样本不符");
  }
  return { curve, excluded, sample };
}
