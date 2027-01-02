import { check, round } from "../engine/common.js?v=028d5d23d73b";
import { drawdowns, phase } from "../engine/drawdowns.js?v=87d133f1769d";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { orderStatus, sides, decisions } from "../engine/archive.js?v=a32d05b9a7d0";
import {
  h,
  btn,
  flex,
  heading,
  panel,
  stats,
  pct,
  paint,
  money,
  note,
  table,
  jump,
  pager,
  slice,
  tag,
  empty,
  details,
  select,
} from "./elements.js?v=825085204486";

const size = 8;
const states = { all: "全部状态", open: "尚未收复", closed: "已收复" };
const orders = { depth: "回撤最深优先", duration: "持续最久优先", latest: "最近发生优先" };
const depthLabel = (depth) => (depth < 0.01 ? "小于 0.01%" : pct(depth, 2, false));
const status = (p) => (p.recovered ? states.closed : states.open);
const date = (r, i) => r.days[i].date;

function book(s) {
  check(!s.blind, "请先结束盲复盘");
  const { state, sort, selected, page } = s.risk;
  const all = drawdowns(s.result);
  const matches = all.filter((p) => state === "all" || p.recovered === (state === "closed"));
  const key = (p) => (sort === "depth" ? p.depth : sort === "duration" ? p.underwater : p.peak);
  matches.sort((a, b) => key(b) - key(a));
  const visible = slice(matches, { page }, size);
  return { all, matches, visible, current: visible.find((p) => p.peak === selected) ?? visible[0] };
}

const ids = ["研究编号", "规则编号", "数据编号", "标的", "数据类型", "研究截止日"];
const idRow = ({ stamp, code, to }) => [
  stamp.runId,
  stamp.ruleId,
  stamp.dataId,
  code,
  stamp.simulated ? "合成样本" : "本机数据",
  to,
];

export function drawdownCSV(s) {
  const { matches } = book(s);
  const r = s.result;
  return csv(
    [
      ...ids,
      "前高日",
      "谷底日",
      "收复日",
      "统计至",
      "状态",
      "回撤深度(%)",
      "低于前高天数",
      "下降交易日",
      "谷底至收复交易日",
      "前高权益",
      "谷底权益",
      "结束权益",
      "前高至谷底盈亏",
      "同期持有涨跌(%)",
      "下降期交易成本",
      "下降期收盘持仓日",
      "本段成交",
      "本段执行未成交",
      "本段行情缺失日",
    ],
    matches.map((p) => {
      const loss = phase(r, p.peak, p.trough),
        whole = phase(r, p.peak, p.end);
      return [
        ...idRow(r),
        date(r, p.peak),
        date(r, p.trough),
        p.recovered ? date(r, p.end) : null,
        date(r, p.end),
        status(p),
        round(p.depth, 10) || p.depth,
        p.underwater,
        p.descent,
        p.recovery,
        r.days[p.peak].equity,
        r.days[p.trough].equity,
        r.days[p.end].equity,
        loss.pnl,
        loss.benchmark,
        loss.cost,
        loss.holding,
        whole.filled,
        whole.unfilled,
        whole.stale,
      ];
    }),
  );
}

export function pathCSV(s) {
  const { current: p } = book(s);
  check(p, "请选择回撤区间");
  const r = s.result,
    peak = r.days[p.peak];
  return csv(
    [
      ...ids,
      "前高日",
      "日期",
      "账户权益",
      "相对前高(%)",
      "持有权益",
      "同期持有涨跌(%)",
      "收盘份额",
      "当日盈亏",
      "当日成本",
      "行情缺失",
      "开盘委托信号日",
      "方向",
      "执行结果",
      "收盘决策",
    ],
    r.days.slice(p.peak, p.end + 1).map((d, i) => {
      const prev = i > 0 ? r.days[p.peak + i - 1] : null;
      const o = prev && d.execution ? r.orders[d.execution - 1] : null;
      return [
        ...idRow(r),
        peak.date,
        d.date,
        d.equity,
        round((d.equity / peak.equity - 1) * 100),
        d.benchmark,
        peak.benchmark > 0 ? round((d.benchmark / peak.benchmark - 1) * 100) : null,
        d.qty,
        prev ? round(d.equity - prev.equity, 2) : null,
        prev ? round(d.fees + d.slippage - prev.fees - prev.slippage, 2) : null,
        prev ? (d.status === "unavailable" ? "是" : "否") : null,
        o?.signal,
        o && sides[o.side],
        o && orderStatus(o),
        decisions[d.decision],
      ];
    }),
  );
}

