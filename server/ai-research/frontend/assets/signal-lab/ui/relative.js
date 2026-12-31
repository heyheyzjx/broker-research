import { check, asMoney, own, round } from "../engine/common.js?v=028d5d23d73b";
import { relative, contribution } from "../engine/relative.js?v=77381a6d95a6";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import {
  btn,
  color,
  details,
  empty,
  flex,
  heading,
  jump,
  money,
  note,
  num,
  paint,
  panel,
  plus,
  select,
  slice,
  stats,
  table,
  pager,
} from "./elements.js?v=825085204486";

const groupNames = { directions: "按基准涨跌", actions: "按策略持仓", years: "按年份" };
const fields = { directions: "direction", actions: "action", years: "year" };
const names = {
  up: "基准上涨",
  down: "基准下跌",
  even: "基准持平",
  buy: "买入日",
  sell: "卖出日",
  hold: "持仓日",
  flat: "空仓日",
};
const sortOrder = { last: "日期从近到远", loss: "拖累最大优先", gain: "贡献最大优先" };
const parts = { price: "价格变动差", income: "分红差", fee: "佣金节省", slip: "滑点节省" };
const title = (key) => names[key] || key + " 年";
const labels = Object.keys(parts);
const moneyText = (v) => plus(v) + num(asMoney(v));
const signed = (v) => paint(v, moneyText(v));
const points = (v) => (v == null ? "—" : plus(v) + num(v, 3));
const groupFilter = (report, group) =>
  Object.fromEntries([["", "全部交易日"], ...report[group].map((g) => [g.key, title(g.key)])]);
function selected(s) {
  check(!s.blind, "请先结束盲复盘");
  const report = relative(s.result);
  const { group, key, sort } = s.relative;
  check(
    own(groupNames, group) && own(sortOrder, sort) && own(groupFilter(report, group), key),
    "超额筛选已失效，请重新选择",
  );
  const rows = report.rows.filter((row) => !key || row[fields[group]] === key);
  if (sort === "last") rows.reverse();
  else rows.sort((a, b) => (sort === "loss" ? a.gap - b.gap : b.gap - a.gap) || b.date.localeCompare(a.date));
  return { report, rows };
}

const identifiers = ["研究编号", "规则编号", "数据编号", "标的", "数据类型", "研究起点", "研究截止日", "初始资金(元)"];
const contributions = ["策略盈亏(元)", "基准盈亏(元)", "超额金额(元)", ...labels.map((k) => parts[k] + "(元)")];
const amounts = (r) => [r.strategy, r.benchmark, r.gap, ...labels.map((k) => r[k])].map(asMoney);
const ledgerFields = [
  "动作",
  "前收盘份额",
  "收盘份额",
  "执行单号",
  "委托状态",
  "前收盘市值(元)",
  "收盘市值(元)",
  "按开盘价成交额(元)",
  "价格损益(元)",
  "除息收入(元)",
  "分红到账(元)",
  "佣金(元)",
  "滑点(元)",
  "前收盘权益(元)",
  "收盘权益(元)",
];
const ledger = (r) => [
  title(r.action),
  r.previousQty,
  r.qty,
  r.order,
  r.status,
  ...[r.previousMarket, r.market, r.atOpen, r.price, r.income, r.paid, r.fee, r.slip, r.previousEquity, r.equity].map(
    asMoney,
  ),
];
export function relativeCSV(s, detail) {
  check(!s.dirty, "请先运行回测，或撤回修改");
  const { report: r, rows } = selected(s);
  const { group, key } = s.relative;
  const { code, stamp, from, to } = s.result;
  const meta = [
    stamp.runId,
    stamp.ruleId,
    stamp.dataId,
    code,
    stamp.simulated ? "合成样本" : "本机数据",
    from,
    to,
    asMoney(r.capital),
  ];
  if (detail)
    return csv(
      [
        ...identifiers,
        "筛选范围",
        "交易日",
        "前一交易日",
        "行情状态",
        ...contributions,
        "截至当日全期累计差(元)",
        ...ledgerFields.map((k) => "策略" + k),
        ...ledgerFields.map((k) => "基准" + k),
      ],
      rows.map((d) => [
        ...meta,
        groupNames[group] + " · " + (key ? title(key) : "全部交易日"),
        d.date,
        d.previous,
        d.status,
        ...amounts(d),
        asMoney(d.cumulative),
        ...ledger(d.account),
        ...ledger(d.base),
      ]),
    );
  const sections = [["全期", [r.all]], ...Object.keys(groupNames).map((k) => [groupNames[k], r[k]])];
  return csv(
    [
      ...identifiers,
      "分组",
      "分项",
      "交易日数",
      "跑赢日数",
      "跑输日数",
      "行情不可用日数",
      ...contributions,
      "对全期超额贡献(百分点)",
    ],
    sections.flatMap(([name, rs]) =>
      rs.map((x) => [
        ...meta,
        name,
        x.key ? title(x.key) : "全部",
        x.n,
        x.ahead,
        x.behind,
        x.unavailable,
        ...(x.n ? amounts(x) : contributions.map(() => null)),
        x.pointText,
      ]),
    ),
  );
}

