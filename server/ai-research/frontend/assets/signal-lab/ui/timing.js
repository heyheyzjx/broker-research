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
  input,
  select,
  label,
  tabs,
  pager,
  slice,
  details,
} from "./elements.js?v=825085204486";
import { check, own } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { reasons } from "../engine/matching.js?v=bc99f071907b";
import { orderStatus, decisions, sides } from "../engine/archive.js?v=0ed18f07e4a2";

const categories = {
  all: "全部交易日",
  arrivals: "有跨时点资料",
  unavailable: "至少一侧缺日线",
  bar: "当日日线版本不同",
  qualified: "满足入场条件不同",
  review: "复核日条件不同",
  edge: "新达标状态不同",
  decision: "收盘动作不同",
  order: "新委托不同",
  execution: "开盘执行不同",
  fill: "实际成交不同",
  position: "收盘持仓不同",
  equity: "权益不同",
};
const types = { bar: "日线首版", revision: "日线修订", factor: "外部指标", dividend: "分红公告" };
const sources = { all: "全部资料", ...types, warmup: "仅预热期" };
const marked = (ok) => (ok ? "是" : "否");
const headline = (report) => ["当前 " + report.a.clock, "对照 " + report.b.clock];
const clock = (at) => at.slice(11, 23).replace(/\.000$/, "");
const sent = (o) =>
  o ? [sides[o.side], num(o.qty, 0), o.limit == null ? "" : "限 " + o.limit].join(" ").trim() : "无";
const executed = (o) =>
  o
    ? sides[o.side] + " · " + (o.status === "filled" ? num(o.qty, 0) + " × " + o.price : orderStatus(o) || o.status)
    : "无";
const changes = (day) =>
  ["bar", "qualified", "edge", "decision", "order", "execution", "position", "equity"]
    .filter((key) => day.flags[key])
    .map(
      (key) =>
        ({
          bar: "日线",
          qualified: "条件",
          edge: "新达标",
          decision: "动作",
          order: "新单",
          execution: "执行",
          position: "持仓",
          equity: "权益",
        })[key],
    );

function valid(s) {
  const { data, clock } = s.timing;
  check(
    !s.blind &&
      !s.dirty &&
      s.view === "backtest" &&
      s.tab === "sensitivity" &&
      s.sensitivity.kind === "timing" &&
      data &&
      data.a.runId === s.result.stamp.runId &&
      data.b.clock === clock,
    "请按当前回测和所选时间重新对照",
  );
  return data;
}
function filtered(s, t) {
  const { view, scope } = s.timing;
  check(
    (view === "days" && own(categories, scope)) || (view === "records" && own(sources, scope)),
    "请选择明细范围",
  );
  if (view === "days") return t.days.filter((d) => scope === "all" || d.flags[scope]);
  return t.releases.filter((r) => scope === "all" || (scope === "warmup" ? r.warmup : r.kind === scope));
}

export const accountColumns = Object.freeze([
  "日线版本",
  "收盘价",
  "可见开盘价",
  "累计缺线日",
  "满足入场",
  "复核日新达标",
  "收盘动作",
  "原因",
  "新单方向",
  "新单数量",
  "新单限价",
  "执行委托日",
  "执行方向",
  "执行数量",
  "执行限价",
  "执行结果",
  "成交价",
  "成交佣金",
  "成交滑点",
  "持仓",
  "权益",
  "基准权益",
]);
export function accountFields(d) {
  const o = d.order,
    e = d.execution;
  return [
    d.bar,
    d.close,
    d.open,
    d.stale,
    marked(d.qualified),
    marked(d.edge),
    decisions[d.decision],
    reasons[d.reason] ?? d.reason,
    o && sides[o.side],
    o?.qty,
    o?.limit,
    e?.signal,
    e && sides[e.side],
    e?.qty,
    e?.limit,
    e && orderStatus(e),
    e?.price,
    e?.fee,
    e?.slip,
    d.qty,
    d.equity,
    d.benchmark,
  ];
}

