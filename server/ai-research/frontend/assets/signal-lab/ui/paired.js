import { check, own } from "../engine/common.js?v=028d5d23d73b";
import { matchedView } from "./matched.js?v=cf40f187c775";
import { layers } from "../engine/policy.js?v=019038348ccf";
import { decisions, sides, orderStatus } from "../engine/archive.js?v=0ed18f07e4a2";
import { reasons } from "../engine/matching.js?v=bc99f071907b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { accountColumns, accountFields } from "./timing.js?v=8a3a6e7d1930";
import {
  h,
  btn,
  flex,
  panel,
  heading,
  stats,
  num,
  pct,
  paint,
  table,
  pager,
  slice,
  empty,
  label,
  select,
  note,
} from "./elements.js?v=825085204486";

const buckets = {
  both: "都达标",
  left: "仅甲达标",
  right: "仅乙达标",
  neither: "都未达标",
  gap: "资料或判断不齐",
};
const filters = {
  review: "全部复核日",
  different: "仅一侧达标",
  ...buckets,
  decision: "收盘动作不同",
  fills: "成交方向不同",
  position: "仅一侧持仓",
  all: "所有交易日",
};
const yes = (value) => (value ? "是" : "否");
const dateLabel = (d) => (d.review ? buckets[d.bucket] : "非复核日");
const verdict = (d) => {
  if (["suspended", "unavailable"].includes(d.rejection)) return reasons[d.rejection];
  if (d.pending.length) return d.pending.map((key) => layers[key]).join("、") + "待定";
  return d.qualified ? "达标" : reasons[d.rejection] || "未达标";
};

function selected(s) {
  const { data, filter } = s.paired || {};
  check(
    s.view === "study" &&
      s.tab === "scan" &&
      !s.blind &&
      !s.dirty &&
      data?.activeRun === s.result.stamp.runId &&
      data?.dataId === s.result.stamp.dataId &&
      data?.ruleId === s.result.stamp.ruleId &&
      own(filters, filter),
    "请重新选择同区间对照",
  );
  const rows = data.days.filter(
    (d) =>
      filter === "all" ||
      (filter === "review" && d.review) ||
      (filter === "different" && (d.bucket === "left" || d.bucket === "right")) ||
      d.bucket === filter ||
      d.flags[filter],
  );
  return { data, rows, filter };
}

export function pairedCSV(s) {
  const { data, rows, filter } = selected(s);
  return csv(
    [
      "标的",
      "账户",
      "模拟数据",
      "数据标识",
      "当前研究",
      "回放标识",
      "规则标识",
      "共同起点",
      "共同终点",
      "决策时点",
      "预热天数",
      "预热充足",
      "筛选",
      "交易日",
      "复核日",
      "同日判断",
      "判断依据",
      "收盘动作不同",
      "成交方向不同",
      "仅一侧持仓",
      ...accountColumns,
    ],
    rows.flatMap((d) =>
      ["a", "b"].map((key) => [
        data[key].code,
        key === "a" ? "甲" : "乙",
        yes(data.simulated),
        data.dataId,
        data.activeRun,
        data[key].runId,
        data.ruleId,
        data.from,
        data.to,
        data[key].clock,
        data[key].preheat,
        yes(data[key].sufficient),
        filters[filter],
        d.date,
        yes(d.review),
        dateLabel(d),
        verdict(d[key]),
        yes(d.flags.decision),
        yes(d.flags.fills),
        yes(d.flags.position),
        ...accountFields(d[key]),
      ]),
    ),
  );
}

function accountSummary(t) {
  const lines = [
    ["策略净收益", (c) => paint(c.returnPct)],
    ["各自持有基准", (c) => paint(c.baseline)],
    ["超额（百分点）", (c) => paint(c.excess, pct(c.excess).replace("%", ""))],
    ["最大回撤", (c) => pct(c.drawdown, 2, false)],
    ["预热日", (c) => c.preheat + (c.sufficient ? "" : " · 不足")],
    ["达标 / 新达标复核日", (c) => c.qualified + " / " + c.entries],
    ["持仓日 / 实际成交笔数", (c) => c.held + " / " + c.filled],
  ];
  return table(
    ["同区间", "甲 · " + t.a.code, "乙 · " + t.b.code],
    lines.map(([name, display]) => [name, display(t.a), display(t.b)]),
    "两个标的独立回放",
    "pair-summary",
  );
}

