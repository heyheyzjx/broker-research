import test from "node:test";
import assert from "node:assert/strict";
import { make, quote } from "./fixture.mjs";
import { Workspace } from "../../assets/signal-lab/engine/service.js";
import {
  createModule,
  createRecipe,
} from "../../assets/signal-lab/engine/modules.js";
import {
  marketHistory,
  reader,
} from "../../assets/signal-lab/engine/market-history.js";
import { cutAt } from "../../assets/signal-lab/engine/common.js";

function sample() {
  const d = make(30, { simulated: false });
  d.instruments = ["甲", "乙"].map((sector, i) => ({
    code: "56000" + i,
    sector,
    name: "虚构" + i,
    venue: "SH",
    tick: 0.001,
    lot: 100,
  }));
  const base = d.bars;
  d.bars = d.instruments.flatMap(({ code }, k) =>
    base.map((row, i) => {
      const x = { bars: [{ ...row, code }] };
      const v = i < 5 ? 10 : k === 0 ? 11 : i < 10 ? 10 : 11.5;
      quote(x, 0, v);
      return x.bars[0];
    }),
  );
  return d;
}
function run(d, opts = {}, history = null, cooldown = 0, end = 29) {
  const w = new Workspace();
  w.handle("preview", d);
  w.handle("accept");
  const recipe = {
    ...createRecipe("blank"),
    name: "样本",
    interval: 5,
    hold: 25,
    cooldown,
    items: [
      {
        ...createModule("momentum"),
        params: { window: 2 },
        right: -50,
        layer: "entry",
      },
    ],
  };
  return w.handle("rotate", {
    start: d.calendar[0],
    end: d.calendar[end],
    recipe,
    history,
    options: { confirmed: true, window: 5, ...opts },
  });
}
const pmi = (date, available = cutAt(date, "17:00")) => ({
  kind: "pmi",
  date,
  available,
  revision: 1,
  pmi: 51,
  source: "模拟",
  url: "",
});
const market = (date, patch = {}) => ({
  kind: "market",
  date,
  available: cutAt(date, "17:40"),
  revision: 1,
  trend: 1,
  erp: 4,
  expected: 2,
  industries: [
    { name: "甲", code: "01", excess: 5, trend: 1 },
    { name: "乙", code: "02", excess: 10, trend: 2 },
  ],
  ...patch,
});
const archive = (...rows) => ({ format: "etf-market/1", rows });
test("卖出前不重复占用资金，冷却结束按当时排名补选，买入再等一日", () => {
  const d = sample(),
    c = d.calendar;
  const x = run(d, {}, null, 1);
  assert.deepEqual(
    x.book.orders
      .slice(0, 3)
      .map((o) => [o.signal, o.execution, o.code, o.side]),
    [
      [c[5], c[6], "560000", "buy"],
      [c[10], c[11], "560000", "sell"],
      [c[12], c[13], "560001", "buy"],
    ],
  );
  assert.equal(x.book.days[11].qty, 0);
  assert.equal(x.book.days[12].qty, 0);
  assert.equal(x.book.days[13].held, "560001");
  assert.ok(x.reviews.some((x) => x.recheck));
  assert.equal(run(d, { lead: 20 }).book.orders.length, 1);
  // Candidate fails at recheck. A stale buy must not execute.
  quote(d, 30 + 12, 9);
  assert.equal(run(d, {}, null, 1).book.orders.length, 2);
});
test("暂停卖出会顺延，到期仍为在途，不提前借用现金", () => {
  const d = sample();
  d.bars[11].status = "suspended";
  d.bars[11].volume = 0;
  const x = run(d);
  assert.equal(x.book.orders[1].status, "suspended");
  assert.equal(x.book.orders[2].side, "sell");
  assert.equal(x.book.orders[3].execution, d.calendar[13]);
  const y = run(d, {}, null, 0, 11);
  assert.equal(y.book.orders.at(-1).status, "pending");
  assert.equal(y.stats.n, 0);
  assert.equal(y.book.days.at(-1).held, "560000");
});
test("上市标的必须确认，行业覆盖不足不能轮动，同分按稳定次序选取", () => {
  const d = sample();
  assert.throws(() => run(d, { confirmed: false }), /核实/);
  assert.throws(() => run(d, { window: 0 }), /窗口/);
  for (let i = 0; i < 30; i++)
    d.bars[30 + i] = { ...d.bars[i], code: "560001" };
  const orders = run(d).book.orders;
  d.instruments.reverse();
  d.bars.reverse();
  assert.deepEqual(run(d).book.orders, orders);
  d.instruments[0].sector = d.instruments[1].sector;
  assert.throws(() => run(d), /至少需要两个/);
});
test("时钟之后的修订不得改写早期行业选择，观察日失效不可续期", () => {
  const d = sample(),
    c = d.calendar;
  const first = market(c[5]),
    rev = market(c[5], {
      revision: 2,
      available: cutAt(c[5], "18:01"),
      erp: 0,
      trend: -1,
    });
  const history = archive(first, rev);
  const read = reader(marketHistory(history), "18:00");
  assert.equal(read(c[5]).state, "进攻");
  assert.equal(read(c[6]).state, "待核");
  assert.equal(read(c[15]).market.revision, 2);
  assert.equal(read(c[16]).market, null);
  const x = run(d, { mode: "market" }, history);
  assert.equal(x.book.orders[0].code, "560001");
  assert.equal(x.book.orders[0].signal, c[5]);
  assert.deepEqual(
    x.book.days.slice(0, 6),
    run(d, { mode: "market" }, archive(first)).book.days.slice(0, 6),
  );
  const noVote = archive(market(c[5], { expected: 3 }));
  assert.equal(run(d, { mode: "market" }, noVote).book.orders.length, 0);
  noVote.rows.push(pmi(c[4]));
  assert.equal(run(d, { mode: "market" }, noVote).book.orders.length, 1);
});
test("确认防守时才按设置卖出，合成演示与主站快照不能混用", () => {
  const d = sample(),
    c = d.calendar;
  const data = archive(
    market(c[5]),
    market(c[10], { erp: 1, trend: -1, industries: [], expected: 0 }),
    {
      ...pmi(c[10]),
      pmi: 48,
    },
  );
  assert.equal(
    run(d, { mode: "market", defend: true }, data).book.orders[1].signal,
    c[10],
  );
  assert.equal(
    run(d, { mode: "market", defend: false }, data).book.orders.length,
    1,
  );
  d.simulated = true;
  assert.throws(() => run(d, { mode: "market" }, data), /混用/);
});
test("拒绝观测文件中的未来日期、重复行业、异站地址及重复版本", () => {
  const date = "2026-11-30",
    p = pmi(date),
    q = market(date);
  for (const file of [
    archive(p, p),
    archive({ ...p, url: "https://example.invalid" }),
    archive({ ...p, date: "2027-01-01" }),
    archive({ ...q, industries: [q.industries[0], q.industries[0]] }),
    archive({ ...q, erp: Infinity }),
  ])
    assert.throws(() => marketHistory(file));
});

