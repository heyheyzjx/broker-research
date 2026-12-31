import { check } from "./common.js?v=028d5d23d73b";

function integer(value) {
  check(Number.isSafeInteger(value), "金额超出逐分复核范围");
  return value;
}

function cents(amount) {
  check(Number.isFinite(amount), "账户金额缺失");
  return integer(Math.round(amount * 100));
}

// Each cent is at least 0.00000001 percentage points at the maximum
// principal. Round the rational number once. At a tie, match Math.round.
export function contribution(gap, capital) {
  const denominator = BigInt(integer(capital));
  check(denominator > 0n, "初始资金须为正");
  const scale = 100000000n;
  const units = BigInt(Math.abs(integer(gap))) * 100n * scale;
  const magnitude = (units + (denominator - (gap < 0 ? 1n : 0n)) / 2n) / denominator;
  const sign = gap < 0 && magnitude ? "-" : "";
  return sign + magnitude / scale + "." + String(magnitude % scale).padStart(8, "0");
}

export function movement(previous, day, orders) {
  const id = day.execution;
  const order = id == null ? null : orders[id - 1];
  check(id === null || (id > 0 && order?.id === id && order.execution === day.date), "成交记录与交易日不符", day.date);
  const filled = order?.status === "filled";
  const action = filled ? order.side : day.qty ? "hold" : "flat";
  const bought = filled && order.side === "buy";
  const sold = filled && order.side === "sell";
  const quantity = bought ? order.qty : sold ? -order.qty : 0;
  check((!filled || bought || sold) && day.qty - previous.qty === quantity, "份额与成交不符", day.date);

  const fee = filled ? cents(order.fee) : 0;
  const slip = filled ? cents(order.slip) : 0;
  const income = cents(day.income);
  check(
    cents(day.dividends) - cents(previous.dividends) === income &&
      cents(day.receivable) - cents(previous.receivable) === income - cents(day.paid),
    "分红与应收不符",
    day.date,
  );
  check(
    cents(day.fees) - cents(previous.fees) === fee && cents(day.slippage) - cents(previous.slippage) === slip,
    "费用与成交不符",
    day.date,
  );
  // Fill gross includes adverse slippage. Restore the unsigned open
  // notional, then remove purchases and add sales to the change in market value.
  const atOpen = filled ? integer(cents(order.gross) + (bought ? -slip : slip)) : 0;
  const price = integer(cents(day.market) - cents(previous.market) + (sold ? atOpen : -atOpen));
  const net = integer(cents(day.equity) - cents(previous.equity));
  check(integer(integer(price + income) - fee) - slip === net, "价格、分红和成本与账户净变动不符", day.date);
  return {
    action,
    previousQty: previous.qty,
    qty: day.qty,
    previousMarket: cents(previous.market),
    market: cents(day.market),
    previousEquity: cents(previous.equity),
    order: id,
    status: order?.status ?? null,
    price,
    income,
    fee,
    slip,
    net,
    atOpen,
    paid: cents(day.paid),
    equity: cents(day.equity),
  };
}

const keys = ["strategy", "benchmark", "price", "income", "fee", "slip", "gap"];
function total(rows, capital) {
  const stats = { n: rows.length, ahead: 0, behind: 0, unavailable: 0 };
  for (const k of keys) stats[k] = 0;
  for (const row of rows) {
    for (const k of keys) stats[k] = integer(stats[k] + row[k]);
    if (row.gap > 0) stats.ahead++;
    if (row.gap < 0) stats.behind++;
    if (row.stale) stats.unavailable++;
  }
  stats.pointText = stats.n ? contribution(stats.gap, capital) : "";
  stats.points = stats.n ? Number(stats.pointText) : null;
  return stats;
}

function by(rows, capital, field, keys) {
  const groups = new Map(keys.map((k) => [k, []]));
  for (const row of rows) groups.get(row[field]).push(row);
  return [...groups].map(([key, dayRows]) => ({ key, ...total(dayRows, capital) }));
}

// All money in this view is in cents, from the two independent accounts.
// Use differences in daily P&L, not the sum of percentages with moving denominators.
export function relative(result) {
  const { days, benchmark: base, orders } = result;
  const capital = cents(result.request.settings.capital);
  check(capital > 0 && days.length && days.length === base?.days.length, "基准与策略的对账区间不一致");
  check(
    [days[0], base.days[0]].every(
      (day) =>
        cents(day.equity) === capital &&
        !day.qty &&
        day.execution === null &&
        !day.income &&
        !day.fees &&
        !day.slippage &&
        !day.receivable,
    ),
    "起点应为同本金的空仓账户",
  );
  const rows = [];
  let cumulative = 0;
  for (const [i, d] of days.entries()) {
    const b = base.days[i];
    check(
      b.date === d.date && b.equity === d.benchmark && (!i || d.date > days[i - 1].date),
      "基准未按交易日对齐",
      d.date,
    );
    if (!i) continue;
    const a = movement(days[i - 1], d, orders);
    const ref = movement(base.days[i - 1], b, base.orders);
    const gap = integer(a.net - ref.net);
    cumulative = integer(cumulative + gap);
    check(cumulative === integer(a.equity - ref.equity), "累计超额与两账户权益差不一致", d.date);
    rows.push({
      date: d.date,
      previous: days[i - 1].date,
      year: d.date.slice(0, 4),
      status: d.status,
      stale: d.status === "unavailable",
      direction: ref.net > 0 ? "up" : ref.net < 0 ? "down" : "even",
      action: a.action,
      strategy: a.net,
      benchmark: ref.net,
      gap,
      cumulative,
      price: integer(a.price - ref.price),
      income: integer(a.income - ref.income),
      // A cost saving contributes positively.
      fee: integer(ref.fee - a.fee),
      slip: integer(ref.slip - a.slip),
      account: a,
      base: ref,
    });
  }
  const all = total(rows, capital);
  const years = by(rows, capital, "year", [...new Set(rows.map((x) => x.year))]);
  const directions = by(rows, capital, "direction", ["up", "down", "even"]);
  const actions = by(rows, capital, "action", ["buy", "hold", "sell", "flat"]);
  return { capital, rows, all, years, directions, actions };
}
