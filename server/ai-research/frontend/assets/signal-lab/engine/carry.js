import { check } from "./common.js?v=028d5d23d73b";
import { positionPaths } from "./holdings.js?v=af2a706ed7fc";
import { contribution } from "./relative.js?v=77381a6d95a6";

const integer = (n) => {
  check(Number.isSafeInteger(n), "续验金额超出逐分核对范围");
  return n;
};
const cents = (v) => {
  check(Number.isFinite(v), "续验缺少金额");
  return integer(Math.round(v * 100));
};
const fields = ["move", "income", "fee", "slip", "net"];
const summary = (key) => ({ key, sessions: 0, lots: 0, closed: 0, move: 0, income: 0, fee: 0, slip: 0, net: 0 });
const accumulate = (target, row) => {
  target.sessions++;
  for (const k of fields) target[k] = integer(target[k] + row[k]);
};

// Keep the original account. No new capital, review clock or closing trade.
// Contributions are measured from the frozen close, including the next opening gap.
export function carryLedger(result, extension) {
  const { days, orders } = result;
  const { cutoff, start, end, opening, closing, entryQty, pending, crossing, later, window } = extension;
  const i = days.findIndex((day) => day.date === cutoff);
  const before = days[i];
  check(
    i >= 0 &&
      days[i + 1]?.date === start &&
      days.at(-1).date === end &&
      before.equity === opening &&
      opening > 0 &&
      days.at(-1).equity === closing &&
      before.qty === entryQty &&
      window?.enteringOrder === pending,
    "续验边界与连续回放不一致",
  );
  const ticket = orders[before.order - 1];
  const carried = ticket?.qty > 0 ? ticket : null;
  check(
    (carried?.id ?? null) === pending &&
      (!carried || (carried.signal === cutoff && carried.execution === start && days[i + 1].execution === pending)),
    "跨期委托与冻结日记录不一致",
  );
  const basis = cents(opening);
  const groups = { held: summary("held"), queued: summary("queued"), fresh: summary("fresh") };
  const total = summary("total");
  const lots = [];
  const byDate = new Map();
  for (const p of positionPaths(result)) {
    if (p.end.date <= cutoff) continue;
    const key = p.buy.execution <= cutoff ? "held" : p.buy.signal === cutoff ? "queued" : "fresh";
    check(
      key === "held" ? entryQty === p.buy.qty : key === "queued" ? carried?.id === p.buy.id : p.buy.signal > cutoff,
      "买入归属与冻结记录不一致",
    );
    const lot = { ...summary(key), number: p.number, buy: p.buy, sold: p.sell?.execution ?? null, until: p.end.date };
    lots.push(lot);
    for (const group of [groups[key], total]) {
      group.lots++;
      if (lot.sold) group.closed++;
    }
    for (const [idx, row] of p.rows.entries()) {
      if (row.date <= cutoff) continue;
      const prev = p.rows[idx - 1];
      const delta = (k) => integer(cents(row[k]) - cents(prev?.[k] ?? 0));
      check(!byDate.has(row.date), "同日归属多笔持仓", row.date);
      const step = {
        key,
        number: p.number,
        signal: p.buy.signal,
        entry: p.buy.execution,
        move: delta("move"),
        income: delta("income"),
        fee: delta("commission"),
        slip: delta("slippage"),
        net: cents(row.change),
      };
      byDate.set(row.date, step);
      accumulate(lot, step);
    }
    lot.points = contribution(lot.net, basis);
  }
  const rows = [];
  for (let j = i + 1; j < days.length; j++) {
    const d = days[j],
      prior = days[j - 1];
    const step = byDate.get(d.date) ?? {
      key: "cash",
      number: null,
      signal: null,
      entry: null,
      move: 0,
      income: 0,
      fee: 0,
      slip: 0,
      net: 0,
    };
    const { net, move, income, fee, slip } = step;
    check(
      net === cents(d.equity) - cents(prior.equity) &&
        move + income - fee - slip === net &&
        income === cents(d.income) &&
        fee === cents(d.fees) - cents(prior.fees) &&
        slip === cents(d.slippage) - cents(prior.slippage),
      "续验逐日盈亏未对平",
      d.date,
    );
    if (step.key !== "cash") accumulate(groups[step.key], step);
    accumulate(total, step);
    rows.push({
      ...step,
      date: d.date,
      preceding: prior.equity,
      equity: d.equity,
      paid: d.paid,
      qty: d.qty,
      ticket: orders[d.execution - 1] ?? null,
      order: orders[d.order - 1] ?? null,
      points: contribution(net, basis),
    });
  }
  const parts = Object.values(groups);
  for (const g of [...parts, total]) g.points = contribution(g.net, basis);
  check(
    total.net === cents(closing) - basis &&
      total.net === cents(window.pnl) &&
      total.net === parts.reduce((n, g) => n + g.net, 0) &&
      groups.held.lots === Number(entryQty > 0) &&
      groups.queued.lots === Number(carried?.side === "buy" && carried.status === "filled") &&
      groups.held.closed + groups.queued.closed === crossing &&
      groups.fresh.closed === later.n,
    "续验分项与原账户不一致",
  );
  return { groups, total, lots, carried, rows };
}
