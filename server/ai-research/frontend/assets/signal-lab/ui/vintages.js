import { accountColumns, accountFields } from "./timing.js?v=d353a21fd38b";
import { check, own } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import { layers } from "../engine/policy.js?v=9b6bbd1b296a";
import { reasons } from "../engine/matching.js?v=48eec8d683e9";
import { decisions, sides, orderStatus } from "../engine/archive.js?v=3c6a9eeab8f5";
import {
  h,
  btn,
  flex,
  heading,
  panel,
  stats,
  num,
  money,
  pct,
  tag,
  note,
  table,
  jump,
  empty,
  select,
  label,
  tabs,
  pager,
  slice,
  details,
} from "./elements.js?v=825085204486";

const freeze = { both: "日线和外部指标", bars: "仅日线", factors: "仅外部指标" };
const fields = {
  open: "开",
  high: "高",
  low: "低",
  close: "收",
  volume: "成交量",
  status: "状态",
  upper: "涨停价",
  lower: "跌停价",
  value: "指标值",
};
const outcomes = {
  all: "全部交易日",
  unavailable: "当日日线未到",
  arrivals: "有修订到达",
  values: "指标值不同",
  layers: "规则层不同",
  bar: "当日日线版本不同",
  edge: "复核日新达标不同",
  qualified: "入场达标不同",
  review: "复核日达标不同",
  decision: "收盘动作不同",
  order: "委托不同",
  execution: "开盘执行不同",
  fill: "成交不同",
  position: "持仓不同",
  equity: "权益不同",
};
const groups = {
  all: "全部修订",
  bar: "日线修订",
  factor: "外部指标修订",
  warmup: "预热期到达",
  superseded: "到决策时已被替代",
  unchanged: "与首版取值相同",
};
const flag = (x) => (x == null ? "未知" : x ? "是" : "否");
const pass = (x) => (x == null ? "未知" : x ? "满足" : "未满足");
const unit = (x) => (x == null ? "缺值" : String(x));
const at = (str) =>
  str
    .slice(0, 23)
    .replace("T", " ")
    .replace(/\.000$/, "");
const change = (diff, names, format = unit) =>
  diff.map(([key, a, b]) => (own(names, key) ? names[key] : key) + " " + format(a) + " → " + format(b)).join("；");
const reached = (d) =>
  ["bar", "values", "layers", "qualified", "edge", "decision", "order", "execution", "fill", "position", "equity"]
    .filter((k) => d.flags[k])
    .map((k) => outcomes[k].replace("不同", ""))
    .join("、");
const pair = ["首版侧", "按时纳入修订"];
const sent = (o) => (o ? sides[o.side] + " " + o.qty + (o.limit != null ? " · 限 " + o.limit : "") : "无");
const executed = (o) =>
  !o ? "无" : sides[o.side] + " · " + (o.status === "filled" ? o.qty + " × " + o.price : orderStatus(o) || o.status);
const location = (r) => (r.kind === "bar" ? "日线" : r.name + (r.code === "*" ? " · 公共" : ""));

function valid(s) {
  const { data, view, filter, scope } = s.vintages;
  check(
    !s.blind &&
      !s.dirty &&
      s.view === "backtest" &&
      s.tab === "sensitivity" &&
      s.sensitivity.kind === "revisions" &&
      data &&
      own(freeze, scope) &&
      data.scope === scope &&
      data.b.runId === s.result.stamp.runId &&
      data.b.resultId === s.result.stamp.resultId &&
      data.dataId === s.result.stamp.dataId,
    "请按当前回测和范围重新进行首版对照",
  );
  check(
    (view === "days" && own(outcomes, filter)) || (view === "records" && own(groups, filter)),
    "请选择修订明细范围",
  );
  const records = view === "records";
  const rows = records
    ? data.releases.filter(
        (r) =>
          filter === "all" ||
          r.kind === filter ||
          (filter === "unchanged"
            ? !r.diff.length
            : filter === "warmup"
              ? r.warmup
              : filter === "superseded" && r.superseded),
      )
    : data.days.filter((r) => filter === "all" || r.flags[filter]);
  return { data, rows, records, filter };
}

