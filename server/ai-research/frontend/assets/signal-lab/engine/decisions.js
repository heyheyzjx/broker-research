// Direction refers to the intended exposure, not to a forecast or a simulated return.
// Freeze observation membership before any grouping, confidence selection or paging.
import { check, choice, mean, median, number, round } from "./common.js?v=028d5d23d73b";
import { noteOutcomes } from "./analytics.js?v=87029b430ac4";

export const pairs = {
  add: "我持有 · 策略空仓",
  reduce: "我空仓 · 策略持有",
  bothIn: "共同持有",
  bothOut: "共同空仓",
  watch: "仅观察",
};
export const bands = {
  all: "全部信心",
  low: "低于 50%",
  mid: "50% 至不足 80%",
  high: "80% 及以上",
};
export const focus = {
  "": "全部判断",
  different: "方向分歧",
  pending: "分歧待复核",
  missed: "次日未达策略目标",
  mature: "已纳入",
  excluded: "未纳入",
  ...pairs,
};

function classify(row, next) {
  const { action, confidence } = row.note;
  choice(action, ["buy", "hold", "watch", "sell", "avoid"], "我的判断");
  choice(row.decision, ["buy", "hold", "wait", "sell"], "策略动作");
  number(confidence, 0, 100, "信心");
  const band = confidence < 50 ? "low" : confidence < 80 ? "mid" : "high";
  const mine = action === "watch" ? null : action === "buy" || action === "hold";
  const intended = row.decision === "buy" || row.decision === "hold";
  const pair = mine === null ? "watch" : mine ? (intended ? "bothIn" : "add") : intended ? "reduce" : "bothOut";
  const different = mine !== null && mine !== intended;
  if (next) check(Number.isSafeInteger(next.qty) && next.qty >= 0, "请核对次日份额", next.date);
  // Only the open changes the position. An order sent that evening has not executed.
  const actual = next ? next.qty > 0 : null;
  const included = row.status === "mature";
  return {
    ...row,
    band,
    mine,
    intended,
    pair,
    different,
    actual,
    reached: actual === null ? null : actual === intended,
    pending: included && different && !row.note.review,
    included,
  };
}

function describe(rows) {
  const values = rows.filter((r) => r.included).map((r) => r.move);
  const up = values.filter((v) => v > 0).length;
  const down = values.filter((v) => v < 0).length;
  return {
    total: rows.length,
    included: values.length,
    up,
    flat: values.length - up - down,
    down,
    mean: round(mean(values)),
    median: round(median(values)),
    pending: rows.filter((r) => r.pending).length,
    missed: rows.filter((r) => r.reached === false).length,
    awaiting: rows.filter((r) => r.reached === null).length,
  };
}

const select = (r, filter) => {
  switch (filter) {
    case "":
      return true;
    case "different":
      return r.different;
    case "pending":
      return r.pending;
    case "missed":
      return r.reached === false;
    case "mature":
      return r.included;
    case "excluded":
      return !r.included;
    default:
      return r.pair === filter;
  }
};

export function compareDecisions(days, notes, options = {}, filter = "") {
  const band = choice(options.band ?? "all", Object.keys(bands), "信心分组");
  choice(filter, Object.keys(focus), "核对范围");
  const report = noteOutcomes(days, notes, options);
  const nextByDate = new Map(days.map((d, i) => [d.date, days[i + 1]]));
  const rows = report.rows.map((r) => classify(r, nextByDate.get(r.date)));
  const subset = rows.filter((r) => band === "all" || r.band === band);
  return {
    mode: report.mode,
    horizon: report.horizon,
    separate: report.separate,
    population: rows.length,
    band,
    filter,
    counts: describe(subset),
    different: describe(subset.filter((r) => r.different)),
    groups: Object.keys(pairs).map((key) => ({ key, ...describe(subset.filter((r) => r.pair === key)) })),
    visible: subset.filter((r) => select(r, filter)).reverse(),
  };
}
