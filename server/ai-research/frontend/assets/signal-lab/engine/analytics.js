import { check, dayDistance, integer, mean, median, number, round, sum, choice, list } from "./common.js?v=028d5d23d73b";
import { layerKeys } from "./policy.js?v=9b6bbd1b296a";

export function wilson(wins, n) {
  if (!n) return null;
  const z = 1.959963984540054,
    p = wins / n,
    d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n),
    r = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n);
  return [round(Math.max(0, (c - r) / d) * 100), round(Math.min(1, (c + r) / d) * 100)];
}
const winPercent = (w, n) => (n ? round((w / n) * 100) : null);
export function tradeSummary(trades, trim = 0) {
  const winners = trades.filter((t) => t.pnl > 0).sort((a, b) => b.pnl - a.pnl);
  const other = trades.filter((t) => t.pnl < 0);
  const positive = sum(winners.map((t) => t.pnl)),
    negative = sum(other.map((t) => -t.pnl));
  const n = trades.length,
    w = winners.length;
  let streak = 0,
    worst = 0;
  for (const t of trades) {
    streak = t.pnl < 0 ? streak + 1 : 0;
    worst = Math.max(worst, streak);
  }
  const top = winners.slice(0, trim),
    removed = sum(top.map((t) => t.pnl));
  return {
    n,
    wins: w,
    losses: other.length,
    flat: n - w - other.length,
    winRate: winPercent(w, n),
    interval: wilson(w, n),
    pnl: round(positive - negative, 2),
    profitFactor: negative ? round(positive / negative) : null,
    payoff: w && other.length ? round(positive / w / (negative / other.length)) : null,
    average: round(mean(trades.map((t) => t.returnPct))),
    typical: round(median(trades.map((t) => t.returnPct))),
    holding: round(mean(trades.map((t) => t.days)), 2),
    maxLossStreak: worst,
    removed: round(removed, 2),
    removedIds: top.map((t) => t.id),
    withoutTop: round(positive - negative - removed, 2),
    adjustedWin: winPercent(w - top.length, n - top.length),
  };
}

export function performance(result, capital) {
  const { days, orders, trades } = result;
  check(days.length, "回放区间不能为空");
  const first = days[0],
    last = days.at(-1);
  const total = (last.equity / capital - 1) * 100,
    bench = (last.benchmark / capital - 1) * 100;
  const span = dayDistance(first.date, last.date);
  const returns = [];
  let peak = capital,
    high = first.date,
    worst = 0,
    top = null,
    bottom = null,
    recovered = null;
  let worstPeak = capital,
    benchPeak = capital,
    benchWorst = 0,
    lastPeak = 0,
    underwater = 0;
  for (const [i, r] of days.entries()) {
    if (i > 0) returns.push(r.equity / days[i - 1].equity - 1);
    if (r.equity >= peak) {
      peak = r.equity;
      high = r.date;
      lastPeak = i;
    }
    underwater = Math.max(underwater, i - lastPeak);
    if ((1 - r.equity / peak) * 100 > worst) {
      worst = (1 - r.equity / peak) * 100;
      top = high;
      bottom = r.date;
      worstPeak = peak;
      recovered = null;
    } else if (bottom && !recovered && r.equity >= worstPeak) recovered = r.date;
    benchPeak = Math.max(benchPeak, r.benchmark);
    benchWorst = Math.max(benchWorst, 100 * (1 - r.benchmark / benchPeak));
  }
  const avg = mean(returns),
    sd = returns.length > 1 ? Math.sqrt(sum(returns.map((x) => (x - avg) ** 2)) / (returns.length - 1)) : null;
  const stat = tradeSummary(trades);
  const unfilled = orders.filter((o) => !["filled", "pending"].includes(o.status));
  const failure = {};
  for (const o of unfilled) failure[o.status] = (failure[o.status] ?? 0) + 1;
  return {
    ...stat,
    returnPct: round(total),
    benchmark: round(bench),
    excess: round(total - bench),
    drawdown: round(worst),
    top,
    bottom,
    recovered,
    underwater,
    benchDrawdown: round(benchWorst),
    sessionCount: days.length,
    cagr: span >= 365 ? round(100 * ((last.equity / capital) ** (365.2425 / span) - 1)) : null,
    sharpe: sd > 0 ? round((Math.sqrt(252) * avg) / sd) : null,
    volatility: sd != null ? round(sd * 100 * Math.sqrt(252)) : null,
    equity: last.equity,
    realized: last.realized,
    floating: last.floating,
    market: last.market,
    qty: last.qty,
    dividends: last.dividends,
    receivable: last.receivable,
    commission: last.fees,
    slippage: last.slippage,
    cost: round(last.fees + last.slippage, 2),
    exposure: round((days.filter((d) => d.qty > 0).length / days.length) * 100, 3),
    turnover: round(last.turnover / capital, 3),
    perYear: span >= 365 ? round((stat.n * 365.2425) / span, 3) : null,
    filled: orders.filter((o) => o.status === "filled").length,
    unfilled: unfilled.length,
    pending: orders.filter((o) => o.status === "pending").length,
    stale: last.stale,
    failure,
  };
}

