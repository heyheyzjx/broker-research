import {
  btn,
  details,
  empty,
  flex,
  h,
  heading,
  jump,
  note,
  num,
  pager,
  paint,
  pct,
  plus,
  select,
  slice,
  stats,
  table,
} from "./elements.js?v=825085204486";
import { observationLabels } from "./evidence.js?v=7053beaa4702";
import { actions, decisions } from "../engine/archive.js?v=a32d05b9a7d0";
import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { bands, pairs } from "../engine/decisions.js?v=bc9f20d258ad";
import { disagreement, scopes, readings } from "../engine/disagreement.js?v=42412aa42610";

const mode = (v) => (v === "blind" ? "盲复盘" : "事后笔记");
const changed = (v) => (v === null ? "" : v ? "是" : "否");
const side = (v) => (v === null ? "" : v > 0 ? "我的取向" : v < 0 ? "策略取向" : "持平");
const metric = "次日开盘至观察截止收盘，含息未扣费。持有按标的涨跌，空仓按零。";
const rule = "方向差按我减策略计算，单位为百分点。正值偏向我的取向，负值偏向策略取向。";
const points = (v) =>
  v === null
    ? "—"
    : v !== 0 && Math.abs(v) < 0.000001
      ? v.toExponential(2)
      : plus(v) + num(v, Number.isInteger(v * 100) ? 2 : 6);

function current(s) {
  check(!s.blind, "请先结束盲复盘");
  return disagreement(s.result.days, s.notes, s.outcomes, s.filter);
}

export function disagreementCSV(s) {
  const r = current(s);
  const { stamp, code, to } = s.result;
  return csv(
    [
      "研究编号",
      "规则编号",
      "数据编号",
      "数据类型",
      "标的",
      "研究截止日",
      "笔记类型",
      "窗口(交易日)",
      "排除重叠",
      "信心筛选",
      "明细筛选",
      "判断日",
      "我的判断",
      "信心(%)",
      "策略动作",
      "分歧方向",
      "观察起日",
      "观察至",
      "观察状态",
      "标的含息涨跌(%)",
      "分歧结果",
      "方向差(百分点)",
      "已写复核",
      "全组已纳入",
      "全组平均方向差(百分点)",
      "全组偏向",
      "全组去掉本笔后均差(百分点)",
      "去掉后偏向",
      "偏向改变",
      "涨跌口径",
      "差值口径",
    ],
    r.visible.map((x) => [
      stamp.runId,
      stamp.ruleId,
      stamp.dataId,
      s.info.simulated ? "合成样本" : "本机数据",
      code,
      to,
      mode(r.mode),
      r.horizon,
      r.separate ? "是" : "否",
      bands[r.band],
      scopes[r.scope],
      x.date,
      actions[x.note.action],
      x.note.confidence,
      decisions[x.decision],
      pairs[x.pair],
      x.start,
      x.until,
      observationLabels[x.status],
      x.move,
      readings[x.outcome] || "",
      x.gap,
      x.note.review ? "是" : "否",
      r.all.n,
      r.all.mean,
      side(r.all.mean),
      x.without,
      side(x.without),
      changed(x.changed),
      metric,
      rule,
    ]),
  );
}

