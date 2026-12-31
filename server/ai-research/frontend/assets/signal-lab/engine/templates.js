import { defaults } from "./policy.js?v=9b6bbd1b296a";
import { check, clone } from "./common.js?v=028d5d23d73b";
const c = (left, op, right, days = 1, weight = 1) => ({ left, op, right, days, weight, enabled: true });
function pack(name, hypothesis, parameters, indicators, groups, options = {}, scores = {}) {
  return {
    policy: {
      name,
      hypothesis,
      parameters,
      indicators: indicators.map(([name, formula, label]) => ({ name, formula, label: label || name })),
      layers: Object.fromEntries(
        ["regime", "entry", "confirm", "veto", "exit"].map((k) => [
          k,
          {
            mode: scores[k] ? "score" : ["veto", "exit"].includes(k) ? "any" : "all",
            threshold: scores[k] || 60,
            rules: groups[k] || [],
          },
        ]),
      ),
    },
    settings: { ...defaults, ...options },
  };
}
// These are falsifiable starting hypotheses, not fitted recommendations.
const templates = {
  rebound: pack(
    "回撤后确认反弹",
    "中期趋势未破坏时，阶段回撤后的反弹是否比直接抄底更可靠？",
    { lookback: 40, trend: 120, depth: -4, bounce: 1.2 },
    [
      ["中期线", "ma(total,trend)"],
      ["阶段回撤", "100*(total/hhv(total,lookback)-1)"],
      ["三日反弹", "roc(total,3)"],
      ["短期强弱", "rsi(total,6)"],
      ["近期波动", "std(roc(total,1),20)"],
    ],
    {
      regime: [c("total", "gt", "中期线")],
      entry: [c("阶段回撤", "lte", "depth")],
      confirm: [c("三日反弹", "gt", "bounce")],
      veto: [c("近期波动", "gt", 2.8)],
      exit: [c("短期强弱", "gte", 80)],
    },
    { interval: 2, hold: 15 },
  ),
  trend: pack(
    "中期趋势跟随",
    "慢均线过滤下行环境，短中期趋势一致时入场。退出检查每天执行。",
    { fast: 15, slow: 50, regime: 100 },
    [
      ["快线", "ma(total,fast)"],
      ["慢线", "ma(total,slow)"],
      ["环境线", "ma(total,regime)"],
      ["区间涨幅", "roc(total,20)"],
      ["波动率", "std(roc(total,1),20)"],
    ],
    {
      regime: [c("total", "gt", "环境线")],
      entry: [c("快线", "gt", "慢线", 2)],
      confirm: [c("区间涨幅", "gt", 0)],
      veto: [c("波动率", "gt", 3)],
      exit: [c("快线", "lt", "慢线", 2)],
    },
    { interval: 5, hold: 40 },
  ),
  momentum: pack(
    "区间动量",
    "过去一段时间收益为正，随后能否继续走强？",
    { window: 20, threshold: 0 },
    [["动量", "roc(total,window)"]],
    { entry: [c("动量", "gt", "threshold")] },
    { interval: 1, hold: 20 },
  ),
  oversold: pack(
    "长期均线上方的超卖",
    "长期均线上方出现短期超卖后，反弹能否覆盖交易成本？",
    { long: 150, period: 2, buy: 12, sell: 78 },
    [
      ["长期线", "ma(total,long)"],
      ["强弱", "rsi(total,period)"],
    ],
    { regime: [c("total", "gt", "长期线")], entry: [c("强弱", "lt", "buy")], exit: [c("强弱", "gt", "sell")] },
    { interval: 1, hold: 6 },
  ),
  score: pack(
    "多条件加权",
    "价格、量能与动量共同确认，严格限制单一信号的影响。",
    { fast: 10, slow: 40 },
    [
      ["快线", "ma(total,fast)"],
      ["慢线", "ma(total,slow)"],
      ["量比", "volume/ma(volume,20)"],
      ["动量", "roc(total,10)"],
      ["强度", "rsi(total,6)"],
    ],
    {
      entry: [
        c("快线", "gt", "慢线", 2, 4),
        c("量比", "gt", 1, 1, 2),
        c("动量", "gt", 0, 1, 3),
        c("强度", "gt", 50, 2, 1),
      ],
      veto: [c("强度", "gt", 92)],
      exit: [c("快线", "lt", "慢线")],
    },
    { interval: 3, hold: 15 },
    { entry: 60 },
  ),
};
export const templateNames = Object.fromEntries(Object.entries(templates).map(([k, v]) => [k, v.policy.name]));
export function template(key) {
  check(Object.hasOwn(templates, key), "未找到策略模板");
  return clone(templates[key]);
}
