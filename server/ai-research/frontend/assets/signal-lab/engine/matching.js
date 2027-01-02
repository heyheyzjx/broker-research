import { check, asMoney, round } from "./common.js?v=028d5d23d73b";

export const reasons = {
  rotate: "换出行业",
  unavailable: "日线尚不可用",
  suspended: "停牌",
  up_locked: "开盘涨停，买单未成交",
  down_locked: "开盘跌停，卖单未成交",
  price_band: "滑点后越过价格边界",
  limit: "超过信号日买入限价",
  small: "预算不足一手",
  cash: "可用现金不足",
  filled: "已成交",
  pending: "等待下一交易日",
  regime: "市场条件未通过",
  entry: "未满足入场条件",
  confirm: "确认未通过",
  veto: "风险否决",
  exit: "退出信号",
  hold: "持有到期",
  stop: "固定止损",
  take: "止盈",
  trail: "持仓回撤退出",
  occupied: "已持仓",
  cooldown: "冷却期",
  interval: "非复核日",
  edge: "等待重新触发",
  entered: "买入委托",
  screened: "未通过低频筛选",
  retry: "卖单顺延",
  baseline: "买入持有",
};
const cents = asMoney;
const safe = (n) => {
  check(Number.isSafeInteger(n), "金额超出可复核范围，请降低初始资金或缩短测试区间");
  return n;
};
const mult = (a, b, divisor, half = true) => {
  // Round money once, half-up, at the individual cash flow rather than the portfolio total.
  const halfUnit = half ? Math.floor(divisor / 2) : 0;
  if (Number.isSafeInteger(a * b + halfUnit)) return Math.floor((a * b + halfUnit) / divisor);
  return safe(Number((BigInt(safe(a)) * BigInt(safe(b)) + BigInt(halfUnit)) / BigInt(divisor)));
};
const priceUnits = (p) => Math.round(p * 10000);
const value = (units, qty) => mult(units, qty, 100);
const pct = (n, d) => (d ? (100 * n) / d : null);
const fee = (gross, cfg) => Math.max(Math.round(cfg.minimum * 100), mult(gross, Math.round(cfg.feeBps * 10), 100000));
const tickLimit = (close, tick, cfg) =>
  Math.floor(((priceUnits(close) / tick) * (1000 + Math.round(cfg.limitPct * 10))) / 1000) * tick;
export function size(budget, limit, item, cfg) {
  let lo = 0,
    hi = Math.floor((budget * 100) / (limit * item.lot)) + 1;
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    const gross = value(limit, mid * item.lot);
    if (gross > 0 && gross + fee(gross, cfg) <= budget) lo = mid;
    else hi = mid;
  }
  return lo * item.lot;
}
export function executable(bar, order, item, cfg) {
  if (!bar) return { status: "unavailable" };
  if (bar.status === "suspended") return { status: "suspended" };
  const buy = order.side === "buy";
  if (buy && (bar.status === "up_locked" || (bar.upper != null && bar.open >= bar.upper)))
    return { status: "up_locked" };
  if (!buy && (bar.status === "down_locked" || (bar.lower != null && bar.open <= bar.lower)))
    return { status: "down_locked" };
  const units = priceUnits(bar.open) + (buy ? 1 : -1) * cfg.slipTicks * priceUnits(item.tick);
  if (
    units <= 0 ||
    (bar.upper != null && units > priceUnits(bar.upper)) ||
    (bar.lower != null && units < priceUnits(bar.lower))
  )
    return { status: "price_band" };
  if (buy && units > priceUnits(order.limit)) return { status: "limit" };
  const gross = value(units, order.qty);
  const cost = fee(gross, cfg);
  if (!buy && gross <= cost) return { status: "small" };
  const slip = Math.abs(value(priceUnits(bar.open), order.qty) - gross);
  return { status: "filled", price: units / 10000, gross, fee: cost, slip };
}

