// Pure values shared by the browser worker and the command-line replay.
export const ENGINE = "research-1.0";
export const DAY = 86400000;
export class ResearchError extends Error {
  constructor(message, path = "") {
    super((path ? path + " · " : "") + message);
    this.name = "ResearchError";
    this.path = path;
  }
}
export function check(ok, message, path) {
  if (!ok) throw new ResearchError(message, path);
}
export const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
export const record = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
export function fields(o, keys, path) {
  check(record(o), "此处应为一组字段", path);
  for (const k of Object.keys(o)) check(keys.includes(k), "不支持字段 " + k.slice(0, 40), path);
  return o;
}
export function list(a, max, path, min = 0) {
  check(Array.isArray(a) && a.length >= min && a.length <= max, "需要 " + min + " 至 " + max + " 项", path);
  return a;
}
export function text(value, max, path, allowEmpty = false) {
  check(typeof value === "string", "需要文本", path);
  const v = value.trim();
  check(
    (allowEmpty || v.length) && v.length <= max && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v),
    "请填写有效文本，最多 " + max + " 字",
    path,
  );
  return v;
}
export function number(v, min, max, path, { integer = false } = {}) {
  if (typeof v === "string" && /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(v.trim())) v = Number(v);
  check(
    Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isInteger(v)),
    "应为 " + min + " 至 " + max + " 的" + (integer ? "整数" : "数值"),
    path,
  );
  return v;
}
export const integer = (v, min, max, path) => number(v, min, max, path, { integer: true });
export function choice(v, allowed, path) {
  check(allowed.includes(v), "可选值为 " + allowed.join("、"), path);
  return v;
}
export function flag(v, path) {
  check(typeof v === "boolean", "需要布尔值", path);
  return v;
}
export function codeOf(v, path) {
  const x = text(v, 28, path);
  check(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(x), "标的代码只能含字母、数字、点、横线和下划线", path);
  return x.toUpperCase();
}
export const identRx = /^[A-Za-z\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff]{0,31}$/;
export function ident(x, path) {
  const name = text(x, 32, path);
  check(
    identRx.test(name) &&
      !own(Object.prototype, name) &&
      !["prototype", "Infinity", "NaN", "null", "true", "false"].includes(name),
    "请使用字母或汉字开头的指标名，可含数字或下划线",
    path,
  );
  return name;
}
export function dateOf(v, path) {
  check(
    typeof v === "string" &&
      /^(?:19|20|21)\d\d-\d\d-\d\d$/.test(v) &&
      Number.isFinite(Date.parse(v + "T00:00:00Z")) &&
      new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v,
    "请用 YYYY-MM-DD 填写有效日期",
    path,
  );
  return v;
}
// The study clock is fixed to Beijing time, regardless of the host timezone.
export function timeOf(raw, path) {
  check(typeof raw === "string", "缺少发布时间或可用时间", path);
  const parts = raw
    .trim()
    .match(
      /^(\d{4}-\d\d-\d\d)[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?(Z|[+-](?:0\d|1[0-4]):[0-5]\d)?$/,
    );
  check(parts, "时间格式应为 YYYY-MM-DD HH:mm[:ss]，未指定时区按北京时间", path);
  const [, d, h, m, s = "00", ms = "000", zone = "+08:00"] = parts;
  dateOf(d, path);
  const stamp = Date.parse(d + "T" + h + ":" + m + ":" + s + "." + ms.padEnd(3, "0") + zone);
  check(Number.isFinite(stamp), "时间或时区无效", path);
  return new Date(stamp + 8 * 3600000).toISOString().slice(0, 23) + "+08:00";
}
export const cutAt = (date, clock) => date + "T" + clock + ":00.000+08:00";
export function decisionTime(clock) {
  check(
    typeof clock === "string" && /^(?:1[5-9]|2[0-3]):[0-5]\d$/.test(clock),
    "决策时间须在北京时间 15:00–23:59",
    "信号时点",
  );
  return clock;
}
export const round = (x, n = 6) => (Number.isFinite(x) ? Math.round(x * 10 ** n) / 10 ** n : null);
export const ratio = (n, d) => (d === 0 ? null : n / d);
export const sum = (values) => values.reduce((a, v) => a + v, 0);
export const mean = (values) => (values.length ? sum(values) / values.length : null);
export const median = (values) => {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return (sorted[Math.floor((values.length - 1) / 2)] + sorted[Math.floor(values.length / 2)]) / 2;
};
export const cmp = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
export const clone = (o) => JSON.parse(JSON.stringify(o));

export function stable(value, depth = 0) {
  check(depth < 36, "输入嵌套过深");
  if (Array.isArray(value)) return "[" + value.map((x) => stable(x, depth + 1)).join(",") + "]";
  if (record(value))
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + stable(value[k], depth + 1))
        .join(",") +
      "}"
    );
  check(value !== undefined && (typeof value !== "number" || Number.isFinite(value)), "存在不可保存的字段值");
  return JSON.stringify(value);
}
// Short deterministic IDs are for matching local studies, never for access or signatures.
export function idFor(value) {
  const s = stable(value);
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ s.charCodeAt(i);
  }
  return [a, b].map((v) => (v >>> 0).toString(16).padStart(8, "0")).join("");
}
export const dayDistance = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;
export const asMoney = (cents) => cents / 100;
