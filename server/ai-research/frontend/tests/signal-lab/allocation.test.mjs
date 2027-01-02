import test from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { tableCSV, parseCSV } from "../../assets/signal-lab/engine/csv.js";
import { cutAt } from "../../assets/signal-lab/engine/common.js";
import { allocationRecipe, defaults, macro } from "../../assets/signal-lab/engine/allocation.js";
import { factors } from "../../assets/signal-lab/engine/allocation-factors.js";
import { demonstration, allocationExample } from "../../assets/signal-lab/engine/demo.js";
import { createModule, createRecipe, compileRecipe, describeModule } from "../../assets/signal-lab/engine/modules.js";
import { moduleRequest } from "../../assets/signal-lab/engine/module-trials.js";
import { screen } from "../../assets/signal-lab/engine/screen.js";
import { make, code } from "./fixture.mjs";

function open(data) {
  const w = new Workspace();
  w.handle("preview", data);
  w.handle("accept");
  return w;
}
function board(w, end = w.result.to, thresholds = defaults) {
  return w.handle("allocation", { end, start: w.result.from, thresholds });
}

test("11 个外部因子逐项验证收盘截点、年龄边界、迟到修订、范围及导入缺失", () => {
  for (const [id, d] of Object.entries(factors)) {
    const raw = make(12);
    const put = (i, k, v, revision = 1, clock = "18:00") => ({
      code: d.shared ? "*" : code,
      name: d.name,
      date: raw.calendar[i],
      value: v,
      revision,
      published_at: cutAt(raw.calendar[i], "10:00"),
      available_at: cutAt(raw.calendar[k], clock),
    });
    raw.factors = [put(0, 1, 2, 1, "18:01"), put(0, 3, 3, 2), put(4, 6, 5), put(0, 7, 9, 3)];
    const item = { ...createModule(id), layer: "entry", params: { age: 3 } };
    const recipe = { ...createRecipe("blank"), items: [item] };
    assert.equal(describeModule(item).warmup, 1);
    assert.throws(() => compileRecipe(recipe), /缺少外部指标/);
    const { policy } = compileRecipe(recipe, [d.name]);
    const reads = () =>
      new Laboratory(raw).run({ code, policy }).days.map((day) => day.values[policy.indicators[0].name]);
    assert.deepEqual(reads(), [null, null, 2, 3, null, null, 5, 5, null, null, null, null], id);
    for (const row of raw.factors) row.code = d.shared ? code : "*";
    assert.ok(reads().every((v) => v === null));
  }
});

test("配置与回测逐日对照同一决策时间，行业补录不改变旧分档，同行冲突不可排名", () => {
  const data = allocationExample();
  const w = open(data);
  const current = board(w),
    recipe = allocationRecipe(defaults);
  const { policy } = compileRecipe(recipe, w.lab.info.factors);
  assert.equal(policy.layers.regime.rules.length, 4);
  assert.equal(current.sectors.length, 2);
  assert.equal(current.sectors[0].pass, true);
  assert.equal(current.sectors[0].funds[0].code, "SAMPLE-2");
  const code = "SAMPLE-2";
  const report = w.lab.run({ code, policy, settings: w.result.request.settings });
  const periods = current.periods.flatMap((p) => Array(p.days).fill(p.state));
  assert.equal(periods.length, report.days.length);
  assert.deepEqual(new Set(periods), new Set(["待核", "进攻", "中性", "防守"]));
  for (const [i, day] of report.days.entries()) {
    if (["suspended", "unavailable"].includes(day.status)) continue;
    assert.equal(day.checks.regime.pass === true, periods[i] === "进攻", day.date);
  }
  for (const index of [3, 8, 9, 378, 764]) {
    const prefix = board(w, data.calendar[index]);
    assert.equal(prefix.state, periods[index]);
    prefix.votes.forEach((v, i) => {
      assert.equal(v.value, report.days[index].values[policy.indicators[i].name]);
      assert.ok(!v.available || v.available <= prefix.at);
      assert.equal(v.id, macro[i]);
    });
  }
  const altered = data.factors.findLast((f) => f.name === "行业超额" && f.code === "SAMPLE-3");
  altered.value += 0.5;
  const conflict = board(open(data));
  const g = conflict.sectors.find((s) => s.name === "示例制造");
  assert.equal(g.pass, null);
  assert.equal(g.excess, null);
  assert.match(g.reason, /不一致/);
  assert.deepEqual(conflict.periods, current.periods);
  assert.throws(() => board(w, w.result.to, { ...defaults, pmi: 101 }));
  w.handle("blind", { date: data.calendar[320] });
  assert.throws(() => board(w), /盲复盘/);
});
test("行业列可选，空白行业和整段无数据都显式待核，缺项不隐式补零", () => {
  const w = open(demonstration(150));
  assert.ok(!tableCSV(w.lab.data, "instruments").includes("sector"));
  const raw = allocationExample();
  const table = tableCSV(raw, "instruments");
  assert.equal(parseCSV(table, "instruments")[0].sector, "示例制造");
  const r = board(w);
  assert.equal(r.state, "待核");
  assert.equal(r.sectors[0].reason, "未分行业");
  assert.equal(r.unknown, 3);
  assert.ok(r.votes.find((v) => v.id === "pmi").value === null);
});

test("训练仅看前段，改动预留行情不改任何训练结果。预留段两套账本独立起算，只验证原阈值", () => {
  const data = demonstration(390);
  const recipe = createRecipe("pullback");
  const w = open(data),
    original = structuredClone(w.result);
  const scope = { code: "SAMPLE-1", start: data.calendar[7], end: data.calendar[380] };
  const args = { scope, recipe, limits: { minimum: 6 }, reserve: 110, axis: "1", step: 0.5 };
  const r = w.handle("trainVariants", args);
  assert.deepEqual(
    r.rows.map((row) => row.value),
    [-5, -4.5, -4, -3.5, -3],
  );
  assert.equal(r.cutoff, data.calendar[270]);
  assert.equal(r.next, data.calendar[271]);
  assert.equal(r.test, undefined);
  const changed = structuredClone(data);
  for (const row of changed.bars) if (row.date > r.cutoff && row.code === scope.code) row.close = row.high;
  const w2 = open(changed);
  assert.deepEqual(w2.handle("trainVariants", args), r);
  assert.throws(() => w.handle("revealValidation", { id: r.id, threshold: 22 }));
  assert.throws(() => w.handle("revealValidation", { id: "wrong" }));
  const revealed = w.handle("revealValidation", { id: r.id });
  assert.notEqual(revealed.base.benchmark, w2.handle("revealValidation", { id: r.id }).base.benchmark);
  const independent = new Laboratory(data);
  const req = moduleRequest(
    { request: { ...original.request, ...scope, start: r.next } },
    recipe,
    independent.info.factors,
  );
  const main = independent.run(req);
  const expected = screen(independent, main, args.limits).focus;
  for (const k of ["base", "filtered", "tested", "passed"]) assert.deepEqual(revealed[k], expected[k]);
  assert.equal(revealed.base.sessionCount, 110);
  assert.deepEqual(w.result, original);
  assert.throws(() => w.handle("trainVariants", { ...args, reserve: 350 }));
  assert.throws(() => w.handle("revealValidation", { id: r.id }));
  for (const change of [{ axis: "99" }, { step: 0 }, { reserve: -1 }])
    assert.throws(() => w.handle("trainVariants", { ...args, ...change }));
});
