import { check, own } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { triggerRuns } from "../engine/trigger-runs.js?v=704a0639d6e8";
import { observationLabels } from "./evidence.js?v=d78cabef3ec9";
import {
  btn,
  color,
  details,
  empty,
  flex,
  h,
  heading,
  jump,
  note,
  num,
  paint,
  pager,
  panel,
  pct,
  plus,
  select,
  slice,
  stats,
  table,
} from "./elements.js?v=825085204486";

const names = {
  on: "全部触发",
  first: "首次触发",
  repeat: "连续触发",
  edge: "起点不明",
  off: "未触发",
  unknown: "无法判断",
};
const previous = { on: "触发", off: "未触发", unknown: "无法判断" };
const filters = { all: "全部复核日", ...names };
const label = (row) => (row.status === "unknown" ? names.unknown : observationLabels[row.status]);
const lengthText = (r) => (!r.length ? "—" : (r.confirmed ? "" : "≥") + r.length);
const gap = (v) => (v == null ? "—" : plus(v) + num(v, v && Math.abs(v) < 0.0005 ? 6 : 3));

export function runSample(s) {
  check(!s.blind && s.view === "study" && s.tab === "cohorts" && s.runs && !s.runs.episodes && !s.balance, "请先打开首次与连续触发");
  check(own(filters, s.runs.kind), "请选择复核日分组");
  const report = triggerRuns(s.result, s.cohort);
  const kind = s.runs.kind;
  const visible = report.rows.filter((r) => kind === "all" || (kind === "on" ? r.bucket === "on" : r.kind === kind));
  return { report, visible };
}

export function runCSV(s, detail) {
  const { report: r, visible } = runSample(s);
  const { stamp, code, to } = s.result;
  const head = [
    "研究编号",
    "规则编号",
    "数据编号",
    "标的",
    "研究截止日",
    "数据类型",
    "信号口径",
    "观察天数",
    "复核间隔",
    "每组间隔复核次数",
    "选择起点",
  ];
  const values = [
    stamp.runId,
    stamp.ruleId,
    stamp.dataId,
    code,
    to,
    stamp.simulated ? "合成样本" : "本机数据",
    r.mode === "raw" ? "仅入场层" : "五层全部通过",
    r.horizon,
    r.interval,
    r.stride,
    r.phase || "全部",
  ];
  if (detail)
    return csv(
      [
        ...head,
        "明细筛选",
        "复核日",
        "所属起点",
        "分组",
        "上次复核",
        "上次判断",
        "连续可见起日",
        "已见连续次数",
        "起点已确认",
        "观察状态",
        "观察自",
        "观察至",
        "标的涨跌(%)",
      ],
      visible.map((row) => [
        ...values,
        filters[s.runs.kind],
        row.date,
        row.phase,
        names[row.kind],
        row.previous,
        previous[row.prior] || "无上次复核",
        row.firstSeen,
        row.length || null,
        row.length ? (row.confirmed ? "是" : "否") : null,
        label(row),
        row.start,
        row.until,
        row.move,
      ]),
    );
  return csv(
    [
      ...head,
      "分组",
      "复核日数",
      "纳入次数",
      "无法判断",
      "观察期未满",
      "次日不可买",
      "行情不足或期末停牌",
      "均值(%)",
      "中位数(%)",
      "上涨比例(%)",
      "较未触发差(百分点)",
      "占已纳入触发(%)",
      "相对首次的变化或分项(百分点)",
    ],
    Object.entries(r.groups).map(([k, g]) => [
      ...values,
      names[k],
      g.total,
      g.n,
      g.unknown,
      g.immature,
      g.blocked,
      g.missing,
      g.mean,
      g.median,
      g.winRate,
      g.gap,
      r.groups.on.n && k !== "off" && k !== "unknown" ? (100 * g.n) / r.groups.on.n : null,
      r.change[k] ?? null,
    ]),
  );
}

