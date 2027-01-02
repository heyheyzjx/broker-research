import { check, fields, list, integer, text, timeOf, dateOf, cutAt, DAY } from "./common.js?v=028d5d23d73b";

export function marketHistory(input) {
  fields(input, ["format", "rows"], "观测文件");
  check(input.format === "etf-market/1", "观测文件版本错误");
  const versions = new Map();
  function value(x) {
    check(Number.isFinite(x) && Math.abs(x) < 1e6, "观测数值异常");
    return x;
  }
  const rows = list(input.rows, 3000, "观测").map((raw) => {
    const { kind, date, available, revision } = raw;
    const base = ["kind", "date", "available", "revision"];
    check(dateOf(date) <= timeOf(available).slice(0, 10) && available === timeOf(available), "观测时间不正确");
    const key = kind + date,
      prior = versions.get(key);
    const n = integer(revision, 1, 1e6, "版本");
    check(n === revision && (!prior || (revision > prior.revision && available > prior.available)), "重复或倒序修订");
    versions.set(key, raw);
    if (kind === "pmi") {
      fields(raw, [...base, "pmi", "source", "url"], "PMI");
      check(value(raw.pmi) > 0 && raw.pmi < 100, "PMI 超出范围");
      text(raw.source, 60, "来源");
      check(
        raw.url === "" ||
          (typeof raw.url === "string" &&
            /^https:\/\/www\.stats\.gov\.cn\/sj\/zxfb\/\d{6}\/t\d{8}_\d+\.html$/.test(raw.url)),
        "公告地址不正确",
      );
    } else {
      check(kind === "market" || kind === "csi", "未知观测类别");
      fields(raw, [...base, "trend", "erp", "expected", "industries", "source"], "行业行情");
      if (kind === "csi") text(raw.source, 40, "宽基来源");
      value(raw.trend);
      if (raw.erp !== null) value(raw.erp);
      const names = new Set(),
        codes = new Set();
      for (const item of list(raw.industries, 100, "行业")) {
        fields(item, ["name", "code", "excess", "trend", "source"], "行业");
        text(item.name, 40, "行业名称");
        if (kind === "csi") text(item.source, 40, "行业来源");
        text(item.code, 12, "行业代码");
        check(
          !names.has(item.name) && !codes.has(item.code) && !names.has(item.code) && !codes.has(item.name),
          "行业重复或名称与代码冲突",
        );
        names.add(item.name);
        codes.add(item.code);
        value(item.excess);
        value(item.trend);
      }
      check(integer(raw.expected, names.size, 100, "行业总数") === raw.expected, "行业总数不正确");
    }
    return raw;
  });
  rows.sort((a, b) => a.available.localeCompare(b.available));
  return { format: input.format, rows };
}

// Cursor only moves forward. A revision cannot renew an old period's lifetime.
export function reader(history, clock, family = "market") {
  let next = 0,
    last = "";
  const latest = new Map();
  return (date) => {
    check(date >= last, "观测日期倒序");
    last = date;
    const at = cutAt(date, clock);
    while (next < history.rows.length && history.rows[next].available <= at) {
      const row = history.rows[next++],
        prev = latest.get(row.kind);
      if (!prev || row.date >= prev.date) latest.set(row.kind, row);
    }
    const fresh = (key, age) => {
      const v = latest.get(key);
      return v && Date.parse(date) - Date.parse(v.date) <= age * DAY ? v : null;
    };
    const market = fresh(family, 10),
      monthly = fresh("pmi", 50);
    const sectors = market?.industries || [];
    const breadth =
      sectors.length && sectors.length === market.expected
        ? (100 * sectors.filter((r) => r.trend > 0).length) / sectors.length
        : null;
    const votes = [monthly?.pmi >= 50, market?.erp >= 3, market?.trend > 0, breadth >= 50];
    const known = [monthly?.pmi, market?.erp, market?.trend, breadth].filter((v) => v != null).length;
    const yes = votes.filter(Boolean).length;
    const state = yes >= 3 ? "进攻" : yes + 4 - known < 2 ? "防守" : known < 4 ? "待核" : "中性";
    return { monthly, market, breadth, yes, known, state };
  };
}
