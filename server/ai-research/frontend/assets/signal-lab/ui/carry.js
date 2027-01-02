import { carryLedger } from "../engine/carry.js?v=df35e6cc327f";
import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { orderStatus, sides } from "../engine/archive.js?v=a32d05b9a7d0";
import { btn, heading, num, paint, plus, money, note, table, pager, slice } from "./elements.js?v=825085204486";

const labels = { held: "原有持仓", queued: "冻结日买单", fresh: "续验期新信号", total: "续验合计", cash: "空仓" };
const moneyText = (v) => paint(v, plus(v) + num(v / 100));
const asPoints = (v) => paint(Number(v), plus(Number(v)) + num(Number(v), 4));
const inspect = (date) => btn("carry-day", date, { arg: date, cls: "text" });
const combined = (p) => moneyText(p.net) + '<small class="carry-sub">' + asPoints(p.points) + " 个百分点</small>";
function report(s) {
  check(!s.blind && s.extension, "须先完成冻结续验");
  return carryLedger(s.result, s.extension);
}
const action = (o) => (o ? sides[o.side] + " · " + orderStatus(o) : "");

export function carryView(s) {
  const { groups, total, lots, carried } = report(s);
  const { cutoff, opening } = s.extension;
  const message = carried
    ? "冻结日有一笔" + sides[carried.side] + "委托，" + carried.execution + " " + orderStatus(carried) + "。"
    : "冻结日收盘没有跨期委托。";
  const overview =
    heading(
      "续验盈亏从哪里来",
      btn("carry-csv", "导出逐日明细", { icon: "down" }),
      "统一按 " + cutoff + " 收盘权益 " + money(opening) + " 计算贡献。" + message,
    ) +
    table(
      [
        "买入来源",
        "净盈亏（元）",
        "贡献（百分点）",
        "持仓笔数",
        "已平仓",
        "价差（元）",
        "应得分红（元）",
        "佣金（元）",
        "滑点（元）",
      ],
      [...Object.values(groups), total].map((g) => [
        labels[g.key],
        combined(g),
        asPoints(g.points),
        num(g.lots, 0),
        num(g.closed, 0),
        moneyText(g.move),
        num(g.income / 100),
        num(g.fee / 100),
        num(g.slip / 100),
      ]),
      "续验收益构成",
      "carry-values",
    ) +
    note(
      "原有持仓只计冻结收盘后的变化。冻结日买单仅计次日实际买入的持仓。新信号按买单发出日归属，含期末浮动盈亏。分红按除息日入账，到账不再计收益。",
    );
  if (!lots.length) return overview + note("续验期间没有持仓。下载明细可核对未成交的委托。");
  return (
    overview +
    '<div class="carry-lots">' +
    heading("逐笔核对续验期", "", "点日期核对当日依据，关闭后留在本页。跨期持仓的买入日可能早于续验期。") +
    table(
      ["来源", "续验盈亏（元）", "贡献（百分点）", "买入信号", "买入成交", "卖出成交", "计入天数", "持仓序号"],
      slice(lots, s).map((p) => [
        labels[p.key],
        combined(p),
        asPoints(p.points),
        inspect(p.buy.signal),
        inspect(p.buy.execution),
        p.sold ? inspect(p.sold) : "仍在持有",
        num(p.sessions, 0),
        num(p.number, 0),
      ]),
      "逐笔核对续验来源",
      "carry-values",
    ) +
    pager(s, lots.length) +
    "</div>"
  );
}

export function carryCSV(s) {
  const { rows } = report(s);
  const { stamp, code } = s.result;
  const p = s.extension;
  return csv(
    [
      "研究编号",
      "规则编号",
      "数据编号",
      "标的",
      "数据类型",
      "冻结编号",
      "冻结截止日",
      "冻结收盘权益(元)",
      "续验截止日",
      "日期",
      "买入来源",
      "持仓序号",
      "买入信号日",
      "买入成交日",
      "上日权益(元)",
      "收盘权益(元)",
      "当日盈亏(元)",
      "贡献(百分点)",
      "价差(元)",
      "应得分红(元)",
      "佣金(元)",
      "滑点(元)",
      "到账不计收益(元)",
      "收盘持仓",
      "执行单",
      "执行结果",
      "当日发单",
      "发单状态",
    ],
    rows.map((r) => [
      stamp.runId,
      stamp.ruleId,
      stamp.dataId,
      code,
      stamp.simulated ? "合成样本" : "本机数据",
      p.id,
      p.cutoff,
      p.opening,
      p.end,
      r.date,
      labels[r.key],
      r.number,
      r.signal,
      r.entry,
      r.preceding,
      r.equity,
      r.net / 100,
      r.points,
      r.move / 100,
      r.income / 100,
      r.fee / 100,
      r.slip / 100,
      r.paid,
      r.qty,
      r.ticket?.id,
      action(r.ticket),
      r.order?.id,
      r.order ? sides[r.order.side] + " · " + (r.order.qty > 0 ? "待执行" : orderStatus(r.order)) : "",
    ]),
  );
}
