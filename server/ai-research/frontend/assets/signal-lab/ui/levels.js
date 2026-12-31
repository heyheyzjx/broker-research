import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import { horizons } from "../engine/cohorts.js?v=c965975be58b";
import { levels, lookbacks, skipped } from "../engine/levels.js?v=ae1b82c8909a";
import { observationLabels, points } from "./evidence.js?v=f4e82c59a626";
import {
  btn,
  color,
  compact,
  details,
  empty,
  flex,
  h,
  heading,
  jump,
  label,
  namesOf,
  note,
  num,
  pager,
  paint,
  panel,
  pct,
  plus,
  select,
  slice,
  stats,
  table,
} from "./elements.js?v=825085204486";

const ranges = ["0–20%", "20–40%", "40–60%", "60–80%", "80–100%"];
const signals = { any: "全部可判断日", on: "仅触发日", off: "仅未触发日" };
const buckets = { on: "触发", off: "未触发", unknown: "无法判断" };
const statusNames = {
  ...observationLabels,
  unknown: "信号无法判断",
  other: "不在信号范围",
  noValue: "当日指标缺值",
  early: "回看期未满",
  sparse: "历史读数不足",
};
const filters = {
  all: "全部复核日",
  mature: "已纳入",
  skipped: "未纳入",
  ...Object.fromEntries(ranges.map((title, i) => ["tier" + i, "纳入 · " + title])),
  ...Object.fromEntries(skipped.map((k) => [k, statusNames[k]])),
};
const range = (r) => ranges[r.level] ?? "—";
const days = (items) => Object.fromEntries(items.map((n) => [n, n + " 日"]));
const phaseLabel = (n) => (n ? "起点 " + n : "全部起点");

function sample(s) {
  check(!s.blind, "请先结束盲复盘");
  const r = levels(s.result, s.levels);
  const { year, filter } = s.levels;
  const visible = r.rows.filter((row) => {
    if (year && !row.date.startsWith(year + "-")) return false;
    if (filter === "skipped") return row.status !== "mature";
    if (filter.startsWith("tier")) return row.status === "mature" && filter === "tier" + row.level;
    return filter === "all" || row.status === filter;
  });
  return { r, visible };
}

export function levelCSV(s, detail) {
  check(!s.dirty, "请先运行回测，或撤回修改");
  const { r, visible } = sample(s);
  const { stamp, code, from, to } = s.result;
  const fields = [
    "研究编号",
    "规则编号",
    "数据编号",
    "标的",
    "数据类型",
    "研究起点",
    "研究截止日",
    "指标",
    "指标名称",
    "回看交易日",
    "最低有效读数",
    "信号范围",
    "观察天数",
    "复核间隔",
    "每组间隔复核次数",
    "选择起点",
  ];
  const meta = [
    stamp.runId,
    stamp.ruleId,
    stamp.dataId,
    code,
    stamp.simulated ? "合成样本" : "本机数据",
    from,
    to,
    r.metric,
    namesOf(s.result)[r.metric],
    r.lookback,
    r.minimum,
    signals[r.signal],
    r.horizon,
    r.interval,
    r.stride,
    phaseLabel(r.phase),
  ];
  if (detail)
    return csv(
      [
        ...fields,
        "年份筛选",
        "明细筛选",
        "复核日",
        "所属起点",
        "信号",
        "指标值",
        "历史起点",
        "历史终点",
        "历史有效读数",
        "低于当日",
        "等于当日",
        "历史分位(%)",
        "分位区间",
        "观察状态",
        "观察自",
        "观察至",
        "标的涨跌(%)",
      ],
      visible.map((x) => [
        ...meta,
        s.levels.year || "全部年份",
        filters[s.levels.filter],
        x.date,
        x.phase,
        buckets[x.bucket],
        x.value,
        x.priorFrom,
        x.priorTo,
        x.count,
        x.less,
        x.same,
        x.percentile,
        ranges[x.level] ?? "",
        statusNames[x.status],
        x.start,
        x.until,
        x.move,
      ]),
    );
  return csv(
    [
      ...fields,
      "复核年",
      "复核日数",
      "纳入总数",
      ...skipped.map((k) => statusNames[k]),
      "分位区间",
      "下界(含)",
      "上界",
      "含上界",
      "本层纳入",
      "均值(%)",
      "中位数(%)",
      "上涨比例(%)",
      "高低差(百分点)",
    ],
    [r.overall, ...r.years].flatMap((period) =>
      period.groups.map((g) => [
        ...meta,
        period.year || "全期",
        period.total,
        period.usable,
        ...skipped.map((k) => period.counts[k]),
        ranges[g.level],
        20 * g.level,
        20 * (g.level + 1),
        g.level === 4 ? "是" : "否",
        g.n,
        g.mean,
        g.median,
        g.up,
        period.diff,
      ]),
    ),
  );
}