export function timingCSV(s) {
  const t = valid(s);
  const rows = filtered(s, t);
  check(rows.length, "当前筛选没有记录");
  const records = s.timing.view === "records";
  const headers = [
    "数据性质",
    "标的",
    "数据标识",
    "规则标识",
    "当前运行",
    "对照运行",
    "区间起",
    "区间止",
    "当前时点",
    "对照时点",
    "筛选",
  ];
  const meta = [
    t.simulated ? "合成" : "导入",
    t.code,
    t.dataId,
    t.ruleId,
    t.a.runId,
    t.b.runId,
    t.from,
    t.to,
    t.a.clock,
    t.b.clock,
    (records ? sources : categories)[s.timing.scope],
  ];
  if (records)
    return csv(
      [
        ...headers,
        "可用交易日",
        "预热期",
        "资料",
        "范围",
        "观察日或登记日",
        "名称或编号",
        "版号",
        "收盘价或指标值或每份分红",
        "发布时刻",
        "可用时刻",
        "当日可见一侧",
      ],
      rows.map((r) => [
        ...meta,
        r.day,
        marked(r.warmup),
        types[r.kind],
        r.code,
        r.date,
        r.name,
        r.revision,
        r.value,
        r.published,
        r.available,
        t.a.clock > t.b.clock ? "当前" : "对照",
      ]),
    );
  // One row per account keeps the export within the shared CSV reader's 50-column bound.
  // Only write date-level counts and deltas once per pair, on the comparison row.
  return csv(
    [
      ...headers,
      "交易日",
      "复核日",
      "账户",
      "决策时间",
      "跨时点资料数",
      "条件差异",
      "委托差异",
      "执行差异",
      "实际成交差异",
      "持仓差异",
      "权益差（对照减当前）",
      "基准权益差",
      ...accountColumns,
    ],
    rows.flatMap((d) =>
      [false, true].map((alt) => [
        ...meta,
        d.date,
        marked(d.review),
        alt ? "对照" : "当前",
        alt ? t.b.clock : t.a.clock,
        alt ? d.arrived : "",
        marked(d.flags.qualified),
        marked(d.flags.order),
        marked(d.flags.execution),
        marked(d.flags.fill),
        marked(d.flags.position),
        alt ? d.equityDelta : "",
        alt ? d.benchmarkDelta : "",
        ...accountFields(alt ? d.b : d.a),
      ]),
    ),
  );
}

function accounts(t) {
  const rows = [
    ["当日日线未到", (d) => d.missing + " 天"],
    ["因开盘资料缺失未成交", (d) => d.noOpen + " 单"],
    ["策略成交", (d) => d.filled + " 笔"],
    ["策略期末权益", (d) => money(d.equity)],
    ["买入持有期末权益", (d) => money(d.benchmark)],
    ["策略净收益率", (d) => pct(d.returnPct)],
    ["相对买入持有", (d) => pct(d.excess)],
    ["最大回撤", (d) => pct(d.drawdown)],
  ];
  return table(
    ["同一研究区间", ...headline(t)],
    rows.map(([title, f]) => [title, h(f(t.a)), h(f(t.b))]),
    "两个时点的账户",
    "timing-pair",
  );
}

function summary(t) {
  const [early, late] = [t.a.clock, t.b.clock].sort();
  const dry = [t.a, t.b].find((m) => m.missing === t.days.length);
  const stale = [t.a, t.b].some((m) => m.endMissing);
  const risk = dry
    ? note(dry.clock + " 运行全程未拿到当日日线，空仓结果不能衡量策略表现。", "warn")
    : stale
      ? note("至少一个账户在期末缺当日日线。如有持仓，估值可能沿用旧价。", "warn")
      : "";
  const stamp = (key) => (t.first[key] ? "首次 " + t.first[key] : "区间内一致");
  return panel(
    heading(
      "对照 " + t.b.clock + " 与当前 " + t.a.clock,
      tag(t.simulated ? "合成样本" : "导入数据"),
      t.from + " 至 " + t.to + " · 共 " + t.days.length + " 个交易日 · " + t.reviews + " 个复核日",
    ) +
      stats(
        [
          [
            "跨时点资料",
            t.releases.length - t.warmup + " 条",
            t.totals.arrivals + " 天 · 另有预热期 " + t.warmup + " 条",
          ],
          ["复核日条件不同", t.totals.review + " 天", stamp("review")],
          ["新委托不同", t.totals.order + " 天", stamp("order")],
          ["实际成交不同", t.totals.fill + " 天", stamp("fill")],
        ],
        "compact",
      ) +
      risk +
      '<p class="lab-note">资料按交易日北京时间统计，在 ' +
      early +
      " 之后、" +
      late +
      " 及以前可用。" +
      "一条修订可能影响多天，同日到达也可能未改变策略。各项单独计数。</p>" +
      accounts(t) +
      '<p class="lab-note">期末权益差（对照减当前） ' +
      h(money(t.days.at(-1).equityDelta)) +
      " · 买入持有差 " +
      h(money(t.days.at(-1).benchmarkDelta)) +
      "</p>" +
      details(
        "时点与成交如何核对",
        "<p>保留相同规则、复核节奏、资金与成本，两次各从现金开始。以交易日对应分钟的第 0 秒为界，含该时刻。可用时间以导入记录或其默认值为准。非交易日收到的资料在两侧下一交易日都可见。</p>" +
          "<p>复核日新达标指本次满足入场规则且上次复核未满足，区间起点按此前未满足。委托还取决于当前持仓、复核和风控。新单按方向、数量和限价核对，不计零手尝试。开盘执行含未成交，实际成交只比较方向、数量和成交价。</p>" +
          "<p>沿用原撮合规则，当日完整日线未到时，模拟开盘也缺记录，无法确认成交。资料时间影响诊断同时反映这一约束。仅用已知信息重新计算，不修改原回测。</p>",
      ),
  );
}

