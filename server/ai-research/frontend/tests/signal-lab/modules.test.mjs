import test from "node:test";
import assert from "node:assert/strict";
import { code, make, quote, div, approx, replay } from "./fixture.mjs";
import { Laboratory, candidates } from "../../assets/signal-lab/engine/research.js";
import { packageReport, verifyReport, recipe, readRecipe } from "../../assets/signal-lab/engine/archive.js";
import {
  catalog,
  createModule,
  describeModule,
  presetNames,
  createRecipe,
  normalizeRecipe,
  compileRecipe,
} from "../../assets/signal-lab/engine/modules.js";

const item = (id, changes = {}) => ({ ...createModule(id), ...changes });
const plan = (...items) => ({ ...createRecipe("blank"), items });
function request(raw) {
  const { policy, timing } = compileRecipe(raw);
  return { code, policy, settings: timing };
}

test("指标目录只提供固定构造器，每次新建的组合、参数和组设置都独立", () => {
  assert.equal(Object.keys(catalog).length, 32);
  assert.equal(new Set(Object.values(catalog).map((m) => m.name)).size, 32);
  for (const [id, spec] of Object.entries(catalog)) {
    for (const field of ["name", "category", "description", "caution", "unit"])
      assert.ok(spec[field]?.length, id + " " + field);
    const first = createModule(id);
    const second = createModule(id);
    const [key] = Object.keys(first.params);
    first.params[key]++;
    assert.notEqual(first.params[key], second.params[key]);
    assert.equal(second.params[key], spec.params[key].default);
    assert.throws(() => {
      spec.params[key].max = 9000;
    }, TypeError);
    for (const [param, config] of Object.entries(spec.params)) {
      for (const value of [config.min - 1, config.max + 1, config.default + 0.1, "", null, "1);alert(1)"]) {
        assert.throws(() => describeModule({ ...second, params: { ...second.params, [param]: value } }), {
          name: "ResearchError",
        });
      }
    }
  }
  const a = createRecipe(),
    b = createRecipe();
  a.groups.entry.threshold = 20;
  a.items[0].params.window = 5;
  assert.equal(b.groups.entry.threshold, 60);
  assert.equal(b.items[0].params.window, 120);
  assert.throws(() => createModule("toString"));
  assert.throws(() => createModule(["momentum"]));
  assert.throws(() => createRecipe("__proto__"));
});

test("可编辑空白和未设入场的草稿，执行时必须有名称和启用的入场条件", () => {
  const blank = createRecipe("blank");
  assert.deepEqual(normalizeRecipe(blank), blank);
  assert.throws(() => compileRecipe(blank), /入场/);
  const incomplete = plan(item("deviation"), item("momentum", { enabled: false }));
  assert.deepEqual(normalizeRecipe(incomplete), incomplete);
  assert.throws(() => compileRecipe(incomplete), /入场/);
  const valid = plan(item("momentum"));
  valid.name = "   ";
  assert.equal(normalizeRecipe(valid).name, "");
  assert.throws(() => compileRecipe(valid), /名称/);
  valid.name = "  趋势动量   ";
  Object.assign(valid, { interval: "10", hold: "30", cooldown: "0" });
  Object.assign(valid.items[0], { days: "2", weight: "4", right: "-0.5", params: { window: "30" } });
  valid.groups.entry.threshold = "66.5";
  const cleaned = normalizeRecipe(valid);
  assert.equal(cleaned.name, "趋势动量");
  assert.equal(cleaned.groups.entry.threshold, 66.5);
  assert.deepEqual(cleaned.items[0], item("momentum", { days: 2, weight: 4, right: -0.5, params: { window: 30 } }));
  assert.deepEqual(compileRecipe(valid).timing, { interval: 10, hold: 30, cooldown: 0 });
  assert.equal(valid.items[0].params.window, "30");
});

test("配方拒绝夹带公式、未知键、缺失字段、非法范围及连续多日上穿下穿", () => {
  for (const change of [
    (r) => (r.interval = 4),
    (r) => (r.interval = 61),
    (r) => (r.hold = 0),
    (r) => (r.cooldown = 251),
    (r) => (r.name = "x".repeat(61)),
    (r) => (r.weight = 4),
    (r) => delete r.name,
    (r) => delete r.groups.regime,
    (r) => (r.groups.extra = {}),
    (r) => (r.groups.entry.mode = "and"),
    (r) => (r.groups.entry.threshold = 0),
    (r) => (r.groups.entry.threshold = 100.1),
    (r) => (r.groups.veto.rules = []),
    (r) => (r.items = Array(13).fill(createModule("momentum"))),
    (r) => (r.items = Array(1)),
    (r) => (r.items[0].id = "constructor"),
    (r) => (r.items[0].layer = "__proto__"),
    (r) => (r.items[0].enabled = 1),
    (r) => (r.items[0].formula = "close"),
    (r) => (r.items[0].params = JSON.parse('{"window":20,"__proto__":1}')),
    (r) => delete r.items[0].params.window,
    (r) => delete r.items[0].days,
    (r) => (r.items[0].weight = 0),
    (r) => (r.items[0].right = Infinity),
    (r) => (r.items[0].days = 61),
    (r) => (r.items[0].op = ">="),
    (r) => (r.items[0] = item("spread", { params: { fast: 10, slow: 10 } })),
    (r) => (r.items[0] = item("volCompression", { params: { fast: 30, slow: 20 } })),
    (r) => (r.items[0] = item("momentum", { days: 2, op: "up" })),
    (r) => (r.items[0] = item("momentum", { days: 3, op: "down" })),
  ]) {
    const raw = plan(item("momentum"));
    change(raw);
    assert.throws(() => normalizeRecipe(raw), { name: "ResearchError" }, String(change));
  }
  assert.doesNotThrow(() => compileRecipe(plan(item("momentum", { op: "up" }))));
});

