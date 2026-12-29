import test from "node:test";
import assert from "node:assert/strict";
import { make, strategy, div, quote } from "./fixture.mjs";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { compareCapital, suggestions } from "../../assets/signal-lab/engine/capital.js";
import { capitalCSV, capitalsInput, capitalView } from "../../assets/signal-lab/ui/capital.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";

function sample(raw, settings, values) {
  const lab = new Laboratory(raw);
  const result = lab.run(strategy(settings));
  const data = compareCapital(lab, result, values);
  return {
    view: "backtest",
    tab: "sensitivity",
    sensitivity: { kind: "capital" },
    result,
    capital: { raw: values.join("，"), which: 0, scope: "all", data },
  };
}

test("一手预算先计最低佣金，成交后重新按现金决定下一单", () => {
  const {
    accounts: [a, b, c],
  } = sample(make(), { capital: 1004, minimum: 5 }, [1005, 2010]).capital.data;
  assert.equal(a.strategy.bought, 0);
  assert.equal(a.strategy.small, a.strategy.buys.length);
  assert.equal(a.strategy.buys[0].gap, 1);
  assert.equal(a.benchmark.bought, 0);
  assert.equal(a.benchmarkPct, 0);
  assert.equal(b.strategy.buys[0].need, 1005);
  assert.equal(b.strategy.buys[0].qty, 100);
  assert.equal(b.strategy.buys[1].gap, 10);
  assert.equal(b.strategy.bought, 1);
  assert.equal(b.strategy.charged, 10);
  assert.equal(b.strategy.extra, 10);
  assert.equal(b.strategy.minimumCount, 2);
  assert.equal(c.strategy.buys[0].qty, 200);
  assert.equal(c.strategy.buys[1].qty, 100);
});

test("每档与独立全量回放核对，区分执行未成交、末日等待和预算不足", () => {
  const d = make(17);
  quote(d, 1, 11);
  div(d, 4, 8);
  const req = strategy({ allocation: 50, minimum: 2, feeBps: 2.5 });
  const lab = new Laboratory(d),
    run = lab.run(req),
    copy = structuredClone(run),
    steps = [];
  const data = compareCapital(lab, run, [100, 2004, 1000000], (n, total) => steps.push([n, total]));
  assert.deepEqual(run, copy);
  assert.deepEqual(steps, [
    [1, 4],
    [2, 4],
    [3, 4],
    [4, 4],
  ]);
  for (const a of data.accounts) {
    const r = new Laboratory(d).run({ ...req, settings: { ...req.settings, capital: a.capital } });
    const v = a.strategy;
    assert.equal(a.result, r.stats.returnPct);
    assert.equal(a.excess, r.stats.excess);
    assert.equal(a.benchmarkPct, r.stats.benchmark);
    assert.equal(v.charged, r.days.at(-1).fees);
    assert.equal(v.bought + v.failed + v.small + v.pending, v.buys.length);
    assert.deepEqual(
      v.buys.map((t) => [t.id, t.qty, t.status, t.execution]),
      r.orders.filter((t) => t.side === "buy").map((t) => [t.id, t.qty, t.status, t.execution]),
    );
  }
  assert.ok(data.accounts[0].strategy.failed > 0);
  assert.equal(data.accounts[1].strategy.small, 17);
  assert.equal(data.accounts[2].strategy.buys[0].budget, 1002);
  assert.equal(data.accounts[3].strategy.extra, 0);
  const pending = sample(make(4), { capital: 1000 }, [100]).capital.data.accounts[0].strategy;
  assert.equal(pending.pending, 1);
  assert.equal(pending.buys.at(-1).execution, null);
  assert.equal(pending.buys.at(-1).fee, null);
});

