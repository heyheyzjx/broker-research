import {
  h,
  btn,
  flex,
  heading,
  stats,
  num,
  compact,
  pct,
  paint,
  money,
  note,
  table,
  details,
  select,
  empty,
  tag,
  pager,
  slice,
} from "./elements.js?v=825085204486";
import { check } from "../engine/common.js?v=028d5d23d73b";
import { signalSample } from "../engine/analytics.js?v=87029b430ac4";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { orderStatus, actions, decisions, sides } from "../engine/archive.js?v=6fbda32deee6";
import { reasons } from "../engine/matching.js?v=48eec8d683e9";

export const observationLabels = {
  mature: "已纳入",
  immature: "观察期未满",
  blocked: "次日不可买入",
  missing: "行情不足或期末停牌",
  overlap: "重叠已排除",
};

export function sampleSummary(sample, account) {
  return stats(
    [
      [
        "可观察 / 触发",
        sample.observable + " / " + sample.triggered,
        "受限 " + sample.blocked + " · 缺数 " + sample.missing,
      ],
      [sample.h + " 日纳入统计", sample.n + " 次", "排除重叠 " + sample.skipped + " · 未满 " + sample.immature],
      ["账户成交", account.filled + " 次", "未成交 " + account.unfilled + " · 待执行 " + account.pending],
      [
        account.carried ? "期内平仓" : "完整平仓",
        account.n + " 笔",
        account.carried ? "含跨期 " + account.carried + " 笔" : account.qty ? "另有持仓未平" : "期末空仓",
      ],
    ],
    "compact outcome-counts",
  );
}

export const points = (x) => paint(x, x == null ? "—" : (x > 0 ? "+" : "") + num(x));
export function accountTable(rows, title) {
  return table(
    ["口径", "净收益", "超额（百分点）", "同期持有", "最大回撤", "成本", "成交", "平仓", "未成交", "待执行"],
    rows.map(([label, a]) => [
      h(label),
      paint(a.net ?? a.returnPct),
      points(a.excess),
      paint(a.benchmark),
      pct(a.drawdown, 2, false),
      money(a.cost),
      a.filled,
      a.n,
      a.unfilled,
      a.pending,
    ]),
    title,
    "account-metrics",
  );
}

// Window endpoints come from the computed result, never from an editable draft.
export function windowSpec(s, arg) {
  check(!s.blind, "请先结束盲复盘");
  const [kind, index, model] = arg.split("~");
  const base = s.result.request;
  if (kind === "restored") {
    const { continuous, summary } = s.restoredWindow;
    return { title: "已复算窗口", continuous, from: summary.from, request: base };
  }
  if (kind === "extension") {
    const p = s.extension;
    return { title: "冻结后续验", continuous: true, from: p.start, request: base };
  }
  if (kind === "segment") {
    const { label, from, until } = s.segments.rows[index];
    const continuous = !s.independent;
    return {
      title: label + " · 分段检验",
      continuous,
      from,
      request: { ...base, start: continuous ? base.start : from, end: until },
    };
  }
  const row = s.walk.windows[index];
  const train = kind === "train";
  check(train || !row.skipped, "该段未进行检验");
  const from = train ? row.from : row.testFrom;
  return {
    title: "第 " + (Number(index) + 1) + " 段 · " + (train ? "训练期" : "样本外"),
    continuous: false,
    from,
    request: { ...s.walk.models[train ? model : row.selected], start: from, end: train ? row.until : row.testUntil },
  };
}

export function evidenceState(spec, replay) {
  const observations = new Map();
  const span = replay.result.days.filter((d) => d.date >= spec.from);
  signalSample(span, (date, observation) => observations.set(date, observation));
  return { ...spec, ...replay, observations, filter: "", page: 0, scroll: 0 };
}

const isRejected = (o) => o && o.status !== "filled" && o.status !== "pending";
const filters = {
  "": "信号、委托与笔记",
  signal: "全部触发",
  ...observationLabels,
  idle: "有信号未发买单",
  order: "全部委托",
  failed: "未成交",
  pending: "待执行",
  filled: "已成交",
  closed: "已平仓",
  notes: "有个人记录",
  all: "全部交易日",
};

