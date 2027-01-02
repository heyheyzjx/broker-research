import {
  check,
  fields,
  list,
  number,
  integer,
  flag,
  text,
  choice,
  ident,
  dateOf,
  timeOf,
  codeOf,
  cutAt,
  decisionTime,
  cmp,
  idFor,
} from "./common.js?v=028d5d23d73b";
import { columns } from "./csv.js?v=41569def0cba";

export const STATUS = ["normal", "suspended", "up_locked", "down_locked"];
const translate = new Map([
  ["正常", "normal"],
  ["交易", "normal"],
  ["停牌", "suspended"],
  ["封涨停", "up_locked"],
  ["封跌停", "down_locked"],
]);
const optional = (v) => v == null || v === "";
const order = (a, b) =>
  cmp(a.code, b.code) || cmp(a.name, b.name) || cmp(a.date, b.date) || cmp(a.revision, b.revision);
const inSession = (item, d) => item.start <= d && d <= item.end;
export function prices(v, tick, path) {
  const n = number(v, tick, 100000, path);
  check(Math.abs(n / tick - Math.round(n / tick)) < 1e-6, "价格不符合最小变动价位 " + tick, path);
  return n;
}
function times(r, path, implicit = false) {
  const published_at = timeOf(r.published_at || (implicit ? cutAt(r.date, "15:30") : null), path + " 发布时间");
  const available_at = timeOf(r.available_at || (implicit ? published_at : null), path + " 可用时间");
  check(available_at >= published_at, "可用时间早于发布时间", path);
  return { published_at, available_at };
}
function versionOrder(rows, title) {
  const first = new Set();
  let prior;
  rows.sort(order);
  for (const r of rows) {
    if (prior && r.code === prior.code && r.date === prior.date && r.name === prior.name) {
      check(
        prior.revision < r.revision && r.available_at > prior.available_at && r.published_at >= prior.published_at,
        "同日同项存在重复版本或修订顺序不明确",
        title + " " + r.code + " " + (r.name || "") + " " + r.date,
      );
    } else {
      check(r.revision === 1, "首个版本号须为 1", title + " " + r.code + " " + r.date);
      first.add(r.code + "|" + r.date);
    }
    prior = r;
  }
  return first;
}
function instrument(r, i, calendar) {
  const p = "标的清单 第 " + (i + 1) + " 条";
  fields(r, columns.instruments, p);
  const code = codeOf(r.code, p);
  const name = text(r.name, 64, p + " 名称");
  const venue = text(r.venue || "CN", 24, p + " 市场");
  const lot = integer(r.lot ?? 100, 1, 100000, p + " 每手份额");
  const tick = number(r.tick ?? 0.001, 0.0001, 100, p + " 最小变动价位");
  check(Math.abs(tick * 10000 - Math.round(tick * 10000)) < 1e-8, "最小价位最多保留四位小数", p);
  const start = dateOf(r.start || calendar[0], p + " 起始日期");
  const end = dateOf(r.end || calendar.at(-1), p + " 截止日期");
  check(start <= end && start <= calendar.at(-1) && end >= calendar[0], "日期范围与日历没有交集", p);
  return {
    code,
    name,
    venue,
    lot,
    tick,
    start,
    end,
    ...(optional(r.sector) ? {} : { sector: text(r.sector, 32, p + " 行业") }),
  };
}

