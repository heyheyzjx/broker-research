// Close-to-close returns on the two accounts already simulated. A window i..i+n
// contains n changes, with day i as a valuation anchor, never another fill day.
import { check, choice, integer } from "./common.js?v=028d5d23d73b";

export const lengths = [5, 10, 20, 60, 120, 250];

function cents(value, date) {
  const n = Math.round(value * 100);
  check(Number.isSafeInteger(n) && n >= 0 && n / 100 === value, "区间权益无法按分核对", date);
  return n;
}

function snapshot(result) {
  const { days, benchmark } = result;
  check(days.length > 0 && days.length === benchmark?.days.length, "基准与策略的交易日数不同");
  let gaps = 0,
    stops = 0;
  return days.map((d, i) => {
    const b = benchmark.days[i];
    check(
      d.date === b.date && (!i || days[i - 1].date < d.date) && d.status === b.status && d.benchmark === b.equity,
      "区间基准与策略未按交易日对齐",
      d.date,
    );
    gaps += Number(d.status === "unavailable");
    stops += Number(d.status === "suspended");
    return { equity: cents(d.equity, d.date), base: cents(b.equity, d.date), gaps, stops };
  });
}

function outcomes(result, span, quality) {
  const balances = snapshot(result);
  const rows = [];
  for (let i = 0; i + span < balances.length; i++) {
    const anchor = balances[i],
      close = balances[i + span];
    const gaps = close.gaps - (balances[i - 1]?.gaps ?? 0);
    const stops = close.stops - (balances[i - 1]?.stops ?? 0);
    let verdict = "",
      net = null,
      benchmark = null,
      excess = null;
    if (!anchor.equity || !anchor.base) verdict = "zero";
    else if (gaps && quality !== "ledger") verdict = "missing";
    else if (stops && quality === "active") verdict = "suspended";
    else {
      net = 100 * ((close.equity - anchor.equity) / anchor.equity);
      benchmark = 100 * ((close.base - anchor.base) / anchor.base);
      // Early rounding (or comparing dollar profits) can change the winner.
      const delta = BigInt(close.equity) * BigInt(anchor.base) - BigInt(close.base) * BigInt(anchor.equity);
      excess = 100 * (Number(delta) / Number(BigInt(anchor.equity) * BigInt(anchor.base)));
      verdict = delta === 0n ? "even" : delta > 0n ? "ahead" : "behind";
    }
    rows.push({
      index: i,
      offset: i % span,
      anchor: result.days[i].date,
      from: result.days[i + 1].date,
      until: result.days[i + span].date,
      gaps,
      stops,
      opening: anchor.equity,
      closing: close.equity,
      baseOpening: anchor.base,
      baseClosing: close.base,
      verdict,
      net,
      benchmark,
      excess,
    });
  }
  return rows;
}

function summary(rows, span) {
  const values = [];
  let until = -1,
    covered = 0,
    ahead = 0,
    behind = 0,
    gains = 0,
    best = null,
    worst = null;
  for (const row of rows) {
    if (row.excess == null) continue;
    values.push(row.excess);
    ahead += Number(row.verdict === "ahead");
    behind += Number(row.verdict === "behind");
    gains += Number(row.net > 0);
    covered += row.index + span - Math.max(until, row.index);
    until = row.index + span;
    if (best == null || row.excess > best.excess) best = row;
    if (worst == null || row.excess < worst.excess) worst = row;
  }
  const n = values.length,
    mid = Math.floor(n / 2);
  values.sort((a, b) => a - b);
  return {
    total: rows.length,
    n,
    excluded: rows.length - n,
    ahead,
    behind,
    even: n - ahead - behind,
    gains,
    covered,
    shared: n * span - covered,
    best,
    worst,
    first: rows[0]?.anchor ?? null,
    median: n ? (values[mid] + values[Math.floor((n - 1) / 2)]) / 2 : null,
    rate: n ? (ahead / n) * 100 : null,
  };
}

export function rolling(result, { span = 20, quality = "daily", offset = -1 } = {}) {
  choice(span, lengths, "区间交易日数");
  choice(quality, ["daily", "active", "ledger"], "行情口径");
  const shift = integer(offset, -1, span - 1, "首个基点偏移");
  const rows = outcomes(result, span, quality);
  // Partition BEFORE excluding incomplete valuations. A missing day must not
  // shift the phase of every subsequent observation.
  const parallel = Array.from({ length: span }, () => []);
  rows.forEach((row) => parallel[row.offset].push(row));
  const groups = parallel.map((items, index) => ({ offset: index, ...summary(items, span) }));
  const selected = shift < 0 ? rows : parallel[shift];
  const years = new Map();
  for (const r of selected) {
    const year = r.until.slice(0, 4);
    if (!years.has(year)) years.set(year, []);
    years.get(year).push(r);
  }
  return {
    span,
    offset: shift,
    quality,
    groups,
    rows: selected,
    all: summary(rows, span),
    scope: summary(selected, span),
    years: [...years].map(([year, items]) => ({ year, ...summary(items, span) })),
  };
}
