import { check, own } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { episodes } from "../engine/episodes.js?v=8c2b3f23bdf1";
import { reasons } from "../engine/matching.js?v=bc99f071907b";
import { eventModes, stages } from "./disposition.js?v=299d89eaf98b";
import { observationLabels } from "./evidence.js?v=d78cabef3ec9";
import {
  btn,
  details,
  empty,
  flex,
  h,
  heading,
  jump,
  money,
  note,
  pager,
  panel,
  select,
  slice,
  stats,
  table,
} from "./elements.js?v=825085204486";

const filters = {
  all: "全部触发段",
  held: "首日已有持仓",
  delayed: "连续触发后才买入",
  multiple: "多次买入",
  none: "未买入且无待执行买单",
  pending: "仍有买单待执行",
  uncertain: "起点不明",
};
const boundary = { off: "下次未触发", unknown: "下次无法判断", end: "尚无下次复核" };
const start = (g) => (g.confirmed ? "首次触发" : "起点不明");
const position = (g) => (g.startHeld ? "持仓" : "空仓");

export function episodeSelection(s) {
  const current = s.runs?.episodes;
  check(!s.blind && s.view === "study" && s.tab === "cohorts" && current && !s.balance, "请先打开逐段核对成交");
  const report = episodes(s.result, s.cohort);
  const { filter, selected } = current;
  check(own(filters, filter), "请选择触发段");
  const groups = report.groups.filter((g) => {
    switch (filter) {
      case "held":
        return g.startHeld;
      case "delayed":
        return g.firstBuy && g.firstBuy.date !== g.start;
      case "multiple":
        return g.fills > 1;
      case "none":
        return !g.fills && !g.pending;
      case "pending":
        return g.pending;
      case "uncertain":
        return !g.confirmed;
      default:
        return true;
    }
  });
  const group = selected ? groups.find((g) => g.start === selected) : null;
  check(!selected || group, "触发段已变化，请重新选择");
  return { report, groups, group };
}

export function episodesCSV(s) {
  const { report: r, groups, group } = episodeSelection(s);
  const { stamp, code, to } = s.result;
  const scope = group ? [group] : groups;
  check(scope.length, "当前筛选没有触发段");
  return csv(
    [
      "研究编号",
      "规则编号",
      "数据编号",
      "标的",
      "研究截止日",
      "数据类型",
      "信号口径",
      "复核间隔",
      "取样范围",
      "观察天数",
      "筛选",
      "导出范围",
      "连续可见起日",
      "连续可见末日",
      "上次复核",
      "起点",
      "下次复核",
      "后续判断",
      "首日收盘持仓",
      "段内触发日数",
      "段内买入成交笔数",
      "段内待执行买单",
      "复核日",
      "段内次序",
      "五层通过",
      "决策原因",
      "成交去向",
      "买单编号",
      "委托数量",
      "执行日",
      "买单结果",
      "交易编号",
      "卖出成交日",
      "已平仓盈亏(元)",
      "观察状态",
      "观察至",
      "标的含息涨跌(%)",
    ],
    scope.flatMap((g) =>
      g.rows.map(({ date, point, qualified, reason, stage, order, trade }) => [
        stamp.runId,
        stamp.ruleId,
        stamp.dataId,
        code,
        to,
        stamp.simulated ? "合成样本" : "本机数据",
        eventModes[r.mode],
        r.interval,
        "完整复核序列",
        r.horizon,
        filters[s.runs.episodes.filter],
        group ? "本段" : "筛选全部页",
        g.start,
        g.end,
        g.prior,
        start(g),
        g.following,
        boundary[g.boundary],
        position(g),
        g.rows.length,
        g.fills,
        Number(g.pending),
        date,
        point.length,
        qualified ? "是" : "否",
        reasons[reason],
        stages[stage],
        order?.id,
        order?.qty,
        order?.execution,
        order ? reasons[order.status] : null,
        trade?.id,
        trade?.exit,
        trade?.pnl,
        observationLabels[point.status],
        point.until,
        point.move,
      ]),
    ),
  );
}

