// A pre-declared code order breaks ties. Only the completed reference trades of
// a symbol inform that symbol's screen. The pooled account supplies frequency,
// shares and spendable cash. A reverse-order replay measures tie dependence.
import { check, idFor } from "./common.js?v=028d5d23d73b";
import { oneSlot } from "./matching.js?v=48eec8d683e9";
import { performance, tradeSummary } from "./analytics.js?v=f22181957f40";
import { poolInputs, evidenceReader, recentBuys } from "./screen.js?v=16d1419ceb36";

function opportunity(lab, request, rule, calendar) {
  const prepared = lab.prepare(request);
  const { code, settings } = request;
  const reference = lab.quick(request, prepared);
  const evidence = evidenceReader(reference, rule);
  const { tape, states, metrics } = prepared;
  const start = reference.preheat;
  check(reference.days.length === calendar.length, "标的有效日历不一致", code);

  // Keep the originally visible daily bars. Revisions learned later cannot
  // change a previous open. Drop formula histories before preparing the next ETF.
  const marks = new Float64Array(calendar.length);
  const exits = new Uint8Array(calendar.length);
  const prices = new Array(calendar.length);
  let trials = 0,
    passed = 0;
  for (const [i, at] of calendar.entries()) {
    const d = reference.days[i],
      j = start + i;
    const { bar, openingBar, register } = tape.days[j];
    check(d.date === at.date, "交易日期不一致", code);
    marks[i] = metrics[j].mark ?? NaN;
    exits[i] = states[j].checks.exit.pass === true ? 1 : 0;
    if (bar || openingBar || register) prices[i] = { bar, openingBar, register };
    if (!bar || bar.status === "suspended") {
      if (bar) at.suspended++;
      else at.missing++;
      continue;
    }
    if (!d.review || !d.qualified || (settings.trigger === "edge" && !d.edge)) continue;
    trials++;
    at.signals++;
    // The frequency test belongs to the actual shared account, at its close.
    const proof = evidence(i, 0);
    if (proof.fails.length) continue;
    passed++;
    at.candidates.push(code);
    if (!at.first) at.first = proof;
  }
  return { item: tape.item, marks, exits, prices, trials, passed };
}

function restriction(row, at, size, used, rule) {
  if (row.qty) return "occupied";
  if (row.cooldown) return "cooldown";
  if (!row.review) return "interval";
  if (at.suspended === size) return "suspended";
  if (at.missing + at.suspended === size) return "unavailable";
  if (!at.signals) return "noSignal";
  if (!at.candidates.length) return "screened";
  if (used >= rule.entries) return "quota";
  return null;
}

function replay(result, calendar, quotes, rule, reverse) {
  const dates = calendar.map((entry) => entry.date);
  const indices = new Map(dates.map((d, i) => [d, i]));
  function quote(code, i) {
    const { item, marks, prices, exits } = quotes.get(code);
    return {
      day: { date: dates[i], ...prices[i] },
      mark: Number.isFinite(marks[i]) ? marks[i] : null,
      signal: { checks: { exit: { pass: Boolean(exits[i]) } } },
      item,
    };
  }
  const settings = result.request.settings;
  let stale = 0;
  const book = oneSlot(dates, settings, quote, (i, row, closed) => {
    const { candidates, missing, suspended, signals } = calendar[i];
    // Data coverage follows the whole eligible universe, including cash days.
    if (missing) stale++;
    const used = recentBuys(closed, row.entry, indices, i);
    const block = restriction(row, calendar[i], quotes.size, used, rule);
    const chosen = block ? null : candidates.at(reverse ? -1 : 0);
    Object.assign(row, {
      used,
      candidates,
      missing,
      suspended,
      stale,
      signals,
      block,
      chosen,
      benchmark: result.days[i].benchmark,
    });
    if (!row.qty && block) row.reason = block;
    return chosen;
  });
  const stats = performance(book, settings.capital);
  return { ...book, stats, buys: book.orders.filter((o) => o.side === "buy" && o.status === "filled").length };
}

function breakdown(book, quotes) {
  return [...quotes].map(([code, { item, trials, passed }]) => {
    const closed = book.trades.filter((t) => t.code === code);
    const chosen = book.days.filter((r) => r.chosen === code).length;
    const buys = book.orders.filter((o) => o.code === code && o.side === "buy" && o.status === "filled").length;
    const { n, wins, pnl, winRate } = tradeSummary(closed);
    return { code, name: item.name, trials, passed, chosen, buys, n, wins, pnl, winRate };
  });
}

// Explicit, ordered members let forward validation retain the frozen cohort.
export function replayPool(lab, result, { requests, rule }, progress = () => {}) {
  const calendar = result.days.map(({ date }) => ({
    date,
    missing: 0,
    suspended: 0,
    signals: 0,
    candidates: [],
    first: null,
  }));
  const quotes = new Map();
  for (const request of requests) {
    quotes.set(request.code, opportunity(lab, request, rule, calendar));
    progress(quotes.size, requests.length + 2);
  }

  const book = replay(result, calendar, quotes, rule, false);
  progress(requests.length + 1, requests.length + 2);
  const conflicts = [];
  for (const [i, day] of book.days.entries()) {
    if (!day.chosen) continue;
    // Record what was known on the signal day. The ticket gets its own row
    // for the following open, even if it was rejected or never executed.
    day.proof = { ...calendar[i].first, entries: day.used };
    if (day.candidates.length > 1) conflicts.push(day.date);
  }
  const alternate = conflicts.length ? replay(result, calendar, quotes, rule, true) : book;
  progress(requests.length + 2, requests.length + 2);
  return { book, alternate, calendar, quotes, conflicts };
}

export function portfolio(lab, result, input, progress) {
  const pool = poolInputs(lab, result, input);
  const { rule } = pool;
  const { book, alternate, calendar, quotes, conflicts } = replayPool(lab, result, pool, progress);
  const gate = book.days.filter((r) => r.block === "quota").length;
  const held = book.days.filter((r) => r.held && r.candidates.length).length;
  const key = idFor(["one-slot/1", input.key, [...quotes.keys()]]);
  return {
    key,
    screenKey: input.key,
    benchmarkCode: result.code,
    rule,
    ...book,
    rows: breakdown(book, quotes),
    conflictDays: conflicts.length,
    firstConflict: conflicts[0] ?? null,
    quotaDays: gate,
    heldDays: held,
    suspendedDays: calendar.filter((day) => day.suspended > 0).length,
    alternate: {
      stats: alternate.stats,
      buys: alternate.buys,
      returns: alternate.days.map((d) => d.equityPct),
    },
    trimmed: tradeSummary(book.trades, 1),
  };
}
