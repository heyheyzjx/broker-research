import { windowSpec } from "./evidence.js?v=d78cabef3ec9";
import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { h, heading, btn, stats, paint, num, pct, table, details } from "./elements.js?v=825085204486";

const points = (n) => (n == null ? "—" : (n > 0 ? "+" : "") + (n && Math.abs(n) < 0.005 ? n.toExponential(2) : num(n)));
const choice = (r) => (r.slot == null ? "无入选" : r.slot + 1 + " · " + r.name);
const reason = (r) => r.skip || (!r.changed ? "原规则入选" : r.failed.length ? "原规则未过门槛" : "原规则也达标");

export function fixedSpec(s, arg) {
  check(!s.dirty && s.walk && s.fixed?.origin === s.walk, "请先核对固定规则");
  const [key, index] = arg.split("~");
  check((key === "fixed" || key === "picked") && /^\d+$/.test(index) && s.walk.windows[index], "无效的对照窗口");
  const spec = windowSpec(s, "test~" + index);
  if (key === "picked") return spec;
  return {
    ...spec,
    title: "第 " + (Number(index) + 1) + " 段 · 固定原规则",
    request: { ...s.walk.models[0], start: spec.from, end: spec.request.end },
  };
}

function account(r, original) {
  const value = original ? r.fixed : r.selected;
  return (
    "<div>" +
    btn("fixed-open", original ? "固定" : "入选", {
      title: "核对第 " + (r.index + 1) + " 段" + (original ? "固定原规则" : "入选规则"),
      cls: "text",
      arg: (original ? "fixed~" : "picked~") + r.index,
      after: "arrow",
    }) +
    paint(value.returnPct) +
    "<small>回撤 " +
    pct(value.drawdown, 2, false) +
    " · 成交 " +
    value.filled +
    " 笔</small></div>"
  );
}

function period(r) {
  const stamp = "第 " + (r.index + 1) + " 段 · " + r.from + " 至 " + r.until;
  if (r.skip) return '<li class="fr-skip">' + h(stamp + " · " + r.skip) + "</li>";
  return (
    '<li><div class="fr-window"><strong>' +
    h(stamp) +
    "</strong><span>" +
    h(choice(r)) +
    "</span><small>" +
    h(reason(r)) +
    (r.fixed.stale ? " · 缺线 " + r.fixed.stale + " 日" : "") +
    "</small></div>" +
    account(r, false) +
    account(r, true) +
    '<div class="fr-gap"><strong>净收益差 ' +
    paint(r.gap, points(r.gap)) +
    "</strong><small>回撤差 " +
    points(r.drawdownGap) +
    "</small></div></li>"
  );
}

function groups(report) {
  const rows = [
    ["所有已检验", report.all],
    ["另选候选", report.switched],
    ["另选且原规则达标", report.both],
    ["另选且原规则未达标", report.gated],
  ];
  return details(
    "按训练门槛拆分",
    table(
      ["口径", "段数", "领先", "持平", "落后", "平均净收益差（百分点）"],
      rows.map(([name, group]) => [
        name,
        group.n,
        group.ahead,
        group.tied,
        group.behind,
        paint(group.average, points(group.average)),
      ]),
      "与固定原规则的样本外对照",
    ) +
      '<p class="lab-sub">原规则没过训练门槛时，仍按相同本金、费用和决策时点模拟它在检验期的结果。仅作对照，不能补入候选或替换入选者。</p>',
  );
}

export function fixedView(s) {
  if (s.blind || s.dirty || !s.walk?.evaluated) return "";
  const full = s.fixed?.origin === s.walk ? s.fixed.report : null;
  const title = heading(
    "换规则带来多少差异",
    full ? btn("export-fixed", "固定对照 CSV", { icon: "down" }) : btn("check-fixed", "核对固定规则"),
    "每段从相同本金独立起算。将入选方案与始终使用原规则的结果配对比较。固定规则为 1 · " +
      s.walk.models[0].policy.name +
      "。",
  );
  if (!full) return '<section class="lab-fixed">' + title + "</section>";
  const { all, switched } = full;
  return (
    '<section class="lab-fixed" tabindex="-1">' +
    title +
    stats(
      [
        ["全部平均差", points(all.average), all.n + " 段已检验"],
        ["另选平均差", points(switched.average), switched.n + " 段另选候选"],
        ["另选后领先", switched.ahead + " 段", "落后 " + switched.behind + " 段"],
        ["另选后持平", switched.tied + " 段", "原规则入选另有 " + (all.n - switched.n) + " 段"],
      ],
      "wc-stats",
    ) +
    '<p class="lab-sub">差值为入选减固定，单位为百分点。回撤差为正说明入选方案回撤更大。各段等权，原规则入选计零差，跳过的段不计入。</p>' +
    groups(full) +
    '<ol class="fr-pairs" aria-label="逐段核对固定规则">' +
    full.rows.map(period).join("") +
    "</ol></section>"
  );
}

export function fixedCSV(s) {
  const w = s.walk,
    review = s.fixed?.report;
  check(
    !s.blind && !s.dirty && w && s.fixed?.origin === w && review.runId === s.result.stamp.runId,
    "请先核对当前前推结果的固定规则",
  );
  const { all, switched } = review;
  return csv(
    [
      "研究编号",
      "标的",
      "训练方式",
      "初始训练日数",
      "检验日数",
      "训练最少平仓",
      "训练回撤上限%",
      "训练胜率下界%",
      "须超过持有",
      "段号",
      "训练起始",
      "训练截止",
      "检验起始",
      "检验截止",
      "固定规则",
      "原规则训练未通过原因",
      "入选编号",
      "入选名称",
      "状态",
      "跳过原因",
      "缺线日数",
      "入选成交笔数",
      "固定成交笔数",
      "入选净收益%",
      "固定净收益%",
      "净收益差(百分点)",
      "入选最大回撤%",
      "固定最大回撤%",
      "回撤差(百分点)",
      "全部计入段数",
      "全部平均差(百分点)",
      "另选计入段数",
      "另选平均差(百分点)",
    ],
    review.rows.map((r) => [
      review.runId,
      s.result.code,
      w.mode,
      w.train,
      w.test,
      w.min,
      w.drawdown,
      w.lower,
      w.requireExcess ? "是" : "否",
      r.index + 1,
      w.windows[r.index].from,
      w.windows[r.index].until,
      r.from,
      r.until,
      review.name,
      r.failed.join("、"),
      r.slot == null ? "" : r.slot + 1,
      r.name,
      r.skip ? "跳过" : reason(r),
      r.skip,
      r.fixed?.stale,
      r.selected?.filled,
      r.fixed?.filled,
      r.selected?.returnPct,
      r.fixed?.returnPct,
      r.gap,
      r.selected?.drawdown,
      r.fixed?.drawdown,
      r.drawdownGap,
      all.n,
      all.average,
      switched.n,
      switched.average,
    ]),
  );
}
