import {
  btn,
  details,
  empty,
  flex,
  h,
  heading,
  jump,
  note,
  pager,
  paint,
  select,
  slice,
  stats,
  table,
} from "./elements.js?v=825085204486";
import { observationLabels } from "./evidence.js?v=06868bc7bd82";
import { orderStatus, actions, decisions } from "../engine/archive.js?v=6fbda32deee6";
import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { bands, compareDecisions, focus, pairs } from "../engine/decisions.js?v=bc9f20d258ad";

function current(s) {
  check(!s.blind, "请先结束盲复盘");
  return compareDecisions(s.result.days, s.notes, s.outcomes, s.filter);
}

const stance = (value) => (value === null ? "仅观察" : value ? "持有" : "空仓");
const reached = (row) => (row.reached === null ? "尚无次日" : row.reached ? "达到" : "未达到");
const execution = (s, row) => (row.order ? orderStatus(s.result.orders[row.order - 1]) : "无委托");
const mode = (v) => (v === "blind" ? "盲复盘" : "事后笔记");
const measure = "次日开盘至窗口末收盘，含息未扣费，所有方向按标的涨跌";

export function decisionsCSV(s) {
  const r = current(s);
  const { stamp, code, to } = s.result;
  return csv(
    [
      "研究编号",
      "规则编号",
      "数据编号",
      "数据类型",
      "标的",
      "研究截止日",
      "笔记类型",
      "窗口(交易日)",
      "排除重叠",
      "信心筛选",
      "明细筛选",
      "判断日",
      "我的判断",
      "信心(%)",
      "信心分组",
      "我的取向",
      "策略动作",
      "策略目标",
      "判断对照",
      "方向分歧",
      "策略委托结果",
      "次日",
      "次日实际仓位",
      "次日是否达到策略目标",
      "观察至",
      "观察状态",
      "计入统计",
      "标的含息涨跌(%)",
      "已写复核",
      "分歧待复核",
      "涨跌口径",
    ],
    r.visible.map((x) => [
      stamp.runId,
      stamp.ruleId,
      stamp.dataId,
      s.info.simulated ? "合成样本" : "本机数据",
      code,
      to,
      mode(x.note.mode),
      r.horizon,
      r.separate ? "是" : "否",
      bands[r.band],
      focus[r.filter],
      x.date,
      actions[x.note.action],
      x.note.confidence,
      bands[x.band],
      stance(x.mine),
      decisions[x.decision],
      stance(x.intended),
      pairs[x.pair],
      x.mine === null ? "" : x.different ? "是" : "否",
      execution(s, x),
      x.start,
      x.actual === null ? "" : stance(x.actual),
      reached(x),
      x.until,
      observationLabels[x.status],
      x.included ? "是" : "否",
      x.move,
      x.note.review ? "是" : "否",
      x.pending ? "是" : "否",
      measure,
    ]),
  );
}

function summary(r) {
  const c = r.counts,
    d = r.different;
  const metrics = stats(
    [
      ["当前信心范围", c.total + " / " + r.population, mode(r.mode) + " · " + bands[r.band]],
      ["方向分歧", d.total, "纳入涨跌 " + d.included + " 笔"],
      ["分歧待复核", d.pending, "已纳入且未写复核"],
      ["次日未达目标", c.missed, "全组 · 另有 " + c.awaiting + " 笔尚无次日"],
    ],
    "compact outcome-counts",
  );
  if (!c.total) return metrics + empty("当前信心范围内没有判断", "可选择「全部信心」重新查看。");
  const groups = r.groups.filter((g) => g.total);
  const grid = table(
    ["判断对照", "纳入 / 总笔数", "涨 / 平 / 跌", "平均涨跌", "涨跌中位数", "次日未达目标", "分歧待复核"],
    groups.map((g) => [
      pairs[g.key],
      g.included + " / " + g.total,
      g.included ? [g.up, g.flat, g.down].join(" / ") : "—",
      paint(g.mean),
      paint(g.median),
      g.missed,
      g.key === "add" || g.key === "reduce" ? g.pending : "—",
    ]),
    "笔记与策略的方向对照",
  );
  return metrics + grid + note("涨跌只统计已纳入的观察。分歧与未达目标分别按决策和执行判断，允许出现在同一笔。");
}

function detail(s, r) {
  const controls = flex(
    select("filter", focus, r.filter, "筛选对照明细") +
      btn("export-decisions", "导出对照", {
        icon: "down",
        disabled: !r.visible.length,
        title: "导出对照明细，不含笔记正文",
      }),
    "wrap tight outcome-tools",
  );
  const head = heading("对照明细", controls, "共 " + r.visible.length + " 笔 · 只筛选明细和导出");
  if (!r.visible.length) return head + empty("没有符合当前筛选的判断");
  const page = slice(r.visible, s);
  return (
    head +
    table(
      [
        "判断日",
        "判断对照",
        "标的涨跌",
        "观察状态",
        "我的判断",
        "信心",
        "策略动作",
        "次日实际",
        "目标",
        "委托结果",
        "观察至",
        "笔记",
      ],
      page.map((x) => [
        jump(x.date),
        pairs[x.pair],
        paint(x.move),
        h(observationLabels[x.status]),
        actions[x.note.action],
        h(x.note.confidence) + "%",
        decisions[x.decision],
        x.actual === null ? "—" : stance(x.actual),
        reached(x),
        h(execution(s, x)),
        jump(x.until),
        btn("outcome-note", x.note.review ? "查看复核" : "写复核", { cls: "text", arg: x.date }),
      ]),
      "笔记与策略对照明细",
      "",
      page.findIndex((x) => x.date === s.result.days[s.index].date),
    ) +
    pager(s, r.visible.length)
  );
}

export function decisionsView(s, controls) {
  const r = current(s);
  const head = heading("判断与策略对照", controls, measure + "。");
  if (!r.population) return head + empty("还没有" + mode(r.mode) + "判断", "选择其他笔记类型或先写一笔判断。");
  return (
    '<div class="outcome-report">' +
    head +
    (r.mode === "review" ? note("事后笔记可能已见到后续结果，单独统计。") : "") +
    heading("判断日想持有还是空仓", flex(select("outcomes~band", bands, r.band, "按信心分组"), "wrap outcome-tools")) +
    summary(r) +
    details(
      "怎样核对决策和执行",
      [
        "模拟买入和持有按持有看，模拟卖出和回避按空仓看。仅观察单列，不算分歧。信心只用于分组。",
        "委托买入和持仓表示策略希望持有，委托卖出和等待表示希望空仓。次日实际按开盘执行后的有无仓位核对，忽略次日晚发出的新指令。",
        "次日须可买入才计算标的涨跌。回避和卖出不计反向收益。分组均值不能代替交易回报，少量样本容易受个别日期影响。",
        r.separate
          ? "先按本类型全部判断排除重叠，再按信心与分歧筛选。被排除的涨跌只供回看。"
          : "窗口可以重叠，多笔判断可能覆盖同一段行情。",
      ]
        .map((text) => note(text))
        .join(""),
    ) +
    (r.counts.total ? detail(s, r) : "") +
    "</div>"
  );
}