export function runsView(s, r, visible, controls, sampling) {
  const { on, first, repeat, edge, off } = r.groups;
  const caution = !off.n
    ? "缺少可纳入的未触发日，无法计算均值差。"
    : !first.n
      ? "没有可纳入的首次触发日，无法比较首次与全部触发。"
      : on.gap * first.gap < 0
        ? "只看首次触发时，均值差方向反转。请核对连续触发和起点不明的样本。"
        : "同一段行情可能贡献多个复核日，不能把这些观察当作独立交易。";
  const part = (v) => (v == null ? "无纳入样本" : gap(v));
  const changes =
    r.change.on == null
      ? ""
      : "全部与首次相差 " +
        gap(r.change.on) +
        " 个百分点。其中，连续触发 " +
        part(r.change.repeat) +
        "，起点不明 " +
        part(r.change.edge) +
        "。";
  return (
    panel(
      heading(
        "首次与连续触发",
        btn("cohort-runs", "返回触发与未触发", { cls: "text" }),
        "两项均值差均减去同一组未触发日的平均涨跌，单位为百分点。",
      ) +
        controls +
        stats(
          [
            ["全部触发均值差", gap(on.gap), "纳入 " + on.n + " 次", color(on.gap)],
            ["首次触发均值差", gap(first.gap), "纳入 " + first.n + " 次", color(first.gap)],
            ["连续触发占比", pct(r.repeatShare, 1, false), repeat.n + " / " + on.n + " 次纳入"],
          ],
          "compact balance-stats",
        ) +
        note(changes + caution) +
        table(
          ["分组", "纳入 / 总数", "对未触发均值差", "均值", "中位数", "上涨比例", "排除次数"],
          Object.entries(r.groups).map(([k, g]) => [
            btn("runs-kind", names[k], { arg: k, cls: "text" }),
            g.n + " / " + g.total,
            paint(g.gap, gap(g.gap)),
            paint(g.mean),
            paint(g.median),
            pct(g.winRate, 1, false),
            g.total - g.n,
          ]),
          "各组触发观察",
        ) +
        note("全部触发含首次、连续和起点不明三组。起点不明纳入 " + edge.n + " 次。" + sampling) +
        details(
          "怎样认定首次触发",
          "<p>看每一次复核的收盘判断。上次明确未触发、本次触发才记首次。上次触发且本次仍触发记连续。序列开头或上次无法判断时首次观察到的触发记起点不明，之后连续次数用 ≥ 标出下限。</p>" +
            "<p>全部与首次的差距按样本分解。每组用本组均值减首次均值，再乘本组在全部纳入触发中的占比。连续触发和起点不明两项合计为总变化，显示舍入可能存在尾差。没有纳入样本的分项不参与计算。</p><p>先按完整复核顺序分组，再按起点取样。上一复核日可在其他起点。次日不可买、行情不足或窗口未满只影响涨跌统计，不改变首次的位置。每次按次日可买开盘至窗口末含息涨跌计量，与实际成交、费用和持仓无关。</p>",
        ) +
        flex(
          btn("runs-episodes", "逐段核对成交") +
            btn("export-runs", "导出分组汇总", { arg: "summary", icon: "down", disabled: !r.rows.length }),
          "tight wrap",
        ),
      "balance-sheet runs-sheet",
    ) +
    panel(
      heading(
        "逐次复核",
        flex(
          select("runs~kind", filters, s.runs.kind, "筛选触发分组") +
            btn("export-runs", "导出筛选明细", { arg: "days", icon: "down", disabled: !visible.length }),
          "tight wrap",
        ),
        "共 " + visible.length + " 次。连续次数从连续可见的首日算到本次，含本次。点击日期查看当天判断。",
      ) +
        (visible.length
          ? table(
              [
                "复核日",
                "分组",
                "连续次数",
                "观察状态",
                "涨跌",
                "上次复核",
                "上次判断",
                "连续可见起日",
                "观察自",
                "观察至",
              ],
              slice(visible, s).map((row) => [
                jump(row.date),
                h(names[row.kind]),
                lengthText(row),
                h(label(row)),
                paint(row.move),
                jump(row.previous),
                h(previous[row.prior] || "无上次复核"),
                jump(row.firstSeen),
                jump(row.start),
                jump(row.until),
              ]),
              "触发分组复核日",
            ) + pager(s, visible.length)
          : empty("当前分组没有复核日", "可更换起点或分组。")),
      "cohort-ledger runs-ledger",
    )
  );
}