function makeAccount(capital) {
  return {
    cash: capital,
    open: null,
    pending: null,
    claims: [],
    entitled: null,
    dividends: 0,
    paid: 0,
    best: capital,
    realized: 0,
    fees: 0,
    slippage: 0,
    turnover: 0,
    cooldownEnd: -1,
    orders: [],
    events: [],
    trades: [],
    closed: 0,
    exposure: 0,
    stale: 0,
  };
}
function book(a, row, day) {
  const event = a.entitled;
  if (!event || day.date !== event.ex_date) return;
  check(a.open && a.open.qty === event.qty, "分红份额无法与登记日对齐", day.date);
  a.claims.push(event);
  a.dividends += event.amount;
  a.open.income += event.amount;
  row.income = cents(event.amount);
  a.events.push({ ...event, amount: row.income, type: "ex", date: day.date });
  a.entitled = null;
}
function credit(a, row, date, atStart) {
  const unpaid = [];
  for (const c of a.claims) {
    if (c.pay_date < date || (!atStart && c.pay_date === date)) {
      a.cash += c.amount;
      a.paid += c.amount;
      row.paid = cents(Math.round(row.paid * 100) + c.amount);
      a.events.push({ ...c, amount: cents(c.amount), type: "pay", date });
    } else unpaid.push(c);
  }
  a.claims = unpaid;
}
function register(a, day, code) {
  const event = day.register;
  if (!event || !a.open) return;
  const amount = mult(Math.round(event.cash * 1000000), a.open.qty, 10000);
  a.entitled = {
    id: event.id,
    record_date: event.record_date,
    ex_date: event.ex_date,
    pay_date: event.pay_date,
    qty: a.open.qty,
    perShare: event.cash,
    amount,
  };
  if (code) a.entitled.code = code;
  a.events.push({ ...a.entitled, amount: cents(amount), type: "record", date: day.date });
}

