import { check } from "./common.js?v=028d5d23d73b";

const cents = (v) => Math.round(v * 100);
const amount = (v) => v / 100;

// Read the execution ledger. A closing fill and the next entry decision can share a session.
export function positionPaths({ days, orders, trades }) {
  const paths = [];
  let active = null,
    settled = 0;
  for (const [i, d] of days.entries()) {
    const ticket = orders[d.execution - 1];
    const plan = orders[d.order - 1];
    const filled = ticket?.status === "filled";
    const buy = filled && ticket.side === "buy";
    const sell = filled && ticket.side === "sell";
    if (buy) {
      check(!active && i > 0 && ticket.execution === d.date, "无法确定买入前权益", d.date);
      const basis = cents(ticket.gross) - cents(ticket.slip);
      const path = {
        key: "p" + ticket.id,
        number: paths.length + 1,
        buy: ticket,
        sell: null,
        best: null,
        worst: null,
        first: null,
        failures: 0,
        rows: [],
      };
      paths.push(path);
      active = { path, basis, equity: cents(days[i - 1].equity), net: 0, income: 0, commission: 0, slippage: 0 };
    }
    if (!active) {
      check(!d.qty && !sell && !d.income, "缺少对应的买入成交", d.date);
      continue;
    }
    const { path } = active;
    check(sell ? !d.qty && ticket.qty === path.buy.qty : d.qty === path.buy.qty, "持仓份额不符", d.date);
    // Income belongs to the ex-date owner, including an exit at that open.
    // A payment into the next position only transfers receivables to cash.
    active.income += cents(d.income);
    if (filled) {
      active.commission += cents(ticket.fee);
      active.slippage += cents(ticket.slip);
    }
    // Use the unadjusted opening notional on both fills. Gross has slippage embedded.
    const value = sell ? cents(ticket.gross) + cents(ticket.slip) : cents(d.market);
    const move = value - active.basis;
    const net = move + active.income - active.commission - active.slippage;
    check(Number.isSafeInteger(net) && net === cents(d.equity) - active.equity, "持仓路径与账户权益不符", d.date);
    const row = {
      date: d.date,
      ticket: ticket ?? null,
      exit: plan?.side === "sell" ? plan : null,
      price: sell ? ticket.open : d.mark,
      closing: sell,
      status: d.status,
      move: amount(move),
      income: amount(active.income),
      commission: amount(active.commission),
      slippage: amount(active.slippage),
      net: amount(net),
      change: amount(net - active.net),
    };
    path.rows.push(row);
    active.net = net;
    if (ticket?.side === "sell" && !filled) path.failures++;
    if (!path.first && row.exit) path.first = row;
    if (row.net > (path.best?.net ?? 0)) path.best = row;
    if (row.net < (path.worst?.net ?? 0)) path.worst = row;
    path.end = row;
    path.giveback = amount(Math.max(0, cents(path.best?.net ?? 0)) - net);
    path.afterSignal = path.first ? amount(net - cents(path.first.net)) : null;
    if (sell) {
      const trade = trades[settled++];
      check(
        trade?.buyOrder === path.buy.id &&
          trade.sellOrder === ticket.id &&
          trade.exit === row.date &&
          trade.exitSignal === path.first?.date &&
          cents(trade.pnl) === net &&
          cents(trade.dividends) === active.income &&
          cents(trade.commission) === active.commission &&
          cents(trade.slippage) === active.slippage,
        "持仓路径与平仓记录不符",
        d.date,
      );
      path.sell = ticket;
      active = null;
    } else check(cents(d.floating) === net, "持仓路径与浮动盈亏不符", d.date);
  }
  check(settled === trades.length, "持仓路径与平仓笔数不一致");
  if (days.length)
    check(
      paths.reduce((sum, p) => sum + cents(p.end.net), 0) === cents(days.at(-1).equity) - cents(days[0].equity),
      "持仓合计与区间权益变化不符",
    );
  return paths;
}
