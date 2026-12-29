import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, strategy } from "./fixture.mjs";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { stability } from "../../assets/signal-lab/engine/stability.js";
import { stabilityCSV, stabilityView } from "../../assets/signal-lab/ui/stability.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";

function series(values) {
  const models = [{ policy: { name: "=组1 <img src=x>" } }, { policy: { name: "=组1 <img src=x>" } }];
  const windows = values.map((v, i) => {
    const skip = v == null,
      selected = v === null ? null : i % 2;
    return {
      scores: models.map((m, index) => ({
        name: m.policy.name,
        index,
        stats: { sessionCount: 25 },
        failed: v === null ? ["训练不足"] : [],
      })),
      from: "训练初",
      until: "训练末",
      testFrom: "开始" + i,
      testUntil: "结束" + i,
      selected,
      skipped: skip,
      skipReason: skip ? (v === null ? "训练期无合格候选" : "检验期无可用日线") : null,
      benchmark: v === undefined ? null : 2,
      sample: skip ? null : { triggered: i % 2 },
      outcome: skip ? null : { excess: v, benchmark: 2, returnPct: 2 + v, filled: i % 2, stale: i === 0 ? 1 : 0 },
    };
  });
  return { walk: { windows, models, mode: "rolling", train: 25, test: 5 }, result: { stamp: "test", code: "A01" } };
}

test("保留空仓和缺行情窗口，按实际检验计分。跳过与不足窗口都不作零超额", () => {
  const s = series([10, -2, null, -1, undefined]);
  const prior = structuredClone(s.walk);
  const { all, traded, idle, complete, sensitivity, rows, candidates } = stability(s.walk);
  assert.deepEqual(all, { n: 3, positive: 1, negative: 2, zero: 0, average: 7 / 3, median: -1, low: -2, high: 10 });
  assert.equal(traded.average, -1.5);
  assert.equal(idle.average, 10);
  assert.equal(complete.n, 2);
  assert.equal(sensitivity.low, -1.5);
  assert.equal(sensitivity.high, 4.5);
  assert.deepEqual(sensitivity.changed, [0]);
  assert.deepEqual(
    rows.map((r) => r.leaveOut),
    [-1.5, 4.5, null, 4, null],
  );
  assert.deepEqual(
    candidates.map((c) => [c.eligible, c.picked, c.tests.n, c.traded]),
    [
      [4, 2, 1, 0],
      [4, 2, 2, 2],
    ],
  );
  assert.deepEqual(s.walk, prior);
  assert.equal(candidates[0].id, candidates[1].id);
  assert.equal(rows.at(-1).skip, "检验期无可用日线");
  assert.match(stabilityView(s), /仅看有成交/);
});

test("真实零值与缺测分开，单段不能做剔除，六位超额相消后判为零", () => {
  for (const values of [[], [null, undefined]]) {
    const s = series(values),
      r = stability(s.walk);
    assert.equal(r.all.average, null);
    assert.equal(r.all.median, null);
    assert.equal(r.sensitivity, null);
    assert.equal(r.traded.n, 0);
    if (values.length) assert.match(stabilityView(s), /所有窗口均跳过/);
    else assert.equal(stabilityView(s), "");
  }
  const one = series([0, undefined]);
  const r = stability(one.walk);
  assert.equal(r.all.median, 0);
  assert.equal(r.all.zero, 1);
  assert.equal(r.traded.median, null);
  assert.equal(r.sensitivity, null);
  assert.equal(r.rows[0].changed, null);
  assert.match(stabilityView(one), /只有一段/);
  const tied = stability(series([0.1, 0.2, -0.3, 0]).walk);
  assert.equal(tied.all.average, 0);
  assert.equal(tied.all.median, 0.05);
  assert.deepEqual(tied.sensitivity.changed, [0, 1, 2]);
  assert.equal(tied.rows[3].leaveOut, 0);
  const tiny = stability(series([0.000001, 0, 0, 0, 0]).walk);
  assert.equal(tiny.all.average, 0.0000002);
  assert.equal(tiny.rows[0].changed, true);
  assert.equal(tiny.rows[0].leaveOut, 0);
});

test("逐段导出比对可见值，封闭盲复盘，转义重名候选，识别无效入选标识", () => {
  const s = series([5, null, -4, undefined]);
  const html = stabilityView(s);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
  assert.match(html, /1 · =组1/);
  assert.match(html, /2 · =组1/);
  const [headers, ...lines] = csvRows(stabilityCSV(s));
  const rows = lines.map((line) => Object.fromEntries(headers.map((k, j) => [k, line[j]])));
  assert.equal(rows.length, 4);
  assert.equal(rows[0]["入选策略"], "'=组1 <img src=x>");
  assert.equal(rows[0]["剔除本段后均值(百分点)"], "-4");
  assert.equal(rows[0]["方向变化"], "是");
  assert.equal(rows[1]["候选序号"], "");
  assert.equal(rows[1]["超额(百分点)"], "");
  assert.equal(rows[1]["持有%"], "2");
  assert.equal(rows[3]["候选序号"], "2");
  assert.equal(rows[3]["方向变化"], "");
  assert.equal(rows[3]["净收益%"], "");
  assert.equal(rows[3]["计入段数"], "2");
  assert.equal(stabilityView({ ...s, blind: true }), "");
  for (const stale of [{ blind: true }, { dirty: true }, { walk: null }, series([])])
    assert.throws(() => stabilityCSV({ ...s, ...stale }));
  s.walk.windows[0].selected = 99;
  assert.throws(() => stability(s.walk), /核对/);
});

test("两个前推模式下从独立账户逐窗还原，检验不改变训练成绩、尾段与候选的序号", () => {
  const input = make(79);
  for (const [i] of input.calendar.entries()) quote(input, i, 10 + (i % 10) * 0.48);
  const start = new Laboratory(input);
  const base = strategy();
  for (const mode of ["rolling", "expanding"]) {
    const w = start.walk(base, {
      mode,
      train: 21,
      test: 9,
      min: 1,
      lower: 0,
      drawdown: 100,
      models: [strategy({ hold: 3 })],
    });
    const copy = JSON.stringify(w),
      report = stability(w);
    assert.equal(report.rows.length, 6);
    assert.equal(w.unused, 4);
    assert.ok(report.all.n > 1);
    const [columns, ...lines] = csvRows(stabilityCSV({ walk: w, result: { code: "A", stamp: "B" } }));
    const values = new Map();
    for (const [j, window] of w.windows.entries()) {
      assert.equal(+lines[j][columns.indexOf("初始训练日数")], 21);
      assert.equal(+lines[j][columns.indexOf("本段训练日数")], mode === "rolling" ? 21 : 21 + j * 9);
      if (window.skipped) continue;
      const direct = start.run({ ...w.models[window.selected], start: window.testFrom, end: window.testUntil });
      values.set(j, direct.stats.excess);
      assert.equal(report.rows[j].excess, direct.stats.excess);
    }
    for (const row of report.rows) {
      if (!values.has(row.index)) continue;
      const rest = [...values.keys()].filter((j) => j !== row.index).map((j) => values.get(j));
      assert.ok(Math.abs(row.leaveOut - rest.reduce((a, b) => a + b, 0) / rest.length) < 1e-9);
    }
    assert.equal(JSON.stringify(w), copy);
  }
});
