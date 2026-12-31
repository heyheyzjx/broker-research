import { check, stable } from "./common.js?v=028d5d23d73b";

// Net return and maximum drawdown are published with six decimal places.
// Sum differences as whole units so equal and opposite windows cancel.
const units = (value) => BigInt(Math.round(value * 1e6));
const points = (value) => Number(value) / 1e6;

function describe(rows) {
  const total = rows.reduce((sum, r) => sum + units(r.selected.returnPct) - units(r.fixed.returnPct), 0n);
  return {
    n: rows.length,
    ahead: rows.filter((r) => r.gap > 0).length,
    behind: rows.filter((r) => r.gap < 0).length,
    tied: rows.filter((r) => r.gap === 0).length,
    average: rows.length ? Number(total) / (1e6 * rows.length) : null,
  };
}

function ledger(stats, length) {
  check(
    stats?.sessionCount === length &&
      Number.isFinite(stats.returnPct) &&
      Number.isFinite(stats.drawdown) &&
      Number.isInteger(stats.filled) &&
      stats.filled >= 0,
    "窗口账本不完整，请重新执行前推",
  );
  const { returnPct, drawdown, filled, stale } = stats;
  return { returnPct, drawdown, filled, stale };
}

// The selection, failed gates and skipped tests are frozen. The control always
// uses candidate zero, even in a period where it would not pass training.
export function fixedReview(lab, active, { walk, runId }) {
  const { train, test, models, windows, mode } = walk;
  check(
    runId === active.stamp.runId && stable(models[0]) === stable(active.request),
    "原规则或研究区间已变动，请重新执行前推",
  );
  check(
    Number.isInteger(train) &&
      train >= 10 &&
      Number.isInteger(test) &&
      test >= 2 &&
      ["rolling", "expanding"].includes(mode) &&
      windows.length > 0 &&
      windows.length <= 24 &&
      windows.length === Math.floor((active.days.length - train) / test),
    "当前没有可核对的完整前推区间",
  );
  lab.work = 0;
  const rows = windows.map((w, index) => {
    const start = train + index * test;
    const base = w.scores[0],
      chosen = w.scores[w.selected];
    check(
      w.from === active.days[mode === "rolling" ? index * test : 0].date &&
        w.until === active.days[start - 1].date &&
        w.testFrom === active.days[start].date &&
        w.testUntil === active.days[start + test - 1].date &&
        base.index === 0 &&
        (w.selected === null ||
          (Number.isInteger(w.selected) &&
            models[w.selected] &&
            chosen?.index === w.selected &&
            !chosen.failed.length)) &&
        (w.skipped ? !w.outcome && w.skipReason : chosen && !w.skipReason),
      "前推检验窗口与本次研究不符",
    );
    const row = {
      index,
      from: w.testFrom,
      until: w.testUntil,
      slot: w.selected,
      name: chosen?.name ?? "",
      failed: base.failed,
      skip: w.skipReason,
    };
    if (w.skipped) return { ...row, selected: null, fixed: null, changed: null, gap: null, drawdownGap: null };
    const selected = ledger(w.outcome, test);
    const changed = w.selected !== 0;
    // No slicing of the main account. Each replay starts with cash and resets the review clock.
    const fixed = changed
      ? ledger(lab.quick({ ...active.request, start: row.from, end: row.until }).stats, test)
      : selected;
    return {
      ...row,
      selected,
      fixed,
      changed,
      gap: points(units(selected.returnPct) - units(fixed.returnPct)),
      drawdownGap: points(units(selected.drawdown) - units(fixed.drawdown)),
    };
  });
  const valid = rows.filter((r) => !r.skip);
  const switched = valid.filter((r) => r.changed);
  return {
    runId,
    rows,
    name: models[0].policy.name,
    all: describe(valid),
    switched: describe(switched),
    both: describe(switched.filter((r) => !r.failed.length)),
    gated: describe(switched.filter((r) => r.failed.length)),
  };
}
