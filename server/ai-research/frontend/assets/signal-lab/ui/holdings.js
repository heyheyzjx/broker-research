import { check } from "../engine/common.js?v=028d5d23d73b";
import { positionPaths } from "../engine/holdings.js?v=af2a706ed7fc";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { orderStatus, sides } from "../engine/archive.js?v=6fbda32deee6";
import { reasons } from "../engine/matching.js?v=48eec8d683e9";
import {
  h,
  btn,
  flex,
  heading,
  stats,
  paint,
  color,
  money,
  compact,
  num,
  note,
  table,
  jump,
  pager,
  slice,
  tag,
  empty,
  select,
} from "./elements.js?v=825085204486";

const perPage = 12;
const filters = {
  all: "全部持仓",
  open: "尚未平仓",
  gain: "平仓盈利",
  loss: "平仓亏损",
  flat: "平仓持平",
  blocked: "卖出曾受阻",
};
const status = (p) => (p.sell ? "已平仓" : p.first ? "持仓中 · 等待卖出" : "持仓中");
const basis = (r) =>
  r.closing ? "卖出日开盘" : r.status === "unavailable" ? "沿用前值" : r.status === "suspended" ? "停牌收盘" : "收盘";
const ticket = (r) => (r.ticket ? sides[r.ticket.side] + " · " + orderStatus(r.ticket) : "");
const decision = (r) => (r.exit ? (r.exit.initial === r.date ? reasons[r.exit.reason] : "卖单顺延") : "");
const description = (p) =>
  "第 " + p.number + " 笔 · " + p.buy.execution + " 至 " + p.end.date + (p.sell ? "" : " · 持仓中");

function book(s) {
  check(!s.blind, "请先结束盲复盘");
  const { filter, key } = s.holdings;
  const all = positionPaths(s.result);
  const matches = all
    .filter(
      (p) =>
        filter === "all" ||
        (filter === "blocked" && p.failures > 0) ||
        filter === (!p.sell ? "open" : p.end.net > 0 ? "gain" : p.end.net < 0 ? "loss" : "flat"),
    )
    .reverse();
  return { all, matches, current: matches.find((p) => p.key === key) ?? matches[0] };
}

export function holdingCSV(s, daily = false) {
  const { matches, current: p } = book(s);
  check(p, "当前筛选没有持仓");
  const { stamp, code, to } = s.result;
  const keys = [
    "研究编号",
    "规则编号",
    "数据编号",
    "标的",
    "数据类型",
    "研究截止日",
    "持仓序号",
    "买入单",
    "买入信号日",
    "买入成交日",
    "份额",
  ];
  const ids = (item) => [
    stamp.runId,
    stamp.ruleId,
    stamp.dataId,
    code,
    stamp.simulated ? "合成样本" : "本机数据",
    to,
    item.number,
    item.buy.id,
    item.buy.signal,
    item.buy.execution,
    item.buy.qty,
  ];
  const components = ["累计价差(元)", "累计应得分红(元)", "累计佣金(元)", "累计滑点(元)", "累计净盈亏(元)"];
  const figures = (r) => [r.move, r.income, r.commission, r.slippage, r.net];
  if (daily)
    return csv(
      [
        ...keys,
        "日期",
        "计价口径",
        "计价价格",
        "当日执行单",
        "当日执行情况",
        "当日成交价",
        "收盘卖出委托",
        "退出判断",
        "当日净变化(元)",
        ...components,
      ],
      p.rows.map((r) => [
        ...ids(p),
        r.date,
        basis(r),
        r.price,
        r.ticket?.id,
        ticket(r),
        r.ticket?.price,
        r.exit?.id,
        decision(r),
        r.change,
        ...figures(r),
      ]),
    );
  return csv(
    [
      ...keys,
      "状态",
      "观察末日",
      "卖出成交日",
      "卖出单",
      "首次退出日",
      "退出原因",
      "首次退出日收盘盈亏(元)",
      "退出判断后变化(元)",
      "受阻次数",
      "最高点日期(空为入场前)",
      "最高净盈亏(元)",
      "最低点日期(空为入场前)",
      "最低净盈亏(元)",
      "距最高点(元)",
      ...components,
    ],
    matches.map((a) => [
      ...ids(a),
      status(a),
      a.end.date,
      a.sell?.execution,
      a.sell?.id,
      a.first?.date,
      a.first ? reasons[a.first.exit.reason] : "",
      a.first?.net,
      a.afterSignal,
      a.failures,
      a.best?.date,
      a.best?.net ?? 0,
      a.worst?.date,
      a.worst?.net ?? 0,
      a.giveback,
      ...figures(a.end),
    ]),
  );
}

const locate = (day) =>
  btn("path-session", day, {
    cls: "text",
    arg: day,
    title: "在逐日核对中定位 " + day,
  });

export function holdingLocation(s, day) {
  const { current } = book(s);
  const index = current?.rows.findIndex((r) => r.date === day) ?? -1;
  check(index >= 0, "请选择当前持仓内的交易日");
  return Math.floor(index / perPage);
}

