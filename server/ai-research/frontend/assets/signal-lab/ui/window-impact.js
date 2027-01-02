import { check, choice } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import { cohorts } from "../engine/cohorts.js?v=ccdf753c4769";
import { windowImpact } from "../engine/window-impact.js?v=84c8eeceaa72";
import {
  btn, color, compact, details, empty, flex, heading, jump, label, note, pager, paint, panel, plus, select, slice, stats, table,
} from "./elements.js?v=825085204486";

const status = { flip: "变号", same: "同向", zero: "一侧为零", equal: "数值不变", missing: "无法比较" };
const filters = { all: "全部区间", flip: "变号", shared: "两组共用", overlap: "多窗覆盖",
  zero: "一侧为零", missing: "无法比较" };
const gap = (x) => x == null ? "—" : plus(x) + compact(x, 6);
const pair = (n, m) => n + " / " + m;
const interval = (v) => v.from === v.through ? v.from : v.from + " 至 " + v.through;

function read(s, sample) {
  check(!s.blind && s.view === "study" && s.tab === "cohorts" && s.impact && !s.balance && !s.runs,
    "请先打开观察窗口复核");
  const r = sample || cohorts(s.result, s.cohort);
  const d = windowImpact(s.result.days, r);
  const { filter, selected } = s.impact;
  choice(filter, Object.keys(filters), "窗口范围");
  const shown = d.spans.filter((p) =>
    filter === "overlap" ? p.on + p.off > 1 : filter === "shared" ? p.on && p.off :
      filter === "all" || p.status === filter).reverse();
  const edge = s.impact.edge || "";
  choice(edge, ["", "min", "max"], "极值范围");
  const span = edge ? d[edge] : selected && shown.find((v) => v.from === selected);
  check(!edge || (span && !selected), "极值区间已变化，请重新核对");
  check(!selected || span, "窗口或筛选已改变，请重新选取");
  const rows = span ? d.samples.slice(span.first, span.next) : shown;
  return { r, d, shown, span, rows };
}

export function impactCSV(s) {
  const { r, d, span, rows } = read(s);
  const { stamp, code, to } = s.result;
  const head = ["研究编号", "规则编号", "数据编号", "标的", "研究截止日", "数据类型", "对照信号", "观察天数",
    "复核间隔", "取样起点(0为全部)", "区间筛选", "原触发数", "原未触发数", "排除前精确重算差(百分点)",
    "区间首日", "区间末日", "覆盖交易日数", "排除触发数", "排除未触发数", "保留触发数", "保留未触发数",
    "排除后差(百分点)", "结果", "原页浮点差(百分点)"];
  const prefix = [stamp.runId, stamp.ruleId, stamp.dataId, code, to, stamp.simulated ? "合成样本" : "本机数据",
    r.mode === "all" ? "五层全部通过" : "仅入场层", r.horizon, r.interval, r.phase,
    s.impact.edge === "min" ? "全部区间最低" : s.impact.edge === "max" ? "全部区间最高" : filters[s.impact.filter],
    d.on, d.off, d.original];
  const entry = (p) => [...prefix, p.from, p.through, p.days, p.on, p.off, p.leftOn, p.leftOff, p.after, status[p.status], r.overall.diff];
  if (!span) return csv(head, rows.map(entry));
  return csv(
    [...head, "排除的复核日", "分组", "复核起点", "观察首日", "观察末日", "观察涨跌(%)"],
    rows.map((r) => [...entry(span), r.date, r.bucket === "on" ? "触发" : "未触发", r.phase, r.start, r.until, r.move]),
  );
}

function extremes(d) {
  if (!d.min) return "";
  const item = (v, key, label) => btn("impact-edge", label + " " + gap(v.after) + " · " + v.from,
    { cls: "text", arg: key, title: "核对全部区间" + label + " " + gap(v.after) + "（" + interval(v) + "）" });
  return flex(item(d.min, "min", "最低") + item(d.max, "max", "最高"), "tight wrap impact-edges") +
    note("最低与最高取自全部可比区间。点首日直接看排除样本。并列时显示最早一段。");
}

