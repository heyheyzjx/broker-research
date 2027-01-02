import { check } from "./common.js?v=028d5d23d73b";
import { orderFields } from "./policy.js?v=019038348ccf";
import { movement } from "./relative.js?v=77381a6d95a6";

const keys = ["feeBps", "minimum", "slipTicks"];
export function pressureTerms(settings) {
  return Object.fromEntries(keys.map((k) => [k, settings[k]]));
}

// Only isolate a generated scenario that exceeds the input bounds. A broken
// account, invalid reference or calculation limit must still stop the study.
export function pressureLimit(terms) {
  return keys
    .flatMap((k) => {
      const [label, unit, , max] = orderFields[k];
      return terms[k] > max ? [label + " " + terms[k] + " " + unit + " 超过上限 " + max] : [];
    })
    .join("，");
}

function cents(n) {
  check(Number.isSafeInteger(n), "差额超出逐分核算范围");
  return n;
}

export function pressureAccount(sim, capital) {
  const { days, orders } = sim;
  const first = days[0];
  check(
    first &&
      first.equity === capital &&
      first.qty === 0 &&
      first.execution === null &&
      first.dividends === 0 &&
      first.fees === 0 &&
      first.slippage === 0,
    "费用对照须从同本金空仓起步",
  );
  const sum = { price: 0, income: 0, fee: 0, slip: 0, net: 0 };
  for (let i = 1; i < days.length; i++) {
    const row = movement(days[i - 1], days[i], orders);
    for (const k of Object.keys(sum)) sum[k] = cents(sum[k] + row[k]);
  }
  check(sum.net === cents(Math.round(sim.stats.equity * 100)) - cents(capital * 100), "逐日变动与费用档期末权益不符");
  return { days, sum };
}

export function pressureDifference(base, trial) {
  check(base.days.length === trial.days.length, "费用档交易日数不一致");
  let first = null,
    different = 0;
  for (const [i, day] of trial.days.entries()) {
    const before = base.days[i];
    check(day.date === before.date && (!i || day.date > trial.days[i - 1].date), "费用档交易日不一致");
    if (day.qty !== before.qty) {
      first ??= { date: day.date, base: before.qty, trial: day.qty };
      different++;
    }
  }
  const a = base.sum,
    b = trial.sum;
  const delta = {
    price: cents(b.price - a.price),
    income: cents(b.income - a.income),
    fee: cents(a.fee - b.fee),
    slip: cents(a.slip - b.slip),
    net: cents(b.net - a.net),
  };
  check(
    cents(cents(cents(delta.price + delta.income) + delta.fee) + delta.slip) === delta.net,
    "价格、分红和费用与两档权益差不符",
  );
  return { first, different, delta };
}
