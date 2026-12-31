import test from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { limits, defaults } from "../../assets/signal-lab/engine/screen.js";
import { make, strategy, quote, code, div } from "./fixture.mjs";
import { cutAt } from "../../assets/signal-lab/engine/common.js";
import { demonstration } from "../../assets/signal-lab/engine/demo.js";
import { template } from "../../assets/signal-lab/engine/templates.js";
import { screenView, screenCSV, screenSettings } from "../../assets/signal-lab/ui/screen.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";

function gains(n) {
  const data = make(n);
  for (let i = 2; i < n; i += 2) quote(data, i, 10.2);
  return data;
}
function workspace(data, cfg = {}, extra = {}) {
  const w = new Workspace();
  w.handle("preview", data);
  w.handle("accept");
  w.handle("run", { ...strategy({ hold: 1, ...cfg }), ...extra });
  return w;
}
const rule = { minimum: 4, entries: 1 };
const scan = (data, opts = rule, cfg = {}) => workspace(data, cfg).handle("screen", opts).focus;

test("相邻门槛单独重跑撮合，逐项核对首次分歧和账户，不改变原筛选及冻结", () => {
  const w = workspace(gains(41));
  const scan = w.handle("closingScreen", rule);
  const current = { key: scan.key, code: scan.focus.code };
  const snapshot = w.handle("saveScreen", current);
  const progress = [];
  const trial = w.handle("screenNeighbors", current, (n, total) => progress.push([n, total]));
  assert.equal(trial.rows.length, 9); // minimum and entries are at their lower bounds
  assert.deepEqual(progress, trial.rows.map((_, i) => [i + 1, 9]));
  assert.equal(trial.rows[0].field, null);
  assert.ok(trial.rows.some((r) => r.first));
  assert.ok(trial.rows.some((r) => r.field && !r.first));
  const independent = workspace(gains(41));
  for (const r of trial.rows) {
    const limits = r.field ? { ...scan.rule, [r.field]: r.value } : scan.rule;
    const other = independent.handle("closingScreen", limits).focus;
    const before = scan.focus.decisions;
    const first = before.find((d, i) => Boolean(d.fails.length) !== Boolean(other.decisions[i]?.fails.length));
    const p = other.filtered;
    assert.deepEqual(r, {
      field: r.field, value: r.value, first: first?.date ?? null,
      tested: other.tested, passed: other.passed, status: other.current.status,
      entries: p.n + Number(p.qty > 0), closed: p.n, wins: p.wins, winRate: p.winRate, interval: p.interval,
      returnPct: p.returnPct, drawdown: p.drawdown,
    });
  }
  assert.deepEqual(w.handle("saveScreen", current), snapshot);
  assert.deepEqual(w.handle("closingDetail", current), scan.focus);
  assert.throws(() => w.handle("screenNeighbors", { ...current, rule }));
  assert.throws(() => w.handle("screenNeighbors", { ...current, code: "OTHER" }));
  const upper = w.handle("closingScreen", { minimum: 20, floor: 95, rate: 100, drawdown: 100, entries: 24 });
  assert.throws(() => w.handle("screenNeighbors", current));
  const edge = w.handle("screenNeighbors", { ...current, key: upper.key });
  assert.equal(edge.rows.length, 6);
  assert.ok(edge.rows.slice(1).every((r) => r.value === upper.rule[r.field] - 1));
});

