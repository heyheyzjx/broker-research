import test from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { idFor } from "../../assets/signal-lab/engine/common.js";
import { screenView } from "../../assets/signal-lab/ui/screen.js";
import { make, strategy, quote, div, code } from "./fixture.mjs";

const rule = { minimum: 4, entries: 24 };
function prices(n) {
  const d = make(n);
  for (let i = 2; i < n; i += 2) quote(d, i, 10.2);
  return d;
}
function active(d, i = d.calendar.length - 1, filter = rule, settings = {}) {
  const lab = new Workspace();
  lab.handle("preview", d);
  lab.handle("accept");
  lab.handle("run", { ...strategy({ hold: 1, ...settings }), end: d.calendar[i] });
  const screen = lab.handle("screen", filter);
  const pick = { key: screen.key, code };
  return {
    lab,
    screen,
    pick,
    checkpoint: () => JSON.parse(JSON.stringify(lab.handle("saveScreen", pick))),
    follow: (file) => lab.handle("extendScreen", { ...pick, file }),
  };
}

test("冻结日下单、次日成交的旧信号不抬高续验胜率，连续权益保留这一笔", () => {
  const d = prices(11);
  const file = active(prices(9)).checkpoint();
  const r = active(d).follow(file);
  assert.equal(file.filtered.pending.side, "buy");
  assert.equal(r.filtered.carried.execution, d.calendar[9]);
  assert.equal(r.filtered.window.carried, 1);
  assert.ok(r.filtered.window.net > 0);
  assert.deepEqual(r.filtered.attributionCents, { held: 0, queued: Math.round(100 * r.filtered.window.pnl), fresh: 0 });
  assert.equal(r.filtered.sample.n, 0);
  assert.equal(r.filtered.sample.winRate, null);
  assert.equal(r.filtered.entries.pending, 1);
  assert.equal(r.tests[0].date, d.calendar[10]);
  assert.equal(r.sameSettings, true);
  assert.equal(r.filtered.window.opening, file.filtered.equity);
});

test("期初持仓卖出和期末尚未平仓分别列示，只计冻结后的新平仓", () => {
  const d = prices(32);
  const file = active(d, 9).checkpoint();
  const r = active(d).follow(file);
  for (const v of [r.filtered, r.base]) {
    assert.ok(v.window.startQty);
    assert.equal(v.carried.side, "sell");
    assert.equal(v.window.carried, 1);
    assert.equal(v.entries.open, 1);
    assert.equal(v.sample.n, 10);
    assert.ok(v.closed.every((t) => t.signal > file.cutoff && t.entry > t.signal && t.exit > t.entry));
    assert.equal(v.sample.n + v.entries.open, v.entries.filled);
    assert.ok(v.attributionCents.held > 0 && v.attributionCents.fresh > 0);
    assert.equal(v.attributionCents.queued, 0);
    assert.equal(
      Object.values(v.attributionCents).reduce((a, b) => a + b, 0),
      Math.round(100 * v.window.pnl),
    );
    assert.equal(v.sample.wins, v.sample.n);
    assert.ok(v.sample.interval[0] < 100);
  }
  assert.equal(r.filtered.window.qty, active(d).screen.focus.current.qty);
  assert.ok(r.filtered.sample.withoutTop < r.filtered.sample.pnl);
});

test("停牌、涨停和零手订单不计盈利，筛选拒绝与买单未成交分开", () => {
  const d = prices(13);
  const file = active(d, 7).checkpoint();
  quote(d, 9, 10, 10, { status: "up_locked", upper: 10 });
  const report = active(d).follow(file);
  assert.deepEqual(report.filtered.missed, { up_locked: 1, limit: 1 });
  assert.equal(report.filtered.entries.failed, 2);
  assert.equal(report.filtered.entries.submitted, 4);
  assert.equal(report.filtered.entries.pending, 1);
  assert.equal(report.filtered.sample.n, 1);
  const stopped = prices(10);
  quote(stopped, 9, 10, 10, { status: "suspended", volume: 0 });
  const noFill = active(stopped).follow(file);
  assert.deepEqual(noFill.filtered.missed, { suspended: 1 });
  assert.equal(noFill.filtered.sample.n, 0);
  const tiny = active(d, 7, rule, { capital: 100 }).checkpoint();
  const zero = active(d).follow(tiny).base;
  assert.ok(zero.entries.tooSmall > 0);
  assert.equal(zero.entries.submitted, 0);
  assert.equal(zero.entries.failed, 0);
  const strict = active(d, 7, { minimum: 20 }).checkpoint();
  const other = active(d).follow(strict);
  assert.equal(other.filtered.entries.submitted, 0);
  assert.ok(other.tests.every((t) => t.fails.includes("minimum")));
});

