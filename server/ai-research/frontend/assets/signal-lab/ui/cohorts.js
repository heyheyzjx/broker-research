import { runSample, runsView } from "./trigger-runs.js?v=91f454975f87";
import { episodesView } from "./episodes.js?v=517bc3d7ed4c";
import { impactView } from "./window-impact.js?v=ddb27c167666";
import { balanceView } from "./calendar-balance.js?v=1316bae7facd";
import { pathPanel } from "./trajectory.js?v=dfe96768e40f";
import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { layers } from "../engine/policy.js?v=019038348ccf";
import { reasons } from "../engine/matching.js?v=f1c113aaee91";
import { cohorts, horizons } from "../engine/cohorts.js?v=141a0a384ef7";
import { observationLabels, points } from "./evidence.js?v=7053beaa4702";
import {
  btn,
  color,
  details,
  empty,
  flex,
  h,
  heading,
  jump,
  label,
  note,
  num,
  paint,
  pager,
  panel,
  pct,
  plus,
  select,
  slice,
  stats,
  table,
} from "./elements.js?v=825085204486";

const modes = { all: "五层全部通过", raw: "仅入场层" };
const buckets = { on: "触发", off: "未触发", unknown: "无法判断" };
const statuses = { ...observationLabels, unknown: "无法判断" };
const filters = {
  all: "全部复核日",
  on: "纳入的触发日",
  off: "纳入的未触发日",
  unknown: "无法判断",
  immature: statuses.immature,
  blocked: statuses.blocked,
  missing: statuses.missing,
};
const phaseTitle = (phase) => (phase ? "起点 " + phase : "全部起点");
const diff = (v) => (v == null ? "—" : plus(v) + num(v));
const days = Object.fromEntries(horizons.map((n) => [n, n + " 日"]));
function missing(x) {
  if (!x.on.n && !x.off.n) return "无样本";
  return !x.on.n ? "缺触发组" : !x.off.n ? "缺未触发组" : "";
}
function why(row) {
  const reason = row.reason;
  if (row.bucket === "unknown" && layers[reason]) return layers[reason] + "待确定";
  return reasons[reason] || "条件通过";
}

function sample(s) {
  check(!s.blind, "请先结束盲复盘");
  const report = cohorts(s.result, s.cohort);
  const { year, filter } = s.cohort;
  const visible = report.rows.filter((r) => {
    if (year && !r.date.startsWith(year + "-")) return false;
    if (filter === "on" || filter === "off") return r.status === "mature" && r.bucket === filter;
    return filter === "all" || filter === r.status;
  });
  return { report, visible };
}

// Both files include the run identity, actual sample specification and cut-off.
// Filtering the ledger has no effect on the population summarized by year.
export function cohortCSV(s, detail) {
  const { report: r, visible } = sample(s);
  const { stamp, code, to } = s.result;
  const head = [
    "研究编号",
    "规则编号",
    "数据编号",
    "标的",
    "数据类型",
    "研究截止日",
    "信号口径",
    "观察天数",
    "复核间隔",
    "每组间隔复核次数",
    "选择起点",
  ];
  const common = [
    stamp.runId,
    stamp.ruleId,
    stamp.dataId,
    code,
    stamp.simulated ? "合成样本" : "本机数据",
    to,
    modes[r.mode],
    r.horizon,
    r.interval,
    r.stride,
    phaseTitle(r.phase),
  ];
  if (detail) {
    return csv(
      [
        ...head,
        "明细筛选",
        "年份筛选",
        "复核日",
        "所属起点",
        "信号",
        "判断依据",
        "观察状态",
        "观察自",
        "观察至",
        "标的涨跌(%)",
      ],
      visible.map((v) => [
        ...common,
        filters[s.cohort.filter],
        s.cohort.year || "全部年份",
        v.date,
        v.phase,
        buckets[v.bucket],
        why(v),
        statuses[v.status],
        v.start,
        v.until,
        v.move,
      ]),
    );
  }
  const fields = ["纳入", "均值(%)", "中位数(%)", "上涨比例(%)"];
  const metrics = (item) => [item.n, item.mean, item.median, item.winRate];
  const line = (x, group, period) => [
    ...common,
    group,
    period,
    x.total,
    x.counts.unknown,
    x.counts.immature,
    x.counts.blocked,
    x.counts.missing,
    ...metrics(x.on),
    ...metrics(x.off),
    x.diff,
    missing(x) || "可比较",
    x === r.overall ? r.common : null,
    x === r.overall ? r.equalYears : null,
  ];
  return csv(
    [
      ...head,
      "汇总口径",
      "区间或起点",
      "复核日数",
      "无法判断",
      "观察期未满",
      "次日不可买",
      "行情不足或期末停牌",
      ...fields.map((k) => "触发组" + k),
      ...fields.map((k) => "未触发组" + k),
      "均值差(百分点)",
      "样本情况",
      "可比年数",
      "各年等权差(百分点)",
    ],
    [
      line(r.overall, "所选起点", "全期"),
      ...r.years.map((x) => line(x, "所选起点按复核年", x.year)),
      ...r.phases.map((x) => line(x, "逐起点独立核对", phaseTitle(x.phase))),
    ],
  );
}