function ledger(s, g) {
  return (
    heading(
      g.start + " 至 " + g.end,
      btn("episode-select", "返回触发段列表", { cls: "text" }),
      start(g) +
        "，首日收盘" +
        position(g) +
        "。共触发 " +
        g.rows.length +
        " 次，买入成交 " +
        g.fills +
        " 笔" +
        (g.pending ? "，另有一笔待执行买单" : "") +
        "。点击日期可复盘当天。",
    ) +
    flex(
      "上次复核 " +
        jump(g.prior) +
        " · " +
        boundary[g.boundary] +
        " " +
        jump(g.following) +
        btn("export-episodes", "导出本段明细", { icon: "down" }),
      "tight wrap",
    ) +
    table(
      ["复核日", "次序", "成交去向", "决策原因", "买单执行日", "买单结果", "卖出成交日", "已平仓盈亏", "观察状态"],
      slice(g.rows, s).map(({ date, point, stage, reason, order, trade }) => [
        jump(date),
        point.length,
        h(stages[stage]),
        h(reasons[reason]),
        jump(order?.execution),
        h(order ? reasons[order.status] : "—"),
        jump(trade?.exit),
        h(money(trade?.pnl)),
        h(observationLabels[point.status]),
      ]),
      "段内复核与买单",
    ) +
    pager(s, g.rows.length)
  );
}

function listing(s, groups) {
  return (
    heading(
      "连续触发段",
      flex(
        select("episodes~filter", filters, s.runs.episodes.filter, "按成交情况筛选触发段") +
          btn("export-episodes", "导出筛选明细", { icon: "down", disabled: !groups.length }),
        "tight wrap",
      ),
      "共 " + groups.length + " 段。点起日查看段内每次判断和对应委托。",
    ) +
    (groups.length
      ? table(
          ["可见起日", "触发次数", "买入笔数", "首日收盘", "首次买入成交日", "可见末日", "起点", "段后复核"],
          slice(groups, s).map((g) => [
            btn("episode-select", g.start, { arg: g.start, cls: "text", title: "核对 " + g.start + " 起的触发段" }),
            g.rows.length,
            g.fills + (g.pending ? " + 1 待执行" : ""),
            position(g),
            jump(g.firstBuy?.order.execution),
            h(g.end),
            start(g),
            boundary[g.boundary],
          ]),
          "连续触发段与买入",
        ) + pager(s, groups.length)
      : empty("没有匹配的触发段", "可更换筛选或回到上层重新选择信号口径。"))
  );
}

export function episodesView(s) {
  const { report: r, groups, group } = episodeSelection(s);
  return (
    panel(
      heading(
        "逐段核对成交",
        btn("runs-episodes", "返回首次与连续触发", { cls: "text" }),
        eventModes[r.mode] +
          " · 每 " +
          r.interval +
          " 个交易日复核。按完整复核序列分段，保留上页的取样起点和筛选供返回时使用。",
      ) +
        stats(
          [
            [
              "连续触发段",
              r.groups.length + " 段",
              r.triggers + " 个触发日，" + (r.groups.length - r.confirmed) + " 段起点不明",
            ],
            ["有买入的段", r.traded + " 段", r.delayed + " 段在连续触发后才买入"],
            ["买入成交", r.fills + " 笔", r.multiple + " 段有多次买入"],
          ],
          "compact balance-stats",
        ) +
        note(
          "首日收盘已有持仓 " + r.startHeld + " 段，仍有买单待执行 " + r.pending + " 段。上方统计始终涵盖全部触发段。",
        ) +
        details(
          "如何核对触发与买入",
          "<p>相邻复核日持续触发算一段。遇到未触发或无法判断就分开。开头或判断中断后只能看到连续片段，尚无下次复核时无法确认结束。分段不代表交易机会相互独立。</p>" +
            "<p>买入按发出买单的复核日归段，执行可晚于可见末日。首日持仓含当天开盘执行的旧买单。当日持仓引发的卖单不计入买入笔数。只有已平仓交易才列盈亏，按原账本计费。</p>" +
            "<p>观察状态沿用 " +
            r.horizon +
            " 个交易日的行情窗口。未满、行情不足或次日不可买的触发也逐笔核对。导出按复核日逐行列出，段内合计重复展示，每个可见起日只计一次。</p>",
        ),
      "balance-sheet episodes-sheet",
    ) + panel(group ? ledger(s, group) : listing(s, groups), "cohort-ledger episodes-ledger")
  );
}
