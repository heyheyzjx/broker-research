import { check, own } from "../engine/common.js?v=028d5d23d73b";
import { firstTouch } from "../engine/first-touch.js?v=aa673197bf04";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { observationLabels } from "./evidence.js?v=06868bc7bd82";
import { eventModes } from "./disposition.js?v=eeb282ddfab8";
import {
  h,
  pct,
  compact,
  paint,
  btn,
  jump,
  flex,
  label,
  select,
  heading,
  stats,
  panel,
  note,
  empty,
  slice,
  pager,
  table,
  details,
} from "./elements.js?v=825085204486";

const names = {
  eligible: "已纳入",
  up: "先触上界",
  down: "先触下界",
  both: "同日顺序未知",
  neither: "两界未触",
  gap: "路径待核",
  flip: "到期反向",
  excluded: "未纳入",
  all: "全部信号",
};
const phases = { open: "开盘", range: "日内", suspended: "停牌", inside: "界内", gap: "待核" };
const thresholds = [50, 100, 150, 200, 250, 300, 400, 500, 600, 800, 1000, 1500, 2000];
const ratio = (n, total) => (total ? pct((n / total) * 100, 1, false) : "—");
const decimal = (x) => (x == null ? "—" : compact(x, 8));

function selection(s) {
  check(
    !s.blind && !s.dirty && s.view === "study" && s.tab === "events" && s.events && s.eventTouch,
    "请在已运行的回测下查看触线顺序",
  );
  const { filter, gain, loss } = s.touch;
  check(own(names, filter) && thresholds.includes(gain) && thresholds.includes(loss), "请确认筛选和两条观察线");
  const report = firstTouch(s.result.days, s.events, s.touch);
  const rows = report.rows
    .filter(
      (r) =>
        filter === "all" ||
        (filter === "eligible" && r.outcome !== "excluded") ||
        (filter === "flip" && r.flip) ||
        r.outcome === filter,
    )
    .reverse();
  check(!report.focus || rows.includes(report.focus), "请重新选择信号");
  return { report, rows };
}

function phaseText(d) {
  if (!d) return "";
  if (d.side === "both") return "日内双触";
  if (d.side) return phases[d.phase] + (d.side === "up" ? "触上界" : "触下界");
  return phases[d.phase];
}

export function touchCSV(s, path = false) {
  const { report: r, rows } = selection(s);
  const { stamp, code, to } = s.result;
  const fields = [
    "研究编号",
    "规则编号",
    "数据编号",
    "标的",
    "数据类型",
    "截止日",
    "信号口径",
    "剔除重叠",
    "观察期(日)",
    "上界涨幅(%)",
    "下界跌幅(%)",
    "已纳入数",
    "筛选",
    "信号日",
    "观察状态",
    "起算日",
    "次日开盘价",
    "上界含息价",
    "下界含息价",
    "结果",
    "观察截止日",
    "期末含息涨跌(%)",
    "到期反向",
  ];
  const values = (v) => [
    stamp.runId,
    stamp.ruleId,
    stamp.dataId,
    code,
    stamp.simulated ? "合成样本" : "本机数据",
    to,
    eventModes[s.events.mode],
    s.events.separate ? "是" : "否",
    r.horizon,
    r.gain / 100,
    r.loss / 100,
    r.n,
    names[s.touch.filter],
    v.date,
    observationLabels[v.point.status],
    v.start,
    v.open,
    v.upper,
    v.lower,
    names[v.outcome],
    v.point.until,
    v.outcome === "excluded" ? null : v.point.move,
    v.flip == null ? null : v.flip ? "是" : "否",
  ];
  const columns = [
    "第几日",
    "交易日",
    "当日情况",
    "初版开盘",
    "当日可见开盘",
    "最高价",
    "最低价",
    "收盘价",
    "当日享有除息",
    "累计享有除息",
  ];
  const day = (d) =>
    d
      ? [d.k, d.date, phaseText(d), d.open, d.corrected, d.high, d.low, d.close, d.cash, d.income]
      : columns.map(() => null);
  if (path) {
    check(r.focus, "请先选一天查看路径");
    return csv(
      [...fields, ...columns, "首次触及或待核"],
      r.path.map((d) => [...values(r.focus), ...day(d), d === r.focus.first ? "是" : "否"]),
    );
  }
  check(rows.length, "所选条件下没有记录");
  return csv(
    [...fields, ...columns],
    rows.map((v) => [...values(v), ...day(v.first)]),
  );
}

