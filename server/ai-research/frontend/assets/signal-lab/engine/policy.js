import { check, fields, choice, number, integer, flag, list, text, ident, decisionTime, own, round } from "./common.js?v=028d5d23d73b";
import { defineMetrics, inputs } from "./formulas.js?v=d7f3bc31021a";

export const layers = { regime: "市场条件", entry: "入场", confirm: "确认", veto: "风险否决", exit: "退出" };
export const layerKeys = Object.keys(layers);
export const modes = { all: "全部满足", any: "任一满足", score: "加权达标" };
export const ops = { gt: ">", gte: "≥", lt: "<", lte: "≤", eq: "=", up: "上穿", down: "下穿" };
export const defaults = {
  capital: 100000,
  allocation: 100,
  feeBps: 2.5,
  minimum: 5,
  slipTicks: 1,
  limitPct: 2,
  hold: 20,
  stop: 0,
  take: 0,
  trail: 0,
  cooldown: 0,
  interval: 5,
  offset: 0,
  clock: "18:00",
  trigger: "level",
};
export const orderFields = {
  capital: ["初始资金", "元", 100, 1e8, 1],
  allocation: ["投入上限", "%", 0.1, 100, 0.1],
  feeBps: ["单边佣金", "基点", 0, 100, 0.1],
  minimum: ["最低佣金", "元", 0, 1000, 0.01],
  slipTicks: ["单边滑点", "档", 0, 100, 1],
  limitPct: ["买价上浮上限", "%", 0, 30, 0.1],
  hold: ["最长持有", "交易日", 1, 2500, 1],
  stop: ["固定止损", "%", 0, 100, 0.1],
  take: ["止盈", "%", 0, 500, 0.1],
  trail: ["持仓回撤退出", "%", 0, 100, 0.1],
  cooldown: ["卖出后冷却", "交易日", 0, 250, 1],
  interval: ["入场复核间隔", "交易日", 1, 60, 1],
  offset: ["首次复核偏移", "交易日", 0, 59, 1],
};
export function settings(raw = {}) {
  fields(raw, Object.keys(defaults), "回测参数");
  const cfg = { ...defaults, ...raw };
  for (const [k, [label, , min, max, step]] of Object.entries(orderFields)) {
    const v = number(cfg[k], min, max, label, { integer: step === 1 });
    check(Math.abs(v / step - Math.round(v / step)) < 0.00001, "精度应为 " + step, label);
    cfg[k] = v;
  }
  decisionTime(cfg.clock);
  choice(cfg.trigger, ["level", "edge"], "触发方式");
  check(cfg.offset < cfg.interval, "首次复核偏移须小于复核间隔");
  return cfg;
}
export function model(raw, names = []) {
  fields(raw, ["name", "hypothesis", "indicators", "parameters", "layers"], "规则");
  const name = text(raw.name, 60, "规则名称");
  const hypothesis = text(raw.hypothesis ?? "", 300, "假设", true);
  const { custom, params } = defineMetrics(raw.indicators ?? [], raw.parameters ?? {}, names);
  const known = new Set(
    Object.keys(inputs).concat(
      custom.map((x) => x.name),
      names,
    ),
  );
  const defs = fields(raw.layers, layerKeys, "信号层");
  const groups = {};
  for (const group of layerKeys) {
    const title = layers[group],
      g = fields(defs[group] ?? {}, ["mode", "threshold", "rules"], title);
    const mode = choice(g.mode ?? (group === "exit" || group === "veto" ? "any" : "all"), Object.keys(modes), title);
    const threshold = number(g.threshold ?? 60, 0.01, 100, title + " 得分线");
    const rules = list(g.rules ?? [], 12, title).map((r, i) => {
      const p = title + " 第 " + (i + 1) + " 条";
      fields(r, ["left", "op", "right", "days", "weight", "enabled"], p);
      const left = ident(r.left, p);
      check(known.has(left), "未知指标 " + left, p);
      const op = choice(r.op, Object.keys(ops), p);
      const variable = typeof r.right === "string" && (known.has(r.right) || own(params, r.right));
      const right = variable ? r.right : number(r.right, -1e15, 1e15, p + " 的比较值");
      const weight = integer(r.weight ?? 1, 1, 1000, p + " 权重");
      const days = integer(r.days ?? 1, 1, 60, p + " 连续天数");
      return { left, op, right, weight, days, enabled: flag(r.enabled ?? true, p) };
    });
    groups[group] = { mode, threshold, rules };
  }
  check(
    groups.entry.rules.some((r) => r.enabled),
    "请至少启用一个入场条件",
    "入场",
  );
  return { name, hypothesis, indicators: custom, parameters: { ...params }, layers: groups };
}
export function ruleLabel(r) {
  return r.left + " " + ops[r.op] + " " + r.right + (r.days > 1 ? "，连续 " + r.days + " 日" : "");
}
export function rightValue(rule, values, params) {
  if (typeof rule.right === "number") return rule.right;
  return own(params, rule.right) ? params[rule.right] : values[rule.right];
}
function test(rule, values, prev, params) {
  const a = values[rule.left],
    b = rightValue(rule, values, params);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  switch (rule.op) {
    case "lt":
      return a < b;
    case "lte":
      return a <= b;
    case "gt":
      return a > b;
    case "gte":
      return a >= b;
    case "eq":
      return a === b;
    default: {
      if (!prev) return null;
      const x = prev[rule.left],
        y = rightValue(rule, prev, params);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      return rule.op === "up" ? x <= y && a > b : x >= y && a < b;
    }
  }
}

