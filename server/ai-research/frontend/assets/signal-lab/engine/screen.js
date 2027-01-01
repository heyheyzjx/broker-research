// A second cash account follows the same five layers. It may decline a new
// entry at the close. Only the unfiltered account's already closed trades are
// samples; the filter cannot select its own winners or suppress a sell.
import { check, fields, integer, codeOf, idFor, round } from "./common.js?v=028d5d23d73b";
import { tradeSummary, performance, wilson } from "./analytics.js?v=f22181957f40";
import { simulate } from "./matching.js?v=48eec8d683e9";
import { accountWindow } from "./segments.js?v=61da07cefc1f";

export const sampleSize = 20;
export const criteria = {
  minimum: ["最少平仓笔数", 4, sampleSize, 12],
  rate: ["最低胜率 (%)", 50, 100, 60],
  floor: ["95% 区间下限要求 (%)", 0, 95, 40],
  drawdown: ["原策略当前回撤上限 (%)", 1, 100, 15],
  entries: ["每 252 日最多开仓", 1, 24, 6],
};
export const defaults = Object.fromEntries(Object.entries(criteria).map(([k, spec]) => [k, spec[3]]));

export function limits(input = {}) {
  fields(input, Object.keys(criteria), "低频筛选");
  return Object.fromEntries(
    Object.entries(criteria).map(([key, [title, lo, hi, value]]) => [
      key,
      integer(Object.hasOwn(input, key) ? input[key] : value, lo, hi, title),
    ]),
  );
}

function evidence(trades, closed) {
  const sample = trades.slice(Math.max(0, closed - sampleSize), closed);
  const { n, wins, winRate, interval, pnl, removed, withoutTop } = tradeSummary(sample, 1);
  return {
    n,
    wins,
    winRate,
    interval,
    pnl,
    removed,
    withoutTop,
    firstExit: sample[0]?.exit ?? null,
    lastExit: sample.at(-1)?.exit ?? null,
  };
}

function sampleFails(sample, rule) {
  const fails = [];
  if (sample.n < rule.minimum) fails.push("minimum");
  if (sample.n) {
    if (sample.wins * 100 < rule.rate * sample.n) fails.push("rate");
    if (sample.interval[0] < rule.floor) fails.push("floor");
    if (sample.withoutTop <= 0) fails.push("profit");
  }
  return fails;
}

// Only the first four tests depend on closed trades. Amounts are integer
// cents. This sensitivity calculation never supplies a fill to either account.
export function exitBoundary(sample, rule, cents = 0) {
  check(sample.length <= sampleSize && Number.isSafeInteger(cents), "平仓试算输入无效");
  const dropped = sample.length === sampleSize ? sample[0] : null;
  const kept = sample.slice(dropped ? 1 : 0).map((t) => Math.round(t.pnl * 100));
  // Leave room for rounding in the reference account's floating point sums.
  if (kept.reduce((a, b) => a + Math.abs(b), Math.abs(cents)) > 1e14) return null;
  const total = kept.reduce((a, b) => a + b, 0);
  const peak = Math.max(0, ...kept);
  const won = kept.filter((p) => p > 0).length;
  const n = kept.length + 1;
  const judge = (pnl) => {
    const wins = won + Number(pnl > 0);
    const withoutTop = (total + Math.min(pnl - peak, 0)) / 100;
    const result = { n, wins, interval: wilson(wins, n), withoutTop };
    return { ...result, fails: sampleFails(result, rule) };
  };
  // Once the new trade is largest its entire profit is excluded. If that
  // ceiling fails, no bigger win can help. Otherwise solve strictly > 0.
  const best = judge(Math.max(1, peak));
  const needsWin = judge(0).fails.some((key) => key === "floor" || key === "rate");
  const threshold = peak - total + 1;
  const minimum = best.fails.length ? null : needsWin ? Math.max(1, threshold) : threshold;
  return { dropped, minimum, best, trial: judge(cents) };
}

function decision(day, sample, entries, rule) {
  const fails = sampleFails(sample, rule);
  const drawdown = Math.abs(day.drawdown);
  if (drawdown > rule.drawdown) fails.push("drawdown");
  if (entries >= rule.entries) fails.push("entries");
  return { date: day.date, ...sample, drawdown, entries, fails };
}

// At close i, only entries in [i-250,i] can share a 252-session window
// with tomorrow's opening fill. The pending order is not an opening fill.
export function recentBuys(closed, openDate, dayIndex, i) {
  const inRange = (date) => i + 1 - dayIndex.get(date) < 252;
  let count = openDate && inRange(openDate) ? 1 : 0;
  for (let k = closed.length - 1; k >= 0 && inRange(closed[k].entry); k--) count++;
  return count;
}