// Plot each close in trading-session order, with zero fixed at the preceding high.
// The final session may overshoot it. Keep both the high and the trough in range.
function curve(r, p) {
  const values = r.days.slice(p.peak, p.end + 1).map((d) => (d.equity - r.days[p.peak].equity) / r.days[p.peak].equity);
  return riskCurve(values, p.descent, "相对前高的逐日权益变化，谷底 " + date(r, p.trough) + "，深度 " + depthLabel(p.depth));
}

export function riskCurve(values, descent, description) {
  const floor = values[descent],
    top = Math.max(0, values.at(-1));
  const x = (i) => round((1000 * i) / (values.length - 1), 2);
  const y = (value) => round(9 + (114 * (top - value)) / (top - floor), 2);
  const path = values.map((v, i) => x(i) + " " + y(v)).join(" L");
  const line = y(0),
    bottom = x(descent);
  return (
    '<div class="dd-curve"><svg viewBox="0 0 1000 132" preserveAspectRatio="none" role="img" aria-label="' +
    h(description) +
    '"><path fill="var(--tint)" d="M' +
    path +
    " L1000 " +
    line +
    ' Z"/>' +
    '<path class="dd-guide" d="M0 ' +
    line +
    " H1000 M" +
    bottom +
    " " +
    line +
    ' V123"/>' +
    '<path class="dd-trace" d="M' +
    path +
    '"/></svg><i style="left:' +
    bottom / 10 +
    '%"></i></div>'
  );
}

function point(r, i, label) {
  return (
    "<div><span>" +
    h(label) +
    "</span>" +
    jump(date(r, i)) +
    "<strong>" +
    h(money(r.days[i].equity)) +
    "</strong></div>"
  );
}

function movement(r, p) {
  const a = phase(r, p.peak, p.trough),
    b = phase(r, p.trough, p.end);
  const rows = [["前高至谷底", a, p.descent]];
  if (p.end > p.trough) rows.push([p.recovered ? "谷底至收复" : "谷底至期末", b, p.end - p.trough]);
  const stale = a.stale + b.stale;
  return panel(
    heading(
      "本段权益路径",
      flex(
        tag(status(p), p.recovered ? "ok" : "demo") + btn("risk-days", "导出逐日路径", { icon: "down" }),
        "tight wrap",
      ),
      "回撤 " + depthLabel(p.depth) + " · 低于前高 " + p.underwater + " 个交易日 · 点日期查看当天信号与执行",
    ) +
      '<div class="dd-layout"><div>' +
      curve(r, p) +
      '<div class="dd-points">' +
      point(r, p.peak, "前高") +
      point(r, p.trough, "谷底") +
      point(r, p.end, p.recovered ? "收复" : "截至期末") +
      '</div></div><div class="dd-summary"><h4>从前高到谷底</h4><strong>' +
      paint(a.pnl, money(a.pnl)) +
      "</strong><p>策略 " +
      paint(a.returnPct) +
      "　同期持有 " +
      paint(a.benchmark) +
      "</p><p>持仓 " +
      a.holding +
      " / " +
      p.descent +
      " 日　成本 " +
      h(money(a.cost)) +
      "</p><p>" +
      (p.recovered
        ? "谷底后 " + p.recovery + " 个交易日收复前高"
        : "期末距离前高还差 " + h(money(round(r.days[p.peak].equity - r.days[p.end].equity, 2)))) +
      "</p></div></div>" +
      (stale ? note("本段有 " + stale + " 个交易日缺少当时可用行情，按最近已知价格估值。", "warn") : "") +
      details(
        "核对分段盈亏与成交",
        table(
          [
            "阶段",
            "交易日",
            "盈亏",
            "已实现变化",
            "浮盈亏变化",
            "净收益",
            "同期持有",
            "交易成本",
            "成交",
            "未成交",
            "持仓日",
          ],
          rows.map(([label, z, n]) => [
            label,
            n,
            money(z.pnl),
            money(z.realized),
            money(z.floating),
            paint(z.returnPct),
            paint(z.benchmark),
            money(z.cost),
            z.filled,
            z.unfilled,
            z.holding,
          ]),
          "回撤分段对账",
        ) +
          "<p>每段从起点收盘后算到终点收盘，按执行日计入委托，未执行的计划不计。持仓日按收盘份额统计。已实现与浮盈亏的变化合计为本段盈亏。佣金和滑点已计入。</p>" +
          "<p>同期持有按同一账户日期的买入持有权益计算。逐日文件首行记录前高日收盘状态。首行的成交、成本、盈亏与缺行情标志留空，便于直接求和。</p>",
      ),
    "dd-detail",
  );
}

