// All dates and series here are invented. Seeded surprises exercise gaps, suspensions and revisions.
import { cutAt, DAY } from "./common.js?v=028d5d23d73b";
function random(seed) {
  let x = seed;
  return () => {
    x = (Math.imul(1664525, x) + 1013904223) >>> 0;
    return x / 4294967296;
  };
}
const price = (p) => Math.round(p * 1000) / 1000;
export function demonstration(sessions = 1100) {
  const instruments = ["趋势与震荡", "跳空与反转", "低波转弱"].map((name, i) => ({
    name,
    code: "SAMPLE-" + (i + 1),
    venue: "模拟",
    lot: 100,
    tick: 0.001,
  }));
  const calendar = [],
    bars = [],
    factors = [],
    dividends = [];
  for (let j = 0; calendar.length < sessions; j++) {
    const date = new Date(Date.UTC(2021, 0, 4) + j * DAY),
      week = date.getUTCDay();
    if (week !== 6 && week !== 0 && j % 79 !== 74) calendar.push(date.toISOString().slice(0, 10));
  }
  for (const [m, item] of instruments.entries()) {
    const { code } = item;
    const rng = random(41392 + m * 87311);
    let close = [3.5, 2.04, 5.09][m];
    for (let i = 0; i < calendar.length; i++) {
      const date = calendar[i];
      const upper = price(close * 1.1),
        lower = price(close * 0.9);
      const cash = i % 240 === 165 ? price(close * 0.019) : 0;
      if (cash)
        dividends.push({
          code,
          id: code + "-" + i,
          record_date: calendar[i - 1],
          ex_date: date,
          pay_date: calendar[i + 4] || new Date(Date.parse(date) + 7 * DAY).toISOString().slice(0, 10),
          cash,
          published_at: cutAt(calendar[i - 7], "16:45"),
          available_at: cutAt(calendar[i - 7], "17:15"),
        });
      const trend = [
        0.0004 + 0.0029 * Math.sin(i / 40) + 0.001 * Math.cos(i / 13),
        0.00015 + 0.0032 * Math.cos(i / 14),
        (i < 510 ? 0.0009 : -0.00095) + 0.0013 * Math.sin(i / 26),
      ][m];
      const volatility = [0.0105, 0.018, 0.0055][m];
      const noise = () => rng() + rng() + rng() - 1.5;
      const gap = (m === 1 && i % 37 === 12 ? 0.034 : 0) + (i % 231 === 48 ? 0.037 : 0);
      let open = price((close - cash) * (1 + noise() * volatility * 0.65 + gap));
      let end = price(open * (1 + trend + volatility * noise() * 1.92));
      let high = Math.min(upper, price(Math.max(open, end) * (1 + rng() * 0.009)));
      let low = Math.max(lower, price(Math.min(open, end) * (1 - rng() * 0.009)));
      let volume = Math.floor(150000 + 2300000 * rng());
      let status = "normal";
      if (i % 279 === 208) {
        status = "suspended";
        end = open = high = low = close;
        volume = 0;
      } else if (i % 386 === 113) {
        status = "up_locked";
        end = open = high = low = upper;
      } else if (i % 292 === 251) {
        status = "down_locked";
        end = open = high = low = lower;
      }
      const bar = {
        code,
        date,
        open,
        high,
        low,
        close: end,
        volume,
        upper,
        lower,
        status,
        published_at: cutAt(date, "15:31"),
        available_at: cutAt(date, "15:43"),
        revision: 1,
      };
      bars.push(bar);
      if (i % 281 === 85 && i + 3 < calendar.length)
        bars.push({
          ...bar,
          revision: 2,
          close: Math.min(high, price(end + 0.002)),
          available_at: cutAt(calendar[i + 3], "17:46"),
          published_at: cutAt(calendar[i + 3], "17:35"),
        });
      close = end;
    }
  }
  for (let i = 0; i + 3 < calendar.length; i += 20) {
    const value = Math.round((48 + Math.sin(i / 42) * 13) * 10) / 10;
    const base = {
      name: "广度",
      date: calendar[i],
      value,
      revision: 1,
      published_at: cutAt(calendar[i + 2], "10:00"),
      available_at: cutAt(calendar[i + 3], "08:05"),
      source: "合成 · 滞后公布",
    };
    factors.push(base);
    if (i % 80 === 0 && i + 9 < calendar.length)
      factors.push({
        ...base,
        value: price(value + 1.6),
        revision: 2,
        published_at: cutAt(calendar[i + 9], "16:00"),
        available_at: cutAt(calendar[i + 9], "17:05"),
      });
  }
  return {
    format: "lab-data/1",
    source: "人工合成的研究样本",
    simulated: true,
    price: "raw",
    instruments,
    bars,
    factors,
    calendar,
    dividends,
    warnings: ["样本仅用于演示规则和核对计算，日期不代表真实交易日。"],
  };
}

// Used by the interactive example only. No vendor or live data is implied.
export function allocationExample() {
  const data = demonstration();
  const { calendar, instruments, factors } = data;
  instruments.forEach((x, i) => (x.sector = ["示例制造", "示例消费", "示例制造"][i]));
  for (let i = 0; i < calendar.length; i++) {
    const date = calendar[i];
    const put = (name, value, code = "*", lag = 0) => {
      if (!calendar[i + lag]) return;
      const stamp = cutAt(calendar[i + lag], "16:00");
      factors.push({
        code,
        name,
        value: price(value),
        date,
        source: "人工合成 · 配置演练",
        published_at: stamp,
        available_at: stamp,
        revision: 1,
      });
    };
    instruments.forEach(({ code }, j) => put("ETF溢价率", 0.15 + 0.4 * Math.cos(i / 36 + (j % 2) * 3 + j), code));
    if (i % 5 !== 0) continue;
    if (i % 20 === 0) {
      put("制造业PMI", 50 + 2 * Math.cos(i / 63), "*", 3);
      put("社融增速变化", Math.sin(i / 39), "*", 6);
    }
    put("股债利差", 3.4 + Math.cos(i / 53));
    put("期限利差", 0.3 + Math.sin(i / 70));
    instruments.forEach(({ code }, j) => {
      const phase = i / 36 + (j % 2) * 3;
      put("行业超额", 3 * Math.sin(phase), code);
      put("行业广度", 51 + 19 * Math.sin(phase), code);
      put("行业估值分位", 50 + 40 * Math.cos(phase), code);
      put("跟踪误差", 1 + 0.8 * Math.sin(i / 30 + j), code);
      put("日均成交额", 6700 + 3000 * Math.sin(phase + j), code);
    });
  }
  return data;
}