test("中证与申万观测分开选择，同一行业代码和名称不能虚增可比家数", () => {
  const d = sample(),
    date = d.calendar[5];
  const csi = market(date, {
    kind: "csi",
    source: "模拟",
    industries: [
      { name: "甲", code: "01", source: "模拟", excess: 12, trend: 1 },
      { name: "乙", code: "02", source: "模拟", excess: 5, trend: 2 },
    ],
  });
  const history = archive(market(date), csi);
  assert.equal(run(d, { mode: "csi" }, history).book.orders[0].code, "560000");
  assert.equal(
    run(d, { mode: "market" }, history).book.orders[0].code,
    "560001",
  );
  d.instruments[0].sector = "02";
  const x = run(d, { mode: "csi" }, history);
  assert.equal(x.book.orders.length, 0);
  assert.equal(x.reviews[1].rows.length, 1);
  assert.equal(x.reviews[1].rows[0].count, 2);
});

function basket() {
  const d = sample();
  for (const [id, sector] of [
    [2, "丙"],
    [3, "丁"],
  ]) {
    const code = "56000" + id;
    d.instruments.push({ ...d.instruments[0], code, sector });
    d.bars.push(
      ...d.bars.slice(0, 30).map((row, i) => {
        const x = { bars: [{ ...row, code }] };
        quote(
          x,
          0,
          i < 5 ? 10 : i < 10 ? (id === 2 ? 10.5 : 10) : id === 2 ? 10.5 : 12,
        );
        return x.bars[0];
      }),
    );
  }
  return d;
}

