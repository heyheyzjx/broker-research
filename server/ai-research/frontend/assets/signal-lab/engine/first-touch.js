import { check, integer } from "./common.js?v=028d5d23d73b";

// A price observation, never a stop, an order or intraday execution. Use the
// same complete windows as the selected event study, including its exclusions.
const price = (x) => Math.round(x * 10000);
const quote = (x) => Number.isFinite(x) && x > 0 && x <= 100000;
const value = (x, income) => price(x) * 10000 + income * 100;

function observe(days, i, row, horizon, gain, loss, detail) {
  const open = days[i + 1].tradedOpen;
  check(quote(open) && days[i + 1].canBuy, "次日开盘与观察口径不一致", row.date);
  // Input ticks have at most 4 decimals, per-unit cash has 6. Compare
  // scaled integers (8 decimals) so exact touches work even at a fraction of a tick.
  const upper = price(open) * (10000 + gain);
  const lower = price(open) * (10000 - loss);
  Object.assign(row, { start: days[i + 1].date, open, upper: upper / 1e8, lower: lower / 1e8 });
  let income = 0;
  for (let k = 1; k <= horizon; k++) {
    const d = days[i + k];
    const { open: corrected, high, low, cash_div: cash } = d.values;
    if (k > 1) income += Math.round(cash * 1e6);
    const suspended = d.status === "suspended";
    // Never splice a revised opening quote onto the high/low of another print.
    // A later restart after a gap cannot reveal which boundary came first.
    let phase;
    let side;
    if (!Number.isFinite(cash) || d.status === "unavailable" || (suspended && k === 1)) {
      phase = "gap";
    } else if (suspended) {
      phase = "suspended";
    } else if (
      ![d.tradedOpen, corrected, high, low, d.close].every(quote) ||
      price(d.tradedOpen) !== price(corrected) ||
      low > Math.min(corrected, d.close) ||
      high < Math.max(corrected, d.close)
    ) {
      phase = "gap";
    } else {
      const start = value(d.tradedOpen, income);
      if (start >= upper || start <= lower) {
        phase = "open";
        side = start >= upper ? "up" : "down";
      } else {
        const up = value(high, income) >= upper;
        const down = value(low, income) <= lower;
        phase = up || down ? "range" : "inside";
        if (up || down) side = up && down ? "both" : up ? "up" : "down";
      }
    }
    const first = !row.first && (side || phase === "gap");
    const step = {
      date: d.date,
      k,
      phase,
      side,
      open: d.tradedOpen,
      corrected,
      high,
      low,
      close: d.close,
      cash: k === 1 ? 0 : cash,
      income: income / 1e6,
    };
    if (first) {
      row.first = step;
      row.outcome = side || "gap";
    }
    if (detail) detail.push(step);
    else if (first) break;
  }
  if (!row.first) row.outcome = "neither";
}

export function firstTouch(days, events, { gain = 300, loss = 200, date = "" } = {}) {
  gain = integer(gain, 1, 10000, "上界（基点）");
  loss = integer(loss, 1, 9999, "下界（基点）");
  const horizon = integer(events.focus, 1, 250, "观察窗口");
  const counts = { up: 0, down: 0, both: 0, neither: 0, gap: 0, excluded: 0 };
  const flips = { up: 0, down: 0 };
  const rows = [];
  const path = [];
  const points = new Map();
  for (const point of [...events.points, ...events.excluded]) {
    check(!points.has(point.date), "信号日重复", point.date);
    points.set(point.date, point);
  }
  let focus = null;
  for (const [i, day] of days.entries()) {
    const point = points.get(day.date);
    if (!point) continue;
    const row = { date: day.date, point, outcome: "excluded" };
    if (point.status === "mature") {
      check(days[i + horizon]?.date === point.until && Number.isFinite(point.move), "观察期与信号不一致", day.date);
      if (day.date === date) focus = row;
      observe(days, i, row, horizon, gain, loss, row === focus ? path : null);
      row.flip = (row.outcome === "up" && point.move < 0) || (row.outcome === "down" && point.move > 0);
      if (row.flip) flips[row.outcome]++;
    }
    counts[row.outcome]++;
    rows.push(row);
  }
  const n = rows.length - counts.excluded;
  const sample = events.rows.find((r) => r.h === horizon);
  check(rows.length === points.size && sample?.n === n && sample.triggered === rows.length, "首触统计与原观察样本不符");
  check(!date || focus, "请从纳入观察的信号中选择");
  return { horizon, gain, loss, counts, n, flips, rows, focus, path };
}
