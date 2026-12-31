import test from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { tableCSV } from "../../assets/signal-lab/engine/csv.js";
import { cutAt } from "../../assets/signal-lab/engine/common.js";
import { make, code, div, strategy, quote } from "./fixture.mjs";

function loaded(raw, request = strategy()) {
  const w = new Workspace();
  w.handle("preview", raw);
  w.handle("accept");
  w.handle("run", request);
  return w;
}
function addition(w, data) {
  const end = w.lab.info.to;
  const extra = {
    calendar: data.calendar.filter((d) => d > end),
    bars: data.bars.filter((r) => r.date > end),
    dividends: data.dividends.filter((r) => r.record_date > end),
    factors: data.factors.filter((r) => r.available_at.slice(0, 10) > end),
  };
  const files = Object.fromEntries(Object.keys(extra).map((k) => [k, tableCSV(extra, k)]));
  return { format: "append", base: w.lab.info.dataId, files, confirmed: true };
}
function pair(n) {
  const d = make(n);
  for (let i = 2; i < n; i += 2) quote(d, i, 10.5);
  d.instruments.push({ ...d.instruments[0], code: "0099", name: "Alias" });
  d.bars.push(...d.bars.map((r) => ({ ...r, code: "0099" })));
  return d;
}

test("多标的追加与一次导入一致，旧区间和成本固定，预览不会替换原账户", () => {
  const raw = pair(24),
    first = pair(12);
  const req = { ...strategy({ feeBps: 5, slipTicks: 1 }), start: raw.calendar[1] };
  div(raw, 19, 23);
  const w = loaded(first, req),
    before = structuredClone(w.result);
  const scan = w.handle("screen", { minimum: 4, entries: 3 });
  const checkpoint = w.handle("savePool", { key: scan.key });
  const val = w.handle("preview", addition(w, raw));
  assert.deepEqual(val.change, {
    oldEnd: raw.calendar[11],
    first: raw.calendar[12],
    last: raw.calendar[23],
    days: 12,
    instruments: 2,
    bars: 24,
    dividends: 1,
    factors: 0,
    code,
    start: req.start,
  });
  assert.deepEqual(w.result, before);
  assert.ok(val.sample.length === 4 && val.sample.every((x) => x.date > before.to));
  assert.equal(w.handle("snapshot").calendar.length, 12);
  const { result, info } = w.handle("accept", { extended: val.info.dataId });
  const ref = new Laboratory(raw);
  assert.deepEqual(result, ref.run(req));
  assert.deepEqual(info, ref.info);
  assert.deepEqual(result.days.slice(0, before.days.length), before.days);
  const { key } = w.handle("screen", { minimum: 12, entries: 8 });
  const continued = w.handle("extendPool", { key, file: checkpoint });
  assert.equal(continued.primary.window.sessions, 12);
  assert.deepEqual(continued.checkpoint, checkpoint);
  assert.throws(() => w.handle("accept", { extended: val.info.dataId }), /先预览/);
});

test("冻结日前的待执行委托、除息和应收分红不会因追加而丢失", () => {
  const full = make(23);
  div(full, 11, 17);
  for (const n of [1, 10, 12, 15, 18, 20, 21]) {
    const d = make(n);
    if (n >= 12) d.dividends = structuredClone(full.dividends);
    const req = strategy({ hold: 19 });
    const w = loaded(d, req);
    const before = structuredClone(w.result);
    if ([1, 20, 21].includes(n)) {
      const ticket = before.orders.at(-1);
      assert.equal(ticket.status, "pending");
      assert.equal(ticket.side, n === 20 ? "sell" : "buy");
    }
    const v = w.handle("preview", addition(w, full));
    const { result } = w.handle("accept", { extended: v.info.dataId });
    assert.deepEqual(result, new Laboratory(full).run(req));
    assert.deepEqual(result.days.slice(0, n), before.days);
    if ([1, 20, 21].includes(n)) assert.equal(result.orders[before.orders.at(-1).id - 1].status, "filled");
    assert.equal(result.events.filter((r) => r.type === "pay").length, 1);
  }
});