function item(t, day) {
  const rows = [
    ["日线 / 收盘", (d) => (d.bar == null ? "未到" : "v" + d.bar + " · " + d.close)],
    ["满足入场", (d) => marked(d.qualified)],
    ["复核日新达标", (d) => (day.review ? marked(d.edge) : "非复核日")],
    ["开盘执行", (d) => executed(d.execution)],
    ["收盘动作", (d) => decisions[d.decision]],
    ["主要原因", (d) => reasons[d.reason] || d.reason],
    ["新委托", (d) => sent(d.order)],
    ["持仓", (d) => num(d.qty, 0)],
    ["权益", (d) => money(d.equity)],
    ["基准权益", (d) => money(d.benchmark)],
  ];
  return details(
    day.date + " · 两个时点的账户明细",
    table(
      ["核对项", ...headline(t)],
      rows.map(([name, fn]) => [name, h(fn(day.a)), h(fn(day.b))]),
      "账户日对照 " + day.date,
      "timing-pair",
    ) + flex(jump(day.date, "查看当前回测当日复盘"), "end"),
  );
}

function ledger(s, t) {
  const records = s.timing.view === "records";
  const options = records ? sources : categories;
  const rows = filtered(s, t);
  const selected = slice(rows, s);
  const save = btn("timing-export", "导出筛选结果", { icon: "download", disabled: !rows.length });
  const caption = records ? "资料可用时点" : "逐日时点差异";
  const body = records
    ? table(
        ["可用日", "资料", "名称或编号", "观察或登记", "版本", "值", "发布时刻", "可用时刻"],
        selected.map((r) => [
          r.warmup ? h(r.day) + " · 预热" : jump(r.day),
          types[r.kind],
          h(r.name),
          h(r.date),
          r.revision || "—",
          h(r.value),
          h(r.published.slice(0, 10) + " " + clock(r.published)),
          h(clock(r.available)),
        ]),
        caption,
      )
    : table(
        ["交易日", "资料", "差异", "当前动作", "对照动作", "权益差"],
        selected.map((d) => [
          jump(d.date),
          d.arrived + " 条",
          changes(d).join("、") || "—",
          decisions[d.a.decision],
          decisions[d.b.decision],
          money(d.equityDelta),
        ]),
        caption,
      );
  return panel(
    heading("核对明细", tabs({ days: "逐日对照", records: "资料到达" }, s.timing.view, "timing-view", "small")) +
      flex(
        label("筛选", select("timing~scope", options, s.timing.scope, "选择时点明细范围")) +
          tag(num(rows.length, 0) + (records ? " 条" : " 天")) +
          save,
        "controls",
      ) +
      '<p class="lab-note">' +
      (records
        ? "日线列收盘价，指标列观测值，分红列每份现金。点击日期查看当前账户，预热期不参与交易。"
        : "权益差为对照减当前。点击日期复盘，展开下方明细核对两侧。逐日导出每天两行，资料数和权益差只列在对照行。") +
      "</p>" +
      (rows.length
        ? body + pager(s, rows.length) + (records ? "" : selected.map((d) => item(t, d)).join(""))
        : empty("这一范围内没有记录")),
    "timing-ledger",
  );
}

export function timingView(s) {
  const ctl = s.timing;
  return flex(
    label("当前时点", tag(s.result.request.settings.clock)) +
      label(
        "对照时点 · 北京",
        input("timing~clock", ctl.clock, "对照决策时间", "time", 'min="15:00" max="23:59" step="60"'),
      ) +
      btn("timing-run", "运行时点对照", { icon: "play", cls: "primary" }),
    "controls",
  );
}

export function timingResults(s) {
  if (s.dirty) return note("参数或规则有未运行的修改，运行回测或撤回草稿后再核对时点。", "warn");
  if (!s.timing.data) return "";
  const data = valid(s);
  return "<div data-timing-results>" + summary(data) + ledger(s, data) + "</div>";
}