function periodComparison(r) {
  const high = Math.max(0, ...r.years.map((y) => Math.abs(y.diff ?? 0)));
  const lines = r.years.map((y) => {
    const bar =
      y.diff == null || !high
        ? ""
        : '<i class="' +
          (y.diff < 0 ? "negative" : "positive") +
          '" style="width:' +
          (Math.abs(y.diff) * 50) / high +
          '%"></i>';
    return (
      '<div class="cohort-year" role="listitem">' +
      btn("cohort-year", y.year, { arg: y.year, cls: "text", title: "查看 " + y.year + " 年复核日" }) +
      '<span class="cohort-size">' +
      y.on.n +
      " / " +
      y.off.n +
      "</span>" +
      '<span class="cohort-axis" aria-hidden="true">' +
      bar +
      "</span>" +
      (y.diff == null ? '<span class="cohort-gap">' + missing(y) + "</span>" : points(y.diff)) +
      "</div>"
    );
  });
  if (!r.years.length) return empty("所选起点没有复核日");
  return (
    '<div class="cohort-year cohort-key"><span>复核年</span><span>触发 / 未触发</span><span>← 低于　·　高于 →</span><span>差值</span></div>' +
    '<div class="cohort-years" role="list" aria-label="各年均值差，单位为百分点">' +
    lines.join("") +
    "</div>"
  );
}
function breakdown(r) {
  const columns = [
    "复核日",
    "触发纳入",
    "触发均值",
    "未触发纳入",
    "未触发均值",
    "差值 / 百分点",
    "无法判断",
    "未满期",
    "不可买",
    "行情不足",
  ];
  const values = (x) => [
    x.total,
    x.on.n,
    paint(x.on.mean),
    x.off.n,
    paint(x.off.mean),
    points(x.diff),
    x.counts.unknown,
    x.counts.immature,
    x.counts.blocked,
    x.counts.missing,
  ];
  const valid = r.phases.filter((x) => x.diff != null);
  return (
    details(
      "逐年样本与排除原因",
      table(
        ["复核年", ...columns],
        r.years.map((y) => [h(y.year), ...values(y)]),
        "逐年核对",
      ),
    ) +
    (r.stride === 1
      ? ""
      : details(
          "更换观察起点 · " + valid.length + " 组可比较",
          note(
            "每隔 " +
              r.stride +
              " 次复核取样。同一起点内的窗口互不重叠，不同起点之间可能重叠。对照所有起点，不按结果挑选起点。",
          ) +
            table(
              ["起点", "首次复核", ...columns],
              r.phases.map((x) => [phaseTitle(x.phase), h(x.first || "—"), ...values(x)]),
              "不同观察起点",
              "",
              r.phase - 1,
            ),
        ))
  );
}

function ledger(s, r, rows) {
  const opts = s.cohort;
  const years = Object.fromEntries([["", "全部年份"], ...r.years.map((y) => [y.year, y.year + " 年"])]);
  const controls = flex(
    select("cohort~year", years, opts.year, "筛选复核年") +
      select("cohort~filter", filters, opts.filter, "筛选对照记录") +
      btn("export-cohorts", "导出明细", { arg: "detail", icon: "down", disabled: !rows.length }),
    "tight wrap outcome-tools",
  );
  return panel(
    heading("复核日明细", controls, "共 " + rows.length + " 条。筛选和导出覆盖全部匹配页，筛选只作用于明细。") +
      (rows.length
        ? table(
            ["复核日", "信号", "判断依据", "观察状态", "标的涨跌", "观察自", "观察至", "起点"],
            slice(rows, s).map((v) => [
              jump(v.date),
              h(buckets[v.bucket]),
              h(why(v)),
              h(statuses[v.status]),
              paint(v.move),
              jump(v.start),
              jump(v.until),
              v.phase,
            ]),
            "对照复核记录",
          ) + pager(s, rows.length)
        : empty("当前条件下没有复核日", "可以换一个起点或清除明细筛选。")),
    "cohort-ledger",
  );
}

