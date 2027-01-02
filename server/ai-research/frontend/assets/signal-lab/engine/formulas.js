import { readObservation } from "./allocation-factors.js?v=e7a17a85cbe5";
import { check, integer, ident, identRx, own, number, list, fields, text } from "./common.js?v=028d5d23d73b";

// A closed numeric language. Strings, property access, assignments and negative lags are not executable.
export const inputs = {
  open: "开盘价",
  high: "最高价",
  low: "最低价",
  close: "收盘价",
  volume: "成交量",
  total: "含息指数",
  cash_div: "当日每份除息",
};
export const functions = {
  ma: "ma(close,20) 简单移动平均",
  roc: "roc(total,20) 区间涨跌幅，百分数",
  ref: "ref(close,1) 前一日值",
  std: "std(close,20) 总体标准差",
  hhv: "hhv(high,20) 窗口最高值",
  llv: "llv(low,20) 窗口最低值",
  pctile: "pctile(close,120) 经验分位 0–100，计入等值",
  rsi: "rsi(close,14) 简单平均涨跌额 RSI",
  sum: "sum(volume,5) 窗口和",
  cross: "cross(close,ma(close,20)) 当日上穿为 1",
  crossdown: "crossdown(close,ma(close,20)) 当日下穿为 1",
  abs: "abs(roc(close,5)) 绝对值",
  min: "min(open,close) 两值取小",
  max: "max(open,close) 两值取大",
};
const observations = new Set(["macroobs", "etfobs"]);
const windows = new Set([...observations, "ma", "roc", "ref", "std", "hhv", "llv", "rsi", "pctile", "sum"]);
const winScan = new Set(["ma", "std", "hhv", "llv", "rsi", "pctile", "sum"]);
const numeric = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
function parse(input, params, path) {
  const src = text(input, 240, path);
  const tokens = [];
  const reg =
    /\s+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff]*|[+\-*/(),]/gy;
  let start = 0;
  while (start < src.length) {
    const m = reg.exec(src);
    check(m, "公式含不支持的符号，第 " + (start + 1) + " 位", path);
    if (m[0].trim()) tokens.push(m[0]);
    start = reg.lastIndex;
  }
  check(tokens.length <= 96, "单个公式最多 96 个词元", path);
  let at = 0;
  const take = () => tokens[at++];
  function expr(min = 0, depth = 0) {
    check(depth <= 18, "公式嵌套过深", path);
    const tok = take();
    check(tok != null, "公式缺少值", path);
    let a;
    if (tok === "(") {
      a = expr(0, depth + 1);
      check(take() === ")", "括号未闭合", path);
    } else if (tok === "-" || tok === "+") {
      const operand = expr(3, depth + 1);
      a = tok === "-" ? { op: "neg", args: [operand] } : operand;
    } else if (numeric.test(tok)) a = { op: "const", value: number(tok, 0, 1e12, path) };
    else {
      check(identRx.test(tok), "公式中的 " + tok + " 缺少操作数", path);
      if (tokens[at] === "(") {
        at++;
        const op = tok.toLowerCase();
        check(observations.has(op) || own(functions, op), "未知函数 " + tok, path);
        const args = [expr(0, depth + 1)];
        let n;
        if (op !== "abs") {
          check(take() === ",", "函数 " + tok + " 需要两个参数", path);
          if (windows.has(op)) {
            const k = take();
            n = integer(own(params, k) ? params[k] : k, 1, 750, path + " 的回看窗口");
          } else args.push(expr(0, depth + 1));
        }
        check(take() === ")", "请检查 " + tok + " 的参数和右括号", path);
        a = { op, args, n };
      } else if (own(params, tok)) a = { op: "const", value: params[tok] };
      else a = { op: "name", name: tok };
    }
    while (at < tokens.length) {
      const op = tokens[at],
        prec = op === "+" || op === "-" ? 1 : op === "*" || op === "/" ? 2 : -1;
      if (prec < min) break;
      at++;
      a = { op, args: [a, expr(prec + 1, depth + 1)] };
    }
    return a;
  }
  const tree = expr();
  check(at === tokens.length, "请检查公式的运算符或括号", path);
  return tree;
}

