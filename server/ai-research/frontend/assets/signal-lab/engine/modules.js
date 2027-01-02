import { factors as sources } from "./allocation-factors.js?v=e7a17a85cbe5";
import { check, choice, fields, flag, integer, list, number, own, text } from "./common.js?v=028d5d23d73b";
import { graph } from "./formulas.js?v=fa72b92035b1";
import { layerKeys, model, modes, ops, orderFields } from "./policy.js?v=019038348ccf";

// Only registered, bounded numbers may reach the formula builder. The public
// catalogue and saved drafts contain no executable code or user formulas.
const daysParam = (label, value, min = 2) =>
  Object.freeze({ label, min, max: 750, step: 1, unit: "交易日", default: value });
const span = (n, min) => ({ window: daysParam("回看窗口", n, min) });
const pair = (a, b) => ({ fast: daysParam("短窗口", a), slow: daysParam("长窗口", b) });
function define(category, name, unit, params, formula, [layer, op, right, days = 1], description, caution) {
  const meta = {
    name,
    category,
    description,
    caution,
    unit,
    params: Object.freeze(params),
    layer,
    op,
    right,
    days,
  };
  return { meta: Object.freeze(meta), formula };
}

const definitions = {
  deviation: define(
    "趋势",
    "均线偏离",
    "%",
    span(120),
    ({ window: n }) => "100*(total/ma(total," + n + ")-1)",
    ["regime", "gt", 0],
    "含息指数高出自身均线的比例。正值表示收在均线上方。",
    "长均线反应慢，刚反转时可能错过机会。",
  ),
  spread: define(
    "趋势",
    "双均线差",
    "%",
    pair(20, 60),
    ({ fast: f, slow: s }) => "100*(ma(total," + f + ")/ma(total," + s + ")-1)",
    ["regime", "gt", 0, 2],
    "含息短均线相对长均线的偏离。正值代表短线在上。",
    "横盘期容易反复穿越，连续确认也会带来延迟。",
  ),
  slope: define(
    "趋势",
    "均线斜率",
    "%/日",
    { ...span(60), lag: daysParam("间隔", 10, 1) },
    ({ window: n, lag: k }) => "roc(ma(total," + n + ")," + k + ")/" + k,
    ["regime", "gt", 0],
    "含息均线在指定间隔内的涨幅除以间隔天数。正值代表均线上行。",
    "这是两端的算术平均变化率，期间仍可有大幅回撤。",
  ),
  efficiency: define(
    "趋势",
    "趋势效率",
    "%",
    span(30),
    ({ window: n }) => "100*(total-ref(total," + n + "))/sum(abs(total-ref(total,1))," + n + ")",
    ["confirm", "gt", 25],
    "含息指数的净变化除以每日绝对变化之和。接近 100% 代表单边上涨，负值代表净下跌。",
    "波幅很小也可能方向一致。整段无变化时数值待定。",
  ),
  breakout: define(
    "趋势",
    "前高突破",
    "%",
    span(60),
    ({ window: n }) => "100*(total/ref(hhv(total," + n + "),1)-1)",
    ["entry", "gt", 0],
    "含息指数相对前一交易日为止的窗口最高收盘水平，正值表示突破。",
    "前高不含当日。复核日才能发出信号，两次复核之间的突破可能已回落。",
  ),
  breakdown: define(
    "趋势",
    "前低跌破",
    "%",
    span(20),
    ({ window: n }) => "100*(total/ref(llv(total," + n + "),1)-1)",
    ["exit", "lt", 0],
    "相对前一交易日为止的最低含息收盘水平，负值代表跌破。",
    "不含当日，等于前低时没有跌破。只看收盘，无法在盘中止损。",
  ),
  momentum: define(
    "动量",
    "区间涨幅",
    "%",
    span(20, 1),
    ({ window: n }) => "roc(total," + n + ")",
    ["entry", "gt", 0],
    "从指定交易日前的收盘至今日收盘的含息涨幅。正值表示上涨。",
    "只比较两端，区间内可能先大跌再反弹。",
  ),
  acceleration: define(
    "动量",
    "涨幅变化",
    "百分点",
    span(20, 1),
    ({ window: n }) => "roc(total," + n + ")-ref(roc(total," + n + ")," + n + ")",
    ["confirm", "gt", 0],
    "最近一段含息涨幅减去前一段等长涨幅。正值表示动量改善。",
    "跌幅收窄也会为正，不能据此认定已经转涨。",
  ),
  rsi: define(
    "动量",
    "相对强弱",
    "点",
    span(14),
    ({ window: n }) => "rsi(total," + n + ")",
    ["confirm", "gt", 50],
    "含息指数上涨幅度占全部绝对变化的比例，按 0 至 100 表示。高于 50 表示上涨占优。",
    "使用窗口简单合计，整段走平取 50。持续强势时高值可能维持很久。",
  ),
  rank: define(
    "动量",
    "价格分位",
    "%",
    span(120),
    ({ window: n }) => "pctile(total," + n + ")",
    ["confirm", "gte", 70],
    "窗口内不高于当前含息指数的收盘天数占比。越高越接近近期高位。",
    "计入当日及并列值。持续横盘时也可达到 100%。",
  ),
  drawdown: define(
    "回撤与反转",
    "阶段回撤",
    "%",
    span(40),
    ({ window: n }) => "100*(total/hhv(total," + n + ")-1)",
    ["entry", "lte", -4],
    "含息指数相对窗口最高收盘水平的变化，最高点含今日。数值越负，回撤越深。",
    "旧高点滚出窗口，即使价格未涨，回撤也可能缩小。",
  ),
  rebound: define(
    "回撤与反转",
    "低点反弹",
    "%",
    span(10),
    ({ window: n }) => "100*(total/llv(total," + n + ")-1)",
    ["confirm", "gte", 1.5],
    "含息指数较窗口内最低收盘水平的涨幅。数值越大，离低点越远。",
    "低点含今日。大幅反弹后仍可能处于长期下行趋势。",
  ),
  zscore: define(
    "回撤与反转",
    "标准化偏离",
    "倍",
    span(40),
    ({ window: n }) => "(total-ma(total," + n + "))/std(total," + n + ")",
    ["entry", "lte", -1.5],
    "含息指数偏离窗口均值的幅度，以窗口总体标准差为单位。负值表示低于均值。",
    "零标准差时待定。极端偏离不能保证价格回到均值。",
  ),
  volumeRatio: define(
    "量能",
    "成交量比",
    "倍",
    span(20),
    ({ window: n }) => "volume/ref(ma(volume," + n + "),1)",
    ["confirm", "gte", 1.2],
    "当日成交量除以前一交易日为止的窗口均量。超过 1 表示放量。",
    "均量不含当日，为零时待定。放量也可能发生在下跌中。",
  ),
  volumeTrend: define(
    "量能",
    "均量比",
    "倍",
    pair(5, 30),
    ({ fast: f, slow: s }) => "ma(volume," + f + ")/ma(volume," + s + ")",
    ["confirm", "gt", 1],
    "短窗口均量除以长窗口均量。大于 1 代表近期交易更活跃。",
    "两个窗口都含今日。零成交会影响均值，长窗口均量为零时待定。",
  ),
  volumeRank: define(
    "量能",
    "成交量分位",
    "%",
    span(60),
    ({ window: n }) => "pctile(volume," + n + ")",
    ["confirm", "gte", 70],
    "窗口内不高于今日成交量的天数占比。高分位表示成交相对活跃。",
    "当日和相同成交量都计入。份额变化可能改变成交量基准。",
  ),
  volatility: define(
    "波动与风险",
    "日波动率",
    "%",
    span(20),
    ({ window: n }) => "std(roc(total,1)," + n + ")",
    ["veto", "gt", 2.5],
    "日含息涨跌幅的总体标准差。数值越高，日收益越分散。",
    "未年化，同时包括向上和向下波动。",
  ),
  downside: define(
    "波动与风险",
    "下行波动",
    "%",
    span(20),
    ({ window: n }) => "std(min(roc(total,1),0)," + n + ")",
    ["veto", "gt", 1.5],
    "将每日含息正收益置零，再取整个窗口的总体标准差。越高表示下行变化越分散。",
    "连续等幅下跌时也可为零，需结合跌幅判断损失。",
  ),
  volRank: define(
    "波动与风险",
    "波动分位",
    "%",
    { ...span(20), rankWindow: daysParam("分位窗口", 120) },
    ({ window: n, rankWindow: k }) => "pctile(std(roc(total,1)," + n + ")," + k + ")",
    ["veto", "gte", 90],
    "日波动率在自身滚动历史中的分位。高值表示处于相对高波动阶段。",
    "两个窗口串联，分位包含并列值。高分位未必意味着绝对波动大。",
  ),
  range: define(
    "波动与风险",
    "日内振幅",
    "%",
    span(10),
    ({ window: n }) => "ma(100*(high/low-1)," + n + ")",
    ["veto", "gt", 4],
    "每日未复权最高价相对当日最低价的涨幅，再取窗口均值。高值表示日内波动大。",
    "以当日最低价为分母，不含隔夜跳空。",
  ),
  volCompression: define(
    "波动与风险",
    "短长波动比",
    "倍",
    pair(10, 60),
    ({ fast: f, slow: s }) => "std(roc(total,1)," + f + ")/std(roc(total,1)," + s + ")",
    ["veto", "gt", 1.5],
    "短窗口与长窗口日含息收益波动率之比。大于 1 表示近期波动放大。",
    "长窗口波动率为零时待定。比值不体现价格方向。",
  ),
};

