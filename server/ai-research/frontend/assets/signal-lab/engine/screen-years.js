// Retrospective only. Carry both ledgers across the boundary. Dropping an
// exit year is a sample check, never a replay with those sessions removed.
import { check } from "./common.js?v=028d5d23d73b";
import { tradeSummary } from "./analytics.js?v=87029b430ac4";
import { accountWindow } from "./segments.js?v=a9f0998bc439";
import { activeScreen, pairedAccounts } from "./screen.js?v=dd112aa12958";

function closed(trades) {
  const { n, wins, losses, flat, winRate, interval, pnl } = tradeSummary(trades);
  return { n, wins, losses, flat, winRate, interval, realized: pnl };
}

function annual(ledger, request, start, end) {
  const { days } = ledger;
  const from = days[start].date, until = days[end].date;
  const trades = ledger.trades.slice(days[start - 1]?.closed ?? 0, days[end].closed);
  const { opening, closing, startQty, qty, pnl, net, drawdown, cost, floatingChange, realized } =
    accountWindow({ ...ledger, request, trades }, start, end);
  const sample = closed(trades);
  check(sample.realized === realized, "年度平仓与账户已实现盈亏不一致", until);
  // Each account holds at most one position. An unfilled order is not an entry.
  const entries = sample.n + Number(qty > 0) - Number(startQty > 0);
  const crossed = trades.filter(t => t.entry < from).length;
  return { ...sample, opening, closing, startQty, qty,
    entries, crossed, pnl, net, drawdown, cost, floatingChange };
}

export function screenYears(lab, result, input) {
  const { request, rule } = activeScreen(lab, result, input);
  const { reference, account } = pairedAccounts(lab, request, rule, false);
  const { days } = account;
  const rows = [];
  let best = null;
  for (let start = 0; start < days.length;) {
    const year = days[start].date.slice(0, 4);
    let end = start;
    while (end + 1 < days.length && days[end + 1].date.startsWith(year)) end++;
    const filtered = annual(account, request, start, end);
    const base = annual(reference, request, start, end);
    rows.push({ year, from: days[start].date, until: days[end].date, sessions: end - start + 1, filtered, base });
    if (filtered.realized > (best?.filtered.realized ?? 0)) best = rows.at(-1);
    start = end + 1;
  }
  const without = ledger => closed(ledger.trades.filter(t => !t.exit.startsWith(best.year)));
  const removed = best && { year: best.year, filtered: without(account), base: without(reference) };
  return { key: input.key, code: request.code, rows, removed };
}