test("门槛对照只按需计算，零平仓的胜率留空，旧标的、旧设置和盲复盘都不得导出", () => {
  const w = workspace(gains(5));
  const screen = w.handle("closingScreen", {});
  const s = { result: w.full, info: w.lab.info, view: "screen", screen };
  assert.throws(() => screenCSV(s, "neighbors"));
  const report = w.handle("screenNeighbors", { key: screen.key, code: screen.focus.code });
  screen.focus.neighbors = report;
  const [header, ...rows] = csvRows(screenCSV(s, "neighbors"), "门槛敏感性");
  assert.equal(rows.length, 11);
  assert.equal(rows[0][header.indexOf("调整项")], "当前设置");
  for (const row of rows) {
    assert.equal(row.length, header.length);
    assert.equal(row[header.indexOf("标的")], screen.focus.code);
    assert.equal(row[header.indexOf("扣费后胜率%")], "");
    assert.equal(row[header.indexOf("95%下限%")], "");
    assert.equal(row[header.indexOf("平仓笔数")], "0");
  }
  for (const invalid of [{ blind: true }, { dirty: true }, { view: "replay" }]) {
    assert.throws(() => screenCSV({ ...s, ...invalid }, "neighbors"));
  }
  for (const mismatch of [{ code: "OTHER" }, { key: "old" }]) {
    screen.focus.neighbors = { ...report, ...mismatch };
    assert.throws(() => screenCSV(s, "neighbors"));
  }
});

test("原策略平仓按买入信号日逐笔对照，重复触发、未成交和未平仓不冒充交易", () => {
  const d = gains(17);
  quote(d, 12, 9.9);
  quote(d, 14, 10);
  quote(d, 16, 10);
  const w = workspace(d);
  const before = w.handle("screen", rule);
  const s = { result: w.full, info: w.lab.info, view: "screen", screen: w.handle("closingScreen", rule) };
  const { entryReview: review, decisions } = s.screen.focus;
  assert.equal(review.deals.length, 7);
  assert.equal(review.unmatched, decisions.length - 7);
  assert.deepEqual(review.sections.map((r) => [r.group, r.n, r.wins, r.flat, r.losses, r.pnl, r.withoutTop]), [
    ["allowed", 1, 1, 0, 0, 200, 0],
    ["rejected", 2, 0, 1, 1, -100, -100],
    ["early", 4, 4, 0, 0, 800, 600],
    ["absent", 0, 0, 0, 0, 0, 0],
  ]);
  assert.deepEqual(decisions, before.focus.decisions);
  assert.deepEqual(w.handle("screen", rule), before);
  assert.equal(before.focus.entryReview, undefined);
  assert.match(screenView({ ...s, screenPane: "compare" }), /原策略后来盈利 0 笔、持平 1 笔、亏损 1 笔/);
  s.screen.rows[0].name = "=formula";
  const [head, ...rows] = csvRows(screenCSV(s, "entries"), "逐笔对照");
  assert.equal(rows.length, w.full.trades.length);
  for (const [i, t] of w.full.trades.entries()) {
    const row = rows[i];
    assert.equal(row.length, head.length);
    assert.equal(row[head.indexOf("名称")], "'=formula");
    assert.equal(row[head.indexOf("原策略买入信号日")], t.signal);
    assert.equal(row[head.indexOf("原策略买入日")], t.entry);
    assert.equal(row[head.indexOf("原策略卖出日")], t.exit);
    assert.equal(Number(row[head.indexOf("原策略净盈亏")]), t.pnl);
    assert.equal(decisions[review.deals[i].index].date, t.signal);
  }
  assert.equal(rows[0][head.indexOf("原策略平仓样本")], "0");
  assert.equal(rows[4][head.indexOf("信号日判断")], "放行");
  assert.throws(() => screenCSV({ ...s, blind: true }, "entries"));
  assert.throws(() => screenCSV({ ...s, dirty: true }, "entries"));
});