test("旧观察日的指标要按首次可用时点归属，不能覆盖原决策", () => {
  const old = make(12),
    data = make(18);
  const w = loaded(old);
  data.factors = [
    {
      code: "*",
      name: "sample",
      date: data.calendar[5],
      value: 3,
      revision: 1,
      published_at: cutAt(data.calendar[7], "12:00"),
      available_at: cutAt(data.calendar[14], "13:00"),
    },
  ];
  const input = addition(w, data),
    before = w.result.stamp;
  const v = w.handle("preview", input);
  assert.equal(v.change.factors, 1);
  const { result } = w.handle("accept", { extended: v.info.dataId });
  assert.deepEqual(result, new Laboratory(data).run(strategy()));
  assert.equal(w.lab.run({ ...strategy(), end: old.calendar.at(-1) }).stamp.history, before.history);
});

test("重复、回填、换成员、少一天报价、旧分红、未确认、跨时区和已截止的标的都保留原账户", () => {
  const w = loaded(pair(12)),
    full = pair(18),
    before = structuredClone(w.result);
  const current = w.lab,
    last = w.lab.info.to;
  const input = addition(w, full),
    change = (files) => ({ ...input, files: { ...input.files, ...files } });
  const gap = structuredClone(full);
  gap.bars.pop();
  const other = structuredClone(full);
  other.bars.at(-1).code = "EVIL";
  div(full, 12, 15);
  for (const [value, why] of [
    [{ ...input, confirmed: false }, /确认来源/],
    [{ ...input, base: "old" }, /核对当前数据/],
    [change({ calendar: "date\n" }), /提供独立/],
    [change({ calendar: "date\n" + last }), /只能包含/],
    [change({ calendar: input.files.calendar + full.calendar.at(-1) + "\n" }), /重复日期/],
    [change({ instruments: tableCSV(full, "instruments") }), /不支持字段/],
    [addition(w, gap), /缺少交易日日线/],
    [addition(w, other), /不在标的清单/],
    [change({ bars: tableCSV(full, "bars") }), /历史日线/],
    [addition(w, full), /原截止日/],
    [
      change({
        factors: "name,date,value,published_at,available_at\nsample,2023-01-05,1,2023-01-07 16:00,2023-01-13T12:00:00Z",
      }),
      /原截止日/,
    ],
  ]) {
    assert.throws(() => w.handle("preview", value), why);
    assert.equal(w.lab, current);
    assert.deepEqual(w.result, before);
    assert.throws(() => w.handle("accept"), /请先预览/);
  }
  const old = pair(12);
  old.instruments[0].end = old.calendar.at(-2);
  old.bars = old.bars.filter((b) => b.code !== code || b.date < last);
  const closed = loaded(old);
  assert.throws(() => closed.handle("preview", addition(closed, pair(20))), /最后一个交易日/);
});

test("撤销、换方案、错误确认和盲复盘不能接受过期的预览", () => {
  const w = loaded(make(10)),
    before = w.result;
  const input = addition(w, make(16));
  const v = w.handle("preview", input);
  assert.throws(() => w.handle("accept", { extended: "mismatch" }), /重新核对/);
  assert.equal(w.result, before);
  w.handle("discard");
  assert.throws(() => w.handle("accept", { extended: v.info.dataId }), /请先预览/);
  w.handle("preview", input);
  const changed = w.handle("run", strategy({ hold: 7 }));
  assert.throws(() => w.handle("accept", { extended: v.info.dataId }), /重新核对/);
  assert.equal(w.result, changed);
  w.handle("blind", { date: w.result.days[6].date });
  assert.throws(() => w.handle("preview", input), /盲复盘/);
  assert.throws(() => w.handle("accept", { extended: v.info.dataId }), /盲复盘/);
});