export function revisionCSV(s) {
  const { data: t, rows, records, filter } = valid(s);
  check(rows.length, "当前筛选没有记录");
  const header = [
    "代码",
    "样本",
    "起点",
    "截止",
    "决策时点（北京时间）",
    "冻结范围",
    "筛选",
    "原数据标识",
    "规则标识",
    "首版侧运行",
    "正常侧运行",
    "首版侧历史",
    "正常侧历史",
  ];
  const meta = [
    t.code,
    t.simulated ? "模拟" : "导入",
    t.from,
    t.to,
    t.b.clock,
    freeze[t.scope],
    (records ? groups : outcomes)[filter],
    t.dataId,
    t.ruleId,
    t.a.runId,
    t.b.runId,
    t.a.history,
    t.b.history,
  ];
  if (records)
    return csv(
      [
        ...header,
        "可见交易日",
        "预热期",
        "资料类别",
        "适用代码",
        "名称",
        "观察日",
        "修订号",
        "首版可用时间",
        "本版发布时间",
        "本版可用时间",
        "在该时点已被替代",
        "相对首版改动的字段（首版 → 本版）",
      ],
      rows.map((r) => [
        ...meta,
        r.day,
        flag(r.warmup),
        groups[r.kind],
        r.code,
        r.name,
        r.date,
        r.revision,
        r.firstAvailable,
        r.published,
        r.available,
        flag(r.superseded),
        change(r.diff, fields) || "取值相同",
      ]),
    );
  // Keep day-level figures on the normal account row only, including zero gaps.
  return csv(
    [
      ...header,
      "交易日",
      "复核日",
      "账户",
      "到达修订条数",
      "变化环节",
      "指标值（首版侧 → 正常侧）",
      "规则层（首版侧 → 正常侧）",
      "复核日达标不同",
      "实际成交不同",
      "权益差（正常减首版）",
      "基准权益差（正常减首版）",
      ...accountColumns,
    ],
    rows.flatMap((d) =>
      [false, true].map((normal) => [
        ...meta,
        d.date,
        flag(d.review),
        normal ? "正常侧" : "首版侧",
        normal ? d.arrived : "",
        normal ? reached(d) : "",
        normal ? change(d.values, {}) : "",
        normal ? change(d.layers, layers, pass) : "",
        flag(d.flags.review),
        flag(d.flags.fill),
        normal ? d.equityDelta : "",
        normal ? d.benchmarkDelta : "",
        ...accountFields(normal ? d.b : d.a),
      ]),
    ),
  );
}

function summary(t) {
  const counts = t.totals;
  const first = (k) => (t.first[k] ? "首次 " + t.first[k] : "区间内一致");
  const n = t.releases.filter((r) => r.kind === "bar").length;
  const missing = counts.unavailable;
  const caution =
    missing === t.days.length
      ? note("整个回测区间都未在决策时点收到当日日线，无法用空仓结果判断修订对实际交易的影响。请核对可用时间。", "warn")
      : missing
        ? note(
            "共 " +
              missing +
              " 个交易日在决策时点尚无当日日线，开盘撮合也可能受限。" +
              (t.a.endMissing || t.b.endMissing ? "截止日也缺线，持仓估值可能沿用旧价。" : "截止日已收到当日日线。"),
            "warn",
          )
        : "";
  const values = [
    ["成交笔数", (r) => num(r.filled, 0)],
    ["期末权益", (r) => money(r.equity)],
    ["策略收益率", (r) => pct(r.returnPct, 3)],
    ["最大回撤", (r) => pct(r.drawdown, 3, false)],
    ["基准权益", (r) => money(r.benchmark)],
    ["超额收益", (r) => pct(r.excess, 3)],
  ];
  return panel(
    heading("首版对照 · " + t.b.clock + " 北京时间", "", t.from + " 至 " + t.to) +
      flex(tag(t.simulated ? "合成样本" : "导入数据") + tag("冻结范围 · " + freeze[t.scope])) +
      caution +
      stats([
        ["可见修订", num(t.releases.length, 0) + " 条", "日线 " + n + " · 外部指标 " + (t.releases.length - n)],
        ["指标值不同", counts.values + " 天", first("values")],
        ["复核日达标不同", counts.review + " / " + t.reviews + " 天", first("review")],
        ["成交不同", counts.fill + " 天", first("fill")],
      ]) +
      (t.releases.length ? "" : note("截至本轮最后的决策时点，所选范围内没有可见的修订。两侧沿用同一个账户结果。")) +
      table(
        ["账户", ...pair],
        values.map(([k, fn]) => [k, h(fn(t.a)), h(fn(t.b))]),
        "首版与修订账户",
        "timing-pair",
      ) +
      flex(
        tag("期末权益差 " + money(t.days.at(-1).equityDelta)) +
          (t.peakGap
            ? jump(t.peakGap.date, "绝对差最大日 " + t.peakGap.date + " · " + money(t.peakGap.gap))
            : tag("每天收盘权益相同")),
      ) +
      '<p class="lab-note">差额均为正常侧减首版侧。' +
      t.warmup +
      " 条在预热期可见，" +
      t.superseded +
      " 条在首次可见的决策时点已被替代，" +
      t.unchanged +
      " 条跟首版取值相同。三类可能重叠。</p>" +
      details(
        "怎样解读这些差异",
        "<p>首版侧保留第一版的实际可用时间。未冻结的资料和分红仍按原时间进入。两侧用相同交易日、规则、初始资金和成本独立模拟。</p>" +
          "<p>日线修订只在到达后进入计算窗口，不改写之前的决策。模拟开盘取当日可用的第一条日线。外部指标优先使用已可见的最新观察期，不回填过去。决策时点含该分钟第 0 秒。</p>" +
          "<p>指标差异含未用于入场的字段。规则层比较各层是否满足，成交比较成交方向、数量和价格。修订可能跨日影响持仓，不能单凭同日到达判断原因。单看日线与外部指标的结果也不能直接相加。</p>",
      ),
  );
}

