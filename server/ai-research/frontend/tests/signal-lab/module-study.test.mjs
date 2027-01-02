import test from "node:test";
import assert from "node:assert/strict";
import { scopeKind, testCombination, testIndicator } from "../../assets/signal-lab/engine/module-study.js";
import { createModule, createRecipe } from "../../assets/signal-lab/engine/modules.js";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { demonstration } from "../../assets/signal-lab/engine/demo.js";
import { approx, div, make, quote, strategy } from "./fixture.mjs";

// Synthetic calendar with weekends and an extra closure. Use raw bars to
// calculate expected returns independently of the research engine.
function history(n, code = "SAMPLE-9", venue = "模拟") {
  const raw = make(n * 2);
  Object.assign(raw.instruments[0], { code, venue, name: "虚构股票 ETF" });
  raw.bars = raw.bars.filter((_, i) => i % 7 < 5 && i !== 17).slice(0, n);
  raw.calendar = raw.bars.map((b) => b.date);
  raw.bars.forEach((bar, i) => {
    bar.code = code;
    quote(raw, i, 10 + (i % 4) / 10, 10 + ((i * 7) % 19) / 10);
  });
  return raw;
}
const momentum = () => ({ ...createModule("momentum"), params: { window: 2 } });
function setup(raw) {
  const lab = new Laboratory(raw);
  const code = raw.instruments[0].code;
  const result = lab.run({ ...strategy({ interval: 3, offset: 2, trigger: "edge" }), code });
  return { lab, result, scope: { code, start: raw.calendar[0], end: raw.calendar.at(-1) } };
}

test("单项按交易日固定首组，独立复核三档收益、触发分组及胜率", () => {
  const data = history(282);
  const { lab, result, scope } = setup(data);
  const cal = data.calendar,
    bars = data.bars;
  const start = 5;
  // Saturday to Sunday. Select the first Monday and the last Friday within the interval.
  Object.assign(scope, { start: "2023-01-07", end: "2024-01-14" });
  const end = cal.indexOf("2024-01-12");
  assert.ok(end > 250);
  for (const interval of [5, 7, 23]) {
    const study = testIndicator(lab, result, { scope, item: momentum(), interval });
    assert.equal(study.from, cal[start]);
    assert.equal(study.to, cal[end]);
    assert.equal(study.days, end - start + 1);
    assert.deepEqual(
      study.horizons.map((x) => x.horizon),
      [5, 20, 60],
    );
    for (const block of study.horizons) {
      const h = block.horizon,
        step = Math.ceil(h / interval) * interval;
      assert.equal(block.step, step);
      const moves = { on: [], off: [] },
        dates = [];
      for (let i = start; i <= end; i += step) {
        const row = block.rows[dates.length];
        dates.push(cal[i]);
        const side = bars[i].close > bars[i - 2].close ? "on" : "off";
        assert.equal(row.phase, 1);
        assert.equal(row.bucket, side);
        assert.equal(row.start, i < end ? cal[i + 1] : null);
        if (i + h > end) {
          assert.deepEqual([row.status, row.move, row.until], ["immature", null, null]);
          continue;
        }
        assert.equal(row.status, "mature");
        assert.equal(row.until, cal[i + h]);
        const move = 100 * (bars[i + h].close / bars[i + 1].open - 1);
        approx(row.move, move);
        moves[side].push(Math.round(move * 1e6) / 1e6);
      }
      assert.deepEqual(
        block.rows.map((row) => row.date),
        dates,
      );
      assert.equal(block.total, dates.length);
      for (const key of ["on", "off"]) {
        const a = moves[key];
        assert.equal(block[key].n, a.length);
        if (a.length) {
          approx(block[key].mean, a.reduce((x, y) => x + y, 0) / a.length);
          approx(block[key].winRate, (100 * a.filter((x) => x > 0).length) / a.length);
        } else assert.equal(block[key].winRate, null);
      }
    }
  }
});

test("截短或补齐未来数据不改变已知读数、观察相位及到期收益", () => {
  const all = history(110);
  const { lab, result, scope } = setup(all);
  const run = (end) =>
    testIndicator(lab, result, {
      scope: { ...scope, end: all.calendar[end] },
      item: momentum(),
      interval: 7,
    });
  const full = run(109);
  for (const n of [0, 1, 6, 7, 12, 19, 20, 59, 60, 89, 108]) {
    const early = run(n);
    const shorter = setup(history(n + 1));
    assert.deepEqual(
      early,
      testIndicator(shorter.lab, shorter.result, {
        scope: shorter.scope,
        item: momentum(),
        interval: 7,
      }),
    );
    assert.equal(early.trail.length, Math.min(n + 1, 60));
    for (const [i, block] of early.horizons.entries()) {
      const expected = full.horizons[i].rows.filter((x) => x.date <= early.to);
      assert.deepEqual(
        block.rows.map((x) => x.date),
        expected.map((x) => x.date),
      );
      assert.equal(block.rows[0].bucket, "unknown");
      for (const [j, row] of block.rows.entries()) {
        if (row.bucket === "unknown" || row.status === "mature") assert.deepEqual(row, expected[j]);
        else assert.deepEqual([row.status, row.move, row.until], ["immature", null, null]);
      }
    }
  }
  assert.deepEqual(run(109), full);
});

