import { check, own } from "../engine/common.js?v=028d5d23d73b";
import { layers, modes } from "../engine/policy.js?v=9b6bbd1b296a";
import { reasons } from "../engine/matching.js?v=48eec8d683e9";
import { decisions, sides, orderStatus } from "../engine/archive.js?v=3c6a9eeab8f5";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import { accountColumns, accountFields } from "./timing.js?v=d353a21fd38b";
import {
  h,
  btn,
  flex,
  heading,
  panel,
  stats,
  num,
  paint,
  note,
  table,
  jump,
  empty,
  select,
  label,
  pager,
  slice,
  details,
} from "./elements.js?v=825085204486";

const options = {
  changed: "层结论或交易路径变动",
  layer: "本层结论变化",
  unchanged: "层变、达标不变",
  qualified: "达标变化",
  added: "新增达标",
  removed: "失去达标",
  review: "复核日达标变化",
  edge: "首次达标变化",
  action: "收盘动作、原因或新单变化",
  order: "新委托变化",
  execution: "执行情况变化",
  fill: "成交变化",
  position: "持仓不同",
  later: "层相同、交易路径不同",
  equity: "权益不同",
  unknown: "原条件待定",
  all: "全部交易日",
};
const verdict = (v) => (v === null ? "待定" : v ? "满足" : "不满足");
const yes = (v) => (v ? "是" : "否");
function meaning(a, key) {
  if (a.layer.undecided && key === a.layer.rejection) return layers[key] + "条件待定";
  return reasons[key] ?? key ?? "";
}
const blocked = (a) => (a.layer.rejection ? meaning(a, a.layer.rejection) : "达标");
const filters = (r) =>
  Object.fromEntries(
    Object.entries(options).map(([k, v]) => [k, v + " · " + (k === "all" ? r.days.length : r.totals[k]) + " 日"]),
  );

function current(s) {
  const { data: t, filter } = s.trace;
  check(
    !s.dirty &&
      !s.blind &&
      s.view === "backtest" &&
      s.tab === "ablation" &&
      s.experiment?.kind === "ablation" &&
      t?.a.runId === s.result.stamp.runId &&
      t?.dataId === s.result.stamp.dataId &&
      t?.resultId === s.result.stamp.resultId &&
      t?.condition.title === s.experiment.results[t.condition.slot]?.title &&
      own(options, filter),
    "请在当前条件检验中重新选择一条规则",
  );
  return { t, rows: t.days.filter((d) => filter === "all" || d.flags[filter]) };
}

export function traceCSV(s) {
  const { t, rows } = current(s),
    c = t.condition;
  const fields = [
    "标的",
    "数据标识",
    "模拟数据",
    "筛选",
    "交易日",
    "复核日",
    "层",
    "原序号",
    "原条件",
    "原权重",
    "要求连续天数",
    "层模式",
    "得分线(%)",
    "唯一入场改为价格有效即放行",
    "左侧当日值",
    "右侧当日值",
    "原条件结论",
    "连续满足日(以条件要求天数封顶)",
    "本层结论变化",
    "达标变化",
    "成交变化",
    "权益差(停用减当前)",
    "账户",
    "回放标识",
    "本层结论",
    "本层得分(%)",
    "可能得分上限(%)",
    "资格判断",
    ...accountColumns,
  ];
  return csv(
    fields,
    rows.flatMap((d) =>
      [d.a, d.b].map((v, i) => [
        t.code,
        t.dataId,
        yes(t.simulated),
        options[s.trace.filter],
        d.date,
        yes(d.review),
        layers[c.key],
        c.number,
        c.label,
        c.weight,
        c.days,
        modes[c.mode],
        c.mode === "score" ? c.threshold : null,
        yes(c.fallback),
        d.line.left,
        d.line.right,
        verdict(d.line.pass),
        d.line.streak,
        yes(d.flags.layer),
        yes(d.flags.qualified),
        yes(d.flags.fill),
        d.equityDelta,
        i ? "停用" : "当前",
        i ? t.b.runId : t.a.runId,
        verdict(v.layer.pass),
        v.layer.score,
        v.layer.potential,
        blocked(v),
        ...accountFields({ ...v, reason: meaning(v, v.reason) }),
      ]),
    ),
  );
}

