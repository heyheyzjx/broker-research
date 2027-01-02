import { number, check, dateOf, fields, cutAt } from "./common.js?v=028d5d23d73b";
import { factors, readObservation } from "./allocation-factors.js?v=e7a17a85cbe5";
import { createRecipe, createModule } from "./modules.js?v=ba8140e1594e";
import { scopeKind } from "./module-study.js?v=2cb96fa2cea2";

export const macro = ["pmi", "creditPulse", "equitySpread", "breadth"];
export const sectorTests = ["industryExcess", "industryBreadth"];
export const fundTests = ["premium"];
const ids = [...macro, ...sectorTests, ...fundTests];
export const defaults = Object.freeze(Object.fromEntries(ids.map((id) => [id, factors[id].right])));
function settings(raw) {
  fields(raw, ids, "配置门槛");
  return Object.fromEntries(
    ids.map((id) => {
      const spec = factors[id];
      return [id, number(raw[id], Math.max(-1e10, spec.min), Math.min(1e10, spec.max), spec.name)];
    }),
  );
}
export function allocationFilters(raw) {
  const thresholds = settings(raw);
  const plan = createRecipe("blank");
  plan.name = "宏观进攻 · 行业优选";
  plan.groups.regime = { mode: "score", threshold: 75 };
  plan.items = ids.map((id) => ({ ...createModule(id), right: thresholds[id] }));
  return plan;
}
export function allocationRecipe(raw) {
  const plan = allocationFilters(raw);
  plan.items.push(createModule("momentum"), createModule("volatility"), {
    ...createModule("deviation"),
    layer: "exit",
    op: "lt",
    params: { window: 20 },
    days: 2,
  });
  return plan;
}

// One as-of time for the entire cross section. Do not fall back to a fund's
// last available quote or let an older vintage displace a newer period.
export function allocation(lab, result, args) {
  fields(args, ["start", "end", "thresholds"], "配置观察");
  const thresholds = settings(args.thresholds);
  const end = dateOf(args.end, "配置截止日");
  const date = lab.data.calendar.findLast((d) => d <= end);
  check(date, "截止日早于交易日历");
  const at = cutAt(date, result.request.settings.clock);
  const prints = new Map();
  const start = dateOf(args.start, "配置开始日");
  check(start <= date, "配置区间内没有交易日");
  const queue = lab.data.factors
    .filter((r) => r.available_at <= at)
    .sort((a, b) => a.available_at.localeCompare(b.available_at));
  let cursor = 0;
  function advance(limit) {
    while (cursor < queue.length && queue[cursor].available_at <= limit) {
      const row = queue[cursor++];
      const key = row.code + "|" + row.name;
      const prev = prints.get(key);
      if (!prev || row.date > prev.date || (row.date === prev.date && row.revision > prev.revision))
        prints.set(key, row);
    }
  }
  function evidence(id, code = "*", asOf = date) {
    const d = factors[id],
      row = prints.get(code + "|" + d.name);
    const { value, reason } = readObservation(row, asOf, d.name, d.shared, d.age);
    const pass = value === null ? null : d.op === "gt" ? value > thresholds[id] : value >= thresholds[id];
    return {
      id,
      value,
      reason,
      pass,
      period: row?.date,
      available: row?.available_at,
      revision: row?.revision,
      source: row?.source,
    };
  }
  const periods = [];
  let votes, yes, unknown, state;
  for (const day of lab.data.calendar) {
    if (day < start || day > date) continue;
    advance(cutAt(day, result.request.settings.clock));
    votes = macro.map((id) => evidence(id, "*", day));
    yes = votes.filter((v) => v.pass).length;
    unknown = votes.filter((v) => v.pass === null).length;
    state = yes >= 3 ? "进攻" : yes + unknown < 2 ? "防守" : unknown ? "待核" : "中性";
    const last = periods.at(-1);
    if (last?.state === state) {
      last.end = day;
      last.days++;
    } else {
      periods.push({ start: day, end: day, days: 1, state, yes, unknown, values: votes.map((v) => v.value) });
    }
  }
  const groups = new Map();
  const quotes = new Map();
  for (const row of lab.data.bars) if (row.date === date && row.available_at <= at) quotes.set(row.code, row);
  for (const item of lab.info.summaries) {
    if (scopeKind(item) === "other" || item.start > date || item.end < date) continue;
    const sector = item.sector || "";
    const reads = sectorTests.map((id) => evidence(id, item.code));
    const quality = evidence("premium", item.code);
    const bar = quotes.get(item.code);
    if (!groups.has(sector)) groups.set(sector, []);
    groups.get(sector).push({
      code: item.code,
      name: item.name,
      reads,
      quality,
      quote: !bar ? "无行情" : bar.status === "suspended" ? "停牌" : "已收盘",
    });
  }
  const sectors = Array.from(groups, ([name, funds]) => {
    const ref = funds[0].reads;
    const conflict = funds.some((f) => f.reads.some((v, i) => v.value !== ref[i].value || v.period !== ref[i].period));
    const reason = !name ? "未分行业" : conflict ? "同业数据不一致" : ref.find((x) => x.reason)?.reason || "";
    const pass = reason ? null : ref.every((v) => v.pass);
    return { name, funds, reason, pass, excess: reason ? null : ref[0].value, breadth: reason ? null : ref[1].value };
  }).sort(
    (a, b) =>
      (b.pass ?? -1) - (a.pass ?? -1) ||
      (b.excess ?? -Infinity) - (a.excess ?? -Infinity) ||
      a.name.localeCompare(b.name, "zh-CN"),
  );
  return { date, at, thresholds, state, votes, yes, unknown, sectors, periods };
}