test("停牌、封板、迟报分别限制复核和观察，失败窗口不挪动后续样本", () => {
  const raw = history(47);
  for (const i of [10, 21, 35]) quote(raw, i, 10, 10, { status: "suspended", volume: 0 });
  quote(raw, 16, 10, 10, { status: "up_locked", upper: 10 });
  raw.bars[25].available_at = raw.calendar[26] + " 16:30";
  const { lab, result, scope } = setup(raw);
  const study = testIndicator(lab, result, { scope, item: momentum(), interval: 5 });
  for (const i of [10, 25, 35]) assert.deepEqual(study.trail[i], { date: raw.calendar[i], value: null, pass: null });
  const five = study.horizons[0];
  assert.deepEqual(
    five.rows.map((x) => x.status),
    ["unknown", "missing", "unknown", "blocked", "blocked", "unknown", "missing", "unknown", "mature", "immature"],
  );
  assert.deepEqual(five.counts, { unknown: 4, blocked: 2, missing: 2, immature: 1 });
  assert.deepEqual(
    five.rows.map((x) => x.date),
    raw.calendar.filter((_, i) => i % 5 === 0),
  );
  assert.equal(five.on.n + five.off.n, 1);
  assert.equal(five.diff, null);
  assert.ok(five.rows.every((x) => x.status === "mature" || x.move === null));
});

test("单项检验隔离角色、权重及启用状态，原始指标与账户均不回写", () => {
  const { lab, result, scope } = setup(history(101));
  const before = structuredClone(result);
  const item = momentum();
  const { horizons, trail } = testIndicator(lab, result, { scope, item, interval: 5 });
  for (const layer of ["regime", "entry", "confirm", "veto", "exit"]) {
    for (const enabled of [false, true]) {
      const trial = { ...item, layer, enabled, weight: 7 };
      const saved = structuredClone(trial);
      const out = testIndicator(lab, result, { scope, item: trial, interval: 5 });
      assert.deepEqual(out.item, saved);
      assert.deepEqual(trial, saved);
      assert.deepEqual(out.trail, trail);
      assert.deepEqual(out.horizons, horizons);
    }
  }
  assert.deepEqual(result, before);
});

test("股票 ETF 范围同时核对市场、代码和名称，模拟标记不能免除产品确认", () => {
  const kind = (code, venue, name = "虚构股票 ETF") => scopeKind({ code, venue, name });
  assert.equal(kind("SAMPLE-2", "模拟"), "example");
  assert.equal(kind("SAMPLE-2", "SH"), "other");
  for (const [code, venue] of [
    ["510999.SH", "上交所"],
    ["159999.XSHE", "SZSE"],
    ["SH.588999", "CN"],
  ])
    assert.equal(kind(code, venue), "confirm");
  for (const [code, venue] of [
    ["510999.SZ", "SH"],
    ["SH510999.SH", "CN"],
    ["159999", "SSE"],
    ["159999", "模拟"],
    ["600999", "SH"],
    ["511999", "SH"],
    ["513500", "SH"],
    ["518880", "SH"],
    ["519100", "SH"],
    ["510900", "SH"],
    ["FUND", "CN"],
    ["510999", "HK"],
  ])
    assert.equal(kind(code, venue), "other");
  for (const name of [
    "H 股 ETF",
    "Ｓ＆Ｐ ５００",
    "贵金属ETF",
    "虚构黄金ETF",
    "QDII",
    "虚构恒生科技ETF",
    "虚构债券",
    "虚构联接基金",
  ])
    assert.equal(kind("510999", "SH", name), "other");
  assert.equal(kind("510999", "SH", "虚构黄金股ETF"), "confirm");

  const { lab, result, scope } = setup(history(40, "159999", "SZ"));
  const args = { scope, item: momentum(), interval: 5 };
  const recipe = createRecipe("trend");
  for (const bad of [scope, { ...scope, confirmed: "true" }, { ...scope, code: "SAMPLE-2", confirmed: true }]) {
    assert.throws(() => testIndicator(lab, result, { ...args, scope: bad }));
    assert.throws(() => testCombination(lab, result, { scope: bad, recipe }));
  }
  const confirmed = { ...scope, confirmed: true };
  assert.equal(testIndicator(lab, result, { ...args, scope: confirmed }).code, scope.code);
  assert.equal(testCombination(lab, result, { scope: confirmed, recipe }).code, scope.code);
});

