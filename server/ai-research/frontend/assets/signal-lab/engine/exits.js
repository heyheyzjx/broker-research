// A refused exit can reappear on consecutive days. Attribute it exactly once,
// at the first exit signal. Only an actual closing fill can settle that path.
import { check } from "./common.js?v=028d5d23d73b";
import { positionPaths } from "./holdings.js?v=af2a706ed7fc";

const cash = (n) => n / 100;
const fen = (v) => {
  const n = Math.round(v * 100);
  check(Number.isSafeInteger(n) && cash(n) === v, "金额不是有效的分值");
  return n;
};
const total = (items, key) =>
  items.reduce((v, r) => {
    const n = v + fen(r[key]);
    check(Number.isSafeInteger(n), "金额合计超限");
    return n;
  }, 0);
const causes = new Set(["stop", "take", "hold", "exit", "trail"]);

function summarize(rows) {
  const before = total(rows, "before"),
    after = total(rows, "after"),
    net = total(rows, "pnl");
  check(before + after === net, "退出前后变化与平仓损益不符");
  return {
    count: rows.length,
    before: cash(before),
    after: cash(after),
    pnl: cash(net),
    failed: rows.filter((r) => r.failures > 0).length,
    wins: rows.filter((r) => r.pnl > 0).length,
    flips: rows.filter((r) => r.before > 0 && r.pnl < 0).length,
    saved: rows.filter((r) => r.before < 0 && r.pnl > 0).length,
    loss: cash(
      total(
        rows.filter((r) => r.pnl < 0),
        "pnl",
      ),
    ),
  };
}

export function auditExits(result) {
  const paths = positionPaths(result),
    settled = paths.filter((path) => path.sell);
  check(settled.length === result.trades.length, "已平仓笔数不符");
  const rows = [],
    groups = new Map(),
    streaks = [];
  let streak = null;
  for (const [i, p] of settled.entries()) {
    const t = result.trades[i],
      id = i + 1,
      reason = t.reason;
    check(
      t.id === id &&
        t.entry === p.buy.execution &&
        t.signal === p.buy.signal &&
        t.exit === p.sell.execution &&
        p.first.exit.initial === p.first.date &&
        p.first.exit.reason === reason &&
        p.sell.initial === p.first.date &&
        p.sell.reason === reason &&
        causes.has(reason),
      "退出原因或交易编号不一致",
    );
    const at = p.rows.indexOf(p.first);
    check(at >= 0 && at < p.rows.length - 1, "未找到退出信号");
    for (let j = at; j < p.rows.length - 1; j++) {
      const order = p.rows[j].exit;
      check(
        order?.initial === t.exitSignal &&
          order.reason === reason &&
          order.signal === p.rows[j].date &&
          order.execution === p.rows[j + 1].date &&
          p.rows[j + 1].ticket?.id === order.id &&
          (order.status === "filled") === (j === p.rows.length - 2),
        "退出委托链不连续",
      );
    }
    check(
      p.failures === p.rows.length - at - 2 && fen(p.first.net) + fen(p.afterSignal) === fen(t.pnl),
      "退出时序或盈亏不符",
    );
    if (t.pnl < 0) {
      if (!streak) {
        streak = { number: streaks.length + 1, start: id, end: id, from: t.exit, to: t.exit, length: 0, loss: 0 };
        streaks.push(streak);
      }
      streak.length++;
      streak.end = id;
      streak.to = t.exit;
      streak.loss = cash(fen(streak.loss) + fen(t.pnl));
    } else streak = null;
    const row = {
      id,
      reason,
      signal: t.signal,
      entry: t.entry,
      first: t.exitSignal,
      last: t.exit,
      before: p.first.net,
      after: p.afterSignal,
      pnl: t.pnl,
      failures: p.failures,
      streak: streak?.number ?? null,
      dividends: t.dividends,
      commission: t.commission,
      slippage: t.slippage,
    };
    rows.push(row);
    if (!groups.has(reason)) groups.set(reason, []);
    groups.get(reason).push(row);
  }
  const summary = summarize(rows);
  check(fen(summary.pnl) === fen(result.days.at(-1).realized), "已实现损益与所有平仓交易不一致");
  const worst = streaks.reduce((x, y) => (!x || y.loss < x.loss ? y : x), null);
  const longest = streaks.reduce((x, y) => (!x || y.length > x.length ? y : x), null);
  return {
    summary,
    rows,
    streaks,
    longest,
    worst,
    open: paths.length - settled.length,
    reasons: [...groups].map(([reason, list]) => ({ reason, ...summarize(list) })).sort((a, b) => a.pnl - b.pnl),
  };
}

export function exitSelection(report, key = "all") {
  const { rows, streaks } = report;
  if (key === "all") return rows;
  if (key === "blocked") return rows.filter((t) => t.failures > 0);
  if (key === "flip") return rows.filter((t) => t.before > 0 && t.pnl < 0);
  if (key === "saved") return rows.filter((t) => t.before < 0 && t.pnl > 0);
  if (causes.has(key)) return rows.filter((t) => t.reason === key);
  const seq = streaks.find((s) => key === "loss" + s.number);
  check(seq, "未知退出分组");
  return rows.slice(seq.start - 1, seq.end);
}
