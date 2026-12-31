import { check, own } from "../engine/common.js?v=028d5d23d73b";
import { disposition } from "../engine/disposition.js?v=e4b8a256dc83";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import { reasons } from "../engine/matching.js?v=48eec8d683e9";
import { observationLabels } from "./evidence.js?v=f4e82c59a626";
import {
  h,
  pct,
  money,
  paint,
  btn,
  jump,
  flex,
  label,
  select,
  heading,
  stats,
  panel,
  note,
  empty,
  slice,
  pager,
} from "./elements.js?v=825085204486";

export const eventModes = { all: "五层全部通过", raw: "仅入场层", edge: "首次转为通过" };
export const stages = {
  occupied: "已有持仓",
  cooldown: "冷却期",
  filters: "其他条件未通过",
  edge: "等待重新触发",
  small: "不足一手",
  pending: "买单待执行",
  failed: "买单未成交",
  open: "持仓未平",
  closed: "已平仓",
};
const observe = { all: "全部观察状态", ...observationLabels };

function selection(s) {
  check(!s.blind && s.eventExec && s.events && s.view === "study" && s.tab === "events", "请先打开成交去向");
  const { stage, status } = s.execFilter;
  check((stage === "all" || own(stages, stage)) && own(observe, status), "请选择成交去向和观察状态");
  const report = disposition(s.result, s.events);
  const rows = report.rows
    .filter((r) => (stage === "all" || r.stage === stage) && (status === "all" || r.point.status === status))
    .reverse();
  return { report, rows };
}

export function executionCSV(s) {
  const { rows } = selection(s);
  const { stamp, code, to } = s.result;
  const e = s.events;
  return csv(
    [
      "研究编号",
      "规则编号",
      "数据编号",
      "标的",
      "数据类型",
      "研究截止日",
      "信号口径",
      "观察日数",
      "排除重叠",
      "信号日",
      "五层通过",
      "决策原因",
      "成交去向",
      "观察状态",
      "观察至",
      "标的含息涨跌(%)",
      "买入记录编号",
      "委托数量",
      "买入限价",
      "执行日",
      "买单结果",
      "买入成交价",
      "交易编号",
      "退出信号日",
      "退出原因",
      "卖出委托编号",
      "卖出成交日",
      "卖出成交价",
      "已平仓佣金(元)",
      "已平仓分红(元)",
      "已平仓盈亏(元)",
      "已平仓收益率(%)",
    ],
    rows.map(({ date, qualified, reason, stage, point, order, trade }) => [
      stamp.runId,
      stamp.ruleId,
      stamp.dataId,
      code,
      stamp.simulated ? "合成样本" : "本机数据",
      to,
      eventModes[e.mode],
      e.focus,
      e.separate ? "是" : "否",
      date,
      qualified ? "是" : "否",
      reasons[reason],
      stages[stage],
      observationLabels[point.status],
      point.until,
      point.move,
      order?.id,
      order?.qty,
      order?.limit,
      order?.execution,
      order ? reasons[order.status] : null,
      order?.price,
      trade?.id,
      trade?.exitSignal,
      trade ? reasons[trade.reason] : null,
      trade?.sellOrder,
      trade?.exit,
      trade?.sell,
      trade?.commission,
      trade?.dividends,
      trade?.pnl,
      trade?.returnPct,
    ]),
  );
}

function summary({ rows, submitted, filled, settled, counts }, active) {
  const ratio = (n, total) => (total ? pct((100 * n) / total, 1, false) : "—");
  const keys = ["all", ...Object.keys(stages)].filter((k) => k === "all" || counts[k] || k === active);
  const buttons = keys.map((k) => {
    const n = k === "all" ? rows.length : counts[k] || 0;
    return btn("exec-stage", (k === "all" ? "全部去向" : stages[k]) + " · " + n, {
      arg: k,
      selected: k === active,
      cls: "exec-stage",
    });
  });
  return (
    stats(
      [
        ["信号触发", rows.length + " 次", "含重叠及观察期未满"],
        ["有效买单", submitted + " 笔", "占触发 " + ratio(submitted, rows.length)],
        ["买入成交", filled + " 笔", "占有效买单 " + ratio(filled, submitted)],
        ["已平仓", settled + " 笔", "占买入成交 " + ratio(settled, filled)],
      ],
      "compact outcome-counts exec-stats",
    ) +
    '<div class="exec-options" role="group" aria-label="按成交去向筛选">' +
    buttons.join("") +
    "</div>"
  );
}

function entry({ date, stage, reason, point, order, trade }) {
  const outcome = trade
    ? btn("trade", "交易 #" + trade.id, { arg: trade.id, cls: "text" }) + paint(trade.pnl, money(trade.pnl))
    : "";
  const price = point.status === "mature" ? paint(point.move) : "";
  const attempt = order?.execution ? jump(order.execution) : "";
  return (
    "<li><div><small>信号日</small>" +
    jump(date) +
    "</div><div><strong>" +
    h(stages[stage]) +
    "</strong><small>" +
    h(order ? reasons[order.status] : reasons[reason]) +
    "</small></div><div><small>买单执行</small>" +
    (attempt || "—") +
    "</div><div><small>" +
    h(observationLabels[point.status]) +
    "</small>" +
    price +
    '</div><div class="exec-settled">' +
    (outcome || "<small>无平仓结果</small>") +
    "</div></li>"
  );
}

export function executionPane(s, title) {
  const { report, rows } = selection(s);
  const { stage, status } = s.execFilter;
  const details = rows.length
    ? '<ol class="exec-rows">' + slice(rows, s.execFilter).map(entry).join("") + "</ol>" + pager(s.execFilter, rows.length)
    : empty("没有匹配的触发日", "可换一个去向、观察状态或信号口径。");
  return (
    panel(
      title +
        summary(report, stage) +
        note(
          "从信号日收盘发出的买单追踪到成交和平仓。有效买单含期末待执行单，不含零份额记录。改变持有期或排除重叠只影响价格观察，成交沿用原回测。",
        ),
    ) +
    panel(
      heading(
        (stages[stage] || "全部去向") + " · " + rows.length + " 条",
        flex(
          label("价格观察", select("exec-status", observe, status, "价格观察")) +
            btn("export-execution", "导出筛选明细", { disabled: !rows.length }),
        ),
        "纳入的信号显示 " +
          s.events.focus +
          " 日标的含息涨跌，不扣费用。交易编号旁是该笔实际持有期的平仓净盈亏，含分红及费用。点击日期复盘。",
      ) + details,
      "exec-list",
    )
  );
}