function evalAt(node, i) {
  const { op, n } = node;
  if (op === "const") return node.value;
  const [x, y] = node.cols,
    a = x[i];
  if (op === "ref") return i < n ? null : x[i - n];
  if (a == null) return null;
  if (op === "abs") return Math.abs(a);
  if (op === "neg") return -a;
  if (op === "roc") return i < n || x[i - n] == null || x[i - n] === 0 ? null : 100 * (a / x[i - n] - 1);
  if (winScan.has(op)) {
    const start = i - n + 1;
    if (start < 0 || (op === "rsi" && start < 1)) return null;
    let sum = 0,
      mu = 0,
      m2 = 0,
      gain = 0,
      loss = 0,
      count = 0,
      extreme = a;
    for (let j = start; j <= i; j++) {
      const v = x[j];
      if (v == null) return null;
      switch (op) {
        case "hhv":
          extreme = Math.max(v, extreme);
          break;
        case "llv":
          extreme = Math.min(v, extreme);
          break;
        case "pctile":
          if (v <= a) count++;
          break;
        case "std": {
          const delta = v - mu;
          mu += delta / (j - start + 1);
          m2 += delta * (v - mu);
          break;
        }
        case "rsi": {
          if (x[j - 1] == null) return null;
          const move = v - x[j - 1];
          gain += Math.max(0, move);
          loss += Math.max(0, -move);
          break;
        }
        default:
          sum += v;
      }
    }
    switch (op) {
      case "hhv":
      case "llv":
        return extreme;
      case "std":
        return Math.sqrt(Math.max(0, m2 / n));
      case "pctile":
        return (count * 100) / n;
      case "rsi":
        return gain + loss > 0 ? (gain * 100) / (gain + loss) : 50;
      case "ma":
        return sum / n;
      default:
        return sum;
    }
  }
  const b = y[i];
  if (b == null) return null;
  switch (op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return b === 0 ? null : a / b;
    case "min":
      return Math.min(a, b);
    case "max":
      return Math.max(a, b);
    case "cross":
    case "crossdown":
      if (!i || x[i - 1] == null || y[i - 1] == null) return null;
      return Number(op === "cross" ? x[i - 1] <= y[i - 1] && a > b : x[i - 1] >= y[i - 1] && a < b);
  }
  return null;
}

