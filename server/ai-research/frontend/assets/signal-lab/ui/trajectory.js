import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { cohorts } from "../engine/cohorts.js?v=141a0a384ef7";
import { trajectory } from "../engine/trajectory.js?v=7aecb9c62717";
import { btn, details, empty, flex, h, heading, note, num, paint, panel, pct, plus, table } from "./elements.js?v=825085204486";

const selected = (s, r) => s.pathDay ?? r.horizon;
const spread = (x) => (x == null ? "—" : plus(x) + num(x, x && Math.abs(x) < 0.005 ? 6 : 2));
const xOf = (i, n) => (n === 1 ? 50 : (100 * i) / (n - 1));

function readout(point) {
  const metric = (label, v, klass = "") =>
    '<span class="' + klass + '"><small>' + h(label) + "</small><b>" + h(v) + "</b></span>";
  return (
    metric("观察日", "第 " + point.day + " 日") +
    metric("触发均值", pct(point.on.mean), "path-on") +
    metric("未触发均值", pct(point.off.mean), "path-off") +
    metric("差值 / 百分点", spread(point.diff))
  );
}

export function updateTrajectory(input) {
  // Only update the cursor and readout while dragging. Keep focus and expanded tables.
  const section = input.closest(".lab-trajectory");
  const i = input.valueAsNumber - 1;
  const curve = JSON.parse(input.dataset.curve);
  check(curve[i]?.day === i + 1, "请重新选择路径观察日");
  section.querySelector(".path-readout").innerHTML = readout(curve[i]);
  section.querySelector(".path-line").style.left = xOf(i, curve.length) + "%";
  input.setAttribute("aria-valuetext", "第 " + curve[i].day + " 个交易日");
  return curve[i].day;
}

function chart(curve, day) {
  const values = curve.flatMap((p) => [p.on.mean, p.off.mean]).filter((v) => v != null);
  if (!values.length || curve.length === 1) return "";
  const hi = Math.max(0, ...values);
  const lo = Math.min(0, ...values);
  const room = (hi - lo || 1) * 0.12;
  const y = (v) => ((hi + room - v) / (hi - lo + 2 * room)) * 100;
  const trace = (side) =>
    !curve[0][side].n
      ? ""
      : '<polyline class="path-' +
        side +
        '" points="' +
        curve.map((p, i) => xOf(i, curve.length) + "," + y(p[side].mean)).join(" ") +
        '"></polyline>';
  const tick = (v) =>
    Math.abs(v) >= 10000 || (v !== 0 && Math.abs(v) < 0.005) ? v.toExponential(1) + "%" : pct(v, 2, false);
  const edge = (value, offset) => '<span class="path-tick" style="top:' + offset + '%">' + h(tick(value)) + "</span>";
  const labels = [edge(0, y(0))];
  if (y(0) - y(hi) > 16) labels.push(edge(hi, y(hi)));
  if (y(lo) - y(0) > 16) labels.push(edge(lo, y(lo)));
  return (
    '<div class="path-axis" aria-hidden="true">' +
    labels.join("") +
    '<svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M0 ' +
    y(0) +
    ' H100"></path>' +
    trace("off") +
    trace("on") +
    "</svg>" +
    '<i class="path-line" style="left:' +
    xOf(day - 1, curve.length) +
    '%"></i></div>' +
    '<label class="path-slider"><span>第 1 日</span>' +
    '<input type="range" aria-label="路径观察日" data-input="path-day" step="1" min="1" max="' +
    curve.length +
    '" value="' +
    day +
    '" aria-valuetext="第 ' +
    day +
    ' 个交易日" data-curve="' +
    h(JSON.stringify(curve)) +
    '">' +
    "<span>第 " +
    curve.length +
    " 日</span></label>"
  );
}

function selectionNote(r, path) {
  const { overall } = r;
  const summary = (k) => {
    const n = overall[k].n;
    return n ? path[k].n + "/" + n + "（" + pct((100 * path[k].n) / n, 1, false) + "）" : "无样本";
  };
  const reversed = overall.diff != null && path.diff != null && overall.diff * path.diff < 0;
  const result =
    path.diff == null
      ? "完整路径缺少可比组。"
      : "第 " +
        r.horizon +
        " 日均值差从原样本的 " +
        spread(overall.diff) +
        " 变为完整路径的 " +
        spread(path.diff) +
        " 个百分点。";
  return note(
    (reversed ? "筛选后差值方向反转。" : "") +
      result +
      "触发保留 " +
      summary("on") +
      "，未触发保留 " +
      summary("off") +
      "。",
    reversed ? "warn" : "",
  );
}