for (const d of Object.values(sources)) {
  const spec = {
    age: Object.freeze({ label: "最长有效期", min: 1, max: 365, step: 1, unit: "自然日", default: d.age }),
  };
  definitions[d.id] = define(
    d.category,
    d.name,
    d.unit,
    spec,
    ({ age }) => (d.shared ? "macroobs" : "etfobs") + "(" + d.name + "," + age + ")",
    [d.layer, d.op, d.right],
    d.description,
    d.caution,
  );
}

export const catalog = Object.freeze(Object.fromEntries(Object.entries(definitions).map(([id, d]) => [id, d.meta])));
function definition(id) {
  check(typeof id === "string" && own(definitions, id), "请选择已登记的指标");
  return definitions[id];
}

export function createModule(id) {
  const { params: spec, layer, op, right, days } = definition(id).meta;
  const params = Object.fromEntries(Object.entries(spec).map(([key, p]) => [key, p.default]));
  return { id, params, layer, op, right, days, weight: 1, enabled: true };
}

function exact(raw, keys, path) {
  fields(raw, keys, path);
  check(
    keys.every((k) => own(raw, k)),
    "字段不完整",
    path,
  );
}

function normalizeItem(item, path) {
  exact(item, ["id", "params", "layer", "op", "right", "days", "weight", "enabled"], path);
  const { id } = item;
  const spec = definition(id).meta.params;
  exact(item.params, Object.keys(spec), path + " 参数");
  const params = Object.fromEntries(
    Object.entries(spec).map(([key, p]) => [key, integer(item.params[key], p.min, p.max, path + " " + p.label)]),
  );
  if (own(params, "fast")) check(params.fast < params.slow, "短窗口须小于长窗口", path);
  const op = choice(item.op, Object.keys(ops), path + " 比较方式");
  const days = integer(item.days, 1, 60, path + " 连续天数");
  check(days === 1 || (op !== "up" && op !== "down"), "上穿或下穿只发生在穿越当天，连续天数须为 1", path);
  return {
    id,
    params,
    layer: choice(item.layer, layerKeys, path + " 作用层"),
    op,
    right: number(item.right, -1e10, 1e10, path + " 阈值"),
    days,
    weight: integer(item.weight, 1, 1000, path + " 权重"),
    enabled: flag(item.enabled, path + " 启用状态"),
  };
}

