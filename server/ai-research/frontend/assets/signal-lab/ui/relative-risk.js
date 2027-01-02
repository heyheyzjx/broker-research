import { check, ResearchError } from "../engine/common.js?v=028d5d23d73b";
import { relativeRisk } from "../engine/relative-risk.js?v=f7cce90aca0a";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { drawdownView, riskCurve } from "./drawdowns.js?v=2c4d5af15d5a";
import {
  h,
  btn,
  flex,
  heading,
  panel,
  stats,
  pct,
  paint,
  note,
  table,
  jump,
  pager,
  slice,
  tag,
  empty,
  details,
  select,
  tabs,
} from "./elements.js?v=825085204486";

const size = 8;
const states = { all: "全部状态", open: "尚未收复", closed: "已收复" };
const orders = { depth: "回撤最深优先", duration: "持续最久优先", latest: "最近发生优先" };
const status = (p) => (p.recovered ? states.closed : states.open);
const basis = "相对持有回撤";
const date = (r, i) => r.days[i].date;

const firstBuy = (account) => account.days.find((d) => d.qty > 0)?.date;
const tiny = (v) => v !== 0 && Math.abs(v) < 0.01;
const depth = (v) => (tiny(v) ? "小于 0.01%" : pct(v, 2, false));
const signed = (v) => (tiny(v) ? (v < 0 ? "跌幅" : "涨幅") + "<0.01%" : pct(v));
const label = (v) => paint(v, signed(v));

function book(s) {
  check(!s.blind, "请先结束盲复盘");
  const { sort, selected, page, state: filter } = s.ratioRisk;
  const report = relativeRisk(s.result);
  const all = report.periods;
  const matches = all.filter((p) => filter === "all" || p.recovered === (filter === "closed"));
  if (sort === "depth") matches.sort(report.depthOrder);
  else if (sort === "duration") matches.sort((a, b) => b.underwater - a.underwater);
  else matches.reverse();
  const visible = slice(matches, { page }, size);
  return { report, all, matches, visible, current: visible.find((p) => p.peak === selected) ?? visible[0] };
}

const measures = [
  "策略涨跌(%)",
  "持有涨跌(%)",
  "权益比变动(%)",
  "价格贡献(百分点)",
  "分红贡献(百分点)",
  "佣金贡献(百分点)",
  "滑点贡献(百分点)",
];
const values = (p) => [p.strategy, p.hold, p.change, p.price, p.income, p.fee, p.slip];
const columns = [
  "口径",
  "研究编号",
  "规则编号",
  "数据编号",
  "标的",
  "数据类型",
  "研究截止日",
  "策略首次建仓",
  "持有基准首次建仓",
  "前高日",
];

// Contributions are cumulative since the relative high, including on
// recovery days. No single-day flows are attributed to the opening close.
export function ratioCSV(s, daily = false) {
  check(!s.dirty, "请先运行回测，或撤回修改");
  const { report, matches, current } = book(s);
  const r = s.result,
    { stamp } = r;
  const ids = [
    basis,
    stamp.runId,
    stamp.ruleId,
    stamp.dataId,
    r.code,
    stamp.simulated ? "合成样本" : "本机数据",
    r.to,
    firstBuy(r) ?? "未建仓",
    firstBuy(r.benchmark) ?? "未建仓",
  ];
  if (daily) {
    check(current, "请选择相对回撤区间");
    const { peak, trough, end } = current;
    return csv(
      [
        ...columns,
        "日期",
        "节点",
        "策略权益",
        "持有权益",
        "策略份额",
        "持有份额",
        "当日缺行情",
        ...measures.map((name) => "自前高" + name),
      ],
      report.path(peak, end).map((point) => {
        const i = point.index;
        const d = r.days[i],
          b = r.benchmark.days[i];
        const roles = [
          i === peak && "前高",
          i === trough && "谷底",
          i === end && (current.recovered ? "收复" : "期末"),
        ];
        return [
          ...ids,
          date(r, peak),
          d.date,
          roles.filter(Boolean).join("、"),
          d.equity,
          b.equity,
          d.qty,
          b.qty,
          d.status === "unavailable" ? "是" : "否",
          ...values(point),
        ];
      }),
    );
  }
  return csv(
    [
      ...columns,
      "谷底日",
      "收复日",
      "统计至",
      "状态",
      "相对回撤深度(%)",
      "低于前高天数",
      "前高至谷底交易日",
      "谷底至收复交易日",
      "前高策略权益",
      "前高持有权益",
      "谷底策略权益",
      "谷底持有权益",
      "结束策略权益",
      "结束持有权益",
      "含起点缺行情天数",
      ...measures.map((name) => "下降期" + name),
      "结束较前高权益比变动(%)",
    ],
    matches.map((p) => {
      const { peak, trough, end } = p;
      const path = report.path(peak, end);
      return [
        ...ids,
        date(r, peak),
        date(r, trough),
        p.recovered ? date(r, end) : null,
        date(r, end),
        status(p),
        p.depth,
        p.underwater,
        trough - peak,
        p.recovery,
        ...[peak, trough, end].flatMap((i) => [r.days[i].equity, r.days[i].benchmark]),
        path.at(-1).missing + Number(r.days[peak].status === "unavailable"),
        ...values(path[trough - peak]),
        path.at(-1).change,
      ];
    }),
  );
}