export function evidenceReader(reference, rule) {
  let lastClosed = -1,
    sample;
  return (i, used) => {
    const day = reference.days[i];
    if (day.closed !== lastClosed) {
      sample = evidence(reference.trades, day.closed);
      lastClosed = day.closed;
    }
    return decision(day, sample, used, rule);
  };
}

export function pairedAccounts(lab, request, rule, detail) {
  const prepared = lab.prepare(request);
  const reference = lab.quick(request, prepared);
  return filteredAccount(prepared, reference, request, rule, detail);
}

function filteredAccount(prepared, reference, { start, end, settings }, rule, detail) {
  const dayIndex = new Map(reference.days.map((d, i) => [d.date, i]));
  const records = [];
  let tested = 0,
    passed = 0;
  const at = evidenceReader(reference, rule);
  const evaluate = (i, closed, open = null) => at(i, recentBuys(closed, open, dayIndex, i));
  const account = simulate(prepared, settings, start, end, {
    compact: true,
    allowEntry(i, closed) {
      const proof = evaluate(i, closed);
      const pass = proof.fails.length === 0;
      if (detail) records.push({ ...proof, index: i });
      tested++;
      if (pass) passed++;
      return pass;
    },
  });
  return { reference, account, prepared, records, tested, passed, evaluate };
}

// The next open updates an order in place. For the previous close use the
// decision saved on that day, including zero-lot rejections and exit retries.
export function closeStatus(day) {
  if (day.decision === "sell") return "sell";
  if (["unavailable", "suspended"].includes(day.status)) return "missing";
  if (day.decision === "buy") return "buy";
  return day.qty ? "hold" : "wait";
}

function closingChange(account, evaluate, current, latest) {
  const yesterday = account.days.at(-2);
  if (!yesterday) return null;
  const prior = evaluate(yesterday.index, account.trades.slice(0, yesterday.closed), yesterday.entry);
  const status = closeStatus(yesterday);
  const id = account.days.at(-1).execution;
  const execution = id ? account.orders[id - 1] : null;
  const criteria = prior.fails.join() !== latest.fails.join();
  return {
    prior,
    status,
    qty: yesterday.qty,
    qualified: yesterday.qualified,
    quote: yesterday.status,
    execution,
    criteria,
    changed: criteria || !!execution || status !== current.status || yesterday.qualified !== current.qualified,
  };
}

// Start with the original account's closed trades, never with all the days the
// filter fired. A single holding period can contain many repeated signals.
function entryReview(trades, decisions) {
  const bySignal = new Map(decisions.map((d, index) => [d.date, index]));
  const groups = { allowed: [], rejected: [], early: [], absent: [] };
  const deals = trades.map((trade) => {
    const { signal, entry, exit, pnl, returnPct } = trade;
    const index = bySignal.get(signal) ?? null;
    const fails = index === null ? null : decisions[index].fails;
    const group = !fails ? "absent" : !fails.length ? "allowed" : fails.includes("minimum") ? "early" : "rejected";
    groups[group].push(trade);
    return { signal, entry, exit, pnl, returnPct, index, group };
  });
  const sections = Object.entries(groups).map(([group, items]) => {
    const { n, wins, losses, flat, winRate, interval, pnl, withoutTop } = tradeSummary(items, 1);
    return { group, n, wins, losses, flat, winRate, interval, pnl, withoutTop };
  });
  return { deals, sections, unmatched: decisions.length - (trades.length - groups.absent.length) };
}

function replay(lab, request, rule, detail, closing = false) {
  const { settings } = request;
  const { reference, account, prepared, records, tested, passed, evaluate } = pairedAccounts(
    lab,
    request,
    rule,
    detail,
  );
  const last = account.days.at(-1);
  const order = last.order ? account.orders[last.order - 1] : null;
  const latest = evaluate(last.index, account.trades, last.entry);
  const pending = order?.status === "pending" ? order : null;
  const current = {
    status: closeStatus(last),
    pending,
    quote: last.status,
    reason: last.reason,
    qualified: last.qualified,
    rejection: last.rejection,
    nextReviewIn: last.nextReviewIn,
    qty: last.qty,
    close: last.close,
    review: last.review,
    cooldown: last.cooldown,
  };
  const summary = {
    code: request.code,
    latest,
    current,
    tested,
    passed,
    base: reference.stats,
    filtered: performance(account, settings.capital),
  };
  if (closing) summary.change = closingChange(account, evaluate, current, latest);
  if (!detail) return summary;
  // Account windows include the opening lot. Results inside the last third
  // are a retrospective cross-check and are never used by the entry test.
  const tail = Math.floor((account.days.length * 2) / 3);
  const window = (r) => accountWindow({ ...r, request }, tail);
  const decisions = records.map(({ index, ...record }) => {
    const day = account.days[index];
    const order = day.order ? account.orders[day.order - 1] : null;
    return {
      ...record,
      status: order?.status ?? day.reason,
      order: order?.id ?? null,
      execution: order?.execution ?? null,
      qty: order?.qty ?? null,
    };
  });
  return {
    ...summary,
    ...(closing && { entryReview: entryReview(reference.trades, decisions) }),
    sample: reference.trades.slice(-sampleSize),
    checks: prepared.states[reference.preheat + last.index].checks,
    tail: tail ? { base: window(reference), filtered: window(account) } : null,
    curve: account.days.map((d, i) => [d.date, d.equityPct, reference.days[i].equityPct]),
    decisions,
    trades: account.trades,
    orders: account.orders,
    difference: round(summary.filtered.returnPct - summary.base.returnPct),
  };
}

