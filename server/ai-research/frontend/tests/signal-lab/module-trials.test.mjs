import test from "node:test";
import assert from "node:assert/strict";
import { moduleRequest, moduleTrials } from "../../assets/signal-lab/engine/module-trials.js";
import { compileRecipe, createModule, createRecipe } from "../../assets/signal-lab/engine/modules.js";
import { screen, screenDetail } from "../../assets/signal-lab/engine/screen.js";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { demonstration } from "../../assets/signal-lab/engine/demo.js";
import { template } from "../../assets/signal-lab/engine/templates.js";
import { make, quote, strategy } from "./fixture.mjs";

function rising(n) {
  const data = make(n);
  for (let i = 0; i < n; i++) quote(data, i, (1000 + i) / 100);
  return data;
}
function simple(...extra) {
  return {
    ...createRecipe("blank"),
    name: "低频回放",
    interval: 5,
    cooldown: 5,
    hold: 10,
    items: [createModule("momentum"), ...extra],
  };
}
function run(data, start = 0, end = data.calendar.length - 1) {
  const lab = new Laboratory(data);
  const result = lab.run({
    ...strategy({ limitPct: 2, trigger: "edge", offset: 1, interval: 3, hold: 40 }),
    start: data.calendar[start],
    end: data.calendar[end],
  });
  return { lab, result };
}
const criteria = { minimum: 4, entries: 2 };

test("组合与逐项停用对照独立重跑两套账户，保留已选标的、区间和成本", () => {
  const data = demonstration(475);
  const lab = new Laboratory(data);
  const result = lab.run({
    code: "SAMPLE-1",
    ...template("oversold"),
    start: data.calendar[80],
    end: data.calendar[460],
  });
  const original = structuredClone(result);
  const before = screen(lab, result, {}, undefined, true);
  for (const key of ["pullback", "trend", "score"]) {
    const recipe = createRecipe(key);
    const snapshot = structuredClone(recipe);
    // An independent preview can target a different instrument and date range.
    const scoped = { request: { ...result.request, code: "SAMPLE-2", start: data.calendar[90] } };
    const progress = [];
    const output = moduleTrials(lab, scoped, { recipe, limits: criteria }, (...args) => progress.push(args));
    const request = moduleRequest(scoped, recipe, lab.info.factors);
    const { policy, timing } = compileRecipe(recipe, lab.info.factors);
    assert.deepEqual(request, {
      ...scoped.request,
      policy,
      settings: { ...result.request.settings, ...timing, offset: 0, trigger: "level" },
    });
    assert.deepEqual(output.settings, request.settings);
    assert.equal(output.code, scoped.request.code);
    assert.equal(output.from, scoped.request.start);
    assert.equal(output.to, scoped.request.end);
    assert.equal(output.days, 371);
    const other = new Laboratory(data);
    function verify(expected, current) {
      const main = other.run(expected);
      const ref = screen(other, main, criteria).focus;
      for (const field of ["base", "filtered", "tested", "passed"]) assert.deepEqual(current[field], ref[field], field);
      return { main, ref };
    }
    const { main, ref } = verify(request, output);
    assert.deepEqual(output.checks, main.days.at(-1).checks);
    assert.equal(output.latest.qualified, ref.current.qualified);
    assert.equal(output.latest.filtered, ref.current.status);
    assert.equal(output.nav.length, 300);
    assert.equal(output.nav[0].date, main.from);
    assert.equal(output.nav.at(-1).date, main.to);
    let prior = -1;
    for (const d of output.nav) {
      const k = main.days.findIndex((x) => x.date === d.date);
      assert.ok(k > prior);
      prior = k;
      assert.equal(d.benchmark, main.days[k].benchmarkPct);
      assert.deepEqual([d.date, d.filtered, d.base], ref.curve[k]);
    }
    assert.equal(output.items.length, recipe.items.length);
    const passes = output.items.filter((item) => !item.skip).length + 1;
    assert.deepEqual(
      progress,
      Array.from({ length: passes }, (_, i) => [i + 1, passes]),
    );
    for (const item of output.items) {
      const { layer, index, name, trail } = item;
      const next = structuredClone(request);
      const group = next.policy.layers[layer];
      assert.equal(group.rules[index].left, name);
      assert.equal(trail.length, 60);
      const line = (d) => (["suspended", "unavailable"].includes(d.status) ? null : d.checks[layer].lines[index]);
      assert.equal(item.known, main.days.filter((d) => line(d)?.pass != null).length);
      assert.equal(item.met, main.days.filter((d) => line(d)?.pass).length);
      assert.deepEqual(
        trail,
        main.days.slice(-60).map((d) => ({
          date: d.date,
          value: line(d) ? d.values[name] : null,
          pass: line(d)?.pass ?? null,
        })),
      );
      if (item.skip) {
        assert.equal(item.skip, "only_entry");
        assert.equal(layer, "entry");
        assert.equal(group.rules.filter((r) => r.enabled).length, 1);
        assert.equal(item.without, null);
      } else {
        // Remove the rule entirely, independently of how the comparison disables it.
        group.rules.splice(index, 1);
        const { main: alternate, ref: alt } = verify(next, item.without);
        const firstQty = alternate.days.find((d, i) => d.qty !== main.days[i].qty);
        assert.equal(item.without.positions.base, firstQty?.date ?? null);
        function lots(account) {
          const changes = new Map(
            account.orders.filter((o) => o.status === "filled").map((o) => [o.execution, o.side === "buy" ? o.qty : 0]),
          );
          let qty = 0;
          return main.days.map((d) => (qty = changes.get(d.date) ?? qty));
        }
        const originalLots = lots(ref),
          alternateLots = lots(alt);
        assert.equal(
          item.without.positions.filtered,
          main.days.find((_, i) => originalLots[i] !== alternateLots[i])?.date ?? null,
        );
        const first = alternate.days.find(
          (d, i) => d.qualified !== main.days[i].qualified || d.checks.exit.pass !== main.days[i].checks.exit.pass,
        );
        assert.equal(item.without.first, first?.date ?? null);
      }
    }
    assert.deepEqual(recipe, snapshot);
  }
  assert.deepEqual(result, original);
  assert.deepEqual(screenDetail(lab, result, { code: result.code, key: before.key }, true), before.focus);
});

