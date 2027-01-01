import test from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { screenCSV } from "../../assets/signal-lab/ui/screen.js";
import { yearView } from "../../assets/signal-lab/ui/screen-compare.js";
import { make, quote, strategy } from "./fixture.mjs";

function run(n, fill = () => {}, terms = {}) {
  const bars = make(n);
  for (let i = 2; i < n; i += 2) quote(bars, i, 10.02);
  fill(bars);
  const w = new Workspace();
  w.handle("preview", bars);
  w.handle("accept");
  const result = w.handle("run", strategy({ hold: 1, ...terms }));
  const screen = w.handle("closingScreen", { minimum: 4, entries: 24 });
  const input = { key: screen.key, code: screen.focus.code };
  return { w, screen, result, input };
}

test("跨年成交继承上年份额，收益逐日计，胜率与整笔盈亏只归平仓年", () => {
  // The synthetic calendar includes weekends. Its last 2024 entry is still open on Dec 31.
  const { w, input, screen } = run(742, bars => quote(bars, 729, 10, 10.4), { feeBps: 1 });
  const freeze = w.handle("saveScreen", input);
  const { rows } = w.handle("screenYears", input);
  assert.deepEqual(rows.map(x => x.year), ["2023", "2024", "2025"]);
  assert.equal(rows.reduce((n, r) => n + r.sessions, 0), 742);
  assert.equal(rows[1].until, "2024-12-31");
  assert.ok(rows[1].base.qty > 0);
  assert.equal(rows[2].base.startQty, rows[1].base.qty);
  assert.equal(rows[2].base.crossed, 1);
  assert.ok(rows[2].base.floatingChange < 0);
  for (const key of ["filtered", "base"]) {
    const p = screen.focus[key];
    const sum = field => rows.reduce((n, x) => n + x[key][field], 0);
    assert.equal(sum("n"), p.n);
    assert.equal(sum("entries"), p.n + Number(p.qty > 0));
    assert.equal(sum("wins"), p.wins);
    for (const field of ["cost", "realized"]) assert.ok(Math.abs(sum(field) - p[field]) < 0.001);
    assert.ok(Math.abs(sum("pnl") - (p.equity - 10000)) < 0.001);
    for (const [i, r] of rows.entries()) {
      const item = r[key];
      assert.equal(item.opening, i ? rows[i-1][key].closing : 10000);
      assert.ok(Math.abs(item.pnl - item.realized - item.floatingChange) < 0.001);
    }
  }
  assert.deepEqual(w.handle("saveScreen", input), freeze);
});

test("不选亏损年作剔除目标，无平仓不填虚假胜率，单个盈利年剔除后仍无证据", () => {
  const empty = run(6);
  const none = empty.w.handle("screenYears", empty.input);
  assert.equal(none.removed, null);
  assert.equal(none.rows[0].filtered.winRate, null);
  assert.equal(none.rows[0].filtered.interval, null);
  const losses = run(11, bars => quote(bars, 10, 8));
  const failed = losses.w.handle("screenYears", losses.input);
  assert.ok(failed.rows[0].filtered.realized < 0);
  assert.equal(failed.removed, null);
  const single = run(15);
  const report = single.w.handle("screenYears", single.input);
  assert.equal(report.removed.year, "2023");
  assert.equal(report.removed.filtered.n, 0);
  assert.equal(report.removed.filtered.winRate, null);
});

test("只剔除低频账户平仓贡献最高的同一年，保留其他年份最初的交易和亏损", () => {
  // The rolling 252-session quota first permits a new round trip on May 30 in the second year.
  const { w, screen, input } = run(539, bars => quote(bars, 514, 9.3));
  const report = w.handle("screenYears", input);
  const { removed, rows } = report;
  assert.equal(removed.year, "2023");
  for (const key of ["filtered", "base"]) {
    const rest = removed[key];
    assert.equal(rest.n, screen.focus[key].n - rows[0][key].n);
    assert.equal(rest.n, rows[1][key].n);
    assert.equal(rest.realized, rows[1][key].realized);
    assert.deepEqual(rest.interval, rows[1][key].interval);
  }
  assert.ok(removed.filtered.realized < 0);
  assert.ok(screen.focus.filtered.realized > 0);
  assert.match(yearView(report), /其余平仓不再盈利/);
  assert.doesNotMatch(yearView(report), /&lt;span|NaN|is-marked/);
});

test("年度导出锁定同一筛选、同一标的并区分账户和统计范围", () => {
  const { w, screen, input } = run(18);
  const s = { screen, view: "screen", info: w.lab.info, result: w.full };
  const save = () => screenCSV(s, "years");
  assert.throws(save);
  const report = screen.focus.years = w.handle("screenYears", input);
  const [columns, ...rows] = csvRows(save(), "年度复核");
  assert.equal(rows.length, 4);
  assert.ok(rows.every(row => row.length === columns.length && row[0] === screen.key));
  const field = name => rows.map(r => r[columns.indexOf(name)]);
  assert.deepEqual(field("账户"), ["筛选后", "原策略", "筛选后", "原策略"]);
  assert.deepEqual(field("年度"), ["2023", "2023", "", ""]);
  assert.deepEqual(field("扣费后胜率%"), ["100", "100", "", ""]);
  for (const bad of [{ blind: true }, { dirty: true }, { view: "other" }, { screen: { ...screen, pooled: true } }])
    assert.throws(() => screenCSV({ ...s, ...bad }, "years"));
  for (const bad of [{ key: "stale" }, { code: "not-in-pool" }]) {
    screen.focus.years = { ...report, ...bad };
    assert.throws(save);
    assert.throws(() => w.handle("screenYears", { ...input, ...bad }));
  }
  w.handle("closingScreen", { minimum: 6 });
  assert.throws(() => w.handle("screenYears", input));
});