test("不同的现用成本和筛选不改冻结文件的判断，复核不会替换活动账户", () => {
  const d = prices(29);
  const file = active(d, 10).checkpoint();
  const changed = active(d, 28, { minimum: 18, entries: 1 }, { feeBps: 10, minimum: 4, interval: 4 });
  const original = changed.lab.result;
  const r = changed.follow(file);
  assert.equal(r.sameSettings, false);
  const ref = active(d).follow(file);
  assert.deepEqual(r.filtered, ref.filtered);
  assert.deepEqual(r.tests, ref.tests);
  assert.equal(original, changed.lab.result);
  assert.deepEqual(changed.lab.handle("screenDetail", changed.pick), changed.screen.focus);
  const html = screenView({
    screen: { ...changed.screen, follow: r },
    screenPane: "forward",
    screenFilter: "",
    screenSearch: "",
  });
  assert.match(html, /合成示例/);
  assert.match(html, /当前设置与原文件有差异/);
  assert.match(html, /冻结后新增的入场信号/);
  assert.match(html, /4 笔平仓/);
});

test("同一截止日具有相同冻结内容，未来价格变化只影响后来结果", () => {
  const a = prices(21),
    b = prices(21);
  quote(b, 12, 9.2);
  const file = active(a, 8).checkpoint();
  assert.deepEqual(file, active(b, 8).checkpoint());
  const ra = active(a).follow(file),
    rb = active(b).follow(file);
  assert.notEqual(ra.history, rb.history);
  assert.notEqual(ra.filtered.window.net, rb.filtered.window.net);
  assert.deepEqual(ra.tests[0], rb.tests[0]);
  assert.equal(active(b, 11).follow(file).end, b.calendar[11]);
});

test("原有价格、模拟标记、筛选或权益记录变化均须被发现", () => {
  const d = prices(21);
  const file = active(d, 8).checkpoint();
  const bad = prices(21);
  quote(bad, 0, 10.01);
  assert.throws(() => active(bad).follow(file), /数据、条件或回放/);
  const w = active(d);
  assert.throws(() => w.follow({ ...file, simulated: false }), /不完整/);
  assert.throws(() => w.follow({ ...file, rule: { ...file.rule, entries: 2 } }), /不完整/);
  const { id, ...body } = structuredClone(file);
  body.filtered.equity += 10;
  assert.throws(() => w.follow({ ...body, id: idFor(body) }), /数据、条件或回放/);
  assert.throws(() => w.follow({ ...file, future: "未知" }), /不支持字段/);
  assert.throws(() => active(d, 8).follow(file), /冻结日之后/);
  assert.throws(() => w.follow({}), /不完整/);
  assert.equal(w.follow(file).checkpoint.id, file.id);
});

test("跨期分红保留原账户权益，持仓不能按新开仓重新计入", () => {
  const d = prices(18);
  div(d, 9, 13, 0.2);
  const file = active(d, 9).checkpoint();
  const r = active(d).follow(file);
  assert.ok(r.filtered.window.income > 0);
  assert.equal(r.filtered.window.carried, 1);
  assert.ok(r.filtered.closed.every((t) => t.dividends === 0));
});

test("换标的、换筛选和盲复盘时不复用旧的筛选凭证", () => {
  const w = new Workspace();
  w.handle("start");
  const result = w.handle("screen", rule);
  const target = { key: result.key, code: result.focus.code };
  const file = w.handle("saveScreen", target);
  const other = result.rows.find((x) => x.code !== target.code && !x.skipped).code;
  assert.throws(() => w.handle("extendScreen", { ...target, code: other, file }), /选择冻结标的/);
  w.handle("screen", { minimum: 10 });
  assert.throws(() => w.handle("saveScreen", target), /已变化/);
  assert.throws(() => w.handle("extendScreen", { ...target, file }), /已变化/);
  w.handle("blind", { date: w.result.days[4].date });
  for (const method of ["saveScreen", "extendScreen"]) assert.throws(() => w.handle(method, target), /盲复盘/);
});
