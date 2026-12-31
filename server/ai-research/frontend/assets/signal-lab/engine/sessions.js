// All components are in cents. An opening auction changes quantity only once:
// the previous quantity participates overnight, the closing quantity intraday.
import { check } from "./common.js?v=028d5d23d73b";
import { relative } from "./relative.js?v=77381a6d95a6";

function exact(n) {
  check(Number.isSafeInteger(n), "时段金额超出逐分核算范围");
  return n;
}
function notional(open, qty) {
  const units = exact(Math.round(open * 10000));
  check(units > 0 && open === units / 10000 && Number.isSafeInteger(qty) && qty >= 0, "开盘价格或份额异常");
  return exact(Number((BigInt(units) * BigInt(qty) + 50n) / 100n));
}

const fields = ["overnight", "intraday", "bridge", "income", "fee", "slip", "net"];
function reconcile(line) {
  const price = exact(exact(line.overnight + line.intraday) + line.bridge);
  check(exact(exact(exact(price + line.income) + line.fee) + line.slip) === line.net, "开盘前后与账户净变动不符");
  return line;
}

function split(account, open, priced, previousClose) {
  const prior = account.previousQty,
    qty = account.qty;
  const entering = account.action === "buy",
    leaving = account.action === "sell";
  if (entering || leaving) {
    check(open != null && notional(open, entering ? qty : prior) === account.atOpen, "成交日开盘金额与账户不符");
  }
  const before = priced ? notional(open, prior) : null;
  const after = priced ? notional(open, qty) : null;
  const early = priced && previousClose;
  const overnight = early ? exact(before - account.previousMarket) : 0;
  const intraday = priced ? exact(account.market - after) : 0;
  const bridge = exact(account.price - exact(overnight + intraday));
  // Current opening can still be used for intraday P&L after a missing day.
  check(bridge === (!priced ? account.price : early ? 0 : before - account.previousMarket), "价格拆分缺口无法对齐");
  return reconcile({
    overnight,
    intraday,
    bridge,
    income: account.income,
    fee: -account.fee || 0,
    slip: -account.slip || 0,
    net: account.net,
    prior,
    qty,
    before,
    after,
    action: account.action,
    previousMarket: account.previousMarket,
    market: account.market,
    paid: account.paid,
  });
}

function gap(a, b) {
  return reconcile(Object.fromEntries(fields.map((k) => [k, exact(a[k] - b[k])])));
}
const observed = (day) =>
  day.close != null && day.close === day.mark && !["unavailable", "suspended"].includes(day.status);

export function sessions(result, data) {
  // Match against the first available bar. A same-day revision can contain
  // a valid close even if the first bar was a suspension reference price.
  const first = new Map(data.bars.filter((b) => b.code === result.code && b.revision === 1).map((b) => [b.date, b]));
  const report = relative(result);
  const rows = report.rows.map((r, i) => {
    const previous = result.days[i],
      current = result.days[i + 1];
    const bar = first.get(current.date);
    const open = current.tradedOpen;
    const opening = bar && bar.available_at <= current.knownAt ? bar : null;
    check((opening?.open ?? null) === open, "开盘版本与当时可用行情不符", current.date);
    const halted = opening?.status === "suspended" || current.status === "suspended";
    const priced = open != null && !halted && observed(current),
      previousClose = observed(previous);
    const account = split(r.account, open, priced, previousClose),
      base = split(r.base, open, priced, previousClose);
    const gapLine = gap(account, base);
    check(gapLine.net === r.gap, "当日超额未对齐");
    return {
      date: r.date,
      previous: r.previous,
      year: r.year,
      open: opening?.status === "suspended" ? null : open,
      mark: current.mark,
      priorMark: previous.mark,
      account,
      base,
      gap: gapLine,
      quality: !priced ? (halted ? "suspended" : "missing") : previousClose ? "regular" : "resumed",
    };
  });
  return { capital: report.capital, runId: result.stamp.runId, rows };
}

export function sessionTotals(rows) {
  const zero = () => Object.fromEntries(fields.map((k) => [k, 0]));
  const account = zero(),
    base = zero();
  let gaps = 0,
    splitDays = 0;
  for (const r of rows) {
    for (const k of fields) {
      account[k] = exact(account[k] + r.account[k]);
      base[k] = exact(base[k] + r.base[k]);
    }
    if (r.quality !== "regular") gaps++;
    if (r.account.overnight * r.account.intraday < 0) splitDays++;
  }
  return {
    n: rows.length,
    gaps,
    splitDays,
    account: reconcile(account),
    base: reconcile(base),
    gap: gap(account, base),
  };
}