test("区间按标的有效交易日取交集，无效输入不得替换方案", () => {
  const raw = history(40);
  raw.instruments[0].start = raw.calendar[7];
  raw.instruments[0].end = raw.calendar[34];
  raw.bars = raw.bars.slice(7, 35);
  const { lab, result, scope } = setup(raw);
  const saved = structuredClone(result);
  const args = { scope, item: momentum(), interval: 5 };
  const current = testIndicator(lab, result, args);
  assert.deepEqual([current.from, current.to, current.days], [raw.calendar[7], raw.calendar[34], 28]);
  assert.equal(current.trail[0].value, null);
  for (const change of [
    { end: raw.calendar[6] },
    { start: raw.calendar[35] },
    { start: "2023-02-30" },
    { start: raw.calendar[10], end: raw.calendar[9] },
    { venue: "模拟" },
  ]) {
    const bad = { ...scope, ...change };
    assert.throws(() => testIndicator(lab, result, { ...args, scope: bad }));
    assert.throws(() => testCombination(lab, result, { scope: bad, recipe: createRecipe("trend") }));
  }
  for (const change of [{ interval: 4 }, { interval: 61 }, { settings: { offset: 2 } }, { scope: null }])
    assert.throws(() => testIndicator(lab, result, { ...args, ...change }));
  assert.deepEqual(result, saved);
});

test("工坊在独立标的和日期试算，原账户与盲复盘隔离，应用后原策略与低频账本逐项一致", () => {
  const raw = demonstration(340);
  const ws = new Workspace();
  ws.handle("preview", raw);
  const { result } = ws.handle("accept");
  const original = structuredClone(result);
  const scope = { code: "SAMPLE-2", start: raw.calendar[60], end: raw.calendar[326] };
  const recipe = createRecipe("score");
  const args = { scope, recipe, limits: { minimum: 6, entries: 3 } };
  const single = { scope, item: recipe.items[1], interval: recipe.interval };
  const kept = structuredClone(args);
  const trial = ws.handle("testCombination", args);
  const standalone = ws.handle("testIndicator", single);
  assert.equal(standalone.code, scope.code);
  assert.deepEqual(standalone.trail, trial.items[1].trail);
  assert.deepEqual(args, kept);
  assert.equal(ws.result, result);
  assert.equal(ws.full, result);
  assert.deepEqual(result, original);
  assert.throws(() => ws.handle("testCombination", { ...args, settings: {} }));
  assert.throws(() => ws.handle("testIndicator", { ...single, interval: 1 }));
  const blind = ws.handle("blind", { date: raw.calendar[12] });
  assert.throws(() => ws.handle("testIndicator", single), /盲复盘/);
  assert.throws(() => ws.handle("testCombination", args), /盲复盘/);
  assert.equal(ws.result, blind);
  assert.deepEqual(ws.handle("back"), original);
  const active = ws.handle("run", trial.request);
  assert.deepEqual([active.code, active.from, active.to], [scope.code, scope.start, scope.end]);
  assert.deepEqual(active.request, trial.request);
  assert.deepEqual(active.stats, trial.base);
  assert.deepEqual(active.days.at(-1).checks, trial.checks);
  const screen = ws.handle("screen", trial.rule).focus;
  for (const key of ["base", "filtered", "tested", "passed"]) assert.deepEqual(screen[key], trial[key]);
  assert.deepEqual(
    screen.curve,
    trial.nav.map((d) => [d.date, d.filtered, d.base]),
  );
  assert.deepEqual(result, original);
});

test("次日开盘买入不享受当日除息，期末计入已取得的分红权，持平不记作胜出", () => {
  const raw = history(14);
  for (let i = 0; i < raw.calendar.length; i++) quote(raw, i, 10);
  div(raw, 2, 8, 0.4);
  div(raw, 6, 10, 0.2);
  for (const d of raw.dividends) d.code = raw.instruments[0].code;
  const { lab, result, scope } = setup(raw);
  const study = testIndicator(lab, result, {
    scope: { ...scope, start: raw.calendar[2] },
    item: { ...momentum(), op: "gte" },
    interval: 5,
  });
  const five = study.horizons[0];
  assert.deepEqual(
    five.rows.map((row) => row.move),
    [2, 0, null],
  );
  assert.deepEqual(five.on, { n: 2, mean: 1, median: 1, winRate: 50 });
  assert.equal(five.off.n, 0);
  assert.equal(five.diff, null);
  assert.ok(study.horizons.slice(1).every((h) => h.on.n === 0 && h.on.winRate === null));
});
