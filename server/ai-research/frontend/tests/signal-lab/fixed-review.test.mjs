import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, strategy, div } from "./fixture.mjs";
import { cutAt } from "../../assets/signal-lab/engine/common.js";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { fixedReview } from "../../assets/signal-lab/engine/fixed-review.js";
import { fixedCSV, fixedSpec, fixedView } from "../../assets/signal-lab/ui/fixed-review.js";
import { walkCSV } from "../../assets/signal-lab/ui/comparisons.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";

function sample() {
  const data = make(79);
  for (const [i] of data.calendar.entries()) quote(data, i, 10 + (i % 10) * 0.48);
  return data;
}

const gate = { train: 21, test: 9, min: 1, lower: 0, drawdown: 100, models: [strategy({ hold: 3 })] };

function run(data, base, config = gate) {
  const ws = new Workspace();
  ws.stage(data);
  ws.load(false);
  const result = ws.handle("run", base);
  const walk = ws.handle("walk", config);
  const args = { walk, runId: result.stamp.runId };
  const old = JSON.stringify(walk),
    previous = walkCSV({ walk, result });
  const report = ws.handle("walk-fixed", structuredClone(args));
  assert.equal(JSON.stringify(walk), old);
  assert.equal(walkCSV({ walk, result }), previous);
  assert.equal(ws.result, result);
  return { ws, args, result, walk, fixed: { report, origin: walk } };
}

const diff = (x, y) => (Math.round(x * 1e6) - Math.round(y * 1e6)) / 1e6;

test("固定和扩展训练下双侧逐段重开，区分原规则留用、另选和训练未通过", () => {
  for (const mode of ["rolling", "expanding"]) {
    for (const hold of [2, 6, 30]) {
      const data = sample();
      const s = run(data, strategy({ hold }), { ...gate, mode });
      const report = s.fixed.report;
      const lab = new Laboratory(data);
      const [header, ...lines] = csvRows(fixedCSV(s));
      assert.equal(report.rows.length, 6);
      assert.equal(s.walk.unused, 4);
      assert.equal(lines.length, 6);
      assert.equal(report.switched.n, hold === 6 ? 0 : 6);
      assert.equal(report.gated.n, hold === 30 ? (mode === "rolling" ? 6 : 3) : 0);
      assert.equal(report.both.n + report.gated.n, report.switched.n);
      for (const [i, r] of report.rows.entries()) {
        const a = fixedSpec(s, "picked~" + i),
          b = fixedSpec(s, "fixed~" + i);
        assert.equal(a.continuous, false);
        assert.equal(b.continuous, false);
        assert.equal(b.request.settings.hold, hold);
        assert.equal(b.request.start, a.request.start);
        assert.equal(b.request.end, a.request.end);
        assert.equal(b.request.start, data.calendar[21 + i * 9]);
        const left = lab.run(a.request).stats,
          right = lab.run(b.request).stats;
        assert.equal(left.returnPct, r.selected.returnPct);
        assert.equal(right.returnPct, r.fixed.returnPct);
        assert.equal(r.gap, diff(left.returnPct, right.returnPct));
        assert.equal(r.drawdownGap, diff(left.drawdown, right.drawdown));
        assert.equal(lines[i][header.indexOf("净收益差(百分点)")], String(r.gap));
        assert.equal(lines[i][header.indexOf("固定成交笔数")], String(right.filled));
        assert.equal(lines[i].length, header.length);
        if (!r.changed) assert.equal(r.gap, 0);
      }
      if (hold === 6) assert.equal(report.switched.average, null);
    }
  }
});

test("无入选和无行情的检验都留空，现金账户零收益仍可计入，含息账户能按原日历复算", () => {
  const none = run(sample(), strategy(), { ...gate, min: 200 });
  assert.equal(none.fixed.report.all.n, 0);
  assert.equal(none.fixed.report.all.average, null);
  assert.equal(fixedView(none), "");
  const d = sample();
  for (const bar of d.bars.slice(21, 30)) bar.available_at = cutAt(bar.date, "20:00");
  div(d, 36, 40);
  const s = run(d, strategy({ interval: 20, offset: 11 }));
  const report = s.fixed.report;
  assert.equal(report.rows[0].skip, "检验期无可用日线");
  assert.equal(report.rows[0].fixed, null);
  assert.equal(report.rows[0].gap, null);
  const [cols, line] = csvRows(fixedCSV(s));
  assert.equal(line[cols.indexOf("净收益差(百分点)")], "");
  assert.throws(() => fixedSpec(s, "fixed~0"), /未进行检验/);
  assert.ok(report.all.n > 0);
  for (const r of report.rows.filter((r) => !r.skip)) {
    assert.equal(r.fixed.filled, 0);
    assert.equal(r.fixed.returnPct, 0);
    assert.equal(r.gap, r.selected.returnPct);
    assert.equal(r.selected.returnPct, s.ws.lab.run(fixedSpec(s, "picked~" + r.index).request).stats.returnPct);
  }
});