test("筛选账户未判断的平仓保留空白，互换标的、换参数和盲复盘不沿用旧账", () => {
  const w = new Workspace();
  w.handle("start");
  w.handle("run", { ...template("momentum"), code: "SAMPLE-1" });
  const screen = w.handle("closingScreen");
  const query = { key: screen.key, code: screen.focus.code };
  assert.deepEqual(w.handle("closingDetail", query), screen.focus);
  assert.equal(w.handle("closingDetail", { ...query, code: "SAMPLE-2" }).code, "SAMPLE-2");
  const { deals, unmatched } = screen.focus.entryReview;
  const absent = deals.filter((r) => r.index === null);
  assert.ok(absent.length && absent.every((r) => r.group === "absent"));
  assert.equal(unmatched + deals.length - absent.length, screen.focus.tested);
  const s = { screen, result: w.full, info: w.lab.info, view: "screen" };
  assert.match(screenView({ ...s, screenPane: "compare" }), /原策略后来盈利 12 笔、持平 0 笔、亏损 4 笔/);
  const [head, ...rows] = csvRows(screenCSV(s, "entries"), "逐笔对照");
  const missed = rows.filter((r) => r[head.indexOf("信号日判断")] === "当日未判断");
  assert.equal(missed.length, absent.length);
  assert.ok(missed.every((r) => r.slice(head.indexOf("筛选账户买单结果")).every((v) => v === "")));
  w.handle("blind", { date: w.full.days[8].date });
  assert.throws(() => w.handle("closingDetail", query), /盲复盘/);
  w.handle("back");
  w.handle("closingScreen", rule);
  assert.throws(() => w.handle("closingDetail", query), /变化/);
  const early = workspace(make(2));
  const result = early.handle("closingScreen", rule);
  assert.deepEqual(result.focus.entryReview.deals, []);
  assert.throws(() => screenCSV({ ...s, screen: result }, "entries"), /没有可对照/);
});

test("上日对照保留昨日入场或退出判断，开盘回报、顺延与开仓额度按当日入账", () => {
  const data = gains(14);
  div(data, 9, 11, 0.1);
  quote(data, 10, 10.2, 10.2, { status: "down_locked", lower: 10.2 });
  const w = workspace(data);
  let prior;
  for (const [i, end] of data.calendar.entries()) {
    w.handle("run", { ...strategy({ hold: 1 }), end });
    const { rows, key } = w.handle("closingScreen", rule);
    const { change, ...now } = rows[0];
    const reference = w.handle("screen", rule);
    assert.equal(key, reference.key);
    assert.deepEqual(now, reference.rows[0]);
    if (!i) assert.equal(change, null);
    else {
      assert.deepEqual(change.prior, prior.latest);
      assert.equal(change.status, prior.current.status);
      assert.equal(change.qty, prior.current.qty);
      assert.equal(change.qualified, prior.current.qualified);
      assert.equal(!!change.execution, !!prior.current.pending);
    }
    if (i === 8) {
      assert.equal(change.changed, true);
      assert.equal(change.criteria, true);
      assert.equal(change.execution, null);
      assert.equal(now.current.status, "buy");
    }
    if (i === 9) {
      assert.equal(change.status, "buy");
      assert.equal(change.execution.price, 10);
      assert.equal(change.prior.entries, 0);
      assert.equal(now.latest.entries, 1);
      assert.equal(now.current.status, "sell");
    }
    if (i === 10) {
      assert.equal(change.status, "sell");
      assert.equal(now.current.status, "sell");
      assert.equal(change.execution.status, "down_locked");
      assert.equal(change.changed, true);
      assert.equal(now.current.reason, "retry");
      assert.equal(change.execution.price, undefined);
    }
    prior = now;
  }
});

test("收盘对照表区分首日、未纳入、未成交和新委托，导出不受文本筛选影响", () => {
  const w = workspace(gains(10));
  const s = { result: w.full, info: w.lab.info, view: "screen", screen: w.handle("closingScreen", rule), screenSearch: "无" };
  s.screen.rows.push({ code: "WAIT", name: "=1+2", skipped: "无历史" });
  const [head, first, skipped] = csvRows(screenCSV(s, "changes"), "收盘对照");
  assert.equal(first.length, head.length);
  assert.equal(skipped.length, head.length);
  assert.equal(skipped[head.indexOf("名称")], "'=1+2");
  assert.equal(skipped[head.indexOf("较上日有变化")], "");
  assert.equal(first[head.indexOf("上日状态")], "复核入场");
  assert.equal(first[head.indexOf("本日状态")], "复核退出");
  assert.equal(first[head.indexOf("模拟成交价")], "10");
  for (const flag of ["blind", "dirty"]) assert.throws(() => screenCSV({ ...s, [flag]: true }, "changes"));
  const day = workspace(make(1));
  const one = { ...s, result: day.full, info: day.lab.info, screen: day.handle("closingScreen", rule) };
  assert.equal(csvRows(screenCSV(one, "changes"), "首日")[1][head.indexOf("备注")], "无上个交易日");
});