export function funnel(days) {
  const counts = Object.fromEntries(layerKeys.map((key) => [key, { key, seen: 0, block: 0, unknown: 0, first: null }]));
  let reviews = 0,
    qualified = 0,
    available = 0,
    scheduled = 0;
  for (const d of days) {
    if (!d.review) continue;
    reviews++;
    if (["suspended", "unavailable"].includes(d.status)) continue;
    available++;
    if (d.decision === "buy") scheduled++;
    for (const k of layerKeys) {
      const g = counts[k];
      g.seen++;
      if (d.rejection === k) {
        if (d.checks[k].pass == null) g.unknown++;
        g.block++;
        g.first ??= d.date;
        break;
      }
    }
    if (d.qualified) qualified++;
  }
  return { reviews, available, qualified, scheduled, layers: Object.values(counts) };
}
function distribution(values) {
  const n = values.length,
    wins = values.filter((v) => v > 0).length;
  return {
    n,
    mean: round(mean(values)),
    median: round(median(values)),
    wins,
    winRate: winPercent(wins, n),
    interval: wilson(wins, n),
  };
}
function ranks(v) {
  const sorted = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]);
  const rank = [];
  for (let j = 0; j < sorted.length; ) {
    let end = j;
    while (end + 1 < sorted.length && sorted[end + 1][0] === sorted[j][0]) end++;
    for (let k = j; k <= end; k++) rank[sorted[k][1]] = (j + end) / 2;
    j = end + 1;
  }
  return rank;
}
export function rankIC(a, b) {
  check(a.length === b.length, "相关系数的样本未对齐");
  if (a.length < 3) return null;
  const x = ranks(a),
    y = ranks(b),
    m = (a.length - 1) / 2;
  const denom = Math.sqrt(sum(x.map((v) => (v - m) ** 2)) * sum(y.map((v) => (v - m) ** 2)));
  return denom ? round(sum(x.map((v, i) => (v - m) * (y[i] - m))) / denom) : null;
}
// Establish observability before removing overlaps. A rejected window never
// reserves future sessions. This also works with compact account replays.
function observationStatus(days, i, h, next) {
  if (i + h >= days.length) return "immature";
  const first = days[i + 1];
  if (!first.tradedOpen) return "missing";
  if (!first.canBuy) return "blocked";
  if (days[i + h].status === "suspended") return "missing";
  for (let j = i + 1; j <= i + h; j++) if (days[j].close == null) return "missing";
  return i < next ? "overlap" : "mature";
}
function excursion(days, i, h, status) {
  const until = days[i + h]?.date ?? null;
  if (status !== "mature" && status !== "overlap") return { status, until };
  const open = days[i + 1].tradedOpen;
  let low = 0,
    high = 0,
    ret = 0,
    cash = 0;
  for (let j = i + 1; j <= i + h; j++) {
    const d = days[j];
    if (j > i + 1) cash += d.values.cash_div;
    ret = 100 * ((d.close + cash) / open - 1);
    low = Math.min(low, ret);
    high = Math.max(high, ret);
  }
  return { status, until, move: round(ret), worst: round(low), best: round(high) };
}
// For fixed-calendar comparisons the sampling grid is established separately.
// Keep the same next-open eligibility and cash entitlement as the event study.
export function reviewOutcome(days, i, h) {
  return excursion(days, i, h, observationStatus(days, i, h, 0));
}
function reviewSample(days, h, mode, separate, visit) {
  const counts = { mature: 0, overlap: 0, immature: 0, blocked: 0, missing: 0 };
  let next = 0;
  for (const [i, d] of days.entries()) {
    if (!d.review || d.status === "unavailable" || d.status === "suspended") continue;
    const hit = mode === "raw" ? d.checks.entry.pass === true : mode === "edge" ? d.edge : d.qualified;
    if (!hit && !visit) continue;
    const status = observationStatus(days, i, h, next);
    if (hit) {
      counts[status]++;
      if (status === "mature" && separate) next = i + h;
    }
    visit?.(i, d, hit, status);
  }
  const { mature: n, overlap: skipped, immature, blocked, missing } = counts;
  const observable = n + skipped;
  return {
    h,
    triggered: observable + immature + blocked + missing,
    observable,
    n,
    skipped,
    immature,
    blocked,
    missing,
  };
}
export function signalSample(days, onSignal = null) {
  const h = 20;
  return reviewSample(
    days,
    h,
    "all",
    true,
    onSignal &&
      ((i, d, hit, status) => {
        if (hit) onSignal(d.date, excursion(days, i, h, status));
      }),
  );
}
// Event study and fill simulation answer different questions. Observe all eligible review dates,
// including when a position would block a new order. The outcome is never an input to the strategy.
export function study(
  days,
  { mode = "all", horizons = [1, 5, 10, 20, 60], separate = true, metric = "close", focus = 20 } = {},
) {
  choice(mode, ["all", "raw", "edge"], "信号口径");
  const windows = [...new Set(list(horizons, 8, "观察窗口", 1).map((n) => integer(n, 1, 250, "观察窗口")))];
  check(windows.includes(focus), "观察窗口未包含选定持有期");
  const rows = [],
    points = [],
    excluded = [];
  for (const h of windows) {
    const events = [],
      control = [],
      x = [],
      y = [];
    const sample = reviewSample(days, h, mode, separate, (i, d, hit, status) => {
      const forward = excursion(days, i, h, status);
      if (forward.move != null) {
        control.push(forward.move);
        const val = d.values[metric];
        if (Number.isFinite(val)) {
          x.push(val);
          y.push(forward.move);
        }
      }
      if (!hit) return;
      if (status === "mature") events.push(forward);
      if (h === focus) {
        const list = status === "overlap" ? excluded : points;
        list.push({ ...forward, date: d.date, value: d.values[metric] ?? null });
      }
    });
    const group = distribution(events.map((e) => e.move)),
      baseline = distribution(control);
    rows.push({
      ...group,
      ...sample,
      baseline,
      ic: rankIC(x, y),
      icN: x.length,
      diff: group.n && baseline.n ? round(group.mean - baseline.mean) : null,
      mae: round(mean(events.map((e) => e.worst))),
      mfe: round(mean(events.map((e) => e.best))),
    });
  }
  return { mode, separate, focus, metric, rows, points, excluded };
}