function inputs(r, s) {
  const phases = { 0: phaseLabel(0) };
  if (r.stride > 1) for (const p of r.phases) phases[p.phase] = phaseLabel(p.phase) + " · " + (p.first || "无复核日");
  const field = (title, name, options) => label(title, select("level~" + name, options, r[name], "分层" + title));
  return flex(
    field("指标", "metric", namesOf(s.result)) +
      field("回看长度", "lookback", days(lookbacks)) +
      field("信号范围", "signal", signals) +
      field("观察窗口", "horizon", days(horizons)) +
      field("取样起点", "phase", phases),
    "controls level-controls",
  );
}

function chart(r) {
  const groups = r.overall.groups;
  const max = Math.max(...groups.map((g) => Math.abs(g.mean ?? 0)));
  const body = groups
    .map((g) => {
      const scale = max ? (Math.abs(g.mean ?? 0) / max) * 49 : 0;
      const side = g.mean > 0 ? "positive" : "negative";
      return (
        '<div class="level-band" role="row"><span role="cell">' +
        btn("level-open", ranges[g.level], {
          arg: g.level,
          cls: "text",
          disabled: !g.n,
          title: "查看 " + ranges[g.level] + " 纳入样本",
        }) +
        '</span><span role="cell">' +
        g.n +
        '</span><span class="cohort-axis" aria-hidden="true"><i class="' +
        side +
        '" style="width:' +
        scale +
        '%"></i></span><span role="cell">' +
        paint(g.mean) +
        '</span><span role="cell">' +
        paint(g.median) +
        '</span><span role="cell">' +
        pct(g.up, 1, false) +
        "</span></div>"
      );
    })
    .join("");
  const labels = ["历史分位", "纳入", "", "均值", "中位数", "上涨比例"]
    .map((k) =>
      k
        ? '<span role="columnheader">' + k + "</span>"
        : '<span class="level-axis-title" aria-hidden="true">标的涨跌均值 · 中线为零</span>',
    )
    .join("");
  return (
    '<div role="table" aria-label="分位区间表现" class="level-chart"><div class="level-band level-title" role="row">' +
    labels +
    "</div>" +
    body +
    "</div>"
  );
}

function yearly(r) {
  if (!r.years.length) return "";
  const cell = (g) => paint(g.mean) + " · " + g.n + " 次";
  return details(
    "逐年检查 · " + r.positive + " / " + r.comparable + " 个可比年份高位组均值较高",
    table(
      ["复核年", "纳入数", "低位均值 · 次数", "高位均值 · 次数", "高低差 (百分点)"],
      r.years.map((y) => [
        btn("level-year", y.year, { cls: "text", arg: y.year }),
        y.usable,
        cell(y.groups[0]),
        cell(y.groups[4]),
        points(y.diff),
      ]),
      "分层年度表现",
    ) +
      note("按复核日归年，起止年可能不完整。高位和低位都至少有一个纳入样本才计入可比年份。点击年份可核对该年的明细。"),
  );
}