function align(lab, result, code) {
  const req = lab.request({ ...result.request, code });
  check(
    req.start === result.from && req.end === result.to,
    "有效区间 " + req.start + " 至 " + req.end + "，与研究区间不一致",
  );
  return req;
}

// The caller only supplies limits. Identity, prices, and every date come from
// the active validated run. A detail request cannot substitute its own result.
const latest = new WeakMap();
export function screen(lab, result, input, progress = () => {}, closing = false) {
  const rule = limits(input);
  const key = idFor(["etf-screen/1", result.stamp.runId, lab.info.dataId, rule]);
  const rows = [];
  lab.work = 0;
  let focus;
  for (const { code, name } of lab.info.summaries) {
    try {
      const req = align(lab, result, code);
      const row = replay(lab, req, rule, code === result.code, closing);
      if (code === result.code) {
        focus = row;
        const { latest, current, base, filtered, tested, passed } = row;
        rows.push({
          code,
          name,
          latest,
          current,
          base,
          filtered,
          tested,
          passed,
          ...(closing && { change: row.change }),
        });
      } else rows.push({ ...row, name });
    } catch (error) {
      if (error.name !== "ResearchError" || code === result.code) throw error;
      rows.push({ code, name, skipped: error.message });
    }
    progress(rows.length, lab.info.summaries.length);
  }
  check(focus, "请重新选择研究标的");
  latest.set(result, { key, rule: { ...rule }, codes: new Set(rows.filter((r) => !r.skipped).map((r) => r.code)) });
  return { key, rule, rows, focus };
}

function checked(lab, result, key) {
  const current = latest.get(result);
  check(current && current.key === key, "筛选结果已变化，请重新运行筛选");
  lab.work = 0;
  return current;
}

export function poolInputs(lab, result, input) {
  fields(input, ["key"], "整池复核");
  const { codes, rule } = checked(lab, result, input.key);
  const requests = [...codes].sort().map((code) => align(lab, result, code));
  return { requests, rule: { ...rule } };
}

export function activeScreen(lab, result, input) {
  fields(input, ["key", "code"], "标的复核");
  const current = checked(lab, result, input.key);
  const code = codeOf(input.code, "标的");
  check(current.codes.has(code), "筛选结果已变化，请重新运行筛选");
  return { request: align(lab, result, code), rule: { ...current.rule } };
}

export function screenDetail(lab, result, input, closing = false) {
  const { request, rule } = activeScreen(lab, result, input);
  return replay(lab, request, rule, true, closing);
}

// Change one integer by one step. The unfiltered observations are identical across
// trials. All positions, cooldowns, entry counts and cash must start fresh each time.
export function screenNeighbors(lab, result, input, progress = () => {}) {
  const { request, rule } = activeScreen(lab, result, input);
  const baseline = pairedAccounts(lab, request, rule, false);
  const { prepared, reference } = baseline;
  const cases = [{ field: null, value: null }];
  for (const [field, [, lo, hi]] of Object.entries(criteria)) {
    for (const value of [rule[field] - 1, rule[field] + 1]) {
      if (value >= lo && value <= hi) cases.push({ field, value });
    }
  }
  const rows = cases.map(({ field, value }, i) => {
    const { account, tested, passed } = field
      ? filteredAccount(prepared, reference, request, { ...rule, [field]: value }, false)
      : baseline;
    // Before the first differing gate decision both accounts must follow the same
    // path. A passed check can still produce an unfilled or zero-quantity order.
    const first = account.days.find(
      (day, j) => (day.reason === "screened") !== (baseline.account.days[j].reason === "screened"),
    );
    const p = performance(account, request.settings.capital);
    progress(i + 1, cases.length);
    return {
      field, value, first: first?.date ?? null, tested, passed, status: closeStatus(account.days.at(-1)),
      entries: p.n + Number(p.qty > 0), closed: p.n, wins: p.wins, winRate: p.winRate,
      interval: p.interval, returnPct: p.returnPct, drawdown: p.drawdown,
    };
  });
  return { key: input.key, code: request.code, rows };
}
