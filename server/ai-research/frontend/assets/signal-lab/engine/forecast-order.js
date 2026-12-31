// Discrimination on already scored events. Count each winner/non-winner pair exactly once.
import { check } from "./common.js?v=028d5d23d73b";

const year = (e) => e.exit.slice(0, 4);
const ascending = (a, b) => a - b;
const empty = () => ({ pairs: 0, higher: 0, equal: 0, baseHigher: 0, baseEqual: 0 });
const fields = Object.keys(empty());
function add(to, counts, factor = 1) {
  for (const k of fields) to[k] += factor * counts[k];
  return to;
}
function finish(counts) {
  const { pairs, higher, equal, baseHigher, baseEqual } = counts;
  const group = 2 * higher + equal, base = 2 * baseHigher + baseEqual;
  const percent = (twice) => (pairs ? (50 * twice) / pairs : null);
  return {
    ...counts, lower: pairs - higher - equal, baseLower: pairs - baseHigher - baseEqual,
    auc: percent(group), baseline: percent(base), difference: percent(group - base),
  };
}

// Count strictly lower and equal stored predictions. Do not quantize to the displayed percent.
function position(values, key, inclusive) {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (values[mid] < key || (inclusive && values[mid] === key)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function index(rows) {
  const rates = rows.map((e) => e.rate).sort(ascending);
  const bases = rows.map((e) => e.base).sort(ascending);
  return (winner) => {
    const higher = position(rates, winner.rate, false);
    const baseHigher = position(bases, winner.base, false);
    return {
      pairs: rates.length, higher, equal: position(rates, winner.rate, true) - higher,
      baseHigher, baseEqual: position(bases, winner.base, true) - baseHigher,
    };
  };
}

export function forecastOrder(history, scope = "all", signal = "") {
  // The caller supplies scoreHistory's chronological, validated record list. No re-fit after filtering.
  const events = history.all.filter((e) => e.gain !== null);
  const wins = events.filter((e) => e.observed === 1);
  const losses = events.filter((e) => e.observed === 0);
  check(wins.length + losses.length === history.overall.n && events.length === history.overall.n,
    "预测排序与原评分笔数不符");
  const years = new Map();
  for (const e of events) {
    const y = year(e);
    if (!years.has(y)) years.set(y, { year: y, wins: 0, losses: [], totals: empty() });
    const part = years.get(y);
    if (e.observed) part.wins++;
    else part.losses.push(e);
  }
  check(["all", "within", "across"].includes(scope) || years.has(scope), "未知的排序范围");
  for (const part of years.values()) part.compare = index(part.losses);
  const compare = index(losses), total = empty(), within = empty(), items = [];
  for (const e of wins) {
    const part = years.get(year(e));
    const all = compare(e), same = part.compare(e);
    add(total, all);
    add(within, same);
    add(part.totals, same);
    if (years.has(scope) && part.year !== scope) continue;
    const counts = scope === "all" ? all : scope === "across" ? add({ ...all }, same, -1) : same;
    if (counts.pairs) items.push({ winner: e, ...finish(counts) });
  }
  const across = add({ ...total }, within, -1);
  const chosen = scope === "all" ? total : scope === "across" ? across :
    scope === "within" ? within : years.get(scope).totals;
  check(total.pairs === wins.length * losses.length &&
    items.reduce((n, r) => n + r.pairs, 0) === chosen.pairs, "盈利与未盈利配对未对齐");
  const active = signal ? items.find((r) => r.winner.signal === signal) : null;
  check(!signal || active, "该笔盈利在当前范围内没有对照");
  const pairs = [];
  if (active) {
    const w = active.winner;
    for (const e of losses) {
      const sameYear = year(w) === year(e);
      if (scope === "across" && sameYear) continue;
      if ((scope === "within" || years.has(scope)) && !sameYear) continue;
      pairs.push({ other: e, order: Math.sign(w.rate - e.rate), baseOrder: Math.sign(w.base - e.base) });
    }
    check(pairs.length === active.pairs, "逐笔对照无法还原配对数");
  }
  const yearly = [...years.values()].map((p) => ({
    year: p.year, wins: p.wins, losses: p.losses.length, ...finish(p.totals),
  }));
  // Count participating trades once, including with disjoint sets of eligible years.
  const matchedLosses = yearly.reduce((n, part) => {
    let partners = wins.length;
    if (scope === "across") partners -= part.wins;
    else if (scope !== "all") partners = scope === "within" || scope === part.year ? part.wins : 0;
    return partners ? n + part.losses : n;
  }, 0);
  const participating = { wins: items.length, losses: matchedLosses };
  return {
    scope, wins: wins.length, losses: losses.length, yearly, participating,
    total: finish(total), within: finish(within), across: finish(across), chosen: finish(chosen),
    active, rows: active ? pairs.reverse() : items.reverse(),
  };
}