test("多行业组合分仓结算，调仓前不占用未释放的资金，成交受阻不传染另一仓", () => {
  const d = basket();
  d.bars[11].status = "suspended";
  d.bars[11].volume = 0;
  const x = run(d, { slots: 2 }, null, 1);
  const { orders, ledger, days } = x.book;
  assert.deepEqual(
    orders.slice(0, 2).map((o) => o.code),
    ["560000", "560002"],
  );
  assert.equal(
    orders[0].budget + orders[1].budget,
    (x.settings.capital * x.settings.allocation) / 100,
  );
  assert.equal(days[11].held, "560000");
  assert.equal(days[12].held, "");
  assert.equal(
    orders.filter((o) => o.side === "sell" && o.status === "filled").length,
    2,
  );
  assert.equal(days[13].held, "560003");
  assert.equal(new Set(days[14].held.split(" / ")).size, 2);
  for (const day of days) {
    assert.ok(day.cash >= 0);
    assert.ok(
      Math.abs(day.equity - day.market - day.cash - day.receivable) < 0.005,
    );
    assert.ok(
      Math.abs(
        day.equity -
          ledger
            .filter((r) => r.date === day.date)
            .reduce((n, r) => n + r.equity, 0),
      ) < 0.005,
    );
  }
  assert.throws(() => run(d, { slots: 6 }), /仓位/);
});

test("行业不足时留现金，同业只选一只，换仓须超过领先线", () => {
  const d = basket();
  d.instruments[2].sector = "甲";
  const x = run(d, { slots: 3 });
  assert.equal(x.book.days[6].held, "560000");
  assert.equal(x.book.ledger.length, 90);
  assert.equal(x.book.days[11].held.split(" / ").length, 3);
  assert.equal(run(basket(), { slots: 2, lead: 30 }).book.orders.length, 2);
  assert.deepEqual(run(d, { slots: 1 }), run(d));
});

test("一个仓位主动退出时，剩余挑战者仍能换出另一弱行业", () => {
  const d = basket();
  const w = new Workspace();
  const recipe = {
    ...createRecipe("blank"),
    name: "样本",
    interval: 5,
    hold: 25,
    cooldown: 0,
    items: [
      {
        ...createModule("momentum"),
        layer: "entry",
        params: { window: 2 },
        right: -50,
      },
      {
        ...createModule("momentum"),
        layer: "exit",
        params: { window: 2 },
        op: "lt",
        right: -2,
      },
    ],
  };
  quote(d, 10, 10);
  w.handle("preview", d);
  w.handle("accept");
  const x = w.handle("rotate", {
    start: d.calendar[0],
    end: d.calendar.at(-1),
    recipe,
    history: null,
    options: { confirmed: true, window: 5, slots: 2 },
  });
  assert.deepEqual(
    x.book.orders
      .filter((o) => o.signal === d.calendar[10])
      .map((o) => o.reason)
      .sort(),
    ["exit", "rotate"],
  );
});