// A note can be written on any session. Compare the same underlying, not a
// hypothetical fill, a short return or the P&L of the policy's account.
export function noteOutcomes(days, notes, { mode = "blind", horizon = 20, separate = true } = {}) {
  choice(mode, ["blind", "review"], "笔记类型");
  choice(horizon, [1, 5, 10, 20, 60], "观察窗口");
  check(typeof separate === "boolean", "请确认是否排除重叠");
  const byDate = new Map();
  for (const n of notes) {
    check(!byDate.has(n.date), "同日有多条笔记，请核对后再复盘");
    byDate.set(n.date, n);
  }
  const rows = [];
  const groups = new Map();
  const counts = { mature: 0, immature: 0, blocked: 0, missing: 0, overlap: 0, pending: 0 };
  let next = 0;
  // Walk sessions in order even when the imported notes are in a different order.
  for (const [i, d] of days.entries()) {
    const n = byDate.get(d.date);
    if (!n) continue;
    byDate.delete(d.date);
    if (n.mode !== mode) continue;
    if (!groups.has(n.action)) groups.set(n.action, []);
    const status = observationStatus(days, i, horizon, separate ? next : 0);
    const f = excursion(days, i, horizon, status);
    counts[status]++;
    if (status === "mature") {
      groups.get(n.action).push(f.move);
      if (!n.review) counts.pending++;
      next = i + horizon;
    }
    rows.push({
      date: d.date,
      note: n,
      decision: d.decision,
      order: d.order,
      start: days[i + 1]?.date ?? null,
      until: days[i + horizon]?.date ?? null,
      move: f.move ?? null,
      status,
    });
  }
  check(byDate.size === 0, "笔记日期超出本次研究范围");
  return {
    mode,
    horizon,
    separate,
    counts,
    rows,
    groups: [...groups].map(([action, values]) => ({ action, ...distribution(values) })),
  };
}