export function describeModule(item) {
  const { id, params } = normalizeItem(item, "指标");
  const formula = definitions[id].formula(params);
  const g = graph([{ name: "指标", formula }], {}, own(sources, id) ? [sources[id].name] : []);
  // graph returns the first zero-based index, excluding streaks and crossings.
  return { formula, warmup: g.warmup.指标 + 1 };
}

export const presetNames = Object.freeze({
  pullback: "趋势内回撤反弹",
  trend: "中期趋势突破",
  score: "多信号加权",
  blank: "空白组合",
});

export function createRecipe(key = "pullback") {
  check(typeof key === "string" && own(presetNames, key), "未找到指标组合");
  const groups = Object.fromEntries(
    layerKeys.map((k) => [
      k,
      {
        mode: ["veto", "exit"].includes(k) ? "any" : "all",
        threshold: 60,
      },
    ]),
  );
  const items = [];
  function add(id, changes = {}) {
    const base = createModule(id);
    items.push({ ...base, ...changes, params: { ...base.params, ...changes.params } });
  }
  let hold = 20;
  if (key === "pullback") {
    add("deviation");
    add("drawdown");
    add("rebound");
    add("volatility");
    add("rsi", { layer: "exit", op: "gte", right: 75 });
  } else if (key === "trend") {
    add("spread");
    add("breakout");
    add("momentum", { layer: "confirm" });
    add("downside");
    add("deviation", { layer: "exit", op: "lt", params: { window: 20 }, days: 2 });
    hold = 60;
  } else if (key === "score") {
    add("slope");
    add("momentum", { weight: 4 });
    add("volumeTrend", { layer: "entry", weight: 2 });
    add("efficiency", { layer: "entry", weight: 3 });
    groups.entry.mode = "score";
    add("volRank");
    add("spread", { layer: "exit", op: "lt" });
    hold = 40;
  }
  return { name: presetNames[key], items, groups, interval: 5, hold, cooldown: 5 };
}