test("限价上浮按未取整上限核对，按比例取整后才判断最低佣金", () => {
  const d = make(4);
  d.instruments[0].lot = 1;
  for (let i = 0; i < 4; i++) quote(d, i, 100.001);
  const [low, ok] = sample(d, { capital: 100 }, [101]).capital.data.accounts;
  assert.equal(low.strategy.buys[0].need, 100.01);
  assert.equal(low.strategy.buys[0].gap, 0.01);
  assert.equal(ok.strategy.buys[0].qty, 1);
  assert.equal(ok.strategy.buys[0].reserved, 100);
  const p = make(3);
  for (let i = 0; i < 3; i++) quote(p, i, 0.5);
  const r = sample(p, { capital: 100, minimum: 0.01, feeBps: 1 }, [101]).capital.data.accounts[0];
  assert.equal(r.strategy.buys[0].fee, 0.01);
  assert.equal(r.strategy.extra, 0);
  assert.equal(r.strategy.minimumCount, 0);
  const limit = sample(make(), { capital: 1019, limitPct: 2 }, [1020]).capital.data.accounts;
  assert.equal(limit[0].strategy.buys[0].gap, 1);
  assert.equal(limit[1].strategy.buys[0].gross, 1000);
});

test("极低价格按最小非零金额核对，不把金额为零的份额算成成交", () => {
  for (const [price, minQty, need] of [
    [0.0001, 50, 0.01],
    [0.0049, 2, 0.02],
    [0.003, 2, 0.01],
  ]) {
    const d = make(4);
    Object.assign(d.instruments[0], { lot: 1, tick: 0.0001 });
    for (let i = 0; i < 4; i++) quote(d, i, price, price, { lower: null });
    const r = sample(d, { capital: 100 }, [101]).capital.data.accounts[0].strategy.buys[0];
    assert.equal(r.minQty, minQty);
    assert.equal(r.need, need);
    assert.equal(r.qty, Math.floor(1000000 / Math.round(price * 10000)));
  }
});

test("导出遵循当前档与筛选，失效、盲复盘、换参数、空结果均拒绝导出", () => {
  const s = sample(make(30), { capital: 10000 }, [100, 20000]);
  const rows = (k) => csvRows(capitalCSV(s, k));
  const table = rows("accounts");
  assert.equal(table.length, 4);
  assert.ok(table.every((row) => row.length === table[0].length));
  assert.match(capitalView(s, ""), /逐笔核对买入预算/);
  Object.assign(s.capital, { which: 1, scope: "small" });
  s.page = 1;
  const buys = rows("buys");
  assert.equal(buys.length, 31);
  for (const x of buys.slice(1)) {
    assert.equal(x[buys[0].indexOf("预算缺口")], "900");
    assert.equal(x[buys[0].indexOf("实际佣金")], "");
    assert.equal(x.length, buys[0].length);
  }
  s.capital.scope = "pending";
  assert.throws(() => rows("buys"), /没有/);
  s.capital.scope = "all";
  for (const change of [
    { dirty: true },
    { blind: true },
    { view: "journal" },
    { capital: { ...s.capital, which: -1 } },
    { capital: { ...s.capital, raw: "100,30000" } },
  ])
    assert.throws(() => capitalCSV({ ...s, ...change }, "accounts"));
  const workspace = new Workspace();
  workspace.lab = new Laboratory(make());
  workspace.full = workspace.result = workspace.lab.run(strategy());
  assert.equal(workspace.handle("capital", { values: [100] }).accounts.length, 2);
  workspace.handle("blind", { date: workspace.full.days[2].date });
  assert.throws(() => workspace.handle("capital", { values: [200] }), /盲复盘/);
});

test("对照本金仅允许一至四档互异整元，边界也能给出建议", () => {
  for (const k of [100, 101, 10000, 99999999, 100000000]) assert.ok(capitalsInput(k, suggestions(k)).length);
  assert.deepEqual(capitalsInput(1000, "100，2500、8000;100000000"), [100, 2500, 8000, 100000000]);
  for (const raw of [
    "100,100",
    "100，0100",
    "1000",
    "",
    ",",
    "99",
    "100,",
    "100.1",
    "1e4",
    "100000001",
    "101,102,103,104,105",
  ])
    assert.throws(() => capitalsInput(1000, raw));
});
