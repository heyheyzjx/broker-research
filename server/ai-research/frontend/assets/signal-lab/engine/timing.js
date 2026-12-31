// Compare two independent point-in-time replays. No changes to the active account or its journal.
import { asMoney, check, cutAt, decisionTime } from "./common.js?v=028d5d23d73b";
import { datesFor } from "./data.js?v=651ec9bc4559";

function arrivals(lab, result, altClock) {
  const { code, from, to } = result;
  const sessions = new Set(datesFor(lab.data, code).filter((d) => d <= to));
  const [early, late] = [result.request.settings.clock, altClock].sort();
  const entries = [];
  function inspect(row, kind, date, name, value) {
    const at = row.available_at;
    const day = at.slice(0, 10);
    // Non-session releases are available by the same next session for both clocks.
    if (!sessions.has(day) || at <= cutAt(day, early) || at > cutAt(day, late)) return;
    entries.push({
      day,
      kind,
      date,
      name,
      value,
      code: row.code,
      published: row.published_at,
      available: at,
      revision: row.revision ?? null,
      warmup: day < from,
    });
  }
  for (const row of lab.data.bars)
    if (row.code === code) inspect(row, row.revision === 1 ? "bar" : "revision", row.date, "收盘", row.close);
  for (const row of lab.data.factors)
    if (row.code === code || row.code === "*") inspect(row, "factor", row.date, row.name, row.value);
  for (const row of lab.data.dividends)
    if (row.code === code) inspect(row, "dividend", row.record_date, row.id, row.cash);
  return entries.sort((a, b) => (a.available < b.available ? -1 : a.available > b.available ? 1 : 0));
}

function snapshot(run, day) {
  function order(id, key) {
    if (id == null) return null;
    const row = run.orders[id - 1];
    check(row?.id === id && row[key] === day.date, "时点对照未能定位委托");
    return row;
  }
  const next = order(day.order, "signal");
  const executed = order(day.execution, "execution");
  const ticket = (d) => ({ side: d.side, qty: d.qty, limit: d.limit });
  return {
    bar: day.barRevision,
    close: day.close,
    open: day.tradedOpen,
    stale: day.stale,
    qualified: day.qualified,
    edge: day.edge,
    reason: day.reason,
    decision: day.decision,
    // A zero-lot attempt creates no pending order. Never read a same-day ticket's future status here.
    order: next?.qty > 0 ? ticket(next) : null,
    execution: executed && {
      ...ticket(executed),
      status: executed.status,
      signal: executed.signal,
      price: executed.price ?? null,
      fee: executed.fee ?? null,
      slip: executed.slip ?? null,
    },
    qty: day.qty,
    equity: day.equity,
    benchmark: day.benchmark,
  };
}

function differs(a, b, keys) {
  return keys.some((key) => a?.[key] !== b?.[key]);
}

function flags(a, b, review, arrived) {
  const filled = (d) => (d.execution?.status === "filled" ? d.execution : null);
  return {
    arrivals: arrived > 0,
    unavailable: a.bar == null || b.bar == null,
    bar: a.bar !== b.bar,
    qualified: a.qualified !== b.qualified,
    review: review && a.qualified !== b.qualified,
    edge: a.edge !== b.edge,
    decision: a.decision !== b.decision,
    order: differs(a.order, b.order, ["side", "qty", "limit"]),
    execution: differs(a.execution, b.execution, ["side", "qty", "limit", "status", "price"]),
    fill: differs(filled(a), filled(b), ["side", "qty", "price"]),
    position: a.qty !== b.qty,
    equity: a.equity !== b.equity,
  };
}

function summary(run) {
  return {
    clock: run.request.settings.clock,
    runId: run.stamp.runId,
    history: run.stamp.history,
    filled: run.stats.filled,
    returnPct: run.stats.returnPct,
    excess: run.stats.excess,
    drawdown: run.stats.drawdown,
    equity: run.stats.equity,
    benchmark: run.days.at(-1).benchmark,
    endMissing: run.days.at(-1).barRevision == null,
    missing: run.stats.stale,
    noOpen: run.orders.filter((o) => o.status === "unavailable").length,
  };
}

const gap = (a, b) => asMoney(Math.round(b * 100) - Math.round(a * 100));

export function compareTiming(lab, baseline, clock) {
  decisionTime(clock);
  const { request, code, from, to } = baseline;
  check(clock !== request.settings.clock, "请另选一个与当前回测不同的时点");
  check(lab.info.dataId === baseline.stamp.dataId, "当前数据已变化，请重新回测");
  const other = lab.run({ ...request, settings: { ...request.settings, clock } });
  check(
    other.from === from &&
      other.to === to &&
      other.code === code &&
      other.days.length === baseline.days.length &&
      baseline.stamp.ruleId === other.stamp.ruleId,
    "两个时点须使用相同标的、区间和规则",
  );
  return pairAccounts(baseline, other, arrivals(lab, baseline, clock));
}

// Both diagnostics compare immutable, completed runs, with deltas from the left account to the right.
export function pairAccounts(baseline, other, releases) {
  const { code, from, to } = baseline;
  const counts = new Map();
  for (const entry of releases) counts.set(entry.day, (counts.get(entry.day) || 0) + 1);
  const days = baseline.days.map((left, index) => {
    const right = other.days[index];
    check(left.date === right.date && left.review === right.review, "时点对照日历不一致");
    const a = snapshot(baseline, left),
      b = snapshot(other, right);
    const arrived = counts.get(left.date) || 0;
    return {
      date: left.date,
      review: left.review,
      arrived,
      a,
      b,
      flags: flags(a, b, left.review, arrived),
      equityDelta: gap(a.equity, b.equity),
      benchmarkDelta: gap(a.benchmark, b.benchmark),
    };
  });
  const totals = {},
    first = {};
  for (const key of Object.keys(days[0].flags)) {
    totals[key] = 0;
    first[key] = null;
    for (const day of days)
      if (day.flags[key]) {
        totals[key]++;
        first[key] ??= day.date;
      }
  }
  return {
    code,
    from,
    to,
    simulated: baseline.stamp.simulated,
    dataId: baseline.stamp.dataId,
    ruleId: baseline.stamp.ruleId,
    a: summary(baseline),
    b: summary(other),
    days,
    first,
    totals,
    releases,
    warmup: releases.filter((r) => r.warmup).length,
    reviews: days.filter((d) => d.review).length,
  };
}