function processOrder(a, row, day, i, item, cfg) {
  if (!a.pending) return;
  const order = a.pending;
  a.pending = null;
  const result = executable(day.openingBar, order, item, cfg);
  const { gross, price, slip } = result;
  const cost = result.fee;
  const buying = order.side === "buy";
  if (result.status === "filled" && buying && gross + cost > a.cash) result.status = "cash";
  order.status = result.status;
  order.execution = day.date;
  order.open = day.openingBar?.open ?? null;
  row.execution = order.id;
  if (result.status !== "filled") return;
  Object.assign(order, { price, gross: cents(gross), fee: cents(cost), slip: cents(slip) });
  a.fees += cost;
  a.slippage += slip;
  a.turnover += gross;
  if (buying) {
    check(!a.open, "买入时已有仓位", day.date);
    a.cash -= gross + cost;
    a.open = {
      qty: order.qty,
      index: i,
      entry: day.date,
      cost: gross + cost,
      price,
      buyId: order.id,
      fees: cost,
      slippage: slip,
      signal: order.signal,
      income: 0,
      high: gross + cost,
      best: 0,
      worst: 0,
      exit: null,
    };
  } else {
    const h = a.open;
    check(h && i > h.index && h.qty === order.qty, "卖出违反份额或 T+1 约束", day.date);
    const proceeds = gross - cost;
    a.cash += proceeds;
    const pnl = proceeds + h.income - h.cost;
    a.realized += pnl;
    const ret = pct(pnl, h.cost);
    a.trades.push({
      id: a.trades.length + 1,
      signal: h.signal,
      entry: h.entry,
      exitSignal: h.exit.date,
      exit: day.date,
      reason: order.reason,
      buyOrder: h.buyId,
      sellOrder: order.id,
      qty: h.qty,
      days: i - h.index,
      buy: h.price,
      sell: price,
      paid: cents(h.cost),
      received: cents(proceeds),
      dividends: cents(h.income),
      pnl: cents(pnl),
      returnPct: round(ret),
      commission: cents(h.fees + cost),
      slippage: cents(h.slippage + slip),
      favorable: round(Math.max(h.best, ret)),
      adverse: round(Math.min(h.worst, ret)),
    });
    a.open = null;
    a.closed++;
    a.cooldownEnd = i + cfg.cooldown - 1;
  }
}
function publish(a, row, order) {
  const rec = { id: a.orders.length + 1, signal: row.date, status: "pending", execution: null, ...order };
  a.orders.push(rec);
  row.order = rec.id;
  row.decision = rec.side === "buy" ? "buy" : "sell";
  if (rec.qty === 0) {
    rec.status = "small";
    row.decision = "wait";
    row.reason = "small";
  } else a.pending = rec;
}
function exitReason(h, mark, i, cfg, signal) {
  if (cfg.stop && (mark - h.cost) * 100 <= -cfg.stop * h.cost) return "stop";
  if (cfg.trail && (mark - h.high) * 100 <= -cfg.trail * h.high) return "trail";
  if (cfg.take && (mark - h.cost) * 100 >= cfg.take * h.cost) return "take";
  if (signal.checks.exit.pass === true) return "exit";
  if (i - h.index + 1 >= cfg.hold) return "hold";
  return null;
}
// First settle the opening ticket and the position. With one cash account a
// sale can free the slot for a different symbol at this close, never earlier.
function settle(a, day, mark, signal, i, item, cfg, baseline, review, code) {
  const { date, bar } = day;
  const row = { date, decision: "wait", reason: null, execution: null, order: null, income: 0, paid: 0, review };
  // Cash dated on a non-session is available at the next open. Same-day receipts arrive after trading.
  credit(a, row, date, true);
  book(a, row, day);
  processOrder(a, row, day, i, item, cfg);
  credit(a, row, date, false);
  register(a, day, code);
  const h = a.open,
    qty = h?.qty ?? 0;
  const market = h ? value(priceUnits(mark), qty) : 0;
  const due = a.dividends - a.paid;
  const floating = h ? market + h.income - h.cost : 0;
  const equity = safe(a.cash + market + due);
  check(a.cash >= 0 && equity === cfg.capital * 100 + a.realized + floating, "账户现金、应收和持仓对账失败", date);
  a.best = Math.max(a.best, equity);
  if (!bar && item) a.stale++;
  Object.assign(row, {
    close: bar?.close ?? null,
    mark: mark ?? null,
    status: bar?.status ?? "unavailable",
    cash: cents(a.cash),
    receivable: cents(due),
    market: cents(market),
    equity: cents(equity),
    qty,
    equityPct: round(pct(equity - cfg.capital * 100, cfg.capital * 100)),
    drawdown: round(pct(equity - a.best, a.best)),
    realized: cents(a.realized),
    floating: cents(floating),
    fees: cents(a.fees),
    slippage: cents(a.slippage),
    dividends: cents(a.dividends),
    turnover: cents(a.turnover),
    closed: a.closed,
    stale: a.stale,
    cooldown: Math.max(0, a.cooldownEnd - i + 1),
    age: h ? i - h.index + 1 : 0,
    entry: h?.entry ?? null,
    entryCost: h ? cents(h.cost) : 0,
  });
  if (h) {
    a.exposure++;
    row.decision = "hold";
    row.reason = "occupied";
    const balance = market + h.income;
    h.high = Math.max(h.high, balance);
    const ret = pct(floating, h.cost);
    h.worst = Math.min(h.worst, ret);
    h.best = Math.max(h.best, ret);
    row.holdingPct = round(ret);
    row.holdDrawdown = round(pct(balance - h.high, h.high));
    if (!baseline) {
      const trigger = h.exit ? null : exitReason(h, balance, i, cfg, signal);
      if (trigger) h.exit = { reason: trigger, date };
      if (h.exit) {
        row.reason = trigger || "retry";
        publish(a, row, { side: "sell", reason: h.exit.reason, qty, initial: h.exit.date, limit: null });
      }
    }
  }
  return row;
}

function bid(a, row, close, item, cfg, baseline = false) {
  const cap = baseline ? 100 : cfg.allocation;
  // Flat equity includes receivables, which cannot be spent before payment.
  const equity = a.cash + (a.dividends - a.paid);
  const budget = Math.min(a.cash, mult(equity, Math.round(cap * 10), 1000, false));
  const maxPrice = tickLimit(close, priceUnits(item.tick), cfg);
  const amount = size(budget, maxPrice, item, cfg);
  row.reason = baseline ? "baseline" : "entered";
  publish(a, row, { side: "buy", qty: amount, reason: row.reason, limit: maxPrice / 10000, budget: cents(budget) });
}