function comparison(r) {
  const { all, add, reduce } = r;
  const overview = stats(
    [
      [
        "分歧已纳入",
        all.n + " / " + all.total,
        "同向 " + (r.candidates - r.watching - all.total) + " · 仅观察 " + r.watching,
      ],
      ["我的取向占优", all.mine, "持有遇上涨 " + add.mine + " · 避开下跌 " + reduce.mine],
      ["策略取向占优", all.plan, "持有遇下跌 " + add.plan + " · 错过上涨 " + reduce.plan],
      ["平均方向差", points(all.mean), "百分点 · 标的持平 " + all.flat + " 笔"],
    ],
    "compact outcome-counts",
  );
  if (!all.total) return overview + empty("这个范围内没有方向分歧", "同向和仅观察不参与。可调整笔记类型或信心范围。");
  if (!all.n) return overview + note("当前分歧均未纳入，明细列出排除原因。");
  const sample = table(
    ["我的取向", "持有", "空仓"],
    [
      ["纳入 / 分歧", ...[add, reduce].map((g) => g.n + " / " + g.total)],
      ["标的上涨", add.n ? "持有遇上涨 " + add.mine : "—", reduce.n ? "错过上涨 " + reduce.plan : "—"],
      ["标的下跌", add.n ? "持有遇下跌 " + add.plan : "—", reduce.n ? "避开下跌 " + reduce.mine : "—"],
      ["持平", add.n ? add.flat : "—", reduce.n ? reduce.flat : "—"],
      ["平均方向差", ...[add, reduce].map((g) => paint(g.mean, points(g.mean)))],
    ],
    "持有和空仓分别核对",
    "pair-summary",
  );
  if (!r.lowest) return overview + sample + note("只有一笔分歧纳入，无法检验去掉这笔后的结果。");
  const ends = [r.lowest, r.highest];
  const finding = r.changes
    ? "有 " + r.changes + " 笔能单独改变全组偏向。变为或离开持平也计入。"
    : "逐笔去掉后，其余判断的平均方向差" + (all.mean === 0 ? "仍为零。" : all.mean > 0 ? "始终为正。" : "始终为负。");
  const leave =
    heading("去掉一笔，结论会变吗", "", finding) +
    table(
      ["其余均差", "最低", "最高"],
      [
        ["去掉后均差", ...ends.map((x) => paint(x.without, points(x.without)))],
        ["其余偏向", ...ends.map((x) => side(x.without))],
        ["去掉哪天", ...ends.map((x) => jump(x.date))],
        ["当时结果", ...ends.map((x) => readings[x.outcome])],
        ["本笔方向差", ...ends.map((x) => paint(x.gap, points(x.gap)))],
      ],
      "逐笔剔除后的平均方向差",
      "pair-summary",
    ) +
    note("每次只去掉一笔，其余样本保持不变。并列显示最早的判断日。差值单位为百分点。");
  return overview + sample + leave;
}

function detail(s, r) {
  const controls = flex(
    select("filter", scopes, r.scope, "筛选分歧结果") +
      btn("export-disagreement", "导出分歧", {
        icon: "down",
        disabled: !r.visible.length,
        title: "导出当前筛选的所有页",
      }),
    "wrap tight outcome-tools",
  );
  const title = heading("逐笔查分歧", controls, "共 " + r.visible.length + " 笔 · 只筛选明细和导出");
  if (!r.visible.length) return title + empty("没有符合筛选条件的分歧");
  const page = slice(r.visible, s);
  return (
    title +
    table(
      [
        "判断日",
        "结果或排除原因",
        "标的涨跌",
        "方向差（百分点）",
        "去掉后均差",
        "偏向改变",
        "我的判断",
        "策略动作",
        "信心",
        "观察至",
        "笔记",
      ],
      page.map((x) => [
        jump(x.date),
        readings[x.outcome] || h(observationLabels[x.status]),
        paint(x.move, pct(x.move, x.move && Math.abs(x.move) < 0.01 ? 6 : 2)),
        paint(x.gap, points(x.gap)),
        paint(x.without, points(x.without)),
        changed(x.changed) || "—",
        actions[x.note.action],
        decisions[x.decision],
        h(x.note.confidence) + "%",
        jump(x.until),
        btn("outcome-note", x.note.review ? "查看复核" : "写复核", { cls: "text", arg: x.date }),
      ]),
      "分歧逐笔明细",
      "",
      page.findIndex((x) => x.date === s.result.days[s.index].date),
    ) +
    pager(s, r.visible.length)
  );
}

export function disagreementView(s, controls) {
  const r = current(s);
  return (
    '<div class="outcome-report">' +
    heading("分歧复核", controls, metric) +
    (r.mode === "review" ? note("事后笔记可能已见到后续结果，单独统计。") : "") +
    heading("想持有还是空仓", flex(select("outcomes~band", bands, r.band, "按信心分组"), "wrap outcome-tools")) +
    note(rule + "只核对判断当日的取向，不代表实际盈亏。") +
    comparison(r) +
    details(
      "怎样读方向差",
      [
        "双方取向相反时，若我想空仓，标的跌 3% 对应 +3 个百分点，涨 3% 对应 −3 个百分点。空仓没有做空收益。",
        "买入和持有按持有，卖出、回避和等待按空仓。不按次日成交结果改分组。信心只用于筛选。",
        "只对同一笔记类型、窗口和信心范围内已纳入的分歧等权平均。标的涨跌沿用判断复核的六位小数，偏向按显示前的原始均值判断。",
        r.separate
          ? "先按本类型全部判断排除重叠，再按信心与分歧筛选。被排除的涨跌只供回看。"
          : "窗口可以重叠，多笔判断可能覆盖同一段行情。",
      ]
        .map((t) => note(t))
        .join(""),
    ) +
    (r.all.total ? detail(s, r) : "") +
    "</div>"
  );
}