export function normalizeRecipe(raw) {
  exact(raw, ["name", "items", "groups", "interval", "hold", "cooldown"], "指标组合");
  exact(raw.groups, layerKeys, "组合层");
  const groups = Object.fromEntries(
    layerKeys.map((k) => {
      const group = raw.groups[k];
      exact(group, ["mode", "threshold"], "组合层设置");
      return [
        k,
        {
          mode: choice(group.mode, Object.keys(modes), "组合方式"),
          threshold: number(group.threshold, 0.01, 100, "加权达标线"),
        },
      ];
    }),
  );
  const period = (key) => {
    const [label, , low, high] = orderFields[key];
    return integer(raw[key], key === "interval" ? 5 : low, high, label);
  };
  const items = Array.from(list(raw.items, 12, "组合指标"), (item, i) => normalizeItem(item, "指标 " + (i + 1)));
  return {
    name: text(raw.name, 60, "组合名称", true),
    items,
    groups,
    interval: period("interval"),
    hold: period("hold"),
    cooldown: period("cooldown"),
  };
}

// Compile into the existing research-1.0 schema. Each occurrence has its own
// value and threshold so an ablation or parameter sweep changes only that rule.
export function compileRecipe(raw, factors = []) {
  const { name, items, groups, interval, hold, cooldown } = normalizeRecipe(raw);
  check(name, "请填写组合名称");
  check(Array.isArray(factors), "外部指标名应为列表");
  const reserved = new Set(factors);
  const unique = (base) => {
    let next = base;
    for (let i = 2; reserved.has(next); i++) next = base + "_" + i;
    reserved.add(next);
    return next;
  };
  const layers = Object.fromEntries(layerKeys.map((k) => [k, { ...groups[k], rules: [] }]));
  const indicators = [],
    parameters = {},
    seen = new Set();
  const bindings = items.map(({ id, params, layer, op, right, days, weight, enabled }) => {
    const missing = own(sources, id) && !factors.includes(sources[id].name);
    check(!missing || !enabled, "缺少外部指标，请按数据模板导入或停用该条件", catalog[id].name);
    const formula = missing ? "0/0" : definitions[id].formula(params);
    const key = JSON.stringify([layer, formula, op, right, days]);
    if (enabled) {
      check(!seen.has(key), "同一层已启用相同条件，请调整权重或修改条件", catalog[id].name);
      seen.add(key);
    }
    const metric = unique(catalog[id].name + Object.values(params).join("_"));
    const threshold = unique(metric + "阈值");
    indicators.push({ name: metric, formula, label: metric });
    parameters[threshold] = right;
    const rules = layers[layer].rules;
    const index = rules.length;
    rules.push({ left: metric, op, right: threshold, days, weight, enabled });
    return { name: metric, layer, index };
  });
  const policy = model({ name, indicators, parameters, layers }, factors);
  graph(policy.indicators, policy.parameters, factors);
  return { policy, timing: { interval, hold, cooldown }, bindings };
}
