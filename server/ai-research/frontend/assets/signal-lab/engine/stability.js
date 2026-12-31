import { check, idFor } from "./common.js?v=028d5d23d73b";

// The ledger publishes excess in percentage points to six decimals. Add those
// exact units before division, including when nearly opposite windows cancel.
const scale = 1000000;
const units = (x) => BigInt(Math.round(x * scale));
function average(values) {
  if (!values.length) return null;
  return Number(values.reduce((sum, x) => sum + units(x), 0n)) / (scale * values.length);
}

function group(rows) {
  const xs = rows.map((r) => r.excess).sort((a, b) => a - b);
  const mid = Math.floor(xs.length / 2);
  return {
    n: xs.length,
    positive: xs.filter((x) => x > 0).length,
    negative: xs.filter((x) => x < 0).length,
    zero: xs.filter((x) => x === 0).length,
    average: average(xs),
    median: xs.length ? average(xs.slice(xs.length % 2 ? mid : mid - 1, mid + 1)) : null,
    low: xs[0] ?? null,
    high: xs.at(-1) ?? null,
  };
}

// Read the finished experiment only. Don't recompute training, select a runner-up,
// compound segments or assign a zero return to an unobserved test.
export function stability(walk) {
  const rows = walk.windows.map((w, i) => {
    const selected = w.selected;
    const result = w.outcome;
    check(
      (selected === null ||
        (Number.isInteger(selected) && !!walk.models[selected] && w.scores[selected]?.index === selected)) &&
        (w.skipped ? !result : selected !== null && Number.isFinite(result?.excess)),
      "前推窗口缺少可核对的结果，请重新执行前推",
    );
    return {
      index: i,
      from: w.testFrom,
      until: w.testUntil,
      selected,
      skip: w.skipped ? w.skipReason : null,
      excess: result?.excess ?? null,
      filled: result?.filled ?? null,
      triggered: w.sample?.triggered ?? null,
      stale: result?.stale ?? null,
      net: result?.returnPct ?? null,
      benchmark: w.benchmark,
      leaveOut: null,
      changed: null,
    };
  });
  const tests = rows.filter((r) => r.excess !== null);
  const all = group(tests);
  const traded = group(tests.filter((r) => r.filled > 0));
  const idle = group(tests.filter((r) => r.filled === 0));
  const complete = group(tests.filter((r) => r.stale === 0));
  const variants = [];
  for (const r of tests) {
    if (all.n < 2) break;
    r.leaveOut = average(tests.filter((x) => x !== r).map((x) => x.excess));
    r.changed = Math.sign(r.leaveOut) !== Math.sign(all.average);
    variants.push(r.leaveOut);
  }
  const candidates = walk.models.map(({ policy }, index) => {
    const picked = rows.filter((r) => r.selected === index);
    const evaluated = picked.filter((r) => r.excess !== null);
    const eligible = walk.windows.filter((w) => !w.scores[index].failed.length).length;
    return {
      index,
      name: policy.name,
      id: idFor(policy),
      eligible,
      picked: picked.length,
      traded: evaluated.filter((r) => r.filled > 0).length,
      tests: group(evaluated),
    };
  });
  return {
    rows,
    all,
    traded,
    idle,
    complete,
    candidates,
    sensitivity: variants.length
      ? {
          low: Math.min(...variants),
          high: Math.max(...variants),
          changed: tests.filter((r) => r.changed).map((r) => r.index),
        }
      : null,
  };
}
