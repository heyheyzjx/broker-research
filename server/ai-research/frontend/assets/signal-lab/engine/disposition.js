import { check } from "./common.js?v=028d5d23d73b";

function route(day, next, last, orders, closed) {
  // A morning fill belongs to an earlier decision. The order issued at this close can even be on the opposite side.
  const order = day.order == null ? null : orders[day.order - 1];
  check(day.order == null || (order?.id === day.order && order.signal === day.date), "信号与委托不一致", day.date);
  if (day.qty > 0) {
    check(!order || order.side === "sell", "持仓日期无法核对", day.date);
    return { stage: "occupied" };
  }
  if (!order) {
    if (day.reason === "cooldown" || day.reason === "edge") return { stage: day.reason };
    check(!day.qualified && day.reason === day.rejection, "未找到委托或等待原因", day.date);
    return { stage: "filters" };
  }
  check(order.side === "buy", "委托方向无法核对", day.date);
  if (order.qty === 0) {
    check(order.status === "small" && order.execution == null, "零份额委托无法核对", day.date);
    return { stage: "small", order };
  }
  if (order.status === "pending") {
    check(!next && order.execution == null, "期末待执行日期无法核对", day.date);
    return { stage: "pending", order };
  }
  check(next?.execution === order.id && next.date === order.execution, "次日委托无法核对", day.date);
  if (order.status !== "filled") return { stage: "failed", order };
  const trade = closed.get(order.id);
  if (!trade) {
    check(last.entry === order.execution && last.qty === order.qty, "期末持仓无法核对", day.date);
    return { stage: "open", order };
  }
  const sale = orders[trade.sellOrder - 1];
  check(
    trade.signal === day.date &&
      trade.entry === order.execution &&
      trade.qty === order.qty &&
      sale?.side === "sell" &&
      sale.status === "filled" &&
      sale.execution === trade.exit &&
      sale.id === trade.sellOrder &&
      sale.qty === trade.qty &&
      trade.exit > trade.entry,
    "平仓记录无法核对",
    day.date,
  );
  return { stage: "closed", order, trade };
}

// Reconcile the full set of signal dates before applying any display filter. Overlap only affects price statistics.
export function signalRoutes({ days, orders, trades }, points, mode) {
  const byDate = new Map(points.map((p) => [p.date, p]));
  const closed = new Map(trades.map((t) => [t.buyOrder, t]));
  check(closed.size === trades.length && byDate.size === points.length, "研究样本或成交记录重复");
  const rows = [];
  for (const [i, day] of days.entries()) {
    const point = byDate.get(day.date);
    if (!point) continue;
    const hit = mode === "raw" ? day.checks.entry.pass === true : mode === "edge" ? day.edge : day.qualified;
    check(
      day.review && hit && day.status !== "suspended" && day.status !== "unavailable",
      "信号日期无法核对",
      day.date,
    );
    rows.push({
      date: day.date,
      reason: day.reason,
      qualified: day.qualified,
      point,
      ...route(day, days[i + 1], days.at(-1), orders, closed),
    });
  }
  check(rows.length === byDate.size, "信号总数无法核对");
  return rows;
}

export function disposition(result, events) {
  const focus = events.rows.find((r) => r.h === events.focus);
  check(focus, "研究样本或成交记录重复");
  const rows = signalRoutes(result, [...events.points, ...events.excluded], events.mode);
  const counts = Object.create(null);
  for (const row of rows) counts[row.stage] = (counts[row.stage] ?? 0) + 1;
  const settled = counts.closed || 0;
  const filled = settled + (counts.open || 0);
  const submitted = filled + (counts.pending || 0) + (counts.failed || 0);
  const observed = rows.filter((r) => r.point.status === "mature").length;
  check(rows.length === focus.triggered && observed === focus.n, "信号总数无法核对");
  return { rows, counts, submitted, filled, settled, observed };
}