export function defineMetrics(indicators, parameters, names) {
  const taken = new Set(Object.keys(inputs));
  const reserve = (name, path) => {
    name = ident(name, path);
    check(!taken.has(name) && !own(functions, name.toLowerCase()), "名称重复或与内置字段冲突 · " + name, path);
    taken.add(name);
    return name;
  };
  names.forEach((n) => reserve(n, "外部指标"));
  const params = Object.create(null);
  check(
    parameters && typeof parameters === "object" && !Array.isArray(parameters) && Object.keys(parameters).length <= 20,
    "参数必须是至多 20 组的键值表",
  );
  for (const [key, v] of Object.entries(parameters)) params[reserve(key, "参数")] = number(v, -1e10, 1e10, key);
  const custom = list(indicators, 20, "自定义指标").map((x, i) => {
    const p = "指标 " + (i + 1);
    fields(x, ["name", "formula", "label"], p);
    return { name: reserve(x.name, p), formula: text(x.formula, 240, p), label: text(x.label || x.name, 48, p) };
  });
  return { custom, params };
}
export function graph(indicators, parameters, names) {
  const { custom, params } = defineMetrics(indicators, parameters, names);
  const nodes = [];
  const columns = new Map(
    Object.keys(inputs)
      .concat(names)
      .map((name) => [name, []]),
  );
  const definitions = new Map(custom.map((r) => [r.name, r.formula]));
  const stack = [];
  const start = new Map([...columns.keys()].map((name) => [columns.get(name), 0]));
  const external = names.slice();
  let work = 0;
  function resolve(name) {
    if (columns.has(name)) return columns.get(name);
    check(definitions.has(name), "找不到引用的指标 " + name, stack.at(-1));
    check(!stack.includes(name), "指标循环引用 · " + [...stack, name].join(" → "));
    stack.push(name);
    const v = compile(parse(definitions.get(name), params, name));
    columns.set(name, v);
    stack.pop();
    return v;
  }
  function compile(tree) {
    if (tree.op === "name") return resolve(tree.name);
    if (observations.has(tree.op)) {
      const field = tree.args[0];
      check(field.op === "name" && external.includes(field.name), "需要已导入的外部指标", field.name || "因子");
    }
    const cols = (tree.args || []).map(compile);
    const out = [];
    const lookback =
      tree.op === "roc" || tree.op === "ref" || tree.op === "rsi"
        ? tree.n
        : winScan.has(tree.op)
          ? tree.n - 1
          : tree.op.startsWith("cross")
            ? 1
            : 0;
    start.set(out, Math.max(0, ...cols.map((c) => start.get(c))) + lookback);
    work += winScan.has(tree.op) ? tree.n : 1;
    nodes.push({ ...tree, cols, out });
    check(nodes.length <= 240, "组合公式过于复杂，请精简指标");
    return out;
  }
  for (const name of definitions.keys()) resolve(name);
  const label = Object.fromEntries(custom.map((x) => [x.name, x.label]));
  const warmup = Object.fromEntries([...columns].map(([k, col]) => [k, start.get(col)]));
  return { custom, params, external, nodes, columns, warmup, label, work };
}

// Reread the changed suffix of a window on a corrected print. Published decisions are copied out;
// a correction can only affect the new decision and later days. External series are as observed.
export function evaluate(tape, model) {
  const g = graph(model.indicators, model.parameters, tape.names);
  check(g.work * tape.work <= 80000000, "公式与修订计算量过大，请减少长窗口、拆开指标或缩短样本");
  const series = Object.fromEntries(g.columns);
  const facts = Object.keys(inputs).filter((k) => !["total", "cash_div"].includes(k));
  const output = [];
  let lastKnown = null;
  for (const [i, day] of tape.days.entries()) {
    for (const key of facts) series[key][i] = null;
    for (const { at, r } of day.edits) for (const key of facts) series[key][at] = r[key];
    series.cash_div[i] = day.exCash;
    for (const key of g.external) series[key][i] = day.factors[key]?.value ?? null;
    for (let j = day.dirty; j <= i; j++) {
      const c = series.close[j];
      if (c == null) series.total[j] = null;
      else if (j === 0) series.total[j] = 100;
      else
        series.total[j] =
          series.total[j - 1] != null && series.close[j - 1] > 0
            ? (series.total[j - 1] * (c + series.cash_div[j])) / series.close[j - 1]
            : null;
    }
    for (const n of g.nodes)
      for (let j = day.dirty; j <= i; j++) {
        const v = observations.has(n.op)
          ? readObservation(
              tape.days[j].factors[n.args[0].name],
              tape.days[j].date,
              n.args[0].name,
              n.op === "macroobs",
              n.n,
            ).value
          : evalAt(n, j);
        n.out[j] = Number.isFinite(v) && Math.abs(v) <= 1e25 ? v : null;
      }
    if (day.bar) lastKnown = day.bar.close;
    else {
      for (let j = i - 1; j >= day.dirty; j--)
        if (series.close[j] != null) {
          lastKnown = series.close[j];
          break;
        }
    }
    const values = Object.fromEntries([...g.columns].map(([k, col]) => [k, col[i] ?? null]));
    output.push({ values, mark: lastKnown });
  }
  return { metrics: output, warmup: g.warmup, labels: { ...inputs, ...g.label }, work: g.work * tape.work };
}