export function thresholds(items) {
  const values = list(items, 10, "分组界线").map((n) => number(n, -1e15, 1e15, "分组界线"));
  for (let i = 1; i < values.length; i++) check(values[i] > values[i - 1], "分组界线必须严格递增");
  return values;
}
const band = (x, bounds) => (x == null ? -1 : bounds.filter((k) => x >= k).length);
function nameBand(k, bounds) {
  if (k < 0) return "信号日缺数";
  return !bounds.length
    ? "全部"
    : !k
      ? "< " + bounds[0]
      : k === bounds.length
        ? "≥ " + bounds.at(-1)
        : "[" + bounds[k - 1] + ", " + bounds[k] + ")";
}
function enrich(result, metric) {
  const byDate = new Map(result.days.map((d) => [d.date, d]));
  check(Object.hasOwn(result.days[0].values, metric), "复盘指标不存在");
  return result.trades.map((t) => ({ ...t, value: byDate.get(t.signal).values[metric] ?? null }));
}
export function stability(result, { metric, bounds, trim = 1 }) {
  const cuts = thresholds(bounds);
  integer(trim, 0, 100, "剔除笔数");
  const rows = enrich(result, metric);
  const bins = [],
    years = [];
  function grouped(keys, keyOf, label) {
    return keys.flatMap((k) => {
      const trades = rows.filter((t) => keyOf(t) === k);
      if (!trades.length) return [];
      return [{ key: k, label: label(k), ...tradeSummary(trades, trim), ids: trades.map((t) => t.id) }];
    });
  }
  bins.push(
    ...grouped(
      Array.from({ length: cuts.length + 2 }, (_, j) => j - 1),
      (t) => band(t.value, cuts),
      (k) => nameBand(k, cuts),
    ),
  );
  years.push(
    ...grouped(
      [...new Set(rows.map((t) => t.exit.slice(0, 4)))],
      (t) => t.exit.slice(0, 4),
      (s) => s,
    ),
  );
  return { metric, bounds: cuts, trim, summary: tradeSummary(rows, trim), bins, years };
}