function options(key, name, selected) {
  const values = Object.fromEntries(thresholds.map((n) => [n, (key === "gain" ? "+" : "−") + n / 100 + "%"]));
  return label(name, select("touch~" + key, values, selected, name));
}

function summary(r) {
  const { counts: c, n, flips } = r;
  const uncertain = c.both + c.gap;
  const bound = (k) =>
    uncertain
      ? "含待定最多 " + ratio(c[k] + uncertain, n)
      : "到期" + (k === "up" ? "收跌 " : "收涨 ") + flips[k] + " 次";
  const item = (k) => [names[k] + " · " + c[k] + " 次", ratio(c[k], n), bound(k), k === "up" ? "rise" : "fall"];
  return (
    stats(
      [
        ["已纳入", n + " / " + r.rows.length + " 次", c.neither + " 次两界未触"],
        item("up"),
        item("down"),
        ["首触待定", uncertain + " 次", c.both + " 次双触 · " + c.gap + " 次待核"],
      ],
      "compact outcome-counts exec-stats touch-stats",
    ) +
    note(
      "先触上界后到期收跌 " +
        flips.up +
        " 次，先触下界后到期收涨 " +
        flips.down +
        " 次。" +
        (uncertain ? "“最多”把所有待定都归到同一侧，两个上限不能相加。" : "触线比例按已纳入的观察计算。"),
    ) +
    details(
      "价格、除息与先后顺序如何确定",
      "<p>沿用所选持有期的完整观察，剔除重叠时不提前补位。观察未满、次日不可买或资料不足的信号，即使期间曾触线，也不进入分母。</p>" +
        "<p>从次日可买开盘价画两条固定线，达到即计入。次日除息不享有，此后累计每份除息，加入每日开盘、最高和最低价。中途停牌计除息，不用停牌参考价判断触线。</p>" +
        "<p>先看开盘，再看日内区间。当开盘位于两线之间，最高和最低又都触线，日线无法判定先后。先触之前出现开盘修订冲突等资料缺口，单列待核。按日使用当时可见的记录，不回写随后修订。</p>" +
        "<p>到期反向按持有期末的含息收盘涨跌判断，持平不计。观察不含费用和滑点，不代表当日可以卖出，也不能直接用于估算交易胜率。</p>",
    )
  );
}

// A daily band has no path between its extremes. Mark the first observation,
// but never connect highs and lows in an inferred order.
function pathChart(r, path) {
  const visible = path.filter((d) => d.phase !== "suspended" && d.phase !== "gap");
  const lo = Math.min(r.lower, ...visible.map((d) => d.low + d.income));
  const hi = Math.max(r.upper, ...visible.map((d) => d.high + d.income));
  const y = (n) => (95 - (90 * (n - lo)) / (hi - lo)).toFixed(4);
  const width = 100 / path.length;
  const band = r.first ? '<rect x="' + (r.first.k - 1) * width + '" width="' + width + '" height="100"></rect>' : "";
  const ref = (kind, v) => '<path class="' + kind + '" d="M0 ' + y(v) + ' H100"></path>';
  const sticks = visible
    .map((d) => {
      const x = (d.k - 0.5) * width;
      const span = Math.min(2, width * 0.32);
      return (
        '<path d="M' +
        x +
        " " +
        y(d.high + d.income) +
        " V" +
        y(d.low + d.income) +
        " M" +
        (x - span) +
        " " +
        y(d.close + d.income) +
        " h" +
        2 * span +
        '"></path>'
      );
    })
    .join("");
  const first = r.first
    ? "第 " +
      r.first.k +
      " 日 · " +
      phaseText(r.first) +
      (r.first.phase === "gap"
        ? ""
        : " · 含息区间 " + decimal(r.first.low + r.first.income) + " 至 " + decimal(r.first.high + r.first.income))
    : "未触及";
  return (
    '<figure class="touch-chart"><div><span>上界 ' +
    decimal(r.upper) +
    "</span><span>下界 " +
    decimal(r.lower) +
    "</span></div>" +
    '<svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">' +
    band +
    ref("open", r.open) +
    ref("rise", r.upper) +
    ref("fall", r.lower) +
    sticks +
    "</svg>" +
    "<div><span>" +
    h(path[0].date) +
    "</span>" +
    (path.length > 1 ? "<span>" + h(path.at(-1).date) + "</span>" : "") +
    "</div>" +
    "<figcaption><strong>" +
    h(first) +
    "</strong>竖线为含息高低区间，短横为含息收盘，灰线为起算价。停牌和待核日留空。</figcaption></figure>"
  );
}