test("移除风险条件时要重新积累低频账户样本。唯一入场不能移除，已禁用项不算贡献", () => {
  const data = rising(200);
  const { lab, result } = run(data, 25);
  const veto = { ...createModule("deviation"), layer: "veto", params: { window: 20 } };
  const off = { ...createModule("momentum"), layer: "entry", enabled: false };
  const recipe = simple(veto, off);
  const out = moduleTrials(lab, result, { recipe, limits: criteria });
  assert.equal(out.base.n, 0);
  assert.equal(out.filtered.winRate, null);
  assert.equal(out.latest.rejection, "veto");
  assert.equal(out.items[0].skip, "only_entry");
  assert.equal(out.items[0].without, null);
  assert.equal(out.items[1].met, out.days);
  const trial = out.items[1].without;
  assert.equal(trial.first, out.from);
  assert.equal(trial.positions.base, data.calendar[26]);
  assert.ok(trial.positions.filtered > trial.positions.base);
  assert.ok(trial.base.n > 5);
  assert.equal(trial.base.winRate, 100);
  assert.equal(trial.filtered.n, 2);
  assert.equal(out.items[2].skip, "disabled");
  assert.equal(out.items[2].known, 0);
  assert.equal(out.items[2].without, null);
});

test("预热不计入统计，停牌与迟报打断连续判断。延长行情不会回填旧日信号", () => {
  const data = rising(44);
  quote(data, 26, 10.26, 10.26, { status: "suspended", volume: 0 });
  data.bars[34].available_at = data.calendar[35] + " 16:30";
  const recipe = simple();
  recipe.items[0].days = 3;
  const trial = (start, end) => {
    const { lab, result } = run(data, start, end);
    return moduleTrials(lab, result, { recipe });
  };
  const full = trial(23, 43);
  const trail = full.items[0].trail;
  assert.equal(trail[0].pass, true);
  assert.equal(full.items[0].known, 15);
  assert.equal(full.items[0].met, 15);
  for (const i of [26, 34]) {
    const short = trial(23, i),
      item = short.items[0];
    // Day 34 cannot fill the prior sell. Its pending exit survives the missing quote.
    assert.equal(short.latest.quote, i === 26 ? "suspended" : "unavailable");
    assert.equal(short.latest.base, i === 26 ? "missing" : "sell");
    assert.equal(short.latest.filtered, "missing");
    assert.equal(item.value, null);
    assert.equal(item.now, null);
    assert.equal(item.pass, null);
    assert.equal(item.streak, 0);
    assert.deepEqual(item.trail, trail.slice(0, i - 22));
    assert.equal(trial(23, i + 1).items[0].streak, 1);
    assert.equal(trial(23, i + 2).items[0].pass, null);
    assert.equal(trial(23, i + 3).items[0].pass, true);
  }
  const one = trial(43, 43);
  assert.equal(one.nav.length, 1);
  assert.equal(one.nav[0].date, data.calendar[43]);
  assert.equal(one.items[0].known, 1);
  assert.equal(one.base.n, 0);
  assert.equal(one.base.winRate, null);
});

test("禁止试算注入账户参数和漂移区间，所有组共用一次计算量上限", () => {
  const { lab, result } = run(rising(60));
  const recipe = simple(createModule("deviation"));
  for (const injection of [
    { settings: {} },
    { code: "OTHER" },
    { limits: { minimum: 0 } },
    { recipe: createRecipe("blank") },
  ])
    assert.throws(() => moduleTrials(lab, result, { recipe, ...injection }));
  const outside = { request: { ...result.request, start: "2000-01-01" } };
  assert.throws(() => moduleTrials(lab, outside, { recipe }), /区间|范围/);
  assert.throws(
    () =>
      moduleTrials(lab, result, { recipe }, () => {
        lab.work = 240000000;
      }),
    /计算量/,
  );
  assert.equal(moduleTrials(lab, result, { recipe }).items.length, 2);
});

test("买入持有基准从未成交时应显示现金", () => {
  const { lab, result } = run(rising(125));
  const enough = moduleTrials(lab, result, { recipe: simple() });
  assert.equal(enough.benchmarkBought, true);
  result.request.settings.capital = 100;
  const cash = moduleTrials(lab, result, { recipe: simple() });
  assert.equal(cash.benchmarkBought, false);
  assert.ok(cash.nav.every((x) => x.benchmark === 0));
});

test("信号分歧可能落在两次复核之间，不能计为持仓改变", () => {
  const data = rising(40);
  const { lab, result } = run(data, 25, 29);
  // On the final day the one-day return falls from 100/1027 to 100/1028 %.
  const condition = { ...createModule("momentum"), layer: "veto", op: "lt", params: { window: 1 }, right: 0.09733 };
  const trial = moduleTrials(lab, result, { recipe: simple(condition) }).items[1].without;
  assert.equal(trial.first, data.calendar[29]);
  assert.deepEqual(trial.positions, { base: null, filtered: null });
});