export function normalize(raw) {
  fields(raw, ["format", "source", "price", "warnings", "simulated", ...Object.keys(columns)], "数据快照");
  check(
    raw.format === "lab-data/1" && raw.price === "raw",
    "只支持 lab-data/1 未复权日线，避免重复计入分红",
    "数据快照",
  );
  const source = text(raw.source, 100, "数据来源");
  const marked = flag(raw.simulated ?? false, "模拟标记");
  const warnings = new Set(list(raw.warnings ?? [], 40, "数据限定").map((x) => text(x, 240, "数据限定")));
  const calendar = list(raw.calendar, 12000, "交易日历", 1)
    .map((d, i) => dateOf(d, "交易日历 第 " + (i + 1) + " 条"))
    .sort();
  const index = new Map(calendar.map((d, i) => [d, i]));
  check(index.size === calendar.length, "存在重复日期", "交易日历");
  const instruments = list(raw.instruments, 80, "标的清单", 1)
    .map((r, i) => instrument(r, i, calendar))
    .sort(order);
  const simulated = marked || instruments.some((i) => i.venue === "模拟" || /^SAMPLE-\d+$/.test(i.code));
  if (simulated) warnings.add("样本仅用于演示规则和核对计算，日期不代表真实交易日。");
  const byCode = new Map(instruments.map((r) => [r.code, r]));
  check(byCode.size === instruments.length, "代码重复", "标的清单");
  const get = (code, p) => {
    const item = byCode.get(codeOf(code, p));
    check(item, "代码不在标的清单中", p);
    return item;
  };
  const bars = list(raw.bars, 75000, "日线", 1).map((b, i) => {
    const p = "日线 第 " + (i + 1) + " 条";
    fields(b, columns.bars, p);
    const item = get(b.code, p);
    const { code, tick } = item;
    const date = dateOf(b.date, p);
    const path = code + " " + date;
    check(index.has(date) && inSession(item, date), "不在日历或标的有效期内", path);
    const revision = integer(b.revision ?? 1, 1, 9999, path + " 修订号");
    if (!b.available_at || !b.published_at) {
      check(revision === 1, "修订记录必须注明发布时间和可用时间", path);
      warnings.add("部分日线假设在当日 15:30 发布或发布时即可使用，须核实首版接收时间。");
    }
    const stamp = times(b, path, true);
    check(stamp.published_at >= cutAt(date, "15:00"), "完整日线不得早于当日 15:00 发布", path);
    if (!b.status) warnings.add("未标明交易状态的日期按正常交易模拟，涨跌停和停牌需核实。");
    const status = choice(translate.get(b.status) ?? b.status ?? "normal", STATUS, path + " 交易状态");
    const price = (key) => prices(b[key], tick, path + " " + key);
    const open = price("open"),
      high = price("high"),
      low = price("low"),
      close = price("close");
    check(high >= Math.max(open, close) && low <= Math.min(open, close), "开盘价或收盘价超出最高与最低区间", path);
    const volume = number(b.volume, 0, 1e16, path + " 成交量");
    if (status === "suspended") check(volume === 0 && low === high, "停牌日须用同一参考价并填写零成交量", path);
    else if (status === "normal") check(volume > 0, "成交量为零时请明确标记停牌或封板", path);
    const upper = optional(b.upper) ? null : price("upper"),
      lower = optional(b.lower) ? null : price("lower");
    check(
      (upper === null || upper >= high) &&
        (lower === null || lower <= low) &&
        (upper === null || lower === null || upper > lower),
      "行情与涨跌停边界不一致",
      path,
    );
    if (status === "up_locked" || status === "down_locked") {
      const limit = status === "up_locked" ? upper : lower;
      check(high === low && (!limit || open === limit), "封板状态须为一字板且符合限价", path);
    }
    if (status === "normal" && (upper === null || lower === null))
      warnings.add("部分交易日缺少涨跌停价，仅按明确标注的封板状态限制成交。");
    return { code, date, open, high, low, close, volume, status, upper, lower, revision, ...stamp };
  });
  const first = versionOrder(bars, "日线");
  for (const item of instruments) {
    let n = 0;
    for (const d of calendar)
      if (inSession(item, d)) {
        n++;
        check(first.has(item.code + "|" + d), "缺少交易日日线，停牌也须显式标明", item.code + " " + d);
      }
    check(n > 0, "有效期内没有交易日", item.code);
  }
  const dividendIds = new Set(),
    entitlements = new Set();
  const dividends = list(raw.dividends ?? [], 4000, "现金分红")
    .map((d, i) => {
      const p = "现金分红 第 " + (i + 1) + " 条";
      fields(d, columns.dividends, p);
      const item = get(d.code, p);
      const { code } = item;
      const record_date = dateOf(d.record_date, p + " 登记日");
      const ex_date = dateOf(d.ex_date, p + " 除息日");
      const pay_date = dateOf(d.pay_date, p + " 到账日");
      const id = text(d.id || code + "-" + ex_date, 64, p + " 编号");
      check(
        !dividendIds.has(code + "|" + id) && !entitlements.has(code + "|" + record_date),
        "同标的分红编号或登记日重复",
        p,
      );
      dividendIds.add(code + "|" + id);
      entitlements.add(code + "|" + record_date);
      check(index.has(record_date) && inSession(item, record_date), "登记日必须在样本交易日内", p);
      check(record_date < ex_date && ex_date <= pay_date, "需要 登记日 < 除息日 ≤ 到账日", p);
      if (ex_date <= calendar.at(-1))
        check(
          calendar[index.get(record_date) + 1] === ex_date && inSession(item, ex_date),
          "仅支持登记后下一交易日除息，其他分红须先核对",
          p,
        );
      const stamp = times(d, p);
      check(stamp.available_at.slice(0, 10) <= record_date, "登记日后才取得公告，无法核实当时权益", p);
      const cash = number(d.cash, 0.000001, 10000, p + " 每份现金");
      check(Math.abs(cash * 1e6 - Math.round(cash * 1e6)) < 1e-5, "每份现金最多保留六位小数", p);
      return { code, id, record_date, ex_date, pay_date, cash, ...stamp };
    })
    .sort((a, b) => cmp(a.code, b.code) || cmp(a.record_date, b.record_date));
  const scopes = new Map();
  const factors = list(raw.factors ?? [], 75000, "外部指标").map((f, i) => {
    const p = "外部指标 第 " + (i + 1) + " 条";
    fields(f, columns.factors, p);
    const code = !f.code || f.code === "*" ? "*" : get(f.code, p).code;
    const name = ident(f.name, p + " 指标名");
    const scope = code === "*" ? "global" : "local";
    check(!scopes.has(name) || scopes.get(name) === scope, "同名指标不能混用公共和标的专属范围", name);
    scopes.set(name, scope);
    const date = dateOf(f.date, p + " 观察日期");
    const revision = integer(f.revision ?? 1, 1, 9999, p + " 修订号");
    const value = number(f.value, -1e15, 1e15, p + " 数值");
    const stamp = times(f, p);
    check(stamp.published_at.slice(0, 10) >= date, "发布时间早于观察日期，请区分数据所属期和发布日期", p);
    return { code, name, date, value, revision, source: text(f.source || source, 100, p + " 来源"), ...stamp };
  });
  check(scopes.size <= 32, "最多同时使用 32 个外部指标");
  versionOrder(factors, "外部指标");
  check(warnings.size <= 40, "数据限定过多，无法导出可复算的快照");
  return {
    format: "lab-data/1",
    source,
    simulated,
    price: "raw",
    warnings: [...warnings].sort(),
    instruments,
    calendar,
    bars,
    dividends,
    factors,
  };
}