function pathPane({ focus: r, path }) {
  if (!r) return "";
  const moves = path.map((d) => [
    jump(d.date),
    h(phaseText(d)) + (d === r.first ? " · 首次" : ""),
    decimal(d.open),
    decimal(d.corrected),
    decimal(d.high),
    decimal(d.low),
    decimal(d.close),
    decimal(d.income),
  ]);
  return panel(
    heading(
      r.date + " 的 " + path.length + " 日路径",
      flex(btn("touch-detail", "返回明细") + btn("export-touch", "导出逐日路径", { arg: "path" })),
      names[r.outcome] +
        " · 次日开盘 " +
        decimal(r.open) +
        " · 上界 " +
        decimal(r.upper) +
        " · 下界 " +
        decimal(r.lower),
    ) +
      pathChart(r, path) +
      note("表内为未复权原价，逐日加上累计除息后与上下界比较。首次判定后继续列出到期前行情，点击日期可复盘。") +
      table(
        ["日期", "当日情况", "初版开盘", "可见开盘", "最高", "最低", "收盘", "累计除息"],
        moves,
        "逐日触线核对",
        "",
        path.indexOf(r.first),
      ),
    "touch-path",
  );
}

function entry(r) {
  const desc = r.first
    ? phaseText(r.first) + " · 第 " + r.first.k + " 日"
    : r.outcome === "neither"
      ? "全程在界内"
      : observationLabels[r.point.status];
  const match = r.first ? jump(r.first.date) : "—";
  return (
    "<li><div><small>信号日</small>" +
    jump(r.date) +
    "</div><div><small>" +
    h(desc) +
    "</small><strong>" +
    h(names[r.outcome]) +
    "</strong></div><div><small>首触或待核日</small>" +
    match +
    "</div><div><small>" +
    (r.flip ? "到期反向" : "到期涨跌") +
    "</small>" +
    paint(r.outcome !== "excluded" ? r.point.move : null) +
    '</div><div class="exec-settled">' +
    (r.outcome === "excluded"
      ? "<small>未纳入</small>"
      : btn("touch-detail", "逐日核对", { arg: r.date, title: "核对 " + r.date + " 的逐日价格" })) +
    "</div></li>"
  );
}

export function touchPane(s, header) {
  if (s.dirty) return panel(header + note("参数有未运行的修改，请先运行回测或撤回修改。"));
  const { report: r, rows } = selection(s);
  const { filter } = s.touch;
  const counts = { ...r.counts, eligible: r.n, flip: r.flips.up + r.flips.down, all: r.rows.length };
  const controls = flex(options("gain", "上界涨幅", r.gain) + options("loss", "下界跌幅", r.loss), "controls");
  const groups = Object.entries(names)
    .map(([key, title]) =>
      btn("touch-filter", title + " · " + counts[key], {
        arg: key,
        selected: filter === key,
        cls: "exec-stage",
      }),
    )
    .join("");
  const list = rows.length
    ? '<ol class="exec-rows touch-rows">' +
      slice(rows, s.touch).map(entry).join("") +
      "</ol>" +
      pager(s.touch, rows.length)
    : empty("这里暂无信号", "换一种触线结果或调整观察条件。");
  return (
    panel(header + controls + summary(r)) +
    pathPane(r) +
    panel(
      heading(
        names[filter] + " · " + rows.length + " 条",
        btn("export-touch", "导出筛选明细", { disabled: !rows.length }),
        "按信号日倒序。到期反向是先触上界或下界中的一部分。",
      ) +
        '<div class="exec-options" role="group" aria-label="按首触结果筛选">' +
        groups +
        "</div>" +
        list,
      "touch-list",
    )
  );
}