function chart(r) {
  const largest = Math.max(1, ...labels.map((k) => Math.abs(r.all[k])));
  const one = (k) => {
    const v = r.all[k];
    const scale = round((50 * Math.abs(v)) / largest, 3);
    return (
      '<div class="rel-factor" role="row"><span role="cell">' +
      parts[k] +
      "</span>" +
      '<span class="cohort-axis" aria-hidden="true"><i class="' +
      (v < 0 ? "negative" : "positive") +
      '" style="width:' +
      scale +
      '%"></i></span><span role="cell">' +
      signed(v) +
      '</span><span role="cell">' +
      paint(v, points(Number(contribution(v, r.capital)))) +
      "</span></div>"
    );
  };
  return (
    '<div role="table" aria-label="超额贡献" class="rel-components">' +
    '<div class="rel-factor" role="row"><span role="columnheader">来源</span><span aria-hidden="true"></span>' +
    '<span role="columnheader">金额（元）</span><span role="columnheader">百分点</span></div>' +
    labels.map(one).join("") +
    "</div>"
  );
}
function groups(s, r) {
  const group = s.relative.group;
  const rows = r[group];
  const text = {
    directions: "按买入持有账户当日净盈亏分组，含分红和成交成本。基准尚未买入的日期也在持平组。",
    actions: "买入和卖出日按实际成交单列。其余按收盘持仓分组，卖出未成仍属持仓。",
    years: "按盈亏发生日所属年份分组，跨年仓位连续计价。各行贡献都除以全期初始资金。",
  };
  return panel(
    heading("超额出现在哪些天", select("relative~group", groupNames, group, "超额分组"), text[group]) +
      table(
        ["分组", "日数", "超额（元）", "贡献（百分点）", "策略盈亏", "基准盈亏", ...Object.values(parts), "跑赢日"],
        rows.map((x) => [
          btn("rel-days", title(x.key), { arg: x.key, cls: "text", disabled: !x.n }),
          x.n,
          x.n ? signed(x.gap) : "—",
          paint(x.points, points(x.points)),
          ...[x.strategy, x.benchmark, ...labels.map((k) => x[k])].map((v) => (x.n ? signed(v) : "—")),
          x.n ? x.ahead : "—",
        ]),
        "按组复核全期超额",
        "rel-groups",
        rows.findIndex((x) => x.key === s.relative.key),
      ) +
      note("点选分组可核对相应交易日。日数不含初始日，金额单位为元。"),
  );
}

function daily(s, r, rows) {
  const { group, key, sort } = s.relative;
  return panel(
    heading(
      "逐日对账",
      btn("export-relative", "导出明细", { arg: "detail", icon: "down" }),
      "当前 " + rows.length + " 日。累计差按当日两套账户的收盘权益计算，不随筛选和排序改变。",
    ) +
      flex(
        select("relative~key", groupFilter(r, group), key, "超额日期范围") +
          select("relative~sort", sortOrder, sort, "超额明细排序"),
        "wrap",
      ) +
      (rows.length
        ? table(
            [
              "日期",
              "当日超额",
              "累计差",
              "策略动作",
              "基准涨跌",
              "策略盈亏",
              "基准盈亏",
              ...Object.values(parts),
              "行情",
            ],
            slice(rows, s).map((d) => [
              jump(d.date),
              signed(d.gap),
              signed(d.cumulative),
              title(d.action),
              title(d.direction),
              signed(d.strategy),
              signed(d.benchmark),
              ...labels.map((k) => signed(d[k])),
              d.stale ? "不可用" : d.status === "suspended" ? "停牌" : "可用",
            ]),
            "超额逐日对账",
            "rel-daily",
          ) +
          pager(s, rows.length) +
          note("点日期回到当日复盘。明细导出全部匹配日，另列两套账户的成交与分红。")
        : empty("没有对应日期", "请选择其他分组。")),
    "rel-ledger",
  );
}

export function relativeView(s) {
  const { report: r, rows } = selected(s);
  const a = r.all;
  const intro = heading(
    "超额拆解",
    flex(
      btn("test-tab", "返回总览", { arg: "overview", cls: "text" }) +
        btn("test-tab", "开盘前后", { arg: "sessions", after: "arrow" }) +
        btn("export-relative", "导出拆解", { arg: "summary", icon: "down", disabled: !a.n }),
      "wrap",
    ),
    s.result.from + " 至 " + s.result.to + " · 策略与买入持有从相同的 " + money(asMoney(r.capital)) + " 开始。",
  );
  if (!a.n) return panel(intro + empty("只有初始日", "至少需要两个交易日才能核对盈亏。"));
  return (
    panel(
      intro +
        stats(
          [
            ["期末权益差", moneyText(a.gap), "超额 " + points(a.points) + " 个百分点", color(a.gap)],
            ["策略净盈亏", moneyText(a.strategy), "含未平仓变化 · 元", color(a.strategy)],
            ["持有净盈亏", moneyText(a.benchmark), "基准账户 · 元", color(a.benchmark)],
            ["跑赢 / 跑输", a.ahead + " / " + a.behind, "另有 " + (a.n - a.ahead - a.behind) + " 天持平"],
          ],
          "cohort-stats",
        ) +
        chart(r) +
        note(
          "前两项是策略减基准。后两项是基准成本减策略成本，负数表示策略多付。各项按分合计，屏幕显示三位小数，导出的百分点保留八位。",
        ) +
        (a.unavailable ? note(a.unavailable + " 日行情不可用，按账户原估值对账。", "warn") : "") +
        details(
          "如何逐分还原超额",
          "<p>价格损益等于收盘市值变化加卖出金额减买入金额。买卖都按未计滑点的开盘金额还原，另扣实际滑点与佣金。未成交不记交易成本，最后一天按收盘市值计价。</p>" +
            "<p>分红在除息日确认，包括当日开盘卖出的仓位。到账只从应收转入现金。每天两套账户净变化之差加总，恰好等于期末权益差。百分点均按同一初始本金计算。</p>" +
            "<p>分组是事后核对。价格差综合了仓位、时点和成交数量差异，无法单独说明某条信号是否有效。</p>",
        ),
    ) +
    groups(s, r) +
    daily(s, r, rows)
  );
}
