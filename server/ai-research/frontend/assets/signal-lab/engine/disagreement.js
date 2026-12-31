// Compare the two *intentions* on exactly the same observation. Zero is a
// flat cash reference. This is not an order replay or a portfolio return.
import { check, choice } from "./common.js?v=028d5d23d73b";
import { compareDecisions } from "./decisions.js?v=c4be9219edf5";

export const readings = {
  stayed: "持有遇上涨",
  slipped: "持有遇下跌",
  avoided: "避开下跌",
  missed: "错过上涨",
  flat: "标的持平",
};
export const scopes = {
  "": "全部分歧",
  counted: "已纳入",
  omitted: "未纳入",
  changes: "去掉后方向改变",
  open: "待写复核",
  ...readings,
};

function outcome({ pair, move, included }) {
  if (!included) return null;
  check(Number.isFinite(move) && Math.abs(move) < 1e21, "请核对观察窗口涨跌");
  if (move === 0) return "flat";
  return pair === "add" ? (move > 0 ? "stayed" : "slipped") : move < 0 ? "avoided" : "missed";
}

// Each upstream percentage has six decimals. Preserve those decimals when
// removing an outlier or summing equal and opposite observations.
const units = (v) => BigInt(v.toFixed(6).replace(".", ""));
const mean = (sum, n) => (n ? Number(sum) / n / 1e6 : null);
const side = (v) => (v > 0n ? 1 : v < 0n ? -1 : 0);

function breakdown(rows) {
  const values = rows.filter((x) => x.included);
  const sum = values.reduce((a, x) => a + units(x.gap), 0n);
  const mine = values.filter((x) => x.gap > 0).length;
  const plan = values.filter((x) => x.gap < 0).length;
  return {
    total: rows.length,
    n: values.length,
    mine,
    plan,
    flat: values.length - mine - plan,
    mean: mean(sum, values.length),
  };
}

function matches(row, scope) {
  switch (scope) {
    case "":
      return true;
    case "counted":
      return row.included;
    case "omitted":
      return !row.included;
    case "changes":
      return row.changed === true;
    case "open":
      return row.pending;
    default:
      return row.outcome === scope;
  }
}

export function disagreement(days, notes, options = {}, scope = "") {
  choice(scope, Object.keys(scopes), "分歧复核范围");
  // Freeze the windows before narrowing to a confidence band or disagreements.
  const r = compareDecisions(days, notes, options, "different");
  const rows = r.visible.map((x) => ({
    ...x,
    outcome: outcome(x),
    gap: !x.included ? null : x.move === 0 ? 0 : x.mine ? x.move : -x.move,
    without: null,
    changed: null,
  }));
  const all = breakdown(rows);
  let lowest = null;
  let highest = null;
  if (all.n > 1) {
    const sum = rows.reduce((a, x) => (x.included ? a + units(x.gap) : a), 0n);
    // The comparison table is newest first. Break ties by earliest decision.
    for (const row of rows) {
      if (!row.included) continue;
      const rest = sum - units(row.gap);
      row.without = mean(rest, all.n - 1);
      row.changed = side(sum) !== side(rest);
      if (!lowest || row.gap >= lowest.gap) lowest = row;
      if (!highest || row.gap <= highest.gap) highest = row;
    }
  }
  return {
    mode: r.mode,
    band: r.band,
    horizon: r.horizon,
    separate: r.separate,
    candidates: r.counts.total,
    watching: r.groups.find((x) => x.key === "watch").total,
    all,
    add: breakdown(rows.filter((x) => x.mine)),
    reduce: breakdown(rows.filter((x) => !x.mine)),
    lowest,
    highest,
    changes: rows.filter((x) => x.changed).length,
    scope,
    visible: rows.filter((x) => matches(x, scope)),
  };
}