function dayCell(d) {
  const o = d.execution;
  const result = o
    ? sides[o.side] + " · " + (o.status === "filled" ? num(o.qty, 0) + " × " + o.price : orderStatus(o) || o.status)
    : "无到期委托";
  return (
    "<div><strong>" +
    h(verdict(d)) +
    (d.edge ? " · 新达标" : "") +
    "</strong><span>开盘 " +
    h(result) +
    "</span><span>收盘 " +
    h(decisions[d.decision]) +
    (d.reason ? " · " + h(reasons[d.reason]) : "") +
    "</span><span>持仓 " +
    num(d.qty, 0) +
    " · 权益 " +
    num(d.equity) +
    "</span></div>"
  );
}

export function pairedView(s) {
  if (s.paired?.match) return matchedView(s);
  const { data: t, rows, filter } = selected(s);
  const meta = t.totals,
    union = t.union;
  const intro = heading(
    "同区间对照",
    btn("paired-close", "返回跨标的观察", { icon: "prev" }),
    t.from + " 至 " + t.to + " · " + t.days.length + " 个共同交易日 · " + t.a.clock + " 决策",
  );
  const summary = stats([
    ["可比复核日", t.reviews - meta.gap + " / " + t.reviews, "资料或判断不齐 " + meta.gap + " 日"],
    [
      "共同达标占比",
      pct(t.overlap, 1, false),
      union ? meta.both + " / " + union + " 个至少一侧达标日" : "没有可比达标日",
    ],
    ["仅一侧达标", meta.left + meta.right + " 日", "甲 " + meta.left + " 日 · 乙 " + meta.right + " 日"],
    ["成交方向不同", meta.fills + " 日", "全部交易日 · 含仅一侧成交"],
  ]);
  const menu =
    '<div class="pair-groups" role="group" aria-label="复核日分类">' +
    Object.entries(buckets)
      .map(([key, title]) => btn("paired-group", title + " " + meta[key], { arg: key, selected: filter === key }))
      .join("") +
    "</div>";
  const rules =
    "两侧从共同起点空仓重算，沿用各自可见的预热资料。相同成本规则，保留各自报价与交易单位。" +
    (t.trimmed ? "当前区间缩短 " + t.trimmed + " 日，复核从头排，不能直接截取原账本。" : "") +
    "两个账户的收益不相加。";
  const ledger = heading(
    "逐日核对",
    btn("paired-export", "导出筛选", { icon: "down", disabled: !rows.length }),
    filters[filter] + " · " + rows.length + " 日，每日两条记录",
  );
  const tableHead = '<div class="pair-caption"><b>甲 · ' + h(t.a.code) + "</b><b>乙 · " + h(t.b.code) + "</b></div>";
  const cells = slice(rows, s)
    .map(
      (d) =>
        '<article class="pair-day"><header><strong>' +
        h(d.date) +
        "</strong><span>" +
        dateLabel(d) +
        "</span></header><div>" +
        dayCell(d.a) +
        dayCell(d.b) +
        "</div></article>",
    )
    .join("");
  return (
    panel(intro + summary + flex(
      btn("match-run", "分歧日对照", { after: "next" }) + "<span>仅一侧达标时，哪边后来涨得更多？</span>",
    ) + accountSummary(t) + note(rules), "pair-start") +
    panel(
      ledger +
        label("对照范围", select("paired~filter", filters, filter, "选择对照日期")) +
        menu +
        note(
          "上方五组只看复核日。停牌、日线未到或任一层待定单列，不计入共同达标占比。动作、成交和持仓筛选看全部交易日。" +
            "开盘执行来自此前的委托，收盘判断只影响后续交易。",
        ) +
        (rows.length ? tableHead + cells + pager(s, rows.length) : empty("该范围内没有记录", "可切至所有交易日。")),
      "pair-ledger",
    )
  );
}
