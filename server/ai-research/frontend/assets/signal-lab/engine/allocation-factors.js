import { DAY, own } from "./common.js?v=028d5d23d73b";

// Observations are percentages/points, never ratios. The staleness limit
// starts at the observation date. Revising an old print cannot renew it.
const specs = [
  [
    "pmi",
    "宏观配置",
    "制造业PMI",
    "点",
    50,
    50,
    "官方制造业 PMI，以 50 为景气分界。",
    "环比扩张不代表同比增长，留意节假日扰动。",
    0,
    100,
  ],
  [
    "creditPulse",
    "宏观配置",
    "社融增速变化",
    "百分点",
    65,
    0,
    "社融存量同比增速减上月同比增速，正值表示加速。",
    "政府债发行节奏也会推动社融，不能直接代表企业需求。",
  ],
  [
    "equitySpread",
    "宏观配置",
    "股债利差",
    "百分点",
    10,
    3,
    "宽基指数盈利收益率减十年期国债收益率，均按百分数。",
    "高利差也可能来自盈利下修前的低估值，不能作为择时保证。",
  ],
  [
    "breadth",
    "宏观配置",
    "广度",
    "%",
    45,
    50,
    "宽基成分中收盘站上 60 日均线的比例，按当时成分统计。",
    "沿用今天的成分回填历史会产生幸存者偏差。",
    0,
    100,
  ],
  [
    "termSpread",
    "宏观配置",
    "期限利差",
    "百分点",
    10,
    0,
    "十年期减一年期国债收益率。正值表示期限曲线向上。",
    "利差变化要区分长端和短端驱动。",
  ],
  [
    "industryExcess",
    "行业筛选",
    "行业超额",
    "百分点",
    10,
    0,
    "行业指数近 20 日含息涨幅减同口径宽基涨幅。",
    "行业跑赢时绝对收益仍可能为负。同一行业应使用相同基准。",
  ],
  [
    "industryBreadth",
    "行业筛选",
    "行业广度",
    "%",
    10,
    50,
    "行业当时成分中站上 60 日均线的比例。",
    "小行业集中度高，应同时检查龙头股影响。",
    0,
    100,
  ],
  [
    "industryPE",
    "行业筛选",
    "行业估值分位",
    "%",
    35,
    70,
    "行业滚动市盈率在过去五年可比样本中的分位。",
    "剔除亏损或样本不足时期，低分位也可能是盈利周期高点。",
    0,
    100,
  ],
  [
    "premium",
    "基金质量",
    "ETF溢价率",
    "%",
    3,
    0.5,
    "收盘价相对同日基金份额净值的溢价百分数。",
    "净值可能晚于收盘披露，须按实际取得时间输入。",
  ],
  [
    "tracking",
    "基金质量",
    "跟踪误差",
    "%",
    10,
    2,
    "近 60 日基金净值与目标指数日收益差的年化标准差。",
    "低跟踪误差不代表费用低或流动性充足。",
    0,
  ],
  [
    "liquidity",
    "基金质量",
    "日均成交额",
    "万元",
    10,
    5000,
    "近 20 日场内成交额的算术均值，以万元计。",
    "成交额不能反映下单时的实际价差。",
    0,
  ],
];
export const factors = Object.freeze(
  Object.fromEntries(
    specs.map(([id, category, name, unit, age, right, description, caution, min = -1e15, max = 1e15]) => {
      const shared = category === "宏观配置";
      const veto = id === "premium" || id === "tracking";
      return [
        id,
        Object.freeze({
          id,
          category,
          name,
          unit,
          age,
          right,
          description,
          caution,
          min,
          max,
          shared,
          layer: shared ? "regime" : veto ? "veto" : "confirm",
          op: id === "industryPE" ? "lte" : veto || id === "industryExcess" ? "gt" : "gte",
        }),
      ];
    }),
  ),
);
const byName = Object.fromEntries(Object.values(factors).map((d) => [d.name, d]));
export function readObservation(row, date, name, shared, age) {
  if (!row) return { value: null, reason: "缺数据" };
  if ((row.code === "*") !== shared) return { value: null, reason: "范围不符" };
  if (own(byName, name)) {
    const spec = byName[name];
    if (spec.shared !== shared || row.value < spec.min || row.value > spec.max)
      return { value: null, reason: "口径异常" };
  }
  const days = (Date.parse(date) - Date.parse(row.date)) / DAY;
  if (!(days >= 0 && days <= age)) return { value: null, reason: "已过期" };
  return { value: row.value, reason: "" };
}
