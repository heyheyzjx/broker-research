import { check, text } from "./common.js?v=028d5d23d73b";

// RFC 4180, including quoted commas, CRLF and double quotes. Preserve codes with leading zeros.
export function csvRows(raw, title = "CSV") {
  check(typeof raw === "string" && raw.length < 32 * 1024 * 1024, "文件过大或内容为空", title);
  raw = raw.replace(/^\uFEFF/, "");
  const rows = [];
  let quoted = false,
    closed = false,
    val = "",
    row = [];
  function push() {
    check(row.length < 50 && val.length < 16384, "列数或字段长度超限", title);
    row.push(val.trim());
    val = "";
    closed = false;
  }
  for (let i = 0; i <= raw.length; i++) {
    const ch = i === raw.length ? "\n" : raw[i];
    if (quoted) {
      if (ch === '"') {
        if (raw[i + 1] === '"') {
          val += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else val += ch;
    } else if (ch === ",") push();
    else if (ch === "\r" || ch === "\n") {
      push();
      if (row.some((v) => v !== "")) rows.push(row);
      check(rows.length <= 100001, "行数超出限制", title);
      row = [];
      if (ch === "\r" && raw[i + 1] === "\n") i++;
    } else if (ch === '"' && val === "" && !closed) quoted = true;
    else {
      check(!closed && ch !== '"', "引号位置不正确，请核对第 " + (rows.length + 1) + " 行", title);
      val += ch;
    }
  }
  check(!quoted && rows.length, "缺少表头或引号未闭合", title);
  return rows;
}
const alias = {
  sector: "行业|行业名称",
  code: "代码|证券代码|基金代码|标的代码",
  name: "名称|简称|基金名称|标的名称|指标名",
  venue: "市场|交易所",
  lot: "每手份额|每手数量|交易单位",
  tick: "最小报价|最小价位|最小变动价位",
  start: "起始日期|上市日期",
  end: "截止日期|终止日期",
  date: "日期|交易日|交易日期|指标日期|数据日期",
  open: "开盘|开盘价",
  high: "最高|最高价",
  low: "最低|最低价",
  close: "收盘|收盘价",
  volume: "成交量|成交量(份)|成交量（份）",
  status: "交易状态|状态",
  upper: "涨停价",
  lower: "跌停价",
  published_at: "发布时间|公布时间|公告时间",
  available_at: "可用时间|获知时间",
  revision: "修订号|版本|版本号",
  id: "事件编号|编号",
  record_date: "权益登记日|登记日",
  ex_date: "除息日",
  pay_date: "到账日|发放日",
  cash: "每份分红|每份现金|每份派现",
  value: "数值|指标值",
  source: "来源|数据来源",
};
const headings = new Map();
for (const [key, labels] of Object.entries(alias))
  for (const name of [key, ...labels.split("|")]) headings.set(name, key);
export const columns = {
  instruments: ["code", "name", "venue", "lot", "tick", "start", "end", "sector"],
  calendar: ["date"],
  bars: [
    "code",
    "date",
    "open",
    "high",
    "low",
    "close",
    "volume",
    "status",
    "upper",
    "lower",
    "published_at",
    "available_at",
    "revision",
  ],
  dividends: ["code", "id", "record_date", "ex_date", "pay_date", "cash", "published_at", "available_at"],
  factors: ["code", "name", "date", "value", "published_at", "available_at", "revision", "source"],
};
export const fileNames = {
  instruments: "标的清单",
  calendar: "交易日历",
  bars: "未复权日线",
  dividends: "现金分红",
  factors: "外部指标",
};
export function parseCSV(raw, kind) {
  const title = fileNames[kind];
  const [header, ...rows] = csvRows(raw, title);
  check(columns[kind], "未知文件类型");
  const names = header.map((s) => headings.get(s.toLowerCase()));
  header.forEach((s, i) => {
    check(names[i] && columns[kind].includes(names[i]), "无法识别列 “" + s.slice(0, 40) + "”，请按模板整理", title);
  });
  check(new Set(names).size === names.length, "发现重复列", title);
  const required = {
    instruments: ["code", "name"],
    calendar: ["date"],
    bars: ["date", "open", "high", "low", "close", "volume"],
    dividends: ["record_date", "ex_date", "pay_date", "cash", "published_at", "available_at"],
    factors: ["name", "date", "value", "published_at", "available_at"],
  }[kind];
  for (const name of required) check(names.includes(name), "缺少 " + name + " 列", title);
  return rows.map((row, i) => {
    check(row.length === names.length, "第 " + (i + 2) + " 行的列数和表头不一致", title);
    return Object.fromEntries(row.flatMap((v, j) => (v === "" ? [] : [[names[j], v]])));
  });
}
// Text intended for a spreadsheet must not be interpreted as a formula.
export function cell(v) {
  if (v == null) return "";
  const s =
    typeof v === "string" && /^[\uFEFF\s]*[=+@\-＝＋＠－]/u.test(v) && !/^-\d+(?:\.\d+)?$/.test(v)
      ? "'" + v
      : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export function csv(columns, rows) {
  return "\uFEFF" + [columns, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
export function tableCSV(data, kind) {
  const keys =
    kind === "instruments" && data.instruments && !data.instruments.some((i) => i.sector)
      ? columns.instruments.filter((x) => x !== "sector")
      : columns[kind];
  check(keys && data[kind], "数据表不存在");
  return csv(
    keys,
    data[kind].map((row) => (kind === "calendar" ? [row] : keys.map((k) => row[k]))),
  );
}
export function fromCSV(input, meta = {}) {
  check(meta.unadjusted === true, "请确认使用未复权原始价格，分红另列。");
  const tables = Object.fromEntries(Object.keys(columns).map((k) => [k, input[k] ? parseCSV(input[k], k) : []]));
  const warnings = [];
  if (!input.instruments) {
    const codes = [...new Set(tables.bars.map((b) => b.code || meta.code).filter(Boolean))];
    check(codes.length === 1, "多标的请上传标的清单，单标的可填写代码", "标的清单");
    tables.instruments = [
      { code: codes[0], name: meta.name || codes[0], lot: meta.lot || 100, tick: meta.tick || 0.001, venue: "CN" },
    ];
    warnings.push("未提供独立标的清单，采用输入的代码与交易单位。");
  }
  if (tables.instruments.length === 1) {
    for (const r of [...tables.bars, ...tables.dividends]) if (!r.code) r.code = tables.instruments[0].code;
  }
  if (!input.calendar) {
    warnings.push("交易日历根据日线推导，无法核实整日缺失。");
    tables.calendar = [...new Set(tables.bars.map((b) => b.date))].sort();
  } else tables.calendar = tables.calendar.map((r) => r.date);
  if (!input.dividends) warnings.push("未提供分红文件，按无分红模拟。");
  return {
    ...tables,
    format: "lab-data/1",
    price: "raw",
    simulated: meta.simulated === true,
    source: text(meta.source || "本机 CSV", 100, "来源"),
    warnings,
  };
}