function verdict(layer, group, seen, earned, unknown) {
  if (seen === 0) return ["regime", "entry", "confirm"].includes(layer);
  if (group.mode === "any") return earned > 0 ? true : unknown ? null : false;
  if (group.mode === "all") return earned === seen ? true : earned + unknown < seen ? false : null;
  const required = group.threshold * seen;
  return earned * 100 >= required ? true : (earned + unknown) * 100 < required ? false : null;
}
// A rule that cannot yet be evaluated is unknown. Even a veto must be demonstrably clear.
export function signals(tape, metrics, policy) {
  const history = layerKeys.map((k) => policy.layers[k].rules.map(() => []));
  const states = [];
  for (let i = 0; i < tape.days.length; i++) {
    const valid = tape.days[i].bar && tape.days[i].bar.status !== "suspended";
    const checks = {};
    for (const [g, layer] of layerKeys.entries()) {
      const group = policy.layers[layer];
      let seen = 0,
        earned = 0,
        unknown = 0;
      const lines = group.rules.map((rule, j) => {
        if (!rule.enabled) return { pass: null, now: null, streak: 0 };
        const h = history[g][j];
        const v = valid ? test(rule, metrics[i].values, metrics[i - 1]?.values, policy.parameters) : null;
        h.push(v);
        const part = h.slice(-rule.days);
        const pass = part.includes(false) ? false : part.length < rule.days || part.includes(null) ? null : true;
        let streak = 0;
        for (let m = h.length - 1; m >= 0 && h[m] === true && streak < rule.days; m--) streak++;
        seen += rule.weight;
        if (pass === true) earned += rule.weight;
        if (pass === null) unknown += rule.weight;
        return { pass, now: v, streak };
      });
      const pass = verdict(layer, group, seen, earned, unknown);
      checks[layer] = {
        pass,
        lines,
        score: seen ? round((100 * earned) / seen, 3) : null,
        potential: seen ? round((100 * (earned + unknown)) / seen, 3) : null,
      };
    }
    const rejection = !valid
      ? tape.days[i].bar
        ? "suspended"
        : "unavailable"
      : ["regime", "entry", "confirm", "veto", "exit"].find((k) => checks[k].pass !== !["veto", "exit"].includes(k)) ||
        null;
    const qualified = !rejection;
    states.push({ checks, qualified, rejection, edge: qualified && states.at(-1)?.qualified !== true });
  }
  return states;
}
