import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import { cohorts } from "../engine/cohorts.js?v=c965975be58b";
import { calendarBalance } from "../engine/calendar-balance.js?v=8e56f039388f";
import { observationLabels } from "./evidence.js?v=f4e82c59a626";
import {
  btn,
  color,
  details,
  empty,
  flex,
  heading,
  h,
  jump,
  label,
  note,
  num,
  paint,
  pager,
  panel,
  plus,
  select,
  slice,
  stats,
  table,
} from "./elements.js?v=825085204486";

const grains = { month: "按月", quarter: "按季度", year: "按年" };
const weights = { equal: "各期等权", smaller: "按较小组次数加权" };
const limits = { 1: "1 次", 3: "3 次", 5: "5 次", 10: "10 次" };
const sides = { on: "触发", off: "未触发", unknown: "无法判断" };
const labelOf = (r) => (r.status === "unknown" ? "无法判断" : observationLabels[r.status]);
const gap = (value) => (value == null ? "—" : plus(value) + num(value, 3));
const pair = (group) => group.on + " / " + group.off;
const put = (v) => paint(v, gap(v));
const fraction = (weight, mass) => (weight ? (100 * weight) / mass : 0);

function read(s, source) {
  check(!s.blind && s.view === "study" && s.tab === "cohorts" && s.balance, "请先打开同期对照");
  const r = source || cohorts(s.result, s.cohort);
  const data = calendarBalance(r.rows, s.balance);
  const selected = s.balance.selected;
  const item = selected && data.entries.find((x) => x.key === selected);
  check(!selected || item, "选择的时段已变化，请重新选择");
  return { r, data, item };
}

export function balanceCSV(s, detail) {
  const { r, data: d } = read(s);
  const { stamp, code, to } = s.result;
  const columns = [
    "研究编号",
    "规则编号",
    "数据编号",
    "标的",
    "研究截止日",
    "数据类型",
    "对照信号",
    "观察天数",
    "复核间隔",
    "抽样间隔(复核次数)",
    "选定起点",
    "分段",
    "每组最少次数",
    "加权口径",
    "全样本差(百分点)",
    "可比期原始差(百分点)",
    "同期加权差(百分点)",
    "可比期数",
    "可比期触发次数",
    "可比期未触发次数",
    "复核期",
    "入选状态",
    "每期权重(%)",
    "复核日数",
    "触发次数",
    "未触发次数",
    "排除次数",
    "触发均值(%)",
    "未触发均值(%)",
    "期内差(百分点)",
    "剔除此期后(百分点)",
  ];
  const common = [
    stamp.runId,
    stamp.ruleId,
    stamp.dataId,
    code,
    to,
    stamp.simulated ? "合成样本" : "本机数据",
    r.mode === "all" ? "五层全部通过" : "仅入场层",
    r.horizon,
    r.interval,
    r.stride,
    r.phase || "全部",
    grains[d.grain],
    d.minimum,
    weights[d.weighting],
    d.pooled,
    d.restricted,
    d.adjusted,
    d.eligible,
    d.common.on,
    d.common.off,
  ];
  if (detail) columns.push("复核日", "所属起点", "组别", "观察状态", "参与同期差", "观察自", "观察至", "标的涨跌(%)");
  const rows = [];
  for (const g of d.entries) {
    const values = [
      ...common,
      g.key,
      g.reason,
      fraction(g.weight, d.mass),
      g.rows.length,
      g.on,
      g.off,
      g.rows.length - g.on - g.off,
      g.meanOn,
      g.meanOff,
      g.gap,
      g.without,
    ];
    if (!detail) rows.push(values);
    else
      for (const t of g.rows)
        rows.push([
          ...values,
          t.date,
          t.phase,
          sides[t.bucket],
          labelOf(t),
          g.weight && t.status === "mature" ? "是" : "否",
          t.start,
          t.until,
          t.move,
        ]);
  }
  return csv(columns, rows);
}