function dayDetail(d) {
  const rows = [
    ["日线 / 收盘", (a) => (a.bar == null ? "未到" : "v" + a.bar + " · " + a.close)],
    ["入场达标", (a) => flag(a.qualified)],
    ["复核日新达标", (a) => (d.review ? flag(a.edge) : "非复核日")],
    ["开盘执行", (a) => executed(a.execution)],
    ["收盘动作", (a) => decisions[a.decision]],
    ["主要原因", (a) => reasons[a.reason] || a.reason],
    ["新委托", (a) => sent(a.order)],
    ["收盘持仓", (a) => num(a.qty, 0)],
    ["账户权益", (a) => money(a.equity)],
    ["基准权益", (a) => money(a.benchmark)],
  ];
  const cells = rows.map(([k, fn]) => [k, h(fn(d.a)), h(fn(d.b))]);
  cells.push(...d.layers.map(([k, a, b]) => [h(layers[k]), pass(a), pass(b)]));
  cells.push(...d.values.map(([k, a, b]) => [h(k), h(unit(a)), h(unit(b))]));
  return details(
    d.date + " · " + (reached(d) || "查看两侧账户"),
    table(["核对项", ...pair], cells, d.date + " · 修订前后", "timing-pair") +
      flex(jump(d.date, "查看按时纳入修订的复盘"), "end"),
  );
}

function ledger(s) {
  const { rows, records, filter } = valid(s);
  const selected = slice(rows, s);
  const body = records
    ? table(
        ["可见交易日", "资料", "观察日", "版本", "相对首版", "可用时间（北京时间）", "到达情况"],
        selected.map((r) => [
          r.warmup ? h(r.day) + " · 预热" : jump(r.day),
          h(location(r)),
          h(r.date),
          "v" + r.revision,
          h(change(r.diff, fields) || "取值相同"),
          h(at(r.available)),
          r.superseded ? "已被替代" : "当时可见",
        ]),
        "修订版本明细",
      )
    : table(
        ["日期", "修订到达", "变化环节", "首版侧动作", "正常侧动作", "权益差"],
        selected.map((d) => [
          jump(d.date),
          d.arrived + " 条",
          h(reached(d) || "—"),
          decisions[d.a.decision],
          decisions[d.b.decision],
          money(d.equityDelta),
        ]),
        "修订逐日对照",
      );
  return panel(
    heading("核对修订", tabs({ days: "逐日影响", records: "修订到达" }, s.vintages.view, "revisions-view", "small")) +
      flex(
        label("筛选", select("revisions~filter", records ? groups : outcomes, filter, "修订明细范围")) +
          tag(num(rows.length, 0) + (records ? " 条" : " 天")) +
          btn("revisions-export", "导出筛选结果", { icon: "download", disabled: !rows.length }),
        "controls",
      ) +
      '<p class="lab-note">' +
      (records
        ? "逐条与首版比较。非交易日和决策后收到的修订顺延，已被替代的记录保留供核对。导出另含发布时间和首版可用时间。"
        : "首版侧仅冻结所选范围。展开日期查看指标和规则层。点日期查看正常侧复盘。导出每个交易日两行，到达条数和差额只计入正常侧。") +
      "</p>" +
      (rows.length
        ? body + pager(s, rows.length) + (records ? "" : selected.map(dayDetail).join(""))
        : empty("筛选范围内没有记录")),
    "vintage-ledger",
  );
}

export function revisionsView(s, controls) {
  const { scope, data } = s.vintages;
  const actions = flex(
    label("只用首版", select("revisions~scope", freeze, scope, "冻结数据范围")) +
      btn("revisions-run", "对照首版", { icon: "play", cls: "primary" }),
    "controls",
  );
  const top = panel(controls + actions);
  if (!data || s.dirty || s.blind) return top;
  return top + "<div data-revisions-results>" + summary(valid(s).data) + ledger(s) + "</div>";
}