test("不把前推后的拒绝和震荡带回训练；报价、手续费及复核节奏按已锁定规则还原", () => {
  const data = sample();
  const req = strategy({ hold: 30, minimum: 3.05, slipTicks: 2, feeBps: 0.2, interval: 3, offset: 1 });
  const a = run(data, req);
  const noisy = structuredClone(data);
  quote(noisy, 22, 45, 38);
  const b = run(noisy, req);
  assert.deepEqual(a.walk.windows[0].scores, b.walk.windows[0].scores);
  assert.equal(a.walk.windows[0].selected, b.walk.windows[0].selected);
  assert.notEqual(a.fixed.report.rows[0].gap, b.fixed.report.rows[0].gap);
  assert.ok(a.fixed.report.rows.some((r) => r.fixed?.filled));
  assert.ok(a.fixed.report.rows.some((r) => r.drawdownGap !== 0));
});

test("拒绝旧研究、日期错位、缺账、盲复盘及草稿导出，同名候选按编号区分并转义", () => {
  const base = strategy(),
    model = strategy({ hold: 3 });
  base.policy.name = model.policy.name = "=重复<img src=x>";
  const s = run(sample(), base, { ...gate, models: [model] });
  const html = fixedView(s);
  assert.ok(!html.includes("<img"));
  assert.match(html, /2 · =重复&lt;img/);
  const [cols, line] = csvRows(fixedCSV(s));
  assert.match(line[cols.indexOf("固定规则")], /^'=/);
  for (const edit of [
    (args) => {
      args.runId = "other";
    },
    (args) => {
      args.walk.models[0].settings.minimum = 99;
    },
    (args) => {
      args.walk.windows[0].testUntil = args.walk.windows[1].testUntil;
    },
    (args) => {
      args.walk.windows[0].outcome = null;
    },
    (args) => {
      args.walk.windows[0].scores[1].failed = ["未通过"];
    },
  ]) {
    const copy = structuredClone(s.args);
    edit(copy);
    assert.throws(() => s.ws.handle("walk-fixed", copy));
  }
  for (const next of [{ dirty: true }, { blind: true }, { walk: structuredClone(s.walk) }]) {
    assert.throws(() => fixedCSV({ ...s, ...next }));
    assert.throws(() => fixedSpec({ ...s, ...next }, "fixed~1"));
    assert.doesNotMatch(fixedView({ ...s, ...next }), /固定对照 CSV/);
  }
  s.ws.handle("blind", { date: s.result.days[32].date });
  assert.throws(() => s.ws.handle("walk-fixed", s.args), /结束盲复盘/);
});

test("不复用更早的成绩、被修改的检验收益或另一次同参数运行的前推", () => {
  const s = run(sample(), strategy());
  const changed = structuredClone(s.args);
  changed.walk.windows[0].outcome.returnPct += 120;
  assert.throws(() => s.ws.handle("walk-fixed", changed), /本轮计算不符/);
  assert.deepEqual(s.ws.handle("walk-fixed", s.args), s.fixed.report);
  const walk = s.ws.handle("walk", { ...gate, min: 2 });
  assert.throws(() => s.ws.handle("walk-fixed", s.args), /本轮计算不符/);
  const same = s.ws.handle("run", s.result.request);
  assert.equal(same.stamp.runId, s.args.runId);
  assert.throws(() => s.ws.handle("walk-fixed", { ...s.args, walk }), /本轮计算不符/);
});

test("逐段差额按六位单位累加，均值只除一次，保持极小的正负方向", () => {
  const s = run(sample(), strategy());
  const walk = structuredClone(s.walk);
  const values = [0.1, 0.2, -0.3, -0.000001, 0.000002, -0.000001];
  const simulate = () =>
    fixedReview({ quick: () => ({ stats: { returnPct: 0, drawdown: 0, sessionCount: 9, filled: 0 } }) }, s.result, {
      walk,
      runId: s.args.runId,
    });
  walk.windows.forEach((w, i) => {
    w.outcome.returnPct = values[i];
  });
  const flat = simulate().switched;
  assert.equal(flat.average, 0);
  assert.deepEqual([flat.ahead, flat.behind, flat.tied], [3, 3, 0]);
  walk.windows[0].outcome.returnPct = 1.100001;
  assert.equal(simulate().switched.average, 1000001 / 6000000);
});