function ledger(s, d, item) {
  const content = item
    ? table(
        ["复核日", "组别", "观察状态", "参与同期差", "涨跌", "观察自", "观察至"],
        slice(item.rows, s).map((r) => [
          jump(r.date),
          h(sides[r.bucket]),
          h(labelOf(r)),
          item.weight && r.status === "mature" ? "是" : "否",
          paint(r.move),
          jump(r.start),
          jump(r.until),
        ]),
        "本期复核日",
      )
    : table(
        ["复核期", "触发 / 未触发", "期内差", "剔除此期后", "权重", "纳入判断", "触发均值", "未触发均值", "排除"],
        slice([...d.entries].reverse(), s).map((g) => [
          btn("balance-period", g.key, { arg: g.key, cls: "text" }),
          pair(g),
          put(g.gap),
          put(g.without),
          num(fraction(g.weight, d.mass)) + "%",
          h(g.reason),
          paint(g.meanOn),
          paint(g.meanOff),
          g.rows.length - g.on - g.off,
        ]),
        "逐期重算",
      );
  return panel(
    heading(
      item ? item.key + " · " + item.reason : "逐期核对",
      item ? btn("balance-period", "返回各期", { cls: "text", arg: "" }) : "",
      item
        ? "触发 / 未触发 " + pair(item) + "。排除的复核日仍在原起点，行数不等于有效样本数。"
        : "按复核日从近到远列出。差值单位为百分点。点期名查看每次复核，未过门槛的期内差仅供查阅。",
    ) +
      (d.entries.length
        ? content + pager(s, item ? item.rows.length : d.entries.length)
        : empty("这一取样起点暂无复核日", "可更换起点查看。")),
    "cohort-ledger balance-ledger",
  );
}

export function balanceView(s, source, controls, sampling) {
  const { data: d, item } = read(s, source);
  const pick = flex(
    label("分段", select("balance~grain", grains, d.grain, "按哪种日历分段")) +
      label("每组最少次数", select("balance~minimum", limits, d.minimum, "每组最少次数")) +
      label("同期权重", select("balance~weighting", weights, d.weighting, "同期权重")),
    "controls",
  );
  const span =
    d.low == null
      ? "至少需要两个可比期才能逐期剔除。"
      : "每次剔除一个可比期后重新分配权重，均值差范围 " + gap(d.low) + " 到 " + gap(d.high) + " 个百分点。";
  const shifts =
    d.pooled * d.adjusted < 0
      ? "全样本差与同期差方向相反。请核对不可比时段和各期权重。"
      : d.low < 0 && d.high > 0
        ? "剔除不同的单期会出现相反方向，结果对时段选择敏感。"
        : "";
  const desc = d.eligible
    ? "共 " + d.eligible + " / " + d.entries.length + " 期可比。" + span + shifts
    : "没有一期的两组同时达到次数门槛，无法计算同期差。";
  return (
    panel(
      heading(
        "同期对照",
        btn("cohort-balance", "返回触发与未触发", { cls: "text" }),
        "触发均值减未触发均值，单位为百分点。两组在可比时段使用相同权重。",
      ) +
        controls +
        pick +
        stats(
          [
            ["全样本差", gap(d.pooled), "触发 / 未触发 " + pair(d.all), color(d.pooled)],
            ["可比期原始差", gap(d.restricted), "触发 / 未触发 " + pair(d.common), color(d.restricted)],
            ["同期加权差", gap(d.adjusted), weights[d.weighting], color(d.adjusted)],
          ],
          "compact balance-stats",
        ) +
        note(desc) +
        details(
          "样本如何筛选和加权",
          "<p>按复核日分段。全样本差包含两组的全部有效观察。可比期原始差仅保留两组都达到次数门槛的时段，再合并各期、分别平均。</p>" +
          "<p>同期加权差先逐期计算两组均值差，再等权或按各期较小组的有效次数加权。保留两组全部有效观察，不从较大组抽样。</p><p>" +
          h(sampling) +
          "观察可跨期，样本少或行情集中会影响结果。用于事后核对，不能据此认定信号有因果作用。</p>",
        ) +
        flex(
          btn("export-balance", "导出各期", { arg: "summary", icon: "down", disabled: !d.entries.length }) +
            btn("export-balance", "导出全部复核日", { arg: "days", icon: "down", disabled: !d.entries.length }),
          "tight wrap",
        ),
      "balance-sheet",
    ) + ledger(s, d, item)
  );
}
