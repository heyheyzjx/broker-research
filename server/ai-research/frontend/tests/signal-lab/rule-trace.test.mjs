import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, div, strategy, cond, replay } from "./fixture.mjs";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { traceCSV, traceView } from "../../assets/signal-lab/ui/rule-trace.js";

function frame(d, req, slot) {
  const w = new Workspace();
  w.stage(d);
  w.load(false);
  const result = w.handle("run", req),
    original = structuredClone(result);
  const experiment = w.handle("experiment", { kind: "ablation" });
  const data = w.handle("ruleTrace", { slot, runId: result.stamp.runId });
  assert.equal(w.full, result);
  assert.deepEqual(result, original);
  assert.equal(data.b.returnPct, experiment.results[slot].stats.returnPct);
  assert.equal(data.condition.title, experiment.results[slot].title);
  return { w, t: data, s: { result, experiment, trace: { data, filter: "all" }, tab: "ablation", view: "backtest" } };
}
function rows(s) {
  const [header, ...values] = csvRows(traceCSV(s));
  assert.equal(header.length, new Set(header).size);
  assert.ok(header.length <= 50);
  return values.map((row) => {
    assert.equal(row.length, header.length);
    return Object.fromEntries(header.map((k, i) => [k, row[i]]));
  });
}
test("停用仍按原始顺序选择已启用条件，复核达标与次日成交分列", () => {
  const d = make();
  quote(d, 3, 11);
  const entry = [{ ...cond("close", "lt", 12), enabled: false }, cond("close", "gt", 13)];
  const { s, t } = frame(d, strategy({ interval: 3, offset: 1 }, { entry }), 1);
  assert.equal(t.condition.number, 2);
  assert.ok(t.condition.fallback);
  assert.equal(t.first.layer, d.calendar[0]);
  assert.equal(t.first.qualified, d.calendar[0]);
  assert.equal(t.first.order, d.calendar[1]);
  assert.equal(t.first.fill, d.calendar[2]);
  assert.equal(t.totals.review, 5);
  assert.equal(t.totals.added, 15);
  assert.equal(t.totals.removed, 0);
  assert.equal(t.days[1].b.execution, null);
  assert.equal(t.days[2].b.execution.signal, d.calendar[1]);
  const records = rows(s);
  assert.equal(records.length, 30);
  assert.equal(records[0]["左侧当日值"], "10");
  assert.equal(records[0]["右侧当日值"], "13");
  assert.equal(records[3]["执行结果"], "");
  assert.equal(records[5]["执行结果"], "已成交");
  s.trace.filter = "fill";
  assert.equal(rows(s).length, t.totals.fill * 2);
  assert.match(traceView(s), /唯一入场/);
  s.trace.filter = "removed";
  assert.equal(rows(s).length, 0);
  assert.match(traceView(s), /没有匹配/);
});
test("层变化可被其他条件挡住，退出待定不能显示为已出现退出信号", () => {
  const { s, t } = frame(make(), strategy({}, { exit: [cond("close", "gt", 1, 4)] }), 2);
  assert.equal(t.days[0].a.layer.pass, null);
  assert.equal(t.days[3].a.layer.pass, true);
  assert.equal(t.totals.unknown, 3);
  const data = rows(s);
  assert.equal(data[0]["本层结论"], "待定");
  assert.equal(data[0]["资格判断"], "退出条件待定");
  assert.equal(data[0]["原因"], "退出条件待定");
  assert.equal(data[6]["资格判断"], "退出信号");
  assert.equal(data[8]["连续满足日(以条件要求天数封顶)"], "4");
  assert.equal(data[8]["要求连续天数"], "4");
  assert.match(traceView(s), /退出条件待定/);
  const guarded = frame(make(), strategy({}, { regime: [cond("close", "gt", 20)], veto: [cond("close", "gt", 9)] }), 3);
  assert.equal(guarded.t.totals.unchanged, 15);
  assert.equal(guarded.t.totals.qualified, 0);
  assert.equal(guarded.t.totals.fill, 0);
});
test("加权条件按剩余权重重算，重复表达式按序号分别复核", () => {
  const confirm = {
    mode: "score",
    threshold: 70,
    rules: [cond("close", "gte", 9, 1, 9), cond("close", "gte", 9), cond("close", "lt", 9, 1, 4)],
  };
  const req = strategy({}, { confirm });
  const { t } = frame(make(), req, 2);
  const second = frame(make(), req, 3).t;
  assert.equal(t.condition.title, second.condition.title);
  assert.equal(t.condition.weight, 9);
  assert.equal(second.condition.weight, 1);
  assert.equal(t.days[0].b.layer.score, 20);
  assert.equal(t.days[0].a.layer.pass, true);
  assert.equal(t.totals.removed, t.days.length);
  assert.equal(second.totals.removed, 15);
  assert.equal(second.days[0].b.layer.score, 69.231);
  const lower = frame(make(), strategy({}, { confirm: { ...confirm, threshold: 69 } }), 3).t;
  assert.equal(lower.totals.layer, 0);
  assert.equal(lower.days[0].b.layer.score, second.days[0].b.layer.score);
  assert.notEqual(second.b.runId, t.b.runId);
});
test("退出按日检查，非复核日可发出卖单，层恢复一致后差异仍然可见", () => {
  const d = make();
  quote(d, 2, 10, 11);
  div(d);
  const { t } = frame(d, strategy({ interval: 5, hold: 10 }, { exit: [cond("close", "gt", 10.5)] }), 2);
  assert.equal(t.days[2].review, false);
  assert.equal(t.days[2].a.order.side, "sell");
  assert.equal(t.days[2].b.order, null);
  assert.equal(t.days[3].flags.layer, false);
  assert.ok(t.days[3].flags.later && t.days[3].flags.fill);
  assert.equal(t.totals.review, 0);
  assert.equal(t.first.fill, d.calendar[3]);
});
test("相同结果也保留两个账户，禁止盲区、旧回放、非法请求及脏表单导出", () => {
  const { s, t, w } = frame(make(), strategy(), 1);
  assert.equal(t.a.runId, t.b.runId);
  assert.equal(t.totals.changed, 0);
  assert.equal(rows(s).length, 30);
  assert.equal(t.first.action, null);
  for (const patch of [
    { blind: true },
    { dirty: true },
    { tab: "walk" },
    { view: "study" },
    { experiment: null },
    { result: { stamp: { ...s.result.stamp, resultId: "other" } } },
    { trace: { data: t, filter: "constructor" } },
  ])
    assert.throws(() => traceCSV({ ...s, ...patch }), /重新选择/);
  assert.equal(traceView({ ...s, dirty: true }), "");
  assert.equal(traceView({ ...s, blind: true }), "");
  const config = { slot: 1, runId: t.a.runId };
  for (const patch of [{ slot: 0 }, { slot: 2 }, { slot: 0.5 }, { slot: "1" }, { runId: "stale" }, { policy: {} }])
    assert.throws(() => w.handle("ruleTrace", { ...config, ...patch }));
  w.handle("blind", { date: t.to });
  assert.throws(() => w.handle("ruleTrace", config), /盲复盘/);
});
test("按独立账户核对权益、仓位、缺线与有效委托，后段价格不改变前段判断", () => {
  const d = make(26);
  d.calendar.forEach((_, i) => quote(d, i, 9 + (i % 4), 10 + (i % 4)));
  d.bars[7].available_at = d.bars[8].available_at;
  div(d);
  const req = strategy(
    { trigger: "edge", feeBps: 3, slipTicks: 1 },
    { entry: [cond("close", "lt", 11), cond("close", "gt", 1)] },
  );
  const { t } = frame(d, req, 1);
  const other = structuredClone(req);
  other.policy.layers.entry.rules[0].enabled = false;
  const right = replay(d, other);
  assert.equal(t.b.runId, right.stamp.runId);
  for (const [i, day] of t.days.entries()) {
    assert.equal(day.b.equity, right.days[i].equity);
    assert.equal(day.b.qty, right.days[i].qty);
    assert.equal(day.flags.unavailable, i === 7);
    assert.equal(day.b.order?.qty, right.orders.find((o) => o.qty && o.signal === day.date)?.qty);
  }
  quote(d, 22, 15);
  const next = frame(d, req, 1).t;
  assert.deepEqual(next.days.slice(0, 21), t.days.slice(0, 21));
});
