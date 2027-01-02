// Continuous-account attribution includes overnight gaps, open lots, and claims carried across a boundary.
// The fresh simulation separately warms indicators on the past, resets capital and restarts the review clock.
import { check, choice, round, dateOf } from "./common.js?v=028d5d23d73b";
import { signalSample } from "./analytics.js?v=87029b430ac4";

export function accountWindow(result, start = 0, end = result.days.length - 1) {
  const { days, orders, request, trades } = result;
  check(start >= 0 && start <= end && end < days.length, "请核对窗口范围");
  const before = days[start - 1],
    after = days[end];
  const from = days[start].date,
    until = after.date;
  const opening = before?.equity ?? request.settings.capital;
  const indexOpen = before?.benchmark ?? request.settings.capital;
  check(opening > 0 && indexOpen > 0, "期初净资产为零，无法计算分期收益", from);
  const net = 100 * (after.equity / opening - 1);
  const bench = 100 * (after.benchmark / indexOpen - 1);
  let peak = opening,
    worst = 0,
    bottom = null;
  for (let i = start; i <= end; i++) {
    peak = Math.max(peak, days[i].equity);
    const dd = 100 * (1 - days[i].equity / peak);
    if (dd > worst) {
      worst = dd;
      bottom = days[i].date;
    }
  }
  const closed = trades.filter((t) => t.exit >= from && t.exit <= until);
  const span = days.slice(start, end + 1);
  // Attribute attempts on their execution day, including an order carried in
  // from the previous period. A zero-lot rejection resolves immediately.
  const ticket = (day) => (day?.order ? orders[day.order - 1] : null);
  const outstanding = (day) => (ticket(day)?.qty ? day.order : null);
  let filled = 0,
    unfilled = 0;
  for (const d of span) {
    if (d.execution) {
      if (orders[d.execution - 1].status === "filled") filled++;
      else unfilled++;
    }
    if (ticket(d)?.qty === 0) unfilled++;
  }
  const delta = (k) => round(after[k] - (before?.[k] ?? 0), 2);
  return {
    from,
    until,
    sessions: end - start + 1,
    opening,
    closing: after.equity,
    startQty: before?.qty ?? 0,
    qty: after.qty,
    enteringOrder: outstanding(before),
    pnl: round(after.equity - opening, 2),
    net: round(net),
    benchmark: round(bench),
    excess: round(net - bench),
    drawdown: round(worst),
    bottom,
    realized: delta("realized"),
    floatingChange: delta("floating"),
    income: delta("dividends"),
    fees: delta("fees"),
    slippage: delta("slippage"),
    n: closed.length,
    carried: closed.filter((t) => t.signal < from).length,
    wins: closed.filter((t) => t.pnl > 0).length,
    cost: round(delta("fees") + delta("slippage"), 2),
    filled,
    unfilled,
    pending: Number(!!outstanding(after)),
    sample: signalSample(span),
  };
}

export function segments(lab, result, { mode = "year", cutoff = null } = {}) {
  choice(mode, ["year", "quarter", "month", "cut"], "分段方式");
  const { days, request } = result;
  if (mode === "cut") {
    cutoff = dateOf(cutoff, "分界日");
    check(cutoff >= result.from && cutoff < result.to, "分界日不得早于起点且须早于末日");
  } else cutoff = null;
  const key = (date) =>
    mode === "cut"
      ? date <= cutoff
        ? "前段"
        : "后段"
      : mode === "year"
        ? date.slice(0, 4)
        : mode === "month"
          ? date.slice(0, 7)
          : date.slice(0, 4) + " Q" + Math.ceil(Number(date.slice(5, 7)) / 3);
  const spans = [];
  for (const [i, d] of days.entries()) {
    const label = key(d.date);
    if (spans.at(-1)?.label !== label) spans.push({ label, start: i, end: i });
    else spans.at(-1).end = i;
  }
  check(spans.length <= 640, "分段过多，请使用季度、年度或较短的区间");
  lab.work = 0;
  const prepared = lab.prepare(request);
  const rows = spans.map(({ label, start, end }) => {
    const row = accountWindow(result, start, end);
    const fresh = lab.quick({ ...request, start: row.from, end: row.until }, prepared);
    const independent = accountWindow({ ...fresh, request });
    return {
      label,
      ...row,
      independent,
      fresh: independent.net,
      freshBenchmark: independent.benchmark,
      freshDrawdown: independent.drawdown,
      freshTrades: independent.n,
    };
  });
  const worst = rows.reduce((a, b) => (a.net <= b.net ? a : b));
  return {
    mode,
    cutoff,
    rows,
    positive: rows.filter((r) => r.net > 0).length,
    ahead: rows.filter((r) => r.excess > 0).length,
    worst: worst.label,
    worstNet: worst.net,
  };
}
