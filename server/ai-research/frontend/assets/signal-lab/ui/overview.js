import {
  h,
  btn,
  flex,
  heading,
  panel,
  stats,
  num,
  compact,
  pct,
  paint,
  color,
  money,
  tag,
  note,
  table,
  details,
  icon,
  ci,
  empty,
} from "./elements.js?v=825085204486";
import { reasons } from "../engine/matching.js?v=48eec8d683e9";
import { orderStatus, decisions, sides } from "../engine/archive.js?v=6fbda32deee6";
import { layers, layerKeys, ops, ruleLabel, rightValue } from "../engine/policy.js?v=019038348ccf";
import { chartShell } from "./chart.js?v=d5f6879acad9";

export const scenarios = {
  overview: "总览",
  drawdowns: "回撤复盘",
  compare: "方案对照",
  sensitivity: "参数与成本",
  ablation: "条件检验",
  segments: "分段检验",
  walk: "滚动前推",
  freeze: "冻结续验",
};
export const reviewModes = {
  trades: "交易",
  sessions: "逐日记录",
  orders: "委托",
  dividends: "分红",
  attribution: "盈亏归因",
  forecast: "概率复核",
};
export const researchModes = { editor: "信号设计", workshop: "指标工坊", events: "触发后表现", cohorts: "触发与未触发", levels: "指标分层", scan: "跨标的观察" };
export const sections = { study: "信号研究", backtest: "策略回测", review: "逐日复盘", library: "研究记录" };
export const icons = { study: "pulse", backtest: "bars", review: "history", library: "notes" };
export function names(s) {
  return Object.fromEntries(s.info.summaries.map((x) => [x.code, x.name + " · " + x.code]));
}
export function cutName(s) {
  const r = s.result;
  return s.info.summaries.find((i) => i.code === r.code).name;
}
export function kpi(s) {
  const a = s.result.stats;
  return stats(
    [
      ["策略净收益", pct(a.returnPct), "期末 " + money(a.equity), color(a.returnPct)],
      [
        "买入持有",
        pct(a.benchmark),
        "超额 " + (a.excess > 0 ? "+" : "") + num(a.excess) + " 个百分点",
        color(a.benchmark),
      ],
      ["最大回撤", pct(a.drawdown, 2, false), a.bottom ? "谷底 " + a.bottom : "区间未回撤"],
      ["平仓胜率", pct(a.winRate, 1, false), a.n ? a.wins + " 胜 / " + a.n + " 笔" : "尚无平仓交易"],
      ["交易成本", money(a.cost), "佣金 " + num(a.commission) + " · 滑点 " + num(a.slippage)],
    ],
    "lab-kpis",
  );
}
const layerState = (key, obj, enabled) => {
  if (!enabled) return ["未设", "quiet"];
  if (obj.pass === null) return ["待确认", "warn"];
  if (key === "exit" || key === "veto") return obj.pass ? ["触发", "deny"] : ["未触发", "ok"];
  return obj.pass ? ["通过", "ok"] : ["未过", "quiet"];
};
export function layerDetails(s, d) {
  const p = s.result.request.policy;
  return layerKeys
    .map((key) => {
      const g = p.layers[key],
        v = d.checks[key];
      const active = g.rules.reduce((t, r) => t + Number(r.enabled), 0);
      const [label, cls] = layerState(key, v, active);
      if (!active) return "";
      const ruleRows = g.rules.flatMap((r, i) => {
        if (!r.enabled) return [];
        const verdict = v.lines[i];
        const a = d.values[r.left],
          b = rightValue(r, d.values, p.parameters);
        const state = verdict.pass == null ? "待确认" : verdict.pass ? "成立" : "未成立";
        return [
          [
            h(ruleLabel(r)),
            h(compact(a, 6) + " " + ops[r.op] + " " + compact(b, 6)),
            verdict.streak + " / " + r.days,
            tag(state, verdict.pass ? "ok" : "quiet"),
          ],
        ];
      });
      return (
        '<div class="lab-rule-detail">' +
        flex(
          "<strong>" +
            layers[key] +
            "</strong>" +
            tag(label, cls) +
            "<small>" +
            (g.mode === "score"
              ? "已得 " + num(v.score, 1) + " / 要求 " + compact(g.threshold)
              : g.mode === "all"
                ? "全部满足"
                : "任一满足") +
            "</small>",
        ) +
        table(["条件", "当日值与阈值", "连续日", "判断"], ruleRows, layers[key] + "条件") +
        "</div>"
      );
    })
    .join("");
}
function ladder(s, d) {
  const p = s.result.request.policy;
  return (
    '<div class="lab-ladder">' +
    layerKeys
      .map((key, i) => {
        const g = p.layers[key],
          v = d.checks[key],
          active = g.rules.filter((r) => r.enabled).length;
        const [label, cls] = layerState(key, v, active);
        const count = v.lines.filter((r) => r.pass === true).length;
        return (
          '<div class="rung ' +
          cls +
          '"><span class="rung-dot">' +
          (cls === "ok" ? icon("check", 13) : cls === "deny" ? icon("close", 12) : icon("minus", 12)) +
          "</span><span>" +
          layers[key] +
          "</span><small>" +
          (!active ? "" : g.mode === "score" ? compact(v.score, 1) + " 分" : count + " / " + active) +
          "</small><b>" +
          label +
          "</b></div>"
        );
      })
      .join("") +
    "</div>"
  );
}
export function dayPanel(s) {
  const d = s.result.days[s.index];
  const order = d.order && s.result.orders[d.order - 1];
  const exec = d.execution && s.result.orders[d.execution - 1];
  const detail = order?.qty
    ? sides[order.side] +
      " " +
      num(order.qty, 0) +
      " 份" +
      (order.limit != null ? " · 限价 " + compact(order.limit, 4) : "")
    : d.reason === "interval"
      ? "距复核 " + d.nextReviewIn + " 日"
      : reasons[d.reason] || "暂无交易";
  const index = s.index;
  const nextAllowed = s.blind ? s.index < s.fullDates.length - 1 : index < s.result.days.length - 1;
  return (
    flex(
      '<strong class="numeric">' +
        h(d.date) +
        "</strong>" +
        tag(d.review ? "复核日" : "观察日", "quiet") +
        flex(
          btn("step", "", { arg: -1, title: "前一天", icon: "prev", disabled: !index }) +
            btn("step", "", { arg: 1, title: s.blind ? "揭晓下一日" : "后一天", icon: "next", disabled: !nextAllowed }),
          "tight",
        ),
      "between day-title",
    ) +
    flex("<strong>" + h(decisions[d.decision]) + "</strong><span>" + h(detail) + "</span>", "decision " + d.decision) +
    ladder(s, d) +
    flex(
      "<span>" +
        (exec ? h(sides[exec.side] + " · " + orderStatus(exec)) : d.qty ? "持仓 " + num(d.qty, 0) + " 份" : "空仓") +
        '</span><strong class="numeric">' +
        money(d.equity) +
        "</strong>",
      "balance",
    ) +
    btn(s.view === "review" ? "explain" : "jump", s.view === "review" ? "查看原值与判断" : "复盘这一天", {
      arg: d.date,
      after: "arrow",
      cls: "subtle wide",
    })
  );
}
export function graphPanel(s) {
  return (
    '<div class="lab-chart-grid">' +
    panel(chartShell(s), "chart-panel") +
    '<section class="lab-panel lab-day" data-day>' +
    dayPanel(s) +
    "</section></div>"
  );
}
export function tradeStrip(s) {
  const trades = s.result.trades;
  if (!trades.length)
    return empty(
      "尚无已平仓交易",
      "可从信号研究查看每层阻断次数和未成交委托。",
      btn("view", "查看信号", { arg: "study" }),
    );
  return (
    '<div class="trade-strip">' +
    trades
      .slice(-5)
      .reverse()
      .map(
        (t) =>
          '<button type="button" data-act="jump" data-arg="' +
          h(t.signal) +
          '">' +
          "<span>" +
          h(t.entry) +
          ' <span aria-hidden="true">→</span> ' +
          h(t.exit) +
          "</span><small>" +
          h(reasons[t.reason]) +
          " · " +
          t.days +
          " 日</small>" +
          paint(t.returnPct) +
          icon("next", 13) +
          "</button>",
      )
      .join("") +
    "</div>"
  );
}
function evidenceFunnel(s) {
  const f = s.result.counts,
    n = f.available || 1;
  const lines = f.layers.map((x) => {
    const data =
      "<span>" +
      layers[x.key] +
      '</span><i><b style="width:' +
      ((x.seen - x.block) / n) * 100 +
      '%"></b></i>' +
      "<strong>" +
      num(x.seen - x.block, 0) +
      "</strong><small>" +
      (x.block ? "挡下 " + x.block : "未阻断") +
      "</small>";
    return (
      '<button type="button" ' +
      (x.first ? 'data-act="blocked" data-arg="' + x.key + '"' : "disabled") +
      ">" +
      data +
      "</button>"
    );
  });
  return '<div class="lab-funnel">' + lines.join("") + "</div>";
}
export function flowPanel(s) {
  const v = s.result.counts;
  return panel(
    heading(
      "信号筛选",
      btn("study-tab", "查看表现", { arg: "events", cls: "text", after: "arrow" }),
      v.available + " 个可观察复核日 · " + v.qualified + " 次通过 · " + v.scheduled + " 次委托买入",
    ) + evidenceFunnel(s),
    "flow",
  );
}
export function diagnostics(s) {
  const r = s.result,
    a = r.stats;
  const data = [
    [
      "最大回撤区间",
      a.bottom ? a.top + " 至 " + a.bottom : "未回撤",
      a.bottom ? (a.recovered ? "修复于 " + a.recovered : "截至期末未修复") : "",
    ],
    ["年化收益", pct(a.cagr), "按自然日计算，至少一年"],
    ["年化波动", pct(a.volatility, 2, false), "按 252 个交易日折算"],
    ["夏普比率", num(a.sharpe), "无风险收益假设为零"],
    ["在场比例", pct(a.exposure, 1, false), "收盘持仓占比"],
    ["盈利因子", num(a.profitFactor), "累计盈利 / 累计亏损绝对值"],
    ["平仓胜率的 95% 区间", ci(a.interval), "Wilson 区间，未校正序列相关"],
    ["盈亏比", num(a.payoff), "单笔平均盈利 / 单笔平均亏损绝对值"],
    ["最长连亏", a.maxLossStreak + " 笔", "按平仓顺序"],
    ["实际成交", a.filled + " 次", "另有 " + a.unfilled + " 次未成交，" + a.pending + " 笔待执行"],
    ["已实现盈亏", money(a.realized), "只统计已平仓"],
    ["持仓浮盈亏", money(a.floating), "已包含持仓期间应得分红"],
    ["累计分红", money(a.dividends), "其中应收 " + money(a.receivable)],
    ["成交额 / 本金", num(a.turnover) + " 倍", "买卖双向累计"],
  ];
  return details(
    "完整指标与核算口径",
    table(["指标", "结果", "口径"], data, "完整业绩指标", "descriptive") +
      note(
        "按未复权价格撮合。买入持有采用相同信号日定量、滑点和佣金规则，按全额预算尝试买入。样本末不强制平仓，未扣虚拟卖出费用。",
      ),
  );
}
export function overview(s) {
  const a = s.result.stats;
  const restored = s.restoredWindow?.summary;
  const extra = [];
  if (a.stale) extra.push(note(a.stale + " 日无当时可用行情，未撮合，持仓暂按最近已知价格估值。", "warn"));
  if (s.extension) {
    const e = s.extension;
    extra.push(
      note(
        "冻结截止 " +
          e.cutoff +
          "，续验收益 " +
          pct(e.returnPct) +
          "，同期持有 " +
          pct(e.benchmark) +
          "，区间涉及 " +
          e.crossing +
          " 笔跨期平仓。续验期内形成并完成的交易 " +
          e.later.n +
          " 笔。",
      ),
    );
  }
  return (
    (restored
      ? panel(
          heading(
            "已复算窗口 · " + restored.from + " 至 " + restored.until,
            btn("window-open", "核对窗口", { arg: "restored", cls: "subtle", after: "arrow" }),
            "窗口净收益 " + pct(restored.net) + "。下方总览从账户起始日 " + s.result.from + " 计算。",
          ),
        )
      : "") +
    kpi(s) +
    flex(
      '<span>策略与买入持有的期末权益差 ' +
        paint(a.excess, money((Math.round(s.result.days.at(-1).equity * 100) - Math.round(s.result.days.at(-1).benchmark * 100)) / 100)) +
        "</span>" +
        btn("test-tab", "超额拆解", { arg: "relative", cls: "text", after: "arrow" }) +
        btn("test-tab", "滚动区间", { arg: "rolling", cls: "text", after: "arrow" }),
      "rel-open",
    ) +
    extra.join("") +
    graphPanel(s) +
    '<div class="lab-halves">' +
    flowPanel(s) +
    panel(
      heading(
        "最近平仓",
        btn("view", "全部交易", { arg: "review", cls: "text", after: "arrow" }),
        "点选一笔回到原始信号日",
      ) + tradeStrip(s),
    ) +
    "</div>" +
    diagnostics(s)
  );
}