function accountDay(a, day, mark, signal, i, item, cfg, baseline, review, edge, allowEntry) {
  const row = settle(a, day, mark, signal, i, item, cfg, baseline, review);
  if (!row.qty) {
    const { bar } = day;
    let reason;
    if (!bar || bar.status === "suspended") reason = bar ? "suspended" : "unavailable";
    else if (!baseline) {
      if (i <= a.cooldownEnd) reason = "cooldown";
      else if (!review) reason = "interval";
      else if (!signal.qualified) reason = signal.rejection;
      else if (cfg.trigger === "edge" && !edge) reason = "edge";
      // An optional research filter sees closed trades only. It cannot cancel an
      // execution, suppress an exit, change the signal edge or affect the benchmark.
      else if (allowEntry && !allowEntry(i, a.trades)) reason = "screened";
    }
    if (reason) row.reason = reason;
    else bid(a, row, bar.close, item, cfg, baseline);
  }
  return row;
}

// A single occupied or reserved slot. Only an actual opening execution
// changes cash and inventory. A rejected reservation cannot be reassigned at
// that opening. The selector sees the settled row and closed trades only.
export function oneSlot(dates, cfg, quote, select, recheck = null) {
  const a = makeAccount(cfg.capital * 100);
  const days = [];
  let active = null;
  for (const [i, date] of dates.entries()) {
    const review = i >= cfg.offset && (i - cfg.offset) % cfg.interval === 0;
    const slot = active ? quote(active, i) : null;
    const prior = a.closed;
    const row = settle(a, slot?.day ?? { date }, slot?.mark, slot?.signal, i, slot?.item, cfg, false, review, active);
    check(row.date === date, "持仓日历与资金账户不一致", date);
    if (a.closed > prior) a.trades.at(-1).code = active;
    row.held = a.open ? active : null;
    // A switch can re-rank only after an actual sale and the funded cooldown.
    if (recheck && !a.open && !row.cooldown && recheck(i)) row.review = true;
    const allowed = row.review;
    const choice = select(i, row, a.trades);
    if (choice) {
      check(allowed && !row.cooldown && !a.open && !row.order, "当前仓位不允许开仓", date);
      const next = quote(choice, i);
      check(next.day.date === date && next.day.bar && next.day.bar.status !== "suspended", "入场日线不可用", date);
      bid(a, row, next.day.bar.close, next.item, cfg);
    }
    if (row.order) a.orders[row.order - 1].code = choice ?? row.held;
    active = a.pending?.code ?? row.held;
    days.push(row);
  }
  return { days, trades: a.trades, orders: a.orders, events: a.events };
}

// Simulate separate, fully funded accounts. No fills are synthesized at the end of the sample.
export function simulate(prepared, cfg, start, end, { compact = false, allowEntry } = {}) {
  const { tape, states, metrics } = prepared;
  const left = tape.dates.findIndex((d) => d >= start);
  const right = tape.dates.findLastIndex((d) => d <= end);
  check(left >= 0 && right >= left, "区间内没有可回测交易日", tape.code);
  const a = makeAccount(cfg.capital * 100),
    base = makeAccount(cfg.capital * 100);
  const days = [],
    benchmark = [];
  let priorQualified = false;
  for (let i = left; i <= right; i++) {
    const day = tape.days[i],
      signal = states[i],
      metric = metrics[i];
    const index = i - left;
    const review = index >= cfg.offset && (index - cfg.offset) % cfg.interval === 0;
    const edge = review && signal.qualified && !priorQualified;
    if (review) priorQualified = signal.qualified;
    const row = accountDay(a, day, metric.mark, signal, index, tape.item, cfg, false, review, edge, allowEntry);
    const bench = accountDay(base, day, metric.mark, signal, index, tape.item, cfg, true, true, true);
    row.benchmark = bench.equity;
    row.benchmarkPct = bench.equityPct;
    row.edge = edge;
    row.index = index;
    row.tradedOpen = day.openingBar?.open ?? null;
    row.canBuy =
      !!day.openingBar &&
      !["suspended", "up_locked"].includes(day.openingBar.status) &&
      (day.openingBar.upper == null || day.openingBar.open < day.openingBar.upper);
    row.barRevision = day.bar?.revision ?? null;
    row.qualified = signal.qualified;
    row.rejection = signal.rejection;
    row.nextReviewIn = index < cfg.offset ? cfg.offset - index : cfg.interval - ((index - cfg.offset) % cfg.interval);
    if (!compact) {
      row.values = metric.values;
      row.checks = signal.checks;
      row.knownAt = day.limit;
      row.changes = day.edits
        .filter((x) => x.at < i)
        .map(({ r }) => ({ date: r.date, revision: r.revision, available_at: r.available_at }));
    }
    days.push(row);
    benchmark.push(bench);
  }
  return {
    code: tape.code,
    from: days[0].date,
    to: days.at(-1).date,
    days,
    orders: a.orders,
    trades: a.trades,
    events: a.events,
    preheat: left,
    benchmark: { days: benchmark, orders: base.orders, events: base.events },
  };
}