export function pathPanel(s, r) {
  check(!s.blind, "请先结束盲复盘");
  const { curve, excluded } = trajectory(s.result, r);
  const day = selected(s, r);
  const { on, off } = curve[0];
  const total = on.n + off.n;
  const caption = "固定 " + r.horizon + " 日完整样本 · 触发 " + on.n + " 次 · 未触发 " + off.n + " 次";
  const controls = flex(
    btn("export-path", "逐日汇总", { arg: "curve", icon: "down", disabled: !total }) +
      btn("export-path", "所选日样本", { arg: "sample", icon: "down", disabled: !r.rows.length }),
  );
  const first = heading("同一批样本的逐日走势", controls, caption);
  const help =
    "按上方窗口和起点取样。中途停牌或缺少逐日价格时整段排除，本次另排除触发 " +
    excluded.on +
    " 次、未触发 " +
    excluded.off +
    " 次。此筛选依赖未来行情，只用于事后观察。";
  const explanation = details(
    "逐日数值与计算方法",
    "<p>从次日开盘至各日收盘，逐日累计涨跌，含买入后除息的现金分红。第 1 日不代表可当天卖出。这里没有计入费用或模拟下单。差值为触发均值减未触发均值。仅当前窗口内的各点使用同一批样本，切换窗口后会重新选样。下方明细筛选不改变路径。</p>" +
      table(
        ["交易日", "触发均值", "未触发均值", "差值 / 百分点", "触发上涨比例", "未触发上涨比例"],
        curve.map((p) => [
          p.day,
          paint(p.on.mean),
          paint(p.off.mean),
          paint(p.diff, spread(p.diff)),
          pct(p.on.winRate, 1, false),
          pct(p.off.winRate, 1, false),
        ]),
        "同样本逐日数值",
      ),
  );
  return panel(
    first +
      (excluded.on || excluded.off ? selectionNote(r, curve.at(-1)) : "") +
      (!total
        ? empty("没有完整观察路径", "可尝试缩短观察窗口或更换取样起点。")
        : '<div class="path-readout" aria-live="polite">' +
          readout(curve[day - 1]) +
          "</div>" +
          chart(curve, day) +
          (!on.n || !off.n ? note("仅有一组完整样本，无法计算差值。") : "") +
          explanation) +
      note(help),
    "lab-trajectory",
  );
}

export function trajectoryCSV(s, detail) {
  check(!s.blind, "请先结束盲复盘");
  const r = cohorts(s.result, s.cohort);
  const focus = selected(s, r);
  const { curve, excluded, sample } = trajectory(s.result, r, detail ? focus : null);
  const { stamp, code, to } = s.result;
  const columns = [
    "研究编号",
    "规则编号",
    "数据编号",
    "标的",
    "数据类型",
    "研究截止日",
    "信号口径",
    "完整窗口(日)",
    "复核间隔",
    "取样起点",
  ];
  const args = [
    stamp.runId,
    stamp.ruleId,
    stamp.dataId,
    code,
    stamp.simulated ? "合成样本" : "本机数据",
    to,
    r.mode === "all" ? "五层全部通过" : "仅入场层",
    r.horizon,
    r.interval,
    r.phase || "全部",
  ];
  if (!detail)
    return csv(
      [
        ...columns,
        "观察日序",
        "触发样本",
        "未触发样本",
        "触发另排除",
        "未触发另排除",
        "原窗口末均值差(百分点)",
        "完整路径末均值差(百分点)",
        "触发均值(%)",
        "未触发均值(%)",
        "差值(百分点)",
        "触发上涨比例(%)",
        "未触发上涨比例(%)",
      ],
      curve.map((p) => [
        ...args,
        p.day,
        p.on.n,
        p.off.n,
        excluded.on,
        excluded.off,
        r.overall.diff,
        curve.at(-1).diff,
        p.on.mean,
        p.off.mean,
        p.diff,
        p.on.winRate,
        p.off.winRate,
      ]),
    );
  const status = {
    mature: "完整路径",
    blocked: "次日不可买",
    missing: "行情不足或期末停牌",
    unknown: "无法判断",
    immature: "观察期未满",
  };
  const side = { on: "触发", off: "未触发", unknown: "无法判断" };
  return csv(
    [
      ...columns,
      "观察日序",
      "复核日",
      "所属起点",
      "信号",
      "路径状态",
      "首次缺口",
      "次日日期",
      "完整窗口截止",
      "所选日",
      "次日开盘",
      "当日收盘",
      "累计每份分红",
      "累计涨跌(%)",
      "窗口末涨跌(%)",
    ],
    sample.map((p) => [
      ...args,
      focus,
      p.row.date,
      p.row.phase,
      side[p.row.bucket],
      p.gap ? "中途停牌或行情不足" : status[p.row.status],
      p.gap,
      p.row.start,
      p.row.until,
      p.date,
      p.open,
      p.close,
      p.cash,
      p.move,
      p.row.move,
    ]),
  );
}
