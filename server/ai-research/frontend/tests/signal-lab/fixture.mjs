import assert from "node:assert/strict";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { template } from "../../assets/signal-lab/engine/templates.js";
import { normalize, tape } from "../../assets/signal-lab/engine/data.js";
import { evaluate } from "../../assets/signal-lab/engine/formulas.js";
import { model, signals, settings } from "../../assets/signal-lab/engine/policy.js";
import { cutAt, DAY } from "../../assets/signal-lab/engine/common.js";

export const code = "000X";
export function make(n = 15, input = {}) {
  const calendar = Array.from({ length: n }, (_, j) =>
    new Date(Date.UTC(2023, 0, 2) + j * DAY).toISOString().slice(0, 10),
  );
  const bars = calendar.map((date, i) => ({
    code,
    date,
    open: 10,
    high: 10,
    low: 10,
    close: 10,
    volume: 50000,
    status: "normal",
    revision: 1,
    published_at: cutAt(date, "15:01"),
    available_at: cutAt(date, "16:00"),
    upper: 12,
    lower: 8,
  }));
  return {
    format: "lab-data/1",
    source: "Synthetic",
    price: "raw",
    simulated: true,
    instruments: [{ code, name: "Test", tick: 0.001, lot: 100 }],
    calendar,
    bars,
    dividends: [],
    factors: [],
    ...input,
  };
}
export function quote(d, i, op, cl = op, extra = {}) {
  Object.assign(
    d.bars[i],
    { open: op, close: cl, low: Math.min(op, cl), high: Math.max(op, cl), upper: 1000, lower: 0.001 },
    extra,
  );
}
export function div(d, i = 2, paid = 4, cash = 0.2) {
  const stamp = cutAt(d.calendar[i - 1], "13:00");
  d.dividends.push({
    id: "d" + i,
    code,
    record_date: d.calendar[i],
    ex_date: d.calendar[i + 1],
    pay_date: d.calendar[paid],
    cash,
    published_at: stamp,
    available_at: stamp,
  });
}
export function strategy(s = {}, groups = {}, indicators = []) {
  const policy = template("momentum").policy;
  policy.indicators = indicators;
  policy.parameters = {};
  policy.layers.entry.rules = [{ left: "close", op: "gt", right: 0 }];
  for (const [k, g] of Object.entries(groups))
    if (Array.isArray(g)) policy.layers[k].rules = g;
    else policy.layers[k] = g;
  return {
    code,
    settings: {
      ...settings({ capital: 10000, minimum: 0, feeBps: 0, slipTicks: 0, limitPct: 0, interval: 1, hold: 2 }),
      ...s,
    },
    policy,
  };
}
export function frame(raw, req = strategy()) {
  const t = tape(normalize(raw), code, req.settings.clock, req.end);
  const p = model(req.policy, t.names);
  const { metrics } = evaluate(t, p);
  return { t, p, metrics, states: signals(t, metrics, p) };
}
export const replay = (data, req = strategy()) => new Laboratory(data).run(req);
export const cond = (left, op, right, days = 1, weight = 1) => ({ left, op, right, days, weight });
export const approx = (a, b) => assert.ok(Math.abs(a - b) < 0.000001, a + " != " + b);