const level = (d) => {
  const l = d.layer;
  const score =
    l.score == null ? "无启用条件" : num(l.score, 3) + (l.score === l.potential ? "" : "–" + num(l.potential, 3)) + "%";
  return h(verdict(l.pass)) + "<small>" + h(score) + "</small>";
};
function ticket(v) {
  const e = v.execution;
  return !e
    ? "—"
    : h(sides[e.side] + " · " + orderStatus(e)) +
        "<small>" +
        h(e.status === "filled" ? num(e.qty, 0) + " 份 × " + e.price : "委托日 " + e.signal) +
        "</small>";
}
function dateRow(d, c) {
  const changes = ["layer", "qualified", "edge", "order", "fill", "position"].filter((k) => d.flags[k]);
  const badges = changes.map(
    (k) =>
      ({ layer: "层结论", qualified: "入场资格", edge: "新达标", order: "新单", fill: "成交", position: "持仓" })[k],
  );
  const values = [d.a, d.b];
  const pair = (fn) => values.map(fn);
  const line = (name, cells) => "<dt>" + h(name) + "</dt>" + cells.map((v) => "<dd>" + v + "</dd>").join("");
  const delta = (v) => (v > 0 ? "+" : "") + num(v);
  return (
    '<article class="trace-date">' +
    flex(
      jump(d.date) + "<span>" + (d.review ? "复核日" : "非复核日") + " · 原条件" + verdict(d.line.pass) + "</span>",
    ) +
    '<div class="trace-input">' +
    h(c.left) +
    " " +
    h(d.line.left ?? "—") +
    " · " +
    h(typeof c.right === "string" ? c.right : "比较值") +
    " " +
    h(d.line.right ?? "—") +
    "<br>当日" +
    verdict(d.line.now) +
    (c.days > 1 ? " · 连续满足 " + d.line.streak + " / " + c.days + " 日" : "") +
    "</div>" +
    "<dl>" +
    line("停用前后", ["当前", "停用"]) +
    line("本层结论", pair(level)) +
    line(
      "入场资格",
      pair((v) => h(blocked(v))),
    ) +
    line(
      "收盘动作",
      pair((v) => h(decisions[v.decision]) + "<small>" + h(meaning(v, v.reason)) + "</small>"),
    ) +
    line(
      "新委托",
      pair((v) => (v.order ? h(sides[v.order.side] + " " + num(v.order.qty, 0) + " 份") : "—")),
    ) +
    line("当日执行", pair(ticket)) +
    line(
      "持仓份额",
      pair((v) => h(num(v.qty, 0))),
    ) +
    line(
      "收盘权益",
      pair((v) => h(num(v.equity))),
    ) +
    "</dl>" +
    flex(
      "<span>" +
        (badges.length ? badges.join("、") + "有变化" : d.flags.path ? "交易路径有变化" : "") +
        " </span><strong>权益差 " +
        paint(d.equityDelta, delta(d.equityDelta)) +
        "</strong>",
      "trace-foot",
    ) +
    "</article>"
  );
}

export function traceView(s) {
  if (!s.trace?.data || s.blind || s.dirty) return "";
  const { t, rows } = current(s),
    c = t.condition,
    f = t.totals;
  const mode = modes[c.mode] + (c.mode === "score" ? " · 得分线 " + c.threshold + "% · 权重 " + c.weight : "");
  const group = layers[c.key] + "第 " + c.number + " 条";
  const desc =
    mode +
    "。" +
    (c.fallback ? "唯一入场条件停用后，改用收盘价大于零。" : "") +
    (c.key === "exit" ? "退出信号每天检查，入场资格没变也可能改变卖单。" : "") +
    (c.key === "veto" ? "否决层满足表示禁止入场。" : "") +
    (c.mode === "score" ? "停用后按剩余权重重新计算得分区间。" : "");
  const columns = ["本层结论变化", "达标变化", "新委托变化", "成交变化"];
  const metrics = ["layer", "qualified", "order", "fill"];
  const captions = [
    "其中 " + f.unchanged + " 日达标不变",
    "其中 " + f.review + " 日是复核日",
    "按方向、数量和限价",
    "按方向、数量和价格",
  ];
  const first = metrics.filter((k) => t.first[k]).map((k) => [options[k], jump(t.first[k])]);
  const summary =
    heading("停用前后 · " + group, btn("trace-close", "收起对读", { cls: "text" }), c.label + " · " + desc) +
    stats(metrics.map((k, i) => [columns[i], f[k] + " 日", captions[i]])) +
    flex(
      "<strong>新增达标 " +
        f.added +
        " 日，失去达标 " +
        f.removed +
        " 日</strong>" +
        "<span>净收益 " +
        paint(t.a.returnPct) +
        " → " +
        paint(t.b.returnPct) +
        "</span>" +
        "<span>期末权益差 " +
        paint(t.days.at(-1).equityDelta, num(t.days.at(-1).equityDelta)) +
        "</span>",
    ) +
    (first.length ? details("最早在哪天出现差异", table(["类型", "首日"], first, "最早变化日")) : "") +
    note("用相同数据与成本独立回放两份账户。各类日期会重叠，成交对应此前委托，持仓差异可能延续。权益差为停用减当前。") +
    (t.a.endMissing ? note("期末缺少可见日线，收盘权益可能沿用前值。") : "");
  const controls = flex(
    label("查看日期", select("trace~filter", filters(t), s.trace.filter, "筛选停用差异")) +
      btn("trace-export", "导出所选日期", { icon: "down", disabled: !rows.length }),
    "trace-filter",
  );
  return (
    panel(summary, "trace-summary") +
    panel(
      heading("逐日对读", "", "日期可跳转到当前方案的复盘。每个日期导出两行，分别记录两份账户。") +
        controls +
        (rows.length
          ? '<div class="trace-grid">' +
            slice(rows, s, 6)
              .map((d) => dateRow(d, c))
              .join("") +
            "</div>" +
            pager(s, rows.length, 6)
          : empty("没有匹配的日期", "可切换到全部交易日核对相同的结论。")),
      "trace-ledger",
    )
  );
}
