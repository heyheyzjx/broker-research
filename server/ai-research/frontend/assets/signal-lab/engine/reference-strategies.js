// Illustrative long-only, close-based rules. No optimisation or fitted values.
// Keep market filters separate so an optional overlay cannot change entry logic.
import { check, own } from "./common.js?v=028d5d23d73b";
import { createRecipe, createModule, normalizeRecipe } from "./modules.js?v=ba8140e1594e";
import { allocationFilters } from "./allocation.js?v=bbec2c6d2721";

const definitions = {
  moving: {
    name: "长均线择时",
    category: "趋势",
    idea: "用 200 日均线近似长期趋势，每 20 个交易日复核，适合研究持续行情。",
    risk: "固定交易日间隔不等于自然月末。震荡期可能反复进出。",
    rules: [
      ["deviation", 200, "entry", "gt", 0],
      ["deviation", 200, "exit", "lt", 0],
    ],
    interval: 20,
    hold: 250,
    cooldown: 10,
  },
  dual: {
    name: "双均线趋势",
    category: "趋势",
    idea: "50 日均线高于 200 日均线才参与，连续两天确认。研究趋势延续。",
    risk: "判断的是均线相对位置，复核日可晚于金叉。急跌后可能很晚才退出。",
    rules: [
      ["spread", [50, 200], "entry", "gt", 0, 2],
      ["spread", [50, 200], "exit", "lt", 0, 2],
    ],
    interval: 10,
    hold: 250,
    cooldown: 10,
  },
  channel: {
    name: "唐奇安通道突破",
    category: "突破",
    idea: "突破此前 55 日最高含息收盘进入，跌破此前 20 日最低含息收盘退出。",
    risk: "只用收盘序列，未复刻盘中突破、加仓与波动率头寸管理。假突破易造成损失。",
    rules: [
      ["breakout", 55, "entry", "gt", 0],
      ["breakdown", 20, "exit", "lt", 0],
    ],
    interval: 5,
    hold: 120,
    cooldown: 5,
  },
  absolute: {
    name: "绝对动量",
    category: "动量",
    idea: "过去 252 日含息收益高于零时参与，研究中长期方向是否持续。",
    risk: "以零为参照，没有扣无风险收益。单标的独立判断，不能解释成跨 ETF 排名轮动。",
    rules: [
      ["momentum", 252, "entry", "gt", 0],
      ["momentum", 252, "exit", "lte", 0],
    ],
    interval: 20,
    hold: 250,
    cooldown: 10,
  },
  vote: {
    name: "多周期动量投票",
    category: "动量",
    idea: "63、126、252 日涨幅中至少两项为正才参与，跌破 120 日均线退出。",
    risk: "各窗口共享行情。均线退出每日优先执行，即使长周期仍强也可能无法开仓。",
    rules: [
      ["momentum", 63, "entry", "gt", 0],
      ["momentum", 126, "entry", "gt", 0],
      ["momentum", 252, "entry", "gt", 0],
      ["deviation", 120, "exit", "lt", 0],
    ],
    interval: 20,
    hold: 120,
    cooldown: 10,
  },
  bands: {
    name: "布林带均值回归",
    category: "反转",
    idea: "含息收盘落到 20 日均值下方两倍总体标准差时研究反弹，回到中轨退出。",
    risk: "单边下跌可长时间贴着下轨。平盘期标准差为零，偏离读数待定。",
    rules: [
      ["zscore", 20, "entry", "lte", -2],
      ["deviation", 20, "exit", "gte", 0],
    ],
    interval: 5,
    hold: 20,
    cooldown: 5,
  },
  shortRsi: {
    name: "RSI(2) 超卖回归",
    category: "反转",
    idea: "仅在 200 日均线上方观察两日 RSI 低于 10 的超卖，回到 5 日均线上方退出。",
    risk: "用两日涨跌额简单合计，非 Wilder 平滑。低频复核可能错过快速反弹。",
    rules: [
      ["rsi", 2, "entry", "lt", 10],
      ["deviation", 200, "confirm", "gt", 0],
      ["deviation", 5, "exit", "gt", 0],
    ],
    interval: 5,
    hold: 10,
    cooldown: 5,
  },
};
export const references = Object.freeze(
  Object.fromEntries(
    Object.entries(definitions).map(([id, { name, category, idea, risk }]) => [
      id,
      Object.freeze({ name, category, idea, risk }),
    ]),
  ),
);

export function referenceRecipe(key, overlay = null) {
  check(typeof key === "string" && own(definitions, key), "未知参考策略");
  const { name, rules, interval, hold, cooldown } = definitions[key];
  const p = overlay === null ? createRecipe("blank") : allocationFilters(overlay);
  p.name = name + (overlay === null ? "" : " · 配置筛选");
  p.interval = interval;
  p.hold = hold;
  p.cooldown = cooldown;
  if (key === "vote") p.groups.entry = { mode: "score", threshold: 66 };
  for (const [id, n, layer, op, right, days = 1] of rules) {
    const params = Array.isArray(n) ? { fast: n[0], slow: n[1] } : { window: n };
    p.items.push({ ...createModule(id), params, layer, op, right, days });
  }
  return normalizeRecipe(p);
}