// Equal initial sleeves, no borrowing or re-scaling open positions. Settle all
// openings before making any decision at the close. Amounts are joined in cents.
export function fundedSlots(dates,cfg,count,quote,allocate) {
  const base = Math.floor(cfg.capital / count);
  const slots = Array.from({length:count},(_,j)=>{
    const capital = base + Number(j < cfg.capital % count);
    return { slot:j+1, account:makeAccount(capital*100), settings:{...cfg,capital}, active:null };
  });
  const orders=[],trades=[],events=[], days=[], ledger=[];
  let peak = cfg.capital;
  for (const [i,date] of dates.entries()) {
    const review = i % cfg.interval === 0;
    const rows = slots.map(({account:a,active,settings,slot})=>{
      const data = active ? quote(active,i) : null;
      const closed = a.closed, n = a.events.length;
      const row = settle(a,data?.day ?? {date},data?.mark,data?.signal,i,data?.item,settings,false,review,active);
      check(row.date===date,"持仓日历不一致");
      if (closed < a.closed) trades.push({...a.trades.at(-1),slot,id:trades.length+1,code:active});
      for (const event of a.events.slice(n)) events.push({...event,slot});
      return {...row,slot,held:a.open?active:null};
    });
    const choices = allocate(i,rows);
    for (const [j,row] of rows.entries()){
      const {account:a,settings,slot}=slots[j],choice=choices[j];
      if(choice?.sell){
        check(review && row.held && !row.order && !a.open.exit,"换出状态冲突");
        a.open.exit={reason:"rotate",date};
        row.reason="rotate";
        publish(a,row,{side:"sell",reason:"rotate",qty:a.open.qty,initial:date,limit:null});
      }
      if(choice?.buy){
        check(!row.held && !row.order && !row.cooldown,"资金仍被占用");
        const q=quote(choice.buy,i);
        check(q.day.date===date && q.day.bar && q.day.bar.status!=="suspended","买入日线不可用");
        bid(a,row,q.day.bar.close,q.item,settings);
      }
      if(row.order){
        const o=a.orders[row.order-1];
        o.code=choice?.buy ?? row.held;
        o.slot=slot;
        orders.push(o);
      }
      slots[j].active=a.pending?.code ?? row.held;
      ledger.push(row);
    }
    const sum=k=>cents(rows.reduce((n,r)=>n+Math.round(r[k]*100),0));
    const day={date,qty:0,stale:0,held:rows.map(r=>r.held).filter(Boolean).join(" / "),closed:trades.length};
    for(const k of ["cash","market","receivable","equity","realized","floating","fees","slippage","dividends","turnover"])day[k]=sum(k);
    for(const k of ["qty","stale"]) day[k]=rows.reduce((n,r)=>n+r[k],0);
    check(Math.abs(day.equity-cfg.capital-day.realized-day.floating)<.005,"组合资金对账失败");
    peak=Math.max(peak,day.equity);
    day.drawdown=round(100*(day.equity/peak-1));
    day.equityPct=round(100*(day.equity/cfg.capital-1));
    days.push(day);
  }
  return {days,ledger,orders,trades,events};
}