test("同层同条件不能重复计分，停用项、跨层复用和同指标不同窗口保留独立绑定与参数", () => {
  const raw = plan(
    item("momentum"),
    item("deviation"),
    item("momentum", { right: "0", params: { window: "20" }, weight: 3 }),
    item("momentum", { layer: "confirm" }),
    item("momentum", { params: { window: 40 } }),
  );
  raw.groups.entry.mode = "score";
  assert.throws(() => compileRecipe(raw), /相同条件/);
  raw.items[2].enabled = false;
  const previous = structuredClone(raw);
  const first = compileRecipe(raw);
  const factors = [first.bindings[0].name, first.policy.layers.entry.rules[0].right, "区间涨幅20_2"];
  const { bindings, policy } = compileRecipe(raw, factors);
  assert.deepEqual(raw, previous);
  assert.deepEqual(
    bindings.map((b) => b.index),
    [0, 0, 1, 0, 2],
  );
  assert.deepEqual(
    bindings.map((b) => b.layer),
    raw.items.map((x) => x.layer),
  );
  const names = new Set(factors);
  for (const [i, { layer, index, name }] of bindings.entries()) {
    const rule = policy.layers[layer].rules[index];
    assert.equal(rule.left, name);
    assert.equal(rule.enabled, raw.items[i].enabled);
    assert.equal(policy.parameters[rule.right], Number(raw.items[i].right));
    assert.equal(policy.indicators[i].formula, describeModule(raw.items[i]).formula);
    for (const key of [name, rule.right]) {
      assert.ok(!names.has(key));
      names.add(key);
    }
  }
  const changed = policy.layers.entry.rules[0].right;
  const [trial] = candidates(request(raw), {
    kind: "parameters",
    axis: "param." + first.policy.layers.entry.rules[0].right,
    values: [3],
  });
  assert.equal(trial.request.policy.parameters[first.policy.layers.entry.rules[0].right], 3);
  assert.equal(trial.request.policy.parameters[first.policy.layers.entry.rules[1].right], 0);
  assert.equal(policy.parameters[changed], 0);
});

// Independent arithmetic on a synthetic unadjusted close path. No engine
// formulas are used to obtain the expected values or first eligible day.
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const mean = (xs) => sum(xs) / xs.length;
function spread(xs) {
  const mu = mean(xs);
  return Math.sqrt(mean(xs.map((v) => (v - mu) ** 2)));
}
const rank = (xs) => (100 * xs.filter((x) => x <= xs.at(-1)).length) / xs.length;
const pct = (current, base) => 100 * (current / base - 1);
function expected(bars) {
  const p = bars.map((b) => b.close),
    c = p.at(-1),
    v = bars.map((b) => b.volume);
  const dp = p.slice(1).map((x, i) => x - p[i]);
  const returns = dp.map((x, i) => (100 * x) / p[i]);
  const z = p.slice(-4),
    t = returns.slice(-4);
  const lastSeven = Array.from({ length: 7 }, (_, i) =>
    spread(returns.slice(returns.length - 10 + i, returns.length - 6 + i)),
  );
  return {
    deviation: [4, pct(c, mean(z))],
    spread: [6, pct(mean(p.slice(-3)), mean(p.slice(-6)))],
    slope: [6, pct(mean(z), mean(p.slice(-6, -2))) / 2],
    efficiency: [5, (100 * (c - p.at(-5))) / sum(dp.slice(-4).map(Math.abs))],
    breakout: [5, pct(c, Math.max(...p.slice(-5, -1)))],
    breakdown: [5, pct(c, Math.min(...p.slice(-5, -1)))],
    momentum: [5, pct(c, p.at(-5))],
    acceleration: [9, pct(c, p.at(-5)) - pct(p.at(-5), p.at(-9))],
    rsi: [5, (100 * sum(dp.slice(-4).map((x) => Math.max(x, 0)))) / sum(dp.slice(-4).map(Math.abs))],
    rank: [4, rank(z)],
    drawdown: [4, pct(c, Math.max(...z))],
    rebound: [4, pct(c, Math.min(...z))],
    zscore: [4, (c - mean(z)) / spread(z)],
    volumeRatio: [5, v.at(-1) / mean(v.slice(-5, -1))],
    volumeTrend: [6, mean(v.slice(-3)) / mean(v.slice(-6))],
    volumeRank: [4, rank(v.slice(-4))],
    volatility: [5, spread(t)],
    downside: [5, spread(t.map((x) => Math.min(x, 0)))],
    volRank: [11, rank(lastSeven)],
    range: [4, mean(bars.slice(-4).map((b) => pct(b.high, b.low)))],
    volCompression: [7, spread(returns.slice(-3)) / spread(returns.slice(-6))],
  };
}

