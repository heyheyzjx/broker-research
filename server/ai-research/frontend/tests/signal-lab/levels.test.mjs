import { test } from "node:test";
import { cutAt } from "../../assets/signal-lab/engine/common.js";
import assert from "node:assert/strict";
import { levels } from "../../assets/signal-lab/engine/levels.js";
import { cohorts } from "../../assets/signal-lab/engine/cohorts.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { levelCSV, levelView } from "../../assets/signal-lab/ui/levels.js";
import { make, quote, div, replay, strategy } from "./fixture.mjs";

const short = { metric: "close", lookback: 20, horizon: 1 };
function constant(n = 50) {
  const data = make(n);
  return replay(data);
}
function state(result) {
  return { result, levels: { ...short, phase: 0, signal: "any", year: "", filter: "all" }, page: 0 };
}
function lines(s, detail) {
  const [fields, ...values] = csvRows(levelCSV(s, detail));
  return values.map((row) => {
    assert.equal(row.length, fields.length);
    return Object.fromEntries(row.map((v, i) => [fields[i], v]));
  });
}

test("固定回看长度与区间边界，剔除当日，并列只算半份，不按结果重排", () => {
  for (const [value, less, same, pct, level] of [
    [0, 0, 0, 0, 0],
    [4.5, 4, 0, 20, 1],
    [8.5, 8, 0, 40, 2],
    [12.5, 12, 0, 60, 3],
    [16.5, 16, 0, 80, 4],
    [20, 19, 1, 97.5, 4],
    [21, 20, 0, 100, 4],
  ]) {
    const run = constant();
    for (let i = 0; i < 20; i++) run.days[i].values.close = i + 1;
    run.days[20].values.close = value;
    const before = JSON.stringify(run);
    const { rows } = levels(run, short),
      point = rows[20];
    assert.deepEqual([point.less, point.same, point.percentile, point.level], [less, same, pct, level]);
    assert.equal(point.priorTo, run.days[19].date);
    assert.equal(rows[19].status, "early");
    assert.equal(rows[19].percentile, null);
    assert.equal(rows.at(-1).status, "immature");
    assert.equal(JSON.stringify(run), before);
  }
  const { overall, rows } = levels(constant(), short);
  assert.equal(rows.at(-1).percentile, 50);
  assert.equal(overall.diff, null);
  assert.deepEqual(
    overall.groups.map((g) => g.n),
    [0, 0, 29, 0, 0],
  );
  assert.equal(overall.groups[2].up, 0);
  assert.equal(overall.groups[0].up, null);
});

test("停牌、缺行情与缺读数占日历位置，恰好八成有效仍可用，不向前借样本", () => {
  const r = constant();
  r.days[9].status = "suspended";
  r.days[10].status = "unavailable";
  r.days[12].values.close = null;
  r.days[13].values.close = Number.NaN;
  const c = levels(r, short);
  assert.deepEqual([c.rows[25].status, c.rows[25].count, c.rows[25].percentile], ["mature", 16, 50]);
  r.days[14].values.close = Infinity;
  r.days[31].values.close = null;
  const { rows } = levels(r, short);
  assert.equal(rows[25].count, 15);
  assert.equal(rows[25].priorFrom, r.days[5].date);
  assert.equal(rows[25].status, "sparse");
  assert.equal(rows[25].level, null);
  assert.equal(rows[30].status, "mature");
  assert.equal(rows[31].status, "noValue");
  assert.equal(rows[31].less, null);
  assert.equal(rows[31].move, null);
});

test("日历先确定再选信号与读数，非复核日参与历史。同一截止日前的分位不受未来修订影响", () => {
  const data = make(160);
  for (let i = 0; i < data.calendar.length; i++) quote(data, i, 9 + (i % 21) / 10);
  div(data, 32, 39);
  const req = strategy({ interval: 3, offset: 1 });
  const full = replay(data, req);
  const result = levels(full, { ...short, horizon: 10 });
  assert.equal(result.rows[7].count, 20);
  for (let phase = 1; phase <= 4; phase++) {
    const fixed = levels(full, { ...short, horizon: 10, phase });
    assert.deepEqual(
      fixed.rows,
      result.rows.filter((r) => r.phase === phase),
    );
  }
  for (const stop of [19, 20, 60, 130]) {
    const early = replay(data, { ...req, end: data.calendar[stop] });
    const past = levels(early, { ...short, horizon: 10 });
    const known = ({ date, count, less, same, value, priorTo, percentile, level }) => [
      date,
      count,
      less,
      same,
      value,
      priorTo,
      percentile,
      level,
    ];
    assert.deepEqual(past.rows.map(known), result.rows.slice(0, past.rows.length).map(known));
    for (const [i, row] of past.rows.entries()) if (row.status === "mature") assert.deepEqual(row, result.rows[i]);
  }
  const sub = replay(data, { ...req, start: data.calendar[40] });
  assert.ok(sub.preheat >= 40);
  assert.equal(levels(sub, short).rows[0].count, 1);
});

