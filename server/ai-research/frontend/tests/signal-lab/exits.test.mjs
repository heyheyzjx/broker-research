import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, replay, div, strategy } from "./fixture.mjs";
import { stability } from "../../assets/signal-lab/engine/analytics.js";
import { auditExits, exitSelection } from "../../assets/signal-lab/engine/exits.js";
import { exitsCSV } from "../../assets/signal-lab/ui/exits.js";
import { journalTable } from "../../assets/signal-lab/ui/journal.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";

function sample(values) {
  const d = make(2 * values.length + 1);
  values.forEach((price, i) => quote(d, 2 * i + 2, price));
  return replay(d, strategy({ hold: 1, limitPct: 20 }));
}
function view(result, exitFilter = "all") {
  return {
    result,
    view: "review",
    tab: "attribution",
    page: 0,
    exitFilter,
    info: { simulated: true },
    attribution: { metric: "close", bounds: "10", trim: 1 },
  };
}
function rows(s) {
  const [names, ...data] = csvRows(exitsCSV(s));
  return data.map((line) => Object.fromEntries(names.map((name, i) => [name, line[i]])));
}

test("首次退出与真实卖出分开，两次受阻仍只算一笔", () => {
  const d = make(7);
  quote(d, 1, 10, 11);
  quote(d, 2, 9, 9, { lower: 9, status: "down_locked" });
  quote(d, 3, 9, 9, { status: "suspended", volume: 0 });
  quote(d, 4, 9.4, 11);
  const result = replay(d, strategy({ hold: 1, interval: 5 }));
  const before = structuredClone(result);
  const r = auditExits(result);
  assert.deepEqual(result, before);
  assert.deepEqual([r.summary.before, r.summary.after, r.summary.pnl], [1000, -1600, -600]);
  assert.equal(r.summary.failed, 1);
  assert.equal(r.summary.flips, 1);
  assert.equal(r.rows[0].failures, 2);
  assert.deepEqual(exitSelection(r, "flip"), exitSelection(r, "blocked"));
  assert.equal(rows(view(result, "hold"))[0]["首次退出信号"], d.calendar[1]);
  assert.equal(rows(view(result, "blocked"))[0]["卖出成交"], d.calendar[4]);
  assert.match(journalTable(view(result)), /最长且损失最大/);
});

test("先确认分红再到账，期间未平仓部分排除，费用只计一次", () => {
  const d = make(6);
  div(d);
  const result = replay(d, strategy({ slipTicks: 1, limitPct: 1, minimum: 1, feeBps: 1 }));
  const r = auditExits(result);
  assert.equal(r.open, 1);
  assert.equal(r.rows.length, 1);
  assert.equal(r.summary.saved, 1);
  assert.equal(r.streaks.length, 0);
  assert.deepEqual([r.summary.before, r.summary.after, r.summary.pnl], [-1.9, 178.1, 176.2]);
  assert.equal(rows(view(result, "saved"))[0]["分红权益"], "180");
});

test("平手中断连亏，笔数相同取第一段，损失最大段另算，分页不截导出", () => {
  const result = sample([9.9, 9.8, 10, 9, 11, 9.8, 9.7, 10.3, ...Array(10).fill(10)]);
  const r = auditExits(result);
  assert.deepEqual(
    r.streaks.map((s) => [s.start, s.end, s.loss]),
    [
      [1, 2, -240],
      [4, 4, -800],
      [6, 7, -380],
    ],
  );
  assert.equal(r.longest, r.streaks[0]);
  assert.equal(r.worst, r.streaks[1]);
  assert.deepEqual(
    rows(view(result, "loss1")).map((x) => x["交易编号"]),
    ["1", "2"],
  );
  assert.equal(rows(view(result, "loss2"))[0]["平仓净盈亏"], "-800");
  assert.equal(rows({ ...view(result), page: 1 }).length, 18);
  assert.equal(rows(view(result))[2]["亏损段编号"], "");
  assert.throws(() => exitSelection(r, "loss4"));
  assert.match(journalTable(view(result)), /最长亏损段/);
  assert.match(journalTable(view(result)), /损失最大段/);
});

test("盲复盘、无平仓、交易理由或委托链错配不输出", () => {
  const empty = view(replay(make(2), strategy()));
  assert.match(journalTable(empty), /没有平仓交易/);
  assert.throws(() => rows(empty));
  const result = sample([9.9, 10]);
  assert.throws(() => rows({ ...view(result), blind: true }));
  assert.throws(() => rows({ ...view(result), tab: "forecast" }));
  for (const change of [
    (r) => (r.trades[0].reason = "stop"),
    (r) => (r.orders[1].initial = r.orders[0].signal),
    (r) => (r.orders[1].execution = r.orders[0].signal),
    (r) => (r.trades[0].id = 2),
    (r) => (r.days.at(-1).realized += 0.01),
  ]) {
    const copy = structuredClone(result);
    change(copy);
    assert.throws(() => rows(view(copy)));
  }
});

test("分界、指标或剔除笔数改变，旧分组和明细入口同时失效", () => {
  const s = view(sample([11, 9, 9, 10]), null);
  s.groups = stability(s.result, { metric: "close", bounds: [10], trim: 1 });
  assert.match(journalTable(s), /group-show/);
  for (const diff of [{ metric: "open" }, { bounds: "12" }, { trim: 0 }, { trim: "" }]) {
    const html = journalTable({ ...s, attribution: { ...s.attribution, ...diff } });
    assert.doesNotMatch(html, /group-show|分组表现/);
    assert.match(html, /请重新分组/);
  }
  assert.doesNotMatch(journalTable({ ...s, blind: true }), /退出复核/);
});