test("21 项原子指标逐项对照独立手算、最早有效日和逐日截短的收盘读数", () => {
  const data = make(22);
  const close = [
    10, 9.8, 10.2, 10.1, 10.4, 10.3, 10.08, 10.6, 9.45, 9.95, 10.25, 10.89, 9.83, 10.27, 10.66, 10.32, 10.96, 10.2,
    10.05, 10.71, 11, 10.97,
  ];
  close.forEach((price, i) =>
    quote(data, i, price, price, { high: price + 0.25, low: price - 0.1, volume: 40000 + 1100 * (i % 7) }),
  );
  const wanted = expected(data.bars);
  assert.deepEqual(
    Object.keys(wanted).sort(),
    Object.keys(catalog)
      .filter((k) => !catalog[k].params.age)
      .sort(),
  );
  for (const [id, [warmup]] of Object.entries(wanted)) {
    const mod = item(id, { layer: "entry" });
    for (const key in mod.params) mod.params[key] = { window: 4, lag: 2, fast: 3, slow: 6, rankWindow: 7 }[key];
    const raw = plan(mod);
    const { policy } = compileRecipe(raw);
    const name = policy.indicators[0].name;
    const result = replay(data, request(raw));
    assert.equal(describeModule(mod).warmup, warmup, id);
    assert.equal(result.days.findIndex((d) => d.values[name] !== null) + 1, warmup, id);
    for (let i = 10; i < data.bars.length; i++) {
      const value = expected(data.bars.slice(0, i + 1))[id][1];
      approx(result.days[i].values[name], value);
    }
    const before = replay(data, { ...request(raw), end: data.calendar[13] });
    assert.deepEqual(before.days, result.days.slice(0, 14), id);
  }
});

test("分红按含息收盘口径复核，前高不含今日，缺失和零分母不转为可成交条件", () => {
  const data = make(12);
  div(data, 3, 6, 0.5);
  for (let i = 4; i < 10; i++) quote(data, i, 9.5);
  quote(data, 10, 10);
  const raw = plan(
    item("momentum", { params: { window: 1 } }),
    item("breakout", { params: { window: 3 } }),
    item("zscore", { params: { window: 3 }, layer: "veto" }),
  );
  const {
    bindings: [m, b, z],
  } = compileRecipe(raw);
  const { days } = replay(data, request(raw));
  assert.equal(days[4].values[m.name], 0);
  assert.equal(days[4].values[b.name], 0);
  assert.equal(days[4].values[z.name], null);
  assert.equal(days[4].checks.veto.pass, null);
  approx(days[10].values[b.name], pct(10, 9.5));
  const risky = plan(
    item("momentum", { right: -1, params: { window: 1 } }),
    item("volCompression", { params: { fast: 2, slow: 3 } }),
  );
  const held = replay(make(8), request(risky));
  assert.equal(held.days[5].checks.entry.pass, true);
  assert.equal(held.days[5].checks.veto.pass, null);
  assert.equal(held.days[5].qualified, false);
  assert.equal(held.orders.length, 0);
});

test("沪深 ETF 低频组合按复核日开仓，次日开盘成交，非复核日也可退出并受 T+1 约束", () => {
  const data = make(14);
  quote(data, 5, 10, 10.5);
  quote(data, 6, 10.5, 10.2);
  const raw = plan(
    item("momentum", { params: { window: 1 } }),
    item("momentum", { params: { window: 1 }, layer: "exit", op: "lt" }),
  );
  const { days, trades } = replay(data, request(raw));
  assert.equal(days[5].decision, "buy");
  assert.ok(days[5].review);
  assert.equal(days[6].review, false);
  assert.equal(days[6].decision, "sell");
  assert.equal(trades.length, 1);
  assert.equal(trades[0].entry, data.calendar[6]);
  assert.equal(trades[0].exit, data.calendar[7]);
  assert.equal(trades[0].qty % 100, 0);
  assert.ok(trades[0].commission > 0);
});

test("完整示例可逐条复现、打包并沿用原策略文件，每项参数含义独立于目录", () => {
  const data = make(180);
  for (let i = 0; i < 180; i++) quote(data, i, 10 + Math.round(200 * Math.sin(i / 8)) / 1000);
  const lab = new Laboratory(data);
  for (const key of Object.keys(presetNames).filter((k) => k !== "blank")) {
    const raw = createRecipe(key);
    assert.ok(raw.interval >= 5 && raw.items.some((x) => x.layer === "exit" && x.enabled));
    const result = lab.run(request(raw));
    const saved = JSON.parse(JSON.stringify(recipe(result)));
    assert.deepEqual(lab.run(readRecipe(saved)), result);
    const file = JSON.parse(JSON.stringify(packageReport(lab, result)));
    assert.deepEqual(verifyReport(new Laboratory(file.data), file).result, result);
  }
});