function estimate({ n, wins }, nMin) {
  return { n, wins, interval: wilson(wins, n), rate: n >= nMin ? winPercent(wins, n) : null };
}
// Outcome labels only enter the fit after a trade actually closes. A pending buy is still forecastable.
export function calibrate(result, { metric, bounds, min = 8, asOf = result.to, bucketEdges = [40, 60, 80] }) {
  min = integer(min, 1, 500, "预测最少样本");
  const cuts = thresholds(bounds),
    edges = thresholds(bucketEdges);
  check(
    edges.every((n) => n > 0 && n < 100),
    "概率界线必须在 0 与 100 之间",
  );
  const idx = result.days.findIndex((d) => d.date === asOf);
  check(idx >= 0, "观察日不在回放中");
  const trades = enrich(result, metric).filter((t) => t.exit <= asOf);
  const closed = new Map(trades.map((t) => [t.buyOrder, t]));
  const orders = new Map(result.orders.map((o) => [o.id, o]));
  const events = [],
    prior = { n: 0, wins: 0 },
    groups = Array.from({ length: cuts.length + 1 }, () => ({ n: 0, wins: 0, latest: null, ids: [] }));
  for (const day of result.days.slice(0, idx + 1)) {
    const order = orders.get(day.order);
    if (!order || order.side !== "buy" || order.status === "small") continue;
    const x = day.values[metric],
      b = band(x, cuts);
    while (prior.n < trades.length && trades[prior.n].exit <= day.date) {
      const t = trades[prior.n++],
        key = band(t.value, cuts);
      prior.wins += Number(t.pnl > 0);
      if (key >= 0) {
        groups[key].n++;
        groups[key].wins += Number(t.pnl > 0);
        groups[key].latest = t.exit;
        groups[key].ids.push(t.id);
      }
    }
    const grouped = groups[b] || { n: 0, wins: 0, latest: null, ids: [] };
    const estimateAt = estimate(grouped, min);
    const base = estimate(prior, min);
    const outcome = closed.get(order.id);
    const observed = outcome ? Number(outcome.pnl > 0) : null;
    const score = (rate) => (observed == null || rate == null ? null : (rate / 100 - observed) ** 2);
    const seen = order.execution && order.execution <= asOf;
    events.push({
      signal: day.date,
      value: x,
      band: b,
      label: nameBand(b, cuts),
      ...estimateAt,
      base: base.rate,
      baseN: base.n,
      priorLast: grouped.latest,
      training: grouped.ids.slice(-12),
      status: outcome ? "closed" : !seen ? "pending" : order.status === "filled" ? "open" : order.status,
      exit: outcome?.exit ?? null,
      observed,
      loss: score(estimateAt.rate),
      naive: score(base.rate),
    });
  }
  const scored = events.filter((e) => e.loss != null && e.naive != null);
  const improvements = scored.map((e) => e.naive - e.loss);
  const gain = sum(improvements);
  const leaveOne = scored.length > 1 ? improvements.map((v) => (gain - v) / (scored.length - 1)) : [];
  const bins = Array.from({ length: edges.length + 1 }, (_, k) => {
    const vs = scored.filter((e) => band(e.rate, edges) === k);
    return {
      label: nameBand(k, edges),
      n: vs.length,
      predicted: round(mean(vs.map((e) => e.rate))),
      realized: winPercent(sum(vs.map((e) => e.observed)), vs.length),
      interval: wilson(sum(vs.map((e) => e.observed)), vs.length),
    };
  });
  return {
    metric,
    bounds: cuts,
    bucketEdges: edges,
    asOf,
    min,
    events,
    scored: scored.length,
    insufficient: events.filter((e) => e.rate === null).length,
    brier: round(mean(scored.map((e) => e.loss))),
    baseline: round(mean(scored.map((e) => e.naive))),
    improvement: round(mean(improvements)),
    leaveOne: leaveOne.length ? [round(Math.min(...leaveOne)), round(Math.max(...leaveOne))] : null,
    bins,
  };
}