test("筛选只用信号日已平仓样本，次日成交，平仓前的浮盈不补入胜率", () => {
  const d = gains(9);
  const start = scan(d);
  assert.equal(start.latest.n, 4);
  assert.equal(start.latest.wins, 4);
  assert.equal(start.latest.lastExit, d.calendar[8]);
  assert.equal(start.filtered.n, 0);
  assert.equal(start.filtered.winRate, null);
  assert.equal(start.current.status, "buy");
  assert.equal(start.current.pending.status, "pending");
  assert.equal(start.current.pending.qty, 900);
  assert.equal(start.current.pending.execution, null);
  assert.equal(start.current.pending.signal, d.calendar[8]);
  assert.equal(start.latest.entries, 0);
  assert.deepEqual(
    start.decisions.slice(0, 8).map((x) => x.n),
    [0, 0, 1, 1, 2, 2, 3, 3],
  );
  const next = scan(gains(10));
  assert.equal(next.current.status, "sell");
  assert.equal(next.latest.entries, 1);
  assert.ok(next.latest.fails.includes("entries"));
  assert.equal(next.current.pending.side, "sell");
  assert.equal(next.orders[0].status, "filled");
  assert.equal(next.filtered.winRate, null);
  const closed = scan(gains(11));
  assert.equal(closed.filtered.n, 1);
  assert.equal(closed.trades[0].pnl, 180);
  assert.equal(closed.filtered.equity, 10180);
  assert.equal(closed.current.reason, "screened");
  assert.equal(closed.decisions.at(-1).entries, 1);
});

test("按真实开仓计频次，滚动 252 日到边界放行，未成交不占额度", () => {
  const d = gains(264);
  const r = scan(d);
  assert.deepEqual(
    r.orders.filter((o) => o.side === "buy").map((o) => d.calendar.indexOf(o.execution)),
    [9, 261],
  );
  assert.equal(r.decisions.find((x) => x.date === d.calendar[259]).entries, 1);
  assert.equal(r.decisions.find((x) => x.date === d.calendar[260]).entries, 0);
  const missed = gains(10);
  quote(missed, 9, 11.5);
  const q = scan(missed);
  assert.equal(q.orders[0].status, "limit");
  assert.equal(q.latest.entries, 0);
  assert.equal(q.current.pending.side, "buy");
  assert.equal(q.filtered.unfilled, 1);
  assert.equal(q.filtered.filled, 0);
  assert.equal(q.decisions.at(-2).execution, missed.calendar[9]);
  const tiny = scan(gains(12), rule, { capital: 100 });
  assert.equal(tiny.filtered.filled, 0);
  assert.equal(tiny.latest.n, 0);
  assert.equal(tiny.latest.winRate, null);
  assert.equal(tiny.latest.interval, null);
});

test("盈利次数多但单笔亏损大、依赖唯一大单、区间下限不足，均不能放行", () => {
  const d = gains(9);
  quote(d, 8, 8);
  const risk = scan(d, { ...rule, drawdown: 10 });
  assert.equal(risk.latest.winRate, 75);
  assert.ok(risk.latest.pnl < 0);
  assert.deepEqual(risk.latest.fails, ["floor", "profit", "drawdown"]);
  assert.equal(risk.current.reason, "screened");
  const q = gains(9);
  quote(q, 8, 9.5);
  const few = scan(q, { ...rule, floor: 0 });
  assert.ok(few.latest.pnl > 0 && few.latest.withoutTop < 0);
  assert.deepEqual(few.latest.fails, ["profit"]);
  const one = scan(gains(9), { ...rule, floor: 52 });
  assert.equal(one.latest.winRate, 100);
  assert.deepEqual(one.latest.fails, ["floor"]);
  const cost = scan(gains(10), rule, { minimum: 110 });
  assert.equal(cost.latest.wins, 0);
  assert.equal(cost.passed, 0);
  const flat = scan(make(9));
  assert.equal(flat.latest.winRate, 0);
  assert.equal(flat.latest.wins, 0);
  assert.equal(flat.latest.withoutTop, 0);
});

