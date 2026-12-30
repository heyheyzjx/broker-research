import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, cond, replay, strategy } from "./fixture.mjs";
import { episodes } from "../../assets/signal-lab/engine/episodes.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { episodeSelection, episodesCSV } from "../../assets/signal-lab/ui/episodes.js";
import { cohortView } from "../../assets/signal-lab/ui/cohorts.js";
import { runCSV } from "../../assets/signal-lab/ui/trigger-runs.js";

const state = (result, filter = "all") => ({
  result,
  view: "study",
  tab: "cohorts",
  page: 0,
  cohort: { mode: "all", horizon: 20, phase: 2 },
  runs: { kind: "first", episodes: { filter, selected: "" } },
});
function lines(s) {
  const [head, ...rows] = csvRows(episodesCSV(s));
  return rows.map((row) => {
    assert.equal(row.length, head.length);
    return Object.fromEntries(head.map((key, i) => [key, row[i]]));
  });
}

test("可见段按复核判断切分。次日成交可在段外，已有持仓和卖单不算本段新买入", () => {
  const data = make(12);
  for (const i of [1, 3, 6, 9]) quote(data, i, 9);
  quote(data, 5, 10, 10, { volume: 0, status: "suspended" });
  const r = replay(data, strategy({ hold: 3 }, { entry: [cond("close", "gt", 9)] }));
  const before = structuredClone(r);
  const s = state(r);
  const { report: t, groups: g } = episodeSelection(s);
  assert.deepEqual([t.triggers, t.confirmed, t.startHeld, t.traded, t.pending, t.fills], [7, 4, 2, 2, 1, 2]);
  assert.deepEqual(
    g.map((x) => [x.boundary, x.rows.length, x.fills]),
    [
      ["off", 1, 1],
      ["off", 1, 0],
      ["unknown", 1, 0],
      ["off", 2, 1],
      ["end", 2, 0],
    ],
  );
  assert.equal(g[0].firstBuy.order.execution, g[0].following);
  assert.equal(g[0].prior, null);
  assert.equal(g[1].rows[0].stage, "occupied");
  assert.equal(g[2].rows[0].order.status, "suspended");
  assert.equal(g[2].following, data.calendar[5]);
  assert.equal(g[4].following, null);
  assert.equal(g[4].rows.at(-1).stage, "pending");
  assert.deepEqual(episodeSelection(state(r, "none")).groups, [g[1], g[2]]);
  assert.deepEqual(episodeSelection(state(r, "pending")).groups, [g[4]]);
  assert.deepEqual(episodeSelection(state(r, "held")).groups, [g[1], g[4]]);
  assert.deepEqual(episodeSelection(state(r, "uncertain")).groups, [g[0]]);
  assert.ok(lines(s).every((x) => x["取样范围"] === "完整复核序列"));
  assert.deepEqual(r, before);
});

test("一段内的未成交、重复买入、冷却、尚未平仓和期末委托能逐笔回查", () => {
  const data = make(8);
  quote(data, 1, 11);
  const s = state(replay(data, strategy({ hold: 1, cooldown: 1 })), "multiple");
  const {
    report: t,
    groups: [g],
  } = episodeSelection(s);
  assert.deepEqual([t.fills, t.multiple, t.delayed, t.traded, t.pending, g.occupied], [2, 1, 1, 1, 1, 2]);
  assert.deepEqual(
    g.rows.map((x) => x.stage),
    ["failed", "closed", "occupied", "cooldown", "closed", "occupied", "cooldown", "pending"],
  );
  assert.equal(g.firstBuy.date, data.calendar[1]);
  const rows = lines(s);
  assert.equal(rows[0]["卖出成交日"], "");
  assert.equal(rows[0]["已平仓盈亏(元)"], "");
  assert.equal(rows[1]["已平仓盈亏(元)"], "0");
  assert.equal(rows[2]["买单编号"], "");
  assert.equal(rows[3]["成交去向"], "冷却期");
  assert.equal(rows[7]["执行日"], "");
  assert.ok(rows.every((x) => x["段内买入成交笔数"] === "2" && x["段内待执行买单"] === "1"));
  const open = state(replay(make(3), strategy({ hold: 5 })));
  assert.equal(lines(open)[0]["成交去向"], "持仓未平");
  assert.equal(lines(open)[0]["已平仓盈亏(元)"], "");
  const small = episodes(replay(data, strategy({ allocation: 1 })));
  assert.equal(small.fills, 0);
  assert.ok(small.groups[0].rows.every((r) => r.stage === "small"));
});

test("起点、观察天数和页面不改变真实买入。按所有委托独立核数，无法判断后重新标记起点", () => {
  for (const interval of [1, 2, 5]) {
    const data = make(130);
    for (let i = 0; i < 130; i += 3) quote(data, i, 9);
    quote(data, 25, 10, 10, { volume: 0, status: "suspended" });
    const r = replay(data, strategy({ interval, hold: 3 }, { confirm: [cond("close", "gt", 9)] }));
    for (const mode of ["raw", "all"]) {
      const t = episodes(r, { mode, horizon: 1 });
      const z = episodes(r, { mode, horizon: 60, phase: 2 });
      assert.deepEqual(
        z.groups.map((g) => [g.start, g.end, g.fills]),
        t.groups.map((g) => [g.start, g.end, g.fills]),
      );
      const all = t.groups.flatMap((g) => g.rows);
      const actual = all.filter((x) => x.order?.status === "filled");
      assert.deepEqual(
        actual.map((x) => x.order.id),
        r.orders.filter((o) => o.side === "buy" && o.status === "filled").map((o) => o.id),
      );
      assert.equal(t.fills, actual.length);
      if (mode === "raw") {
        assert.ok(all.some((x) => x.stage === "filters"));
        assert.ok(t.groups.every((g) => !g.confirmed));
        if (interval === 1) assert.equal(t.groups[1].start, data.calendar[26]);
      }
      const s = state(r);
      s.cohort.mode = mode;
      s.page = 1;
      assert.equal(lines(s).length, all.length);
      if (t.groups.length > 12) {
        const group = t.groups[12];
        assert.ok(cohortView(s).includes(group.start));
        s.runs.episodes.selected = group.start;
        s.page = 0;
        assert.deepEqual(
          lines(s).map((x) => x["复核日"]),
          group.rows.map((x) => x.date),
        );
        assert.ok(lines(s).every((x) => x["导出范围"] === "本段"));
      }
    }
  }
});

test("拒绝过期触发段、错位订单、重复平仓、盲复盘和串页导出", () => {
  const s = state(replay(make(30)));
  for (const apply of [
    (c) => (c.blind = true),
    (c) => (c.balance = {}),
    (c) => (c.tab = "events"),
    (c) => (c.view = "review"),
    (c) => (c.runs.episodes = { filter: "__proto__" }),
    (c) => (c.runs.episodes.selected = "2000-01-01"),
    (c) => c.result.trades.push(c.result.trades[0]),
    (c) => (c.result.orders[0].signal = c.result.days[1].date),
    (c) => (c.result.orders[0].execution = null),
    (c) => (c.result.trades[0].exit = c.result.trades[0].entry),
  ]) {
    const other = structuredClone(s);
    apply(other);
    assert.throws(() => episodesCSV(other));
    assert.throws(() => cohortView(other));
  }
  assert.throws(() => runCSV(s, true));
  const idle = state(replay(make(20), strategy({}, { entry: [cond("close", "gt", 99)] })));
  assert.match(cohortView(idle), /没有匹配的触发段/);
  assert.throws(() => episodesCSV(idle));
});
