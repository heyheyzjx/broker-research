// Re-size each simulation from cash. Neither eligibility nor the fee bound
// depends on tomorrow's open, or on what happened in a different account.
import { check, integer, list, round } from "./common.js?v=028d5d23d73b";
import { size } from "./matching.js?v=48eec8d683e9";
import { orderFields } from "./policy.js?v=019038348ccf";

const fen = (value) => {
  const v = Math.round(value * 100);
  check(Number.isSafeInteger(v) && v / 100 === value, "无法以分核对账户金额");
  return v;
};

export function amounts(current, values) {
  const [, , min, max] = orderFields.capital;
  const entries = list(values, 4, "对照本金", 1).map((x) => integer(x, min, max, "对照本金"));
  check(new Set([current, ...entries]).size === entries.length + 1, "请删除重复值和当前本金");
  return [current, ...entries];
}

export function suggestions(k) {
  const [, , min, max] = orderFields.capital;
  const values = new Set([k]);
  for (const factor of [0.1, 0.5, 2, 5, 10]) {
    values.add(Math.min(max, Math.max(min, Math.round(k * factor))));
    if (values.size === 4) break;
  }
  return Array.from(values).slice(1).join("，");
}

// Exact half-up rounding at account precision, even for large lots.
// A positive price and a single lot can still round to zero cents.
function charging(settings) {
  const bps = BigInt(Math.round(settings.feeBps * 10)),
    floor = fen(settings.minimum);
  const rate = (gross) => Number((BigInt(gross) * bps + 50000n) / 100000n);
  return { floor, rate, settings };
}

function inspectBuy(ticket, lot, fees) {
  const { qty, limit, status } = ticket;
  const units = Math.round(limit * 10000);
  check(units > 0 && Number.isSafeInteger(units * lot) && qty >= 0 && qty % lot === 0, "委托数量或价格异常");
  const minQty = Math.ceil(50 / (units * lot)) * lot;
  const cashNeeded = (n) => {
    const value = Number((BigInt(units) * BigInt(n) + 50n) / 100n);
    const total = value + Math.max(fees.floor, fees.rate(value));
    check(Number.isSafeInteger(total), "限价金额过大");
    return total;
  };
  // The existing matcher limits whole lots BEFORE rounding the gross to cents.
  // At sub-cent lot prices its first search can also round to a zero gross.
  const entry = (n) => Math.max(cashNeeded(n), Number((BigInt(units) * BigInt(n) + 99n) / 100n));
  let need = entry(minQty);
  if (units * lot < 50 && !size(need, units, { lot }, fees.settings)) {
    need++;
    check(size(need, units, { lot }, fees.settings) > 0, "无法核对最小买入预算");
  }
  const budget = fen(ticket.budget),
    reserved = qty ? cashNeeded(qty) : 0;
  check(
    !qty === (status === "small") &&
      budget < need === !qty &&
      (!qty || (qty >= minQty && entry(qty) <= budget && entry(qty + lot) > budget)),
    "委托与限价预算不符",
  );
  const filled = status === "filled";
  if (filled) check(fen(ticket.gross) + fen(ticket.fee) <= reserved, "成交超出限价预算");
  return {
    id: ticket.id,
    signal: ticket.signal,
    limit,
    budget: ticket.budget,
    minQty,
    need: need / 100,
    gap: Math.max(0, need - budget) / 100,
    qty,
    reserved: reserved / 100,
    status,
    execution: ticket.execution,
    price: ticket.price ?? null,
    gross: ticket.gross ?? null,
    fee: ticket.fee ?? null,
  };
}

function audit(account, lot, fees) {
  const buys = [];
  let charged = 0,
    extra = 0,
    minimumCount = 0,
    fills = 0,
    small = 0,
    pending = 0,
    bought = 0;
  for (const t of account.orders) {
    if (t.side === "buy") {
      buys.push(inspectBuy(t, lot, fees));
      if (t.status === "small") small++;
      else if (t.status === "pending") pending++;
      else if (t.status === "filled") bought++;
    }
    if (t.status !== "filled") continue;
    const plain = fees.rate(fen(t.gross)),
      paid = fen(t.fee);
    check(paid === Math.max(plain, fees.floor), "实际扣佣与费用参数不符");
    fills++;
    charged += paid;
    extra += paid - plain;
    if (paid > plain) minimumCount++;
  }
  check(charged === fen(account.days.at(-1).fees), "成交与账户佣金不一致");
  return {
    buys,
    small,
    pending,
    bought,
    failed: buys.length - small - pending - bought,
    minimumCount,
    fills,
    charged: charged / 100,
    extra: extra / 100,
  };
}

export function compareCapital(lab, result, values, progress = () => {}) {
  const { request, stamp, from, to, code } = result;
  const capitals = amounts(request.settings.capital, values);
  const { lot } = lab.data.instruments.find((a) => a.code === code);
  const fees = charging(request.settings);
  const current = lab.request(request);
  lab.work = 0;
  const prepared = lab.prepare(current);
  const accounts = capitals.map((capital, i) => {
    const run = i === 0 ? result : lab.quick({ ...current, settings: { ...current.settings, capital } }, prepared);
    const stats = run.stats;
    check(run.from === from && run.to === to && run.code === code, "账户区间或标的不一致");
    const strategy = audit(run, lot, fees);
    const base = audit(run.benchmark, lot, fees);
    const { buys, ...benchmark } = base;
    progress(i + 1, capitals.length);
    return {
      capital,
      strategy,
      benchmark: { ...benchmark, attempts: buys.length },
      equity: stats.equity,
      result: stats.returnPct,
      benchmarkPct: stats.benchmark,
      excess: stats.excess,
      closed: stats.n,
      drawdown: stats.drawdown,
      slippage: stats.slippage,
      exposure: stats.exposure,
      extraBps: round((strategy.extra * 10000) / capital, 8),
    };
  });
  return { code, runId: stamp.runId, simulated: stamp.simulated, from, to, lot, accounts };
}