export function drawdownView(s) {
  const { all, matches, visible, current } = book(s);
  const r = s.result;
  if (!all.length) return panel(empty("回测区间内没有回撤", "按每个交易日的收盘权益判断。权益未曾低于此前高点。"));
  const count = all.filter((p) => p.recovered).length;
  const tail = all.at(-1);
  const controls = flex(
    select("risk~state", states, s.risk.state, "收复状态") +
      select("risk~sort", orders, s.risk.sort, "回撤排序") +
      btn("risk-export", "导出区间", { icon: "down", disabled: !matches.length }),
    "tight wrap outcome-tools",
  );
  const rows = visible.map((p) => [
    btn("risk-select", date(r, p.peak), { arg: p.peak, cls: "text", selected: p === current }),
    date(r, p.trough),
    depthLabel(p.depth),
    p.underwater,
    p.descent,
    p.recovered ? date(r, p.end) : tag(states.open, "demo"),
    p.recovery ?? "—",
    paint(phase(r, p.peak, p.trough).benchmark),
  ]);
  return (
    stats(
      [
        ["最大回撤", depthLabel(r.stats.drawdown), "谷底 " + r.stats.bottom],
        ["已收复区间", count + " / " + all.length, "全部回撤"],
        ["最长低于前高", r.stats.underwater + " 日", "按交易日计，不含收复日"],
        [
          "期末状态",
          tail.recovered ? "处于前高" : "尚未收复",
          tail.recovered ? "已收复全部回撤" : "已持续 " + tail.underwater + " 个交易日",
        ],
      ],
      "lab-kpis dd-kpis",
    ) +
    (current ? movement(r, current) : "") +
    panel(
      heading("回撤区间", controls, "共 " + matches.length + " 段 · 点前高日切换上方路径。下表天数均为交易日。") +
        (rows.length
          ? table(
              ["前高日", "谷底日", "回撤深度", "低于前高", "前高至谷底", "收复日", "谷底至收复", "下降期持有涨跌"],
              rows,
              "回撤区间列表",
              "",
              visible.indexOf(current),
            ) + pager(s.risk, matches.length, size)
          : empty("没有符合筛选条件的回撤")) +
        note(
          "按含成本与应收分红的收盘权益划分。相同前高取最后一天，同一谷底取首次。收盘回到或超过前高即收复。尚未收复的区间仅统计至回测截止日。",
        ),
      "dd-list",
    )
  );
}