export function manifest(data) {
  const summaries = data.instruments.map((item) => ({
    ...item,
    sessions: 0,
    first: null,
    last: null,
    revisions: 0,
    suspended: 0,
    limits: 0,
    dividends: 0,
    late: 0,
  }));
  const lookup = new Map(summaries.map((x) => [x.code, x]));
  for (const row of data.bars) {
    const rec = lookup.get(row.code);
    if (row.revision > 1) {
      rec.revisions++;
      continue;
    }
    if (!rec.first) rec.first = row.date;
    rec.last = row.date;
    rec.sessions++;
    if (row.status === "suspended") rec.suspended++;
    if (row.status.endsWith("_locked")) rec.limits++;
    if (row.available_at > cutAt(row.date, "18:00")) rec.late++;
  }
  for (const item of data.dividends) lookup.get(item.code).dividends++;
  return {
    dataId: idFor(data),
    format: data.format,
    source: data.source,
    simulated: data.simulated,
    price: data.price,
    warnings: data.warnings,
    summaries,
    from: data.calendar[0],
    to: data.calendar.at(-1),
    days: data.calendar.length,
    bars: data.bars.length,
    dividends: data.dividends.length,
    observations: data.factors.length,
    factors: [...new Set(data.factors.map((f) => f.name))].sort(),
    factorRevisions: data.factors.filter((f) => f.revision > 1).length,
  };
}