function ledger(s, r, visible) {
  const years = Object.fromEntries([["", "全部年份"], ...r.years.map((y) => [y.year, y.year + " 年"])]);
  const tools = flex(
    select("level~year", years, s.levels.year, "分层复核年") +
      select("level~filter", filters, s.levels.filter, "分层明细筛选") +
      btn("export-levels", "导出明细", { arg: "detail", icon: "down", disabled: !visible.length }),
    "tight wrap outcome-tools",
  );
  return panel(
    heading(
      "分层明细",
      tools,
      "共 " + visible.length + " 条。筛选仅影响明细，导出覆盖全部匹配页。点击日期进入逐日复盘。",
    ) +
      (visible.length
        ? table(
            [
              "复核日",
              "指标值",
              "历史分位",
              "观察状态",
              "标的涨跌",
              "信号",
              "分位区间",
              "历史有效数",
              "低于 / 相等",
              "历史自",
              "历史至",
              "观察自",
              "观察至",
              "起点",
            ],
            slice(visible, s).map((v) => [
              jump(v.date),
              compact(v.value, 5),
              pct(v.percentile, 2, false),
              h(statusNames[v.status]),
              paint(v.move),
              buckets[v.bucket],
              range(v),
              v.count,
              v.less == null ? "—" : v.less + " / " + v.same,
              v.priorFrom || "—",
              v.priorTo || "—",
              jump(v.start),
              jump(v.until),
              v.phase,
            ]),
            "历史分位明细",
          ) + pager(s, visible.length)
        : empty("没有匹配的复核日", "可调整明细筛选或观察窗口。")),
    "level-ledger",
  );
}

export function levelView(s) {
  const { r, visible } = sample(s);
  const { overall: a } = r,
    high = a.groups[4],
    low = a.groups[0];
  const sampling = r.phase
    ? "每 " + r.stride * r.interval + " 个交易日取样一次，起点固定，剔除样本不改日历。"
    : r.stride > 1
      ? "相邻观察窗口可能重叠。可选固定起点使窗口不重叠。"
      : "当前观察窗口互不重叠。";
  const coverage = skipped
    .filter((k) => a.counts[k])
    .map((k) => statusNames[k] + " " + a.counts[k])
    .join("，");
  const explanation = details(
    "分位怎么算，哪些日期没纳入",
    "<p>以本次回测起点为界。指标沿用当时可见的收盘读数。每个复核日回看此前 " +
      r.lookback +
      " 个交易日，包含非复核日，不含当天。停牌、行情不可见和指标缺失占用日历位置，不当成零，不往前补。回看期须完整，至少有 " +
      r.minimum +
      " 个有效读数。</p>" +
      "<p>历史分位 =（低于当日的个数 + 等于当日的个数 ÷ 2）÷ 有效个数。用未取整的分位分层。各层含下界，只有最高层含上界。数值相同的样本不强制拆分，因此各层数量可能不同。</p>" +
      "<p>五层均须可判断，再按所选信号范围取样。由次日可买入的开盘至第 N 个交易日收盘，计入买入后除息的现金分红，不扣成本。这里只看标的涨跌，不要求账户实际买入。样本过少或重叠时，均值差容易受个别日期影响。</p>" +
      "<p>未纳入的复核日每次只计一个首要原因。依次核对信号、所选范围、当日指标、历史长度与读数、后续行情。表内分位在观察期完成前即可确定。</p>",
  );
  return (
    panel(
      heading(
        "指标分层",
        btn("export-levels", "导出分层", { arg: "summary", icon: "down" }),
        "观察指标处在自身历史不同位置时，标的随后 " + r.horizon + " 个交易日的涨跌。",
      ) +
        inputs(r, s) +
        stats(
          [
            ["纳入 / 复核", a.usable + " / " + a.total, "此前 " + r.lookback + " 日至少 " + r.minimum + " 个读数"],
            ["低位组均值", pct(low.mean), ranges[0] + " · " + low.n + " 次", color(low.mean)],
            ["高位组均值", pct(high.mean), ranges[4] + " · " + high.n + " 次", color(high.mean)],
            [
              "高低差",
              a.diff == null ? "—" : plus(a.diff) + num(a.diff),
              a.diff == null ? "两端都需有样本" : "高位减低位 · 百分点",
              color(a.diff),
            ],
          ],
          "cohort-stats",
        ) +
        (a.usable ? chart(r) : empty("当前范围没有可比较的样本", "请核对回看长度与观察窗口，或选择更长的研究区间。")) +
        note((a.usable ? "点击分位区间可查样本。" : "") + sampling) +
        (coverage ? note("未纳入 " + (a.total - a.usable) + " 次，" + coverage + "。") : "") +
        yearly(r) +
        explanation,
    ) + ledger(s, r, visible)
  );
}