function point(r, row, title) {
  return (
    "<div><span>" + h(title) + "</span>" + jump(date(r, row.index)) + "<strong>" + label(row.change) + "</strong></div>"
  );
}

function segmentEvidence(p, report, bottom, last) {
  const stages = [["前高至谷底", bottom]];
  if (p.end > p.trough) {
    stages.push([p.recovered ? "谷底至收复" : "谷底至期末", report.path(p.trough, p.end).at(-1)]);
    stages.push(["前高至本段结束", last]);
  }
  return details(
    "核对价格、分红和交易成本",
    table(
      ["区间", "策略", "持有", "比值变动", "价格贡献", "分红贡献", "佣金贡献", "滑点贡献"],
      stages.map(([name, row]) => [
        name,
        ...values(row).map((v, i) =>
          i < 3 ? label(v) : paint(v, v && Math.abs(v) < 0.001 ? v.toExponential(2) : v.toFixed(3)),
        ),
      ]),
      "相对回撤分段核对",
    ) +
      "<p>每行按该段起止日收盘计算。后四列单位为百分点，四项贡献相加得到该段比值变动，显示时分别四舍五入。不同区间的百分比不能相加。</p>" +
      "<p>每项先取两账户在该段的金额变动，分别除以各自期初权益。用策略减持有，再除以持有账户的期末与期初权益之比。成本取负，分红在除息日计入。两边都按已发生的成交计费。</p>",
  );
}

function movement(r, report, p) {
  const path = report.path(p.peak, p.end);
  const first = path[0],
    last = path.at(-1),
    bottom = path[p.trough - p.peak];
  const missing = Number(r.days[p.peak].status === "unavailable") + last.missing;
  const lead =
    bottom.strategy > 0
      ? "策略上涨，持有涨得更多"
      : bottom.strategy === 0
        ? "策略持平，同期持有上涨"
        : bottom.hold < 0
          ? "两边都下跌，策略跌得更多"
          : "策略下跌，持有持平或上涨";
  return panel(
    heading(
      "本段相对表现",
      flex(
        tag("本段" + status(p), p.recovered ? "ok" : "demo") + btn("risk-days", "导出相对路径", { icon: "down" }),
        "tight wrap",
      ),
      "策略权益除以持有权益，虚线为比值前高。日期下方列出较前高的变化。点日期回看信号与执行。",
    ) +
      '<div class="dd-layout rr-path"><div>' +
      riskCurve(
        path.map((row) => row.change),
        p.trough - p.peak,
        "权益比相对前高的逐日变化，谷底 " + date(r, p.trough) + "，深度 " + depth(p.depth),
      ) +
      '<div class="dd-points">' +
      point(r, first, "比值前高") +
      point(r, bottom, "比值谷底") +
      point(r, last, p.recovered ? "收复" : "截至期末") +
      '</div></div><div class="dd-summary"><h4>从前高到谷底</h4><strong>' +
      label(bottom.change) +
      "</strong><p>策略 " +
      label(bottom.strategy) +
      "　持有 " +
      label(bottom.hold) +
      "</p><p>" +
      lead +
      "</p><p>" +
      (p.recovered
        ? "谷底后 " + p.recovery + " 个交易日收复比值前高"
        : "已低于比值前高 " + p.underwater + " 个交易日") +
      "</p></div></div>" +
      (missing ? note("含起点共有 " + missing + " 个交易日缺当时可用行情。按最近已知价格估值。", "warn") : "") +
      segmentEvidence(p, report, bottom, last),
    "dd-detail",
  );
}