test("补发与更正在可见时才进入当日读数，不重写分层的历史参照", () => {
  const data = make(45);
  const request = strategy({}, {}, [{ name: "avg", formula: "ma(close,3)" }]);
  const options = { ...short, metric: "avg" };
  const baseline = levels(replay(data, request), options);
  const revised = {
    ...data.bars[28],
    high: 11,
    close: 11,
    revision: 2,
    published_at: cutAt(data.calendar[29], "10:00"),
    available_at: cutAt(data.calendar[30], "12:00"),
  };
  data.bars.push(revised);
  const { rows } = levels(replay(data, request), options);
  for (let i = 0; i < 30; i++) assert.deepEqual(rows[i], baseline.rows[i]);
  assert.deepEqual([rows[30].less, rows[30].same, rows[30].percentile], [20, 0, 100]);
  assert.deepEqual([rows[31].less, rows[31].same, rows[31].percentile], [0, 19, 47.5]);
  data.bars[28].available_at = cutAt(data.calendar[29], "08:00");
  const delayed = levels(replay(data, request), options).rows;
  assert.equal(delayed[28].status, "unknown");
  assert.equal(delayed[30].count, 19);
  assert.equal(delayed[30].priorFrom, data.calendar[10]);
});

test("分层样本可逐行对账，年度两端空缺留空，不把无收益当亏损", () => {
  const r = constant(410);
  for (const [i, d] of r.days.entries()) {
    d.values.close = 10 + Math.sin(i / 6);
    if (i % 2) {
      d.checks.entry.pass = false;
      d.rejection = "entry";
      d.qualified = false;
    }
  }
  r.days[87].checks.confirm.pass = null;
  r.days[89].canBuy = false;
  r.days[91].close = null;
  r.days[326].values.close = null;
  const grid = cohorts(r, { horizon: 1 });
  const report = levels(r, short);
  assert.equal(report.rows[87].status, "unknown");
  assert.equal(report.rows[88].status, "blocked");
  assert.equal(report.rows[90].status, "missing");
  for (const [i, x] of report.rows.entries()) if (x.status === "mature") assert.equal(x.move, grid.rows[i].move);
  const off = levels(r, { ...short, signal: "off" });
  const on = levels(r, { ...short, signal: "on" });
  assert.equal(report.overall.usable, off.overall.usable + on.overall.usable);
  assert.ok(off.rows.every((x) => x.bucket === "off" || x.move === null));
  assert.equal(report.years.length, 2);
  assert.equal(report.comparable, 2);
  assert.equal(report.positive, 0);
  assert.equal(report.overall.diff, 0);
  for (const period of [report.overall, ...report.years]) {
    assert.equal(period.total, period.usable + Object.values(period.counts).reduce((a, b) => a + b, 0));
  }
});

test("导出整组摘要和全部匹配页，保留计算分位所需的数值，禁止盲复盘或未重算导出", () => {
  const s = state(constant());
  s.page = 1;
  s.levels.filter = "tier2";
  const detail = lines(s, true);
  assert.equal(detail.length, 29);
  assert.ok(detail.every((x) => x["等于当日"] === "20" && x["低于当日"] === "0" && x["历史分位(%)"] === "50"));
  assert.ok(lines(s, false).every((x) => x["高低差(百分点)"] === "" && x["复核日数"] === "50"));
  s.levels.filter = "skipped";
  assert.ok(lines(s, true).every((x) => x["标的涨跌(%)"] === ""));
  s.result.labels.close = "=SUM(7)<img src=x>";
  assert.ok(lines(s, false)[0]["指标名称"].startsWith("'="));
  assert.doesNotMatch(levelView(s), /<img/);
  assert.throws(() => levelView({ ...s, blind: true }), /盲复盘/);
  for (const detail of [true, false]) {
    assert.throws(() => levelCSV({ ...s, blind: true }, detail), /盲复盘/);
    assert.throws(() => levelCSV({ ...s, dirty: true }, detail), /回测/);
  }
  for (const cfg of [{ metric: "constructor" }, { phase: 6 }, { lookback: 13 }, { signal: "buy" }, { horizon: 8 }]) {
    assert.throws(() => levels(s.result, { ...short, ...cfg }));
  }
});