function curve(p) {
  const values = [0, ...p.rows.map((r) => r.net)],
    high = p.best?.net ?? 0,
    low = p.worst?.net ?? 0;
  const x = (i) => ((i * 600) / p.rows.length).toFixed(2);
  const y = (v) => (high === low ? 70 : (12 + ((high - v) * 116) / (high - low)).toFixed(2));
  const line = values.map((v, i) => x(i) + " " + y(v)).join(" L");
  const first = p.rows.indexOf(p.first);
  const mark = first < 0 ? "" : '<path class="hp-mark" d="M' + x(first + 1) + ' 0 V140"/>';
  const marker = (row, type) =>
    row
      ? '<i aria-hidden="true" class="hp-pin ' +
        type +
        '" style="left:' +
        Number(x(p.rows.indexOf(row) + 1)) / 6 +
        "%;top:" +
        y(row.net) +
        'px"></i>'
      : "";
  const legend = (label, r) =>
    "<div><span>" +
    h(label) +
    "</span>" +
    paint(r?.net ?? 0, money(r?.net ?? 0)) +
    (r ? locate(r.date) : "<span>入场前</span>") +
    "</div>";
  return (
    '<div class="hp-plot"><svg aria-label="持仓净盈亏。横轴从入场前零点起，按交易日等距排列。" role="img" viewBox="0 0 600 140" preserveAspectRatio="none">' +
    '<path class="hp-base" d="M0 ' +
    y(0) +
    ' H600"/>' +
    mark +
    '<path class="hp-line" d="M' +
    line +
    '"/></svg>' +
    marker(p.best, "high") +
    marker(p.worst, "low") +
    '<div class="hp-points">' +
    legend("最高点", p.best) +
    legend("最低点", p.worst) +
    legend(p.sell ? "平仓" : "最新", p.end) +
    "</div></div>"
  );
}

function milestones(p) {
  const first = p.first;
  return (
    '<div class="hp-events">' +
    "<div><span>买入成交</span>" +
    locate(p.buy.execution) +
    "<b>" +
    h(num(p.buy.qty, 0)) +
    " 份</b></div>" +
    (first
      ? "<div><span>首次退出判断</span>" +
        locate(first.date) +
        "<b>" +
        h(reasons[first.exit.reason]) +
        "</b></div>" +
        "<div><span>此后盈亏变化</span>" +
        paint(p.afterSignal, money(p.afterSignal)) +
        "<span>受阻 " +
        p.failures +
        " 次</span></div>"
      : "<div><span>退出判断</span><b>尚未触发</b></div>") +
    "<div><span>距最高点</span><b>" +
    h(money(p.giveback)) +
    "</b></div></div>"
  );
}

export function holdingsView(s) {
  const { all, matches, current: p } = book(s);
  const controls = flex(
    select("holdings~filter", filters, s.holdings.filter, "筛选持仓") +
      (p
        ? select("holdings~key", Object.fromEntries(matches.map((a) => [a.key, description(a)])), p.key, "选择持仓")
        : "") +
      btn("export-holdings", "导出筛选结果", { arg: "summary", icon: "down", disabled: !p }),
    "tight wrap hp-controls",
  );
  const title = heading("持仓路径", controls, "共 " + all.length + " 笔买入成交 · 筛选后 " + matches.length + " 笔");
  if (!p)
    return (
      title +
      empty(
        all.length ? "当前筛选没有持仓" : "没有买入成交",
        all.length ? "可切换到全部持仓查看。" : "委托未成交时不计算持仓路径。",
      )
    );
  const last = p.end;
  const page = slice(p.rows, s, perPage);
  return (
    title +
    '<div class="hp-detail">' +
    flex(
      tag(status(p)) +
        "<strong>" +
        h(description(p)) +
        "</strong>" +
        (p.sell ? btn("trade", "查看交易拆解", { arg: p.number, cls: "text" }) : ""),
      "wrap",
    ) +
    stats(
      [
        ["净盈亏", money(last.net), p.sell ? "已实现" : "按末日估值", color(last.net)],
        ["开盘起算价差", money(last.move), p.sell ? "至卖出日开盘" : "至末日估值"],
        ["应得分红", money(last.income), "除息日计入"],
        ["佣金 / 滑点", money(last.commission) + " / " + money(last.slippage), "均已扣除"],
      ],
      "compact hp-stats",
    ) +
    '<div class="hp-split">' +
    curve(p) +
    milestones(p) +
    "</div>" +
    note(
      "从入场前 0 元起，按收盘及卖出成交记录净盈亏。最高与最低不含盘中波动。" +
        (p.first ? "竖虚线为首次退出判断。此后变化含价格、分红与成交成本，不能全部归因于受阻。" : "") +
        (p.sell ? "" : "持仓按末日计价，未预扣卖出成本。"),
    ) +
    heading(
      "逐日核对",
      btn("export-holdings", "导出本笔逐日", { arg: "days", icon: "down" }),
      "金额为元。累计价差加分红，再扣佣金、滑点，得到净盈亏。",
    ) +
    table(
      [
        "日期",
        "净盈亏",
        "当日变化",
        "开盘执行",
        "收盘退出判断",
        "计价口径",
        "价格",
        "累计价差",
        "应得分红",
        "累计佣金",
        "累计滑点",
      ],
      page.map((r) => [
        jump(r.date),
        paint(r.net, num(r.net)),
        paint(r.change, num(r.change)),
        h(ticket(r) || "—"),
        h(decision(r) || "—"),
        h(basis(r)),
        compact(r.price, 4),
        num(r.move),
        num(r.income),
        num(r.commission),
        num(r.slippage),
      ]),
      "持仓逐日核对",
      "hp-days",
      page.findIndex((r) => r.date === s.result.days[s.index].date),
    ) +
    pager(s, p.rows.length, perPage) +
    "</div>"
  );
}