function ratioView(s) {
  const { report, all, visible, matches, current } = book(s);
  const r = s.result;
  const rule =
    "策略与买入持有以同一本金起步。按每天的收盘权益比划段，等高取最后一天，同底取第一天，回到或超过前高即收复。";
  const base = firstBuy(r.benchmark);
  const warnings = [];
  if (!base) warnings.push("持有基准全期未建仓。这里对照的是现金，不能判断是否跑赢持有。");
  else if (base !== r.days[1]?.date) warnings.push("持有基准在 " + base + " 首次建仓，此前为空仓。");
  if (!firstBuy(r)) warnings.push("策略全期未建仓。");
  const alert = warnings.length ? note(warnings.join(""), "warn") : "";
  if (!all.length)
    return panel(
      alert +
        empty(
          base ? "权益比未跌破此前高点" : "没有可观察的持有表现",
          rule + (base ? "单看策略自身仍可能有亏损。" : "可在逐日复盘查看委托未成交的原因。"),
        ),
    );
  const count = all.filter((p) => p.recovered).length;
  const last = all.at(-1);
  const controls = flex(
    select("risk~state", states, s.ratioRisk.state, "收复状态") +
      select("risk~sort", orders, s.ratioRisk.sort, "回撤排序") +
      btn("risk-export", "导出相对区间", { icon: "down", disabled: !matches.length }),
    "tight wrap outcome-tools",
  );
  const rows = visible.map((p) => {
    const d = report.path(p.peak, p.trough).at(-1);
    return [
      btn("risk-select", date(r, p.peak), { arg: p.peak, cls: "text", selected: p === current }),
      h(date(r, p.trough)),
      depth(p.depth),
      p.underwater,
      p.recovered ? h(date(r, p.end)) : tag(states.open, "demo"),
      p.recovery ?? "—",
      label(d.strategy),
      label(d.hold),
    ];
  });
  return (
    stats(
      [
        ["最深相对回撤", depth(report.worst.depth), "谷底 " + date(r, report.worst.trough)],
        ["已收复区间", count + " / " + all.length, "全部相对回撤"],
        ["最长低于前高", report.longest + " 日", "按交易日计，不含收复日"],
        [
          "全期期末",
          last.recovered ? "处于前高" : "尚未收复",
          last.recovered ? "已收复全部相对回撤" : "已持续 " + last.underwater + " 个交易日",
        ],
      ],
      "lab-kpis dd-kpis",
    ) +
    alert +
    (current ? movement(r, report, current) : "") +
    panel(
      heading(
        "相对回撤区间",
        controls,
        "共 " + matches.length + " 段 · 点前高日查看路径。末两列为前高至谷底各自的涨跌幅。",
      ) +
        (rows.length
          ? table(
              ["前高日", "谷底日", "相对回撤", "低于前高", "收复日", "谷底至收复", "策略", "持有"],
              rows,
              "相对回撤区间列表",
              "",
              visible.indexOf(current),
            ) + pager(s.ratioRisk, matches.length, size)
          : empty("没有符合筛选条件的相对回撤")) +
        note(rule + "举例，策略涨 5%、持有涨 20%，两者相差 15 个百分点，权益比下降 12.5%。"),
      "dd-list",
    )
  );
}

export function riskView(s) {
  check(!s.blind, "请先结束盲复盘");
  const switcher = tabs({ account: "账户回撤", ratio: basis }, s.riskMode, "risk-mode", "small");
  if (s.riskMode !== "ratio") return switcher + drawdownView(s);
  try {
    return switcher + ratioView(s);
  } catch (error) {
    if (!(error instanceof ResearchError)) throw error;
    return switcher + panel(empty("无法核对相对回撤", error.message));
  }
}