function evidenceRows(s) {
  check(!s.blind, "请先结束盲复盘");
  const { result, summary, filter } = s.evidence;
  const notes = new Map(s.notes.map((n) => [n.date, n]));
  const closed = new Map(result.trades.map((t) => [t.sellOrder, t]));
  const rows = [];
  for (const d of result.days) {
    // Include the previous close only when its order belongs to this opening.
    const incoming = d.date < summary.from;
    if (incoming && (!d.order || d.order !== summary.enteringOrder)) continue;
    const order = d.order ? result.orders[d.order - 1] : null;
    const signal = s.evidence.observations.get(d.date);
    const personal = notes.get(d.date);
    const trade = closed.get(d.order);
    const match = {
      "": signal || order || personal,
      signal,
      idle: signal && order?.side !== "buy",
      order,
      failed: isRejected(order),
      pending: order?.status === "pending",
      filled: order?.status === "filled",
      closed: trade,
      notes: personal,
      all: !incoming,
    };
    if (match[filter] || signal?.status === filter) rows.push({ d, order, personal, trade, incoming, signal });
  }
  return rows.reverse();
}

export function evidenceCSV(s) {
  const visible = evidenceRows(s);
  const { result, summary, title, continuous } = s.evidence;
  const { stamp } = result;
  return csv(
    [
      "窗口",
      "账户",
      "起始日",
      "截止日",
      "标的",
      "数据类型",
      "策略",
      "规则编号",
      "数据编号",
      "可见历史编号",
      "窗口研究编号",
      "引擎",
      "日期",
      "行情版本",
      "跨入委托",
      "复核日五层通过",
      "20日观察状态",
      "观察截止日",
      "标的含息涨跌(%)",
      "策略动作",
      "主要原因",
      "委托编号",
      "方向",
      "计划份额",
      "限价",
      "执行日",
      "开盘价",
      "状态",
      "成交价",
      "佣金",
      "滑点",
      "平仓编号",
      "入场信号日",
      "整笔净盈亏",
      "个人记录所属研究",
      "笔记类型",
      "个人判断",
      "信心(%)",
      "已写复核",
    ],
    visible.map(({ d, order: o, personal: n, trade: t, incoming, signal }) => [
      title,
      continuous ? "连续" : "独立",
      summary.from,
      summary.until,
      result.code,
      stamp.simulated ? "合成样本" : "本机数据",
      result.request.policy.name,
      stamp.ruleId,
      stamp.dataId,
      stamp.history,
      stamp.runId,
      stamp.engine,
      d.date,
      d.barRevision,
      incoming ? "是" : "否",
      incoming ? null : signal ? "是" : "否",
      observationLabels[signal?.status],
      signal?.until,
      signal?.move,
      decisions[d.decision],
      reasons[d.reason],
      o?.id,
      sides[o?.side],
      o?.qty,
      o?.limit,
      o?.execution,
      o?.open,
      o ? orderStatus(o) : "无委托",
      o?.price,
      o?.fee,
      o?.slip,
      t?.id,
      t?.signal,
      t?.pnl,
      s.result.stamp.runId,
      n ? (n.mode === "blind" ? "盲复盘" : "事后笔记") : null,
      actions[n?.action],
      n?.confidence,
      n ? (n.review ? "是" : "否") : null,
    ]),
  );
}

