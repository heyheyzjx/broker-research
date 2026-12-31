// Descriptive, ex post. Do not shift the review phase or select observations
// according to their return. Keep rejected reviews in the audit trail.
import { check, choice, dateOf, round } from "./common.js?v=028d5d23d73b";

function bucket() {
  return { on: 0, off: 0, sumOn: 0, sumOff: 0 };
}
function record(group, row) {
  const active = row.bucket === "on";
  group[active ? "on" : "off"]++;
  group[active ? "sumOn" : "sumOff"] += row.move;
}
function gap(group) {
  return group.on && group.off ? group.sumOn / group.on - group.sumOff / group.off : null;
}
function periodOf(date, grain) {
  const year = date.slice(0, 4);
  if (grain === "year") return year;
  if (grain === "month") return date.slice(0, 7);
  return year + "-Q" + Math.ceil(Number(date.slice(5, 7)) / 3);
}

export function calendarBalance(rows, { grain = "quarter", minimum = 1, weighting = "equal" } = {}) {
  choice(grain, ["month", "quarter", "year"], "同期区间");
  choice(minimum, [1, 3, 5, 10], "每组至少");
  choice(weighting, ["equal", "smaller"], "同期权重");
  const all = bucket(),
    common = bucket();
  const periods = new Map();
  let last = "";
  for (const r of rows) {
    dateOf(r.date, "复核日");
    check(r.date > last, "复核日期须递增且不能重复");
    last = r.date;
    const key = periodOf(r.date, grain);
    if (!periods.has(key)) periods.set(key, { key, ...bucket(), rows: [] });
    const group = periods.get(key);
    group.rows.push(r);
    if (r.status !== "mature") {
      choice(r.status, ["unknown", "blocked", "immature", "missing"], "观察状态");
      check(r.move == null, "排除的观察不应有涨幅");
      continue;
    }
    choice(r.bucket, ["on", "off"], "同期分组");
    check(Number.isFinite(r.move), "已纳入的涨幅缺失");
    record(all, r);
    record(group, r);
  }
  const entries = [...periods.values()];
  let weighted = 0,
    mass = 0,
    eligible = 0;
  // Save sums to the left, then scan back from the right for leave-one-out.
  // Subtracting a single large move from the full sum would lose small values.
  const prior = new Map();
  for (const group of entries) {
    const { on, off, sumOn, sumOff } = group;
    const n = Math.min(on, off);
    const include = n >= minimum;
    const raw = gap(group);
    group.meanOn = on ? round(sumOn / on) : null;
    group.meanOff = off ? round(sumOff / off) : null;
    group.gap = round(raw);
    group.weight = include ? (weighting === "equal" ? 1 : n) : 0;
    group.reason = include
      ? "可对照"
      : !on && !off
        ? "无有效样本"
        : !on
          ? "缺触发组"
          : !off
            ? "缺未触发组"
            : "样本未达门槛";
    group.without = null;
    if (!include) continue;
    eligible++;
    for (const k of ["on", "off", "sumOn", "sumOff"]) common[k] += group[k];
    prior.set(group, weighted);
    weighted += raw * group.weight;
    mass += group.weight;
  }
  let suffix = 0,
    low = null,
    high = null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const group = entries[i];
    if (!group.weight || mass === group.weight) continue;
    const value = round((prior.get(group) + suffix) / (mass - group.weight));
    group.without = value;
    low = low == null ? value : Math.min(low, value);
    high = high == null ? value : Math.max(high, value);
    suffix += gap(group) * group.weight;
  }
  return {
    grain,
    minimum,
    weighting,
    entries,
    all,
    common,
    eligible,
    mass,
    pooled: round(gap(all)),
    restricted: round(gap(common)),
    adjusted: mass ? round(weighted / mass) : null,
    low,
    high,
  };
}