export function cohortView(s) {
  if (s.runs?.episodes) return episodesView(s);
  const { report: r, visible } = s.runs ? runSample(s) : sample(s);
  const phases = { 0: r.stride > 1 ? "全部起点（可能重叠）" : "全部复核日" };
  if (r.stride > 1)
    for (const x of r.phases) phases[x.phase] = phaseTitle(x.phase) + (x.first ? " · " + x.first : " · 无复核日");
  const controls = flex(
    label("对照信号", select("cohort~mode", modes, r.mode, "对照信号")) +
      label("观察窗口", select("cohort~horizon", days, r.horizon, "对照窗口")) +
      label("取样起点", select("cohort~phase", phases, r.phase, "取样起点")),
    "controls",
  );
  const sampling = r.phase
    ? "从第 " + r.phase + " 次复核起，每 " + r.interval * r.stride + " 个交易日取一次，两组共用同一日历。"
    : r.stride > 1
      ? "相邻样本可能共享行情。选一个固定起点，可让两组的窗口都不重叠。"
      : "当前复核间隔下的观察窗口互不重叠。";
  if (s.runs) return runsView(s, r, visible, controls, sampling);
  const { on, off, total, diff: spread, counts } = r.overall;
  const excluded =
    "复核 " +
    total +
    " 次，无法判断 " +
    counts.unknown +
    " 次，观察期未满 " +
    counts.immature +
    " 次，次日不可买 " +
    counts.blocked +
    " 次，行情不足或期末停牌 " +
    counts.missing +
    " 次。";
  if (s.impact) return impactView(s, r, controls, sampling);
  if (s.balance) return balanceView(s, r, controls, sampling);
  const byGroup = (title, g) => [title, pct(g.mean), g.n + " 次纳入", color(g.mean)];
  const logic = details(
    "如何区分两组",
    "<p>每个复核日只看收盘判断。五层模式要求市场、入场、确认、风险否决和退出都有明确结论，前三层通过且后两层未触发才计入触发组。仅入场模式只看入场层。复核日缺行情、停牌或所需判断不全时单列，不进入任一组。</p>" +
      "<p>从下个交易日可买入的开盘到第 N 日收盘，计入买入后除息的现金分红。两组按同一规则排除未满期、不可买和行情不足的观察。与账户持仓、是否下单和交易费用无关，1 日窗口不代表可以当日卖出。</p>" +
      "<p>起点在判断和后续行情之前按复核顺序固定，不能判断或观察不全的日期仍占据原位。年份按复核日划分，观察期可能跨年。各年等权只平均两组都有样本的年份。样本数、市场环境和起点均会影响差值，结果仅用于描述。</p>",
  );
  return (
    panel(
      heading(
        "触发与未触发",
        flex(
          btn("cohort-runs", "首次与连续触发", { cls: "text" }) +
            btn("cohort-balance", "同期对照", { cls: "text" }) +
            btn("cohort-impact", "核对窗口重叠", { cls: "text" }) +
            btn("export-cohorts", "导出汇总", { arg: "summary", icon: "down", disabled: !total }),
          "tight wrap",
        ),
        "同一标的，均值差为触发组减去未触发组。",
      ) +
        controls +
        stats(
          [
            byGroup("触发均值", on),
            byGroup("未触发均值", off),
            ["均值差", diff(spread), "百分点", color(spread)],
            ["各年等权差", diff(r.equalYears), r.common + " 年可比 · 百分点", color(r.equalYears)],
          ],
          "compact cohort-stats",
        ) +
        (spread == null ? note(missing(r.overall) + "，无法计算均值差。") : "") +
        '<div class="cohort-comparison"><div>' +
        heading("每年的均值差", "", "单位为百分点。选择年份查看复核记录。") +
        periodComparison(r) +
        "</div><div>" +
        heading("两组涨跌", "", "上涨比例按涨幅大于零的次数计算。") +
        table(
          ["统计项", "触发", "未触发"],
          [
            ["纳入次数", on.n, off.n],
            ["平均涨跌", paint(on.mean), paint(off.mean)],
            ["中位数", paint(on.median), paint(off.median)],
            ["上涨比例", pct(on.winRate, 1, false), pct(off.winRate, 1, false)],
          ],
          "两组涨跌",
        ) +
        "</div></div>" +
        note(excluded + " " + sampling) +
        logic +
        breakdown(r),
    ) +
    pathPanel(s, r) +
    ledger(s, r, visible)
  );
}