test("决策对未来修改不敏感，最多读最近二十笔，成交状态在事后另列", () => {
  const before = gains(49);
  const after = gains(87);
  for (let i = 49; i < after.calendar.length; i++) quote(after, i, 10 - 0.01 * i);
  const a = scan(before, { ...rule, entries: 24 });
  const b = scan(after, { ...rule, entries: 24 });
  assert.equal(a.sample.length, 20);
  assert.equal(a.latest.n, 20);
  assert.equal(a.sample[0].id, 5);
  const evidence = ({ status, execution, ...x }) => x;
  assert.deepEqual(b.decisions.slice(0, a.decisions.length).map(evidence), a.decisions.map(evidence));
  assert.deepEqual(b.curve.slice(0, before.calendar.length), a.curve);
  const q = workspace(after, {}, { end: before.calendar.at(-1) }).handle("screen", { ...rule, entries: 24 });
  assert.deepEqual(q.focus, a);
  assert.equal(q.focus.tail.filtered.from, before.calendar[32]);
  assert.equal(q.focus.tail.filtered.opening, a.curve[31][1] * 100 + 10000);
});

test("分红、真实交易成本和遭遇跌停的退出沿用撮合账户，开仓名额不能拦截卖单", () => {
  const d = gains(12);
  div(d, 9, 11, 0.1);
  quote(d, 10, 10.2, 10.2, { status: "down_locked", lower: 10.2 });
  const r = scan(d, rule, { minimum: 2 });
  assert.deepEqual(
    r.orders.map((x) => x.status),
    ["filled", "down_locked", "filled"],
  );
  assert.equal(r.trades.length, 1);
  assert.equal(r.trades[0].reason, "hold");
  assert.equal(r.trades[0].dividends, 90);
  assert.equal(r.trades[0].commission, 4);
  assert.equal(r.trades[0].pnl, 86);
  assert.equal(r.filtered.realized, 86);
  assert.equal(r.filtered.equity, 10086);
});

test("同池同日复算，缺区间、停牌、延迟数据各有原因，单只复核不串用账户", () => {
  const d = gains(9);
  for (const id of ["OLD", "LATE", "HALT", "FULL"]) {
    d.instruments.push({ ...d.instruments[0], code: id, name: id, ...(id === "OLD" ? { end: d.calendar[7] } : {}) });
    for (const b of d.bars.slice(0, id === "OLD" ? 8 : 9)) {
      const bar = { ...b, code: id };
      if (bar.date === d.calendar[8]) {
        if (id === "HALT") {
          bar.status = "suspended";
          bar.volume = 0;
        }
        if (id === "LATE") bar.available_at = cutAt(bar.date, "21:00");
      }
      d.bars.push(bar);
    }
  }
  const w = workspace(d);
  const previous = structuredClone(w.result);
  const progress = [];
  const a = w.handle("screen", rule, (now, total) => progress.push([now, total]));
  const get = (id) => a.rows.find((x) => x.code === id);
  assert.deepEqual(progress.at(-1), [5, 5]);
  assert.match(get("OLD").skipped, /区间/);
  assert.equal(get("HALT").current.status, "missing");
  assert.equal(get("LATE").current.status, "missing");
  assert.equal(get("LATE").current.close, null);
  assert.equal(get("FULL").current.status, "buy");
  const detail = w.handle("screenDetail", { key: a.key, code: "FULL" });
  assert.deepEqual(detail.decisions, a.focus.decisions);
  assert.equal(detail.code, "FULL");
  assert.deepEqual(w.result, previous);
  assert.throws(() => w.handle("screenDetail", { key: a.key, code: "OLD" }), /变化/);
  assert.throws(() => w.handle("screenDetail", { key: a.key, code, orders: [] }), /字段/);
  w.handle("screen", { minimum: 7 });
  assert.throws(() => w.handle("screenDetail", { key: a.key, code }), /变化/);
  w.handle("blind", { date: d.calendar[6] });
  assert.throws(() => w.handle("screen", rule), /盲复盘/);
  assert.throws(() => w.handle("screenDetail", { key: a.key, code }), /盲复盘/);
  w.handle("back");
  const b = w.handle("screen", rule);
  w.handle("run", w.result.request);
  assert.throws(() => w.handle("screenDetail", { key: b.key, code }), /变化/);
});

