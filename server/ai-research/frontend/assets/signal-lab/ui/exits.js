import { auditExits, exitSelection } from "../engine/exits.js?v=52aa9491021b";
import { check } from "../engine/common.js?v=028d5d23d73b";
import { reasons } from "../engine/matching.js?v=48eec8d683e9";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import {
  h,
  btn,
  flex,
  heading,
  stats,
  paint,
  num,
  money,
  color,
  table,
  note,
  jump,
  label,
  select,
  empty,
  pager,
  slice,
} from "./elements.js?v=825085204486";

export function sameGroups(draft, a) {
  if (!a || draft.metric !== a.metric || String(draft.trim).trim() === "" || Number(draft.trim) !== Number(a.trim))
    return false;
  const bounds = String(draft.bounds).trim() ? String(draft.bounds).split(/[,，、;]/) : [];
  return bounds.length === a.bounds.length && bounds.every((x, i) => x.trim() && Number(x) === a.bounds[i]);
}

const range = (s) => "#" + s.start + (s.start === s.end ? "" : "–" + s.end) + " · " + s.length + " 笔";
function selectReport(s) {
  check(!s.blind && s.tab === "attribution" && s.view === "review" && s.exitFilter, "请先打开退出复核");
  const r = auditExits(s.result);
  const options = { all: "全部平仓交易", blocked: "卖出曾受阻", flip: "由盈转亏", saved: "由亏转盈" };
  for (const item of r.reasons) options[item.reason] = reasons[item.reason] + " · " + item.count + " 笔";
  for (const loss of r.streaks) options["loss" + loss.number] = "亏损段 " + range(loss) + " · " + money(loss.loss);
  return { ...r, options, visible: exitSelection(r, s.exitFilter) };
}

export function exitsCSV(s) {
  const { options, visible } = selectReport(s);
  check(visible.length, "当前范围没有交易");
  const { stamp, code, from, to } = s.result;
  return csv(
    [
      "研究编号",
      "规则编号",
      "数据编号",
      "数据来源",
      "标的",
      "起日",
      "止日",
      "逐笔范围",
      "交易编号",
      "入场信号",
      "买入",
      "退出原因",
      "首次退出信号",
      "卖出成交",
      "受阻次数",
      "退出信号收盘净盈亏",
      "此后变化",
      "平仓净盈亏",
      "亏损段编号",
      "分红权益",
      "交易佣金",
      "滑点成本",
    ],
    visible.map((r) => [
      stamp.runId,
      stamp.ruleId,
      stamp.dataId,
      s.info.simulated ? "合成样本" : "本机数据",
      code,
      from,
      to,
      options[s.exitFilter],
      r.id,
      r.signal,
      r.entry,
      reasons[r.reason],
      r.first,
      r.last,
      r.failures,
      r.before,
      r.after,
      r.pnl,
      r.streak,
      r.dividends,
      r.commission,
      r.slippage,
    ]),
  );
}

const amount = (x) => paint(x, num(x));
export function exitsView(s) {
  const { summary: a, open, reasons: causes, longest, worst, visible, options } = selectReport(s);
  const top = heading(
    "退出复核",
    btn("exit-close", "返回分组归因", { cls: "text" }),
    "按首次退出信号归因，每笔只记一次。统计所有已平仓交易，不按指标分组或剔除盈利。",
  );
  const pending = open ? note("期末尚有一笔持仓，未计入平仓结果。") : "";
  if (!a.count) return top + pending + empty("区间内没有平仓交易");
  const button = (k, text) => btn("exit-filter", text, { cls: "text", arg: k });
  const info = (s, name) => (s ? button("loss" + s.number, name + " " + range(s) + " · " + money(s.loss)) : "");
  return (
    top +
    pending +
    stats(
      [
        ["信号日收盘", money(a.before), "首次退出信号收盘累计"],
        ["此后变化", money(a.after), "卖出受阻 " + a.failed + " 笔", color(a.after)],
        ["平仓净盈亏", money(a.pnl), "合计 " + a.count + " 笔", color(a.pnl)],
        ["由盈转亏", a.flips + " 笔", "由亏转盈 " + a.saved + " 笔"],
      ],
      "compact",
    ) +
    note(
      "信号日收盘净盈亏加上此后变化，等于平仓净盈亏。此后变化含隔夜价差、分红权益和卖出成本，不单独归因于卖出受阻。",
    ) +
    table(
      ["退出原因", "平仓", "净盈亏", "信号日收盘", "此后变化", "盈利", "卖出受阻", "由盈转亏", "由亏转盈"],
      causes.map((r) => [
        button(r.reason, reasons[r.reason]),
        r.count,
        amount(r.pnl),
        amount(r.before),
        amount(r.after),
        r.wins,
        r.failed,
        r.flips,
        r.saved,
      ]),
      "按退出原因核对",
    ) +
    (longest
      ? flex(
          longest === worst
            ? info(longest, "最长且损失最大")
            : info(longest, "最长亏损段") + info(worst, "损失最大段"),
          "wrap",
        ) +
        note("按全部交易的平仓顺序划段，非亏损交易中断连续亏损。并列时先列最早一段，下方可选任一段。")
      : note("本区间没有亏损交易。")) +
    '<div class="exit-ledger">' +
    flex(
      label("逐笔范围", select("exit-scope", options, s.exitFilter, "退出逐笔范围")) +
        btn("exits-csv", "导出逐笔 CSV", { disabled: !visible.length }),
      "controls",
    ) +
    (visible.length
      ? table(
          [
            "编号",
            "净盈亏",
            "退出原因",
            "首次信号",
            "信号日收盘",
            "此后变化",
            "受阻次数",
            "卖出成交",
            "亏损段",
            "回看",
          ],
          slice(visible, s).map((r) => [
            r.id,
            amount(r.pnl),
            h(reasons[r.reason]),
            jump(r.first),
            amount(r.before),
            amount(r.after),
            r.failures,
            jump(r.last),
            r.streak ?? "—",
            btn("trade", "明细", { cls: "text", arg: r.id }),
          ]),
          "逐笔退出核对",
        ) + pager(s, visible.length)
      : empty("当前范围没有交易")) +
    "</div>"
  );
}