function ledger(s, original, shown, span, rows) {
  const filter = label("显示区间", select("impact-filter", filters, s.impact.filter, "显示区间"));
  const exportBtn = btn("impact-csv", span ? "导出排除样本" : "导出筛选区间", { icon: "down", disabled: !rows.length });
  const title = span
    ? heading(interval(span), btn("impact-span", "返回区间"),
        (s.impact.edge ? "全部区间" + (s.impact.edge === "min" ? "最低" : "最高") + "。 " : "") +
        span.days + " 个交易日覆盖同一批观察。保留触发 / 未触发 " + pair(span.leftOn, span.leftOff) +
        (span.after == null ? "，排除后缺少一组，无法比较。" :
          "，均值差由 " + gap(original) + " 到 " + gap(span.after) + " 个百分点。"))
    : heading("逐段核对", filter, "按交易日倒序。点首日核对整段排除的窗口。各组次数按触发 / 未触发列示，差值单位为百分点。");
  const part = slice(rows, s);
  const body = span
    ? table(["排除的复核日", "分组", "观察涨跌", "观察首日", "观察末日", "起点"],
        part.map((r) => [jump(r.date), r.bucket === "on" ? "触发" : "未触发", paint(r.move),
          jump(r.start), jump(r.until), r.phase]), "本段排除的窗口")
    : table(["区间首日", "排除后差", "结果", "排除次数", "保留次数", "交易日数", "区间末日"],
        part.map((p) => [btn("impact-span", p.from, { cls: "text", arg: p.from }), paint(p.after, gap(p.after)),
          status[p.status], pair(p.on, p.off), pair(p.leftOn, p.leftOff), p.days, p.through]), "同组观察窗口");
  const count = span ? "下列样本均按原复核日归组。" :
    shown.length + " 个区间 · " + shown.reduce((n, p) => n + p.days, 0) + " 个交易日。筛选不影响上方汇总。";
  return panel(title + flex(exportBtn + note(count), "controls") +
    (rows.length ? body + pager(s, rows.length) : empty("没有符合条件的区间", "可更换显示范围或观察窗口。")),
    "cohort-ledger");
}

export function impactView(s, report, controls, sampling) {
  const { d, span, shown, rows } = read(s, report);
  const rounding = report.overall.diff === d.original ? "" :
    note("原页浮点差为 " + gap(report.overall.diff) + "，按原记录精确重算为 " + gap(d.original) +
      " 个百分点。浮点累计会影响舍入，本页排除前后均用精确重算值判断变号。");
  const desc = d.original == null ? "原样本缺少一组，无法判断变号。" :
    !d.original ? "原差为零，不判断变号。可单列“一侧为零”。" :
    "变号指两次差值正负相反，零单列。";
  return panel(
    heading("哪些窗口共用同一段行情", btn("cohort-impact", "返回两组对照", { cls: "text" }),
      "依次选取观察期内的交易日，排除两组所有覆盖当天的窗口，重算触发减未触发的均值差。单位为百分点。") +
      controls +
      stats([
        ["排除前均值差", gap(d.original), "触发 / 未触发 " + pair(d.on, d.off), color(d.original)],
        ["单日最多覆盖", d.peak + " 个窗口", d.covered + " 个交易日 · " + d.spans.length + " 个区间"],
        ["排除后变号", d.original ? d.changed + " 天" : "—",
          (d.original ? d.flips + " 个区间 · " : "") + "无法比较 " + d.unavailable + " 天"],
      ], "compact balance-stats") +
      rounding + extremes(d) +
      note(desc + " 每次排除整段窗口，不会删除当日行情或重算信号。相邻区间仍可能共用样本，不能把天数当作独立检验次数。") +
      details("怎样确定受影响的样本",
        "<p>沿用两组原有的有效观察和取样起点。从复核日的下一交易日起到第 N 日止，含首尾，按交易日计算。只在成熟窗口覆盖的日期做复核。覆盖窗口完全相同的连续交易日合成一段。</p>" +
        "<p>用原始记录的六位小数涨跌幅计算两组均值差，最后保留六位，半数向上。排除后缺任一组时结果留空。下方区间筛选和原页的复核日筛选都不改变样本。</p><p>" +
        sampling + "本项用于事后查找结论敏感的样本，无法分离某日的因果影响。</p>"),
    "balance-sheet impact-sheet",
  ) + ledger(s, d.original, shown, span, rows);
}