test("校验门槛并拒绝伪造内容，不在短区间强算后段收益", () => {
  assert.deepEqual(limits(), defaults);
  assert.equal(limits({ minimum: "8" }).minimum, 8);
  for (const bad of [
    { minimum: 3 },
    { minimum: 21 },
    { floor: -1 },
    { rate: 49 },
    { rate: NaN },
    { entries: 25 },
    { drawdown: 0 },
    { drawdown: 1.1 },
    { entries: "" },
    { future: true },
    null,
    [],
    { minimum: null },
  ]) {
    assert.throws(() => limits(bad));
  }
  const r = scan(make(1));
  assert.equal(r.tail, null);
  assert.equal(r.current.status, "wait");
  assert.equal(r.latest.n, 0);
});

test("当时证据独立于事后成交，跨行文本不会变成标签或表格公式，未运行和盲复盘均不能导出", () => {
  const w = new Workspace();
  const s = { ...w.handle("start"), view: "screen", screenPane: "proof", screenLog: "all", screen: w.handle("screen") };
  const { rows, focus } = s.screen;
  assert.equal(focus.filtered.winRate, null);
  rows[0].name = '=1+3,<img src="x">';
  rows.push({ code: "SHORT", name: "无行情", skipped: "<short>" });
  const view = screenView(s);
  assert.doesNotMatch(view, /<img|<short>/);
  assert.match(view, /&lt;img/);
  assert.match(view, /原策略近 12 笔/);
  assert.doesNotMatch(view, /undefined|NaN/);
  assert.doesNotMatch(screenSettings(), /undefined|NaN/);
  s.screenPane = "compare";
  assert.match(screenView(s), /暂无平仓/);
  s.screenPane = "log";
  assert.ok(!screenView(s).includes("undefined"));
  const [head, ...pool] = csvRows(screenCSV(s, "pool"), "观察池");
  assert.equal(pool.length, 4);
  assert.ok(pool.every((r) => r.length === head.length));
  assert.equal(pool[0][head.indexOf("名称")], "'" + rows[0].name);
  assert.equal(pool[0][head.indexOf("筛选后胜率%")], "");
  assert.equal(pool.at(-1)[head.indexOf("当前状态")], "未纳入");
  const [cols, ...items] = csvRows(screenCSV(s, "log"), "明细");
  assert.equal(items.length, focus.tested);
  assert.equal(items.filter((r) => r[cols.indexOf("入场判断")] === "通过").length, focus.passed);
  assert.ok(items.every((r) => r.length === cols.length && r[0] === s.screen.key));
  for (const flag of ["dirty", "blind"]) {
    assert.throws(() => screenCSV({ ...s, [flag]: true }, "pool"));
    assert.doesNotMatch(screenView({ ...s, [flag]: true }), /原策略近/);
  }
  assert.throws(() => screenCSV(s, "unknown"));
});

test("持仓遇停牌时，交易仓位不覆盖行情状态，参考价不冒充收盘价", () => {
  const d = demonstration();
  const bar = d.bars.findLast((b) => b.code === "SAMPLE-1");
  Object.assign(bar, { status: "suspended", volume: 0, open: bar.close, high: bar.close, low: bar.close });
  const w = new Workspace();
  w.handle("preview", d);
  const s = { ...w.handle("accept"), view: "screen", screenPane: "proof", screen: w.handle("screen") };
  assert.ok(s.screen.focus.current.qty > 0);
  assert.equal(s.screen.focus.current.reason, "occupied");
  assert.match(screenView(s), /今日停牌，仍有.+份模拟持仓/);
  assert.match(screenView(s), /停牌参考价/);
  assert.match(screenCSV(s, "pool"), /今日停牌，仍有/);
});