export function datesFor(data, code) {
  const item = data.instruments.find((x) => x.code === code);
  check(item, "未找到标的 " + String(code).slice(0, 28));
  return data.calendar.filter((d) => inSession(item, d));
}
// Only the information already released to this study at the cut belongs in a frozen prefix.
export function historyId(data, code, through, clock) {
  const end = cutAt(through, decisionTime(clock));
  const item = data.instruments.find((x) => x.code === code);
  check(item, "冻结标的不在清单");
  return idFor({
    format: data.format,
    simulated: data.simulated,
    price: data.price,
    item: { ...item, end: item.end > through ? through : item.end },
    days: datesFor(data, code).filter((d) => d <= through),
    bars: data.bars.filter((r) => r.code === code && r.available_at <= end),
    dividends: data.dividends.filter((r) => r.code === code && r.available_at <= end),
    factors: data.factors.filter((r) => (r.code === code || r.code === "*") && r.available_at <= end),
  });
}
export function inspectValue(data, code, date, clock = "18:00") {
  const limit = cutAt(dateOf(date, "观察日"), decisionTime(clock));
  const known = data.bars.filter((r) => r.code === code && r.date === date && r.available_at <= limit);
  const factors = new Map();
  for (const r of data.factors)
    if ((r.code === "*" || r.code === code) && r.available_at <= limit) factors.set(r.name, r);
  return {
    date,
    limit,
    bar: known.at(-1) ?? null,
    factors: [...factors.values()],
    dividends: data.dividends.filter((r) => r.code === code && r.available_at <= limit && r.pay_date >= date),
  };
}

// Material arriving after a session is applied to rolling windows from the next decision only.
export function tape(data, code, clock, through = null) {
  decisionTime(clock);
  const item = data.instruments.find((x) => x.code === code);
  const dates = datesFor(data, code).filter((d) => !through || d <= through);
  check(dates.length, "观察日早于数据起点");
  const upto = cutAt(dates.at(-1), clock);
  const positions = new Map(dates.map((d, i) => [d, i]));
  const dividends = data.dividends.filter((d) => d.code === code && d.available_at <= upto);
  const byRecord = new Map(),
    ex = new Map();
  for (const d of dividends) {
    check(d.available_at <= cutAt(d.record_date, clock), "公告在登记日决策时点后才可用，请调整时点或核实来源", d.id);
    byRecord.set(d.record_date, d);
    ex.set(d.ex_date, d);
  }
  const factors = data.factors.filter((r) => r.code === code || r.code === "*");
  const names = [...new Set(factors.map((r) => r.name))].sort();
  const queue = [
    ...data.bars.filter((r) => r.code === code && r.available_at <= upto),
    ...factors.filter((f) => f.available_at <= upto),
  ].sort((a, b) => cmp(a.available_at, b.available_at) || cmp(a.date, b.date) || cmp(a.revision, b.revision));
  const factorValues = Object.create(null),
    known = [],
    days = [];
  let cursor = 0,
    work = 0;
  for (let i = 0; i < dates.length; i++) {
    const date = dates[i],
      limit = cutAt(date, clock),
      edits = [];
    let dirty = i;
    while (cursor < queue.length && queue[cursor].available_at <= limit) {
      const r = queue[cursor++];
      if (r.name != null) {
        const prev = factorValues[r.name];
        if (!prev || r.date > prev.date || (r.date === prev.date && r.revision > prev.revision))
          factorValues[r.name] = r;
      } else {
        const at = positions.get(r.date);
        check(at <= i, "可用日期不在交易区间", r.date);
        dirty = Math.min(at, dirty);
        known[at] = r;
        edits.push({ at, r });
      }
    }
    work += i - dirty + 1;
    check(work <= 500000, "远期修订过于密集，请缩短样本或分段研究");
    days.push({
      date,
      limit,
      dirty,
      edits,
      bar: known[i] ?? null,
      openingBar: edits.find((e) => e.at === i)?.r ?? null,
      factors: { ...factorValues },
      exCash: ex.get(date)?.cash ?? 0,
      register: byRecord.get(date) ?? null,
    });
  }
  return { code, item, dates, days, names, clock, work };
}