function evidenceItem({ d, order: o, personal: n, trade, incoming, signal }) {
  const day = (date) => btn("window-day", date, { cls: "text", arg: date });
  const plan = o ? sides[o.side] + " " + num(o.qty, 0) + " 份" : decisions[d.decision];
  const detail = o?.limit ? "限价 " + compact(o.limit, 4) : reasons[d.reason];
  const fill = o?.status === "filled";
  const status = fill ? "成交 " + compact(o.price, 4) : o ? orderStatus(o) : "无委托";
  return (
    "<li>" +
    '<div class="proof-date">' +
    day(d.date) +
    "<small>" +
    (incoming
      ? "上期带入"
      : signal
        ? "20 日 · " + h(observationLabels[signal.status])
        : d.review
          ? "复核日"
          : "观察日") +
    "</small>" +
    (signal?.move != null ? paint(signal.move) : "") +
    "</div>" +
    '<div class="proof-plan"><strong>' +
    h(plan) +
    "</strong><small>" +
    h(detail) +
    "</small></div>" +
    '<div class="proof-fill"><strong>' +
    h(status) +
    "</strong>" +
    (o?.execution ? day(o.execution) : "") +
    (fill ? "<small>佣金 " + num(o.fee) + " · 滑点 " + num(o.slip) + "</small>" : "") +
    (trade
      ? btn("window-trade", "平仓 #" + trade.id + " · " + pct(trade.returnPct), { cls: "text", arg: trade.id })
      : "") +
    "</div>" +
    '<div class="proof-note">' +
    (n
      ? "<strong>" +
        h(actions[n.action]) +
        " · " +
        h(n.confidence) + "%" +
        "</strong>" +
        "<small>" +
        (n.mode === "blind" ? "盲复盘" : "事后笔记") +
        "</small>"
      : "") +
    btn("window-note", n ? (n.review ? "查看复核" : "写复核") : "补记", { cls: "text", arg: d.date }) +
    "</div></li>"
  );
}

export function evidenceList(s) {
  const visible = evidenceRows(s);
  const e = s.evidence;
  const controls = flex(
    select("window-filter", filters, e.filter, "筛选窗口记录") +
      btn("export-window", "导出筛选结果", { icon: "down", disabled: !visible.length }),
    "tight wrap outcome-tools",
  );
  return (
    heading("计划与执行", controls, "共 " + visible.length + " 条 · 点击日期查看当日依据") +
    (visible.length
      ? '<div class="window-evidence" role="region" aria-label="窗口执行明细">' +
        "<div><span>判断日</span><span>收盘计划</span><span>开盘执行</span><span>个人记录</span></div>" +
        "<ul>" +
        slice(visible, e).map(evidenceItem).join("") +
        "</ul></div>" +
        pager(e, visible.length)
      : empty("本筛选下没有记录", "可切到「全部交易日」逐日核对。"))
  );
}

export function evidence(s) {
  const { result, summary: a, stress, stressError, continuous } = s.evidence;
  const { request, stamp } = result;
  const costs = request.settings;
  return (
    heading(request.policy.name, tag(continuous ? "连续账户" : "独立账户", "indigo")) +
    '<p class="lab-sub window-range">' +
    h(result.code) +
    " · " +
    a.from +
    " 至 " +
    a.until +
    "</p>" +
    sampleSummary(a.sample, a) +
    accountTable([["原方案", a], ...(stress ? [["费用 ×2", stress]] : [])], "窗口成本敏感性") +
    (stressError ? note("费用加倍未能复算 · " + stressError, "warn") : "") +
    details(
      "成本、分母与版本",
      "<p>单边佣金 " +
        compact(costs.feeBps) +
        " 基点，最低 " +
        money(costs.minimum) +
        "，滑点 " +
        costs.slipTicks +
        " 档。加倍时三项同时翻倍，从 " +
        result.from +
        " 重新撮合，比较同一窗口。成本已含在收益内。</p>" +
        "<p>按复核日五层通过统计触发，观察段内随后 20 日。缺数含期末停牌，重叠只在可观察记录中排除。判断日下方的标的涨跌含息、未扣费。成交按执行日，平仓按卖出成交日。窗口末的委托保留待执行。</p>" +
        "<p>规则 " +
        h(stamp.ruleId) +
        " · 数据 " +
        h(stamp.dataId) +
        " · 可见历史 " +
        h(stamp.history) +
        " · 引擎 " +
        h(stamp.engine) +
        "</p>" +
        "<p>窗口研究包包含完整原始数据、截至窗口末的规则与账本。个人笔记请从原研究中导出。</p>" +
        btn("window-report", "下载窗口研究包", { icon: "down" }),
    ) +
    '<p class="lab-sub">个人记录取自当前研究「' +
    h(s.result.request.policy.name) +
    "」的同日笔记。补记和复核都保存在原研究中。</p>" +
    "<div data-window-list>" +
    evidenceList(s) +
    "</div>"
  );
}
