// Audit a fixed calibration. Never fit another probability on a subset selected by its outcome.
import { check, round, sum } from "./common.js?v=028d5d23d73b";

const same = (raw, list) => {
  const values = String(raw).trim() ? String(raw).split(/[,，、;]/) : [];
  return values.length === list.length && values.every((v, i) => v.trim() && Number(v) === list[i]);
};
export function matches(draft, a) {
  return (
    !!a &&
    draft.asOf === a.asOf &&
    draft.metric === a.metric &&
    Number(draft.min) === a.min &&
    same(draft.bounds, a.bounds) &&
    same(draft.bucketEdges, a.bucketEdges)
  );
}

function summary(items) {
  const n = items.length;
  const mean = (key) => (n ? round(sum(items.map((item) => item[key])) / n) : null);
  return {
    n,
    group: mean("loss"),
    baseline: mean("naive"),
    improvement: mean("gain"),
    better: items.filter((e) => e.gain > 0).length,
    worse: items.filter((e) => e.gain < 0).length,
    from: items[0]?.exit ?? null,
    to: items.at(-1)?.exit ?? null,
    total: sum(items.map((e) => e.gain)),
  };
}

// Windows refer to resolution dates. An earlier signal cannot reveal its label before the exit.
export function scoreHistory(a) {
  let lastSignal = "",
    lastExit = "";
  const paired = [],
    years = new Map(),
    all = [];
  for (const e of a.events) {
    const closed = e.status === "closed";
    check(
      lastSignal < e.signal && e.signal <= a.asOf && (!e.priorLast || e.priorLast <= e.signal),
      "预测记录与观察日不符",
    );
    lastSignal = e.signal;
    check(
      closed
        ? e.signal < e.exit && lastExit < e.exit && e.exit <= a.asOf && [0, 1].includes(e.observed)
        : e.exit === null && e.observed === null,
      "预测结果与平仓日不符",
    );
    if (closed) lastExit = e.exit;
    for (const [rate, loss] of [
      [e.rate, e.loss],
      [e.base, e.naive],
    ]) {
      check(rate === null || (Number.isFinite(rate) && rate >= 0 && rate <= 100), "概率超出范围");
      check(loss === (closed && rate !== null ? (rate / 100 - e.observed) ** 2 : null), "预测误差与记录不符");
    }
    const gain = e.loss !== null && e.naive !== null ? e.naive - e.loss : null;
    const row = { ...e, gain };
    all.push(row);
    if (gain === null) continue;
    const year = e.exit.slice(0, 4);
    paired.push(row);
    if (!years.has(year)) years.set(year, []);
    years.get(year).push(row);
  }
  const overall = summary(paired);
  check(
    overall.n === a.scored &&
      overall.group === a.brier &&
      overall.baseline === a.baseline &&
      overall.improvement === a.improvement,
    "逐笔误差无法还原总体结果",
  );
  const periods = Array.from(years, ([year, rows]) => ({ year, ...summary(rows) }));
  const best = periods.reduce((top, y) => (!top || y.total > top.total ? y : top), null);
  const without =
    periods.length > 1
      ? { excluded: best.year, ...summary(paired.filter((e) => !e.exit.startsWith(best.year))) }
      : null;
  const recent = paired.length >= 20 ? summary(paired.slice(-20)) : null;
  return { overall, periods, recent, without, all };
}

export function scoreSlice(history, key = "all") {
  const reverse = history.all.slice().reverse();
  switch (key) {
    case "all":
      return reverse;
    case "scored":
      return reverse.filter((e) => e.gain !== null);
    case "pending":
      return reverse.filter((e) => e.gain === null);
    case "recent":
      check(history.recent, "尚不足20笔");
      return reverse.filter((e) => e.gain !== null).slice(0, 20);
    case "without":
      check(history.without, "至少需要两个平仓年份");
      return reverse.filter((e) => e.gain !== null && !e.exit.startsWith(history.without.excluded));
    default:
      check(
        history.periods.some((y) => y.year === key),
        "未知平仓年份",
      );
      return reverse.filter((e) => e.gain !== null && e.exit.startsWith(key));
  }
}
