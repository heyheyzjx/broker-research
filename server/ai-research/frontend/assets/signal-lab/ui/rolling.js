import { asMoney, check, own } from "../engine/common.js?v=028d5d23d73b";
import { rolling, lengths } from "../engine/rolling.js?v=0d92cc72ec8b";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import {
  btn,
  color,
  compact,
  details,
  empty,
  flex,
  h,
  heading,
  jump,
  label,
  money,
  note,
  num,
  paint,
  panel,
  pager,
  pct,
  select,
  slice,
  stats,
  table,
} from "./elements.js?v=825085204486";

const periods = Object.fromEntries(lengths.map((n) => [n, n + " 个交易日"]));
const quotes = { daily: "剔除缺日线", active: "剔除缺日线或停牌", ledger: "含沿用估值" };
const scopes = { all: "全部结果", ahead: "跑赢", behind: "落后", even: "持平", skip: "剔除" };
const order = { last: "最新在前", low: "最弱在前", high: "最强在前" };
const reasons = { ...scopes, zero: "期初权益为零", missing: "缺日线", suspended: "停牌" };
const rate = (v) => (v > 0 && v < 0.1 ? "不足 0.1%" : v > 99.9 && v < 100 ? "超过 99.9%" : pct(v, 1, false));
const pretty = (v) =>
  v == null
    ? "—"
    : v === 0
      ? "0.00"
      : (v > 0 ? "+" : "−") + (Math.abs(v) < 0.005 ? Math.abs(v).toExponential(2) : compact(Math.abs(v), 2));
const pp = (v) => paint(v, pretty(v));
const ret = (v) => paint(v, v == null ? "—" : pretty(v) + "%");
const phase = (n) => (n < 0 ? "逐日滚动" : "错开 " + n + " 日");
const id = (row) => "rolling~" + row.index;

function selection(s) {
  check(!s.blind, "请先结束盲复盘");
  const report = rolling(s.result, s.rolling);
  const { year, outcome, sort } = s.rolling;
  check(
    own(scopes, outcome) && own(order, sort) && (year === "" || report.years.some((r) => r.year === year)),
    "滚动区间筛选已失效，请重新选择",
  );
  const rows = report.rows.filter(
    (r) =>
      (!year || r.until.slice(0, 4) === year) &&
      (outcome === "all" || (outcome === "skip" ? r.excess == null : r.verdict === outcome)),
  );
  if (sort === "last") rows.reverse();
  else
    rows.sort(
      (a, b) =>
        Number(a.excess == null) - Number(b.excess == null) ||
        (sort === "low" ? a.excess - b.excess : b.excess - a.excess) ||
        b.index - a.index,
    );
  return { report, rows };
}

export function rollingSpec(s, index) {
  check(s.view === "backtest" && s.tab === "rolling" && !s.blind, "请先打开滚动区间");
  const { report } = selection(s);
  const row = report.rows.find((r) => String(r.index) === index);
  check(row?.excess != null, "本窗口未纳入统计，无法核对收益");
  return {
    title: "滚动区间 · " + report.span + " 日 · 基点 " + row.anchor,
    from: row.from,
    continuous: true,
    request: { ...s.result.request, end: row.until },
  };
}

const identity = [
  "研究编号",
  "规则编号",
  "数据编号",
  "标的",
  "数据类型",
  "研究起点",
  "研究截止日",
  "窗口长度(交易日)",
  "行情口径",
];
const summaryKeys = [
  "完整窗口",
  "纳入",
  "剔除",
  "净赚",
  "跑赢",
  "持平",
  "落后",
  "跑赢占比(%)",
  "超额中位(百分点)",
  "覆盖日变动",
  "重复计入日变动",
  "最弱窗口末日",
  "最低超额(百分点)",
  "最强窗口末日",
  "最高超额(百分点)",
];
function fields(x) {
  return [
    x.total,
    x.n,
    x.excluded,
    x.gains,
    x.ahead,
    x.even,
    x.behind,
    x.rate,
    x.median,
    x.covered,
    x.shared,
    x.worst?.until,
    x.worst?.excess,
    x.best?.until,
    x.best?.excess,
  ];
}

export function rollingCSV(s, detail) {
  const { report: r, rows } = selection(s);
  const { stamp, code, from, to } = s.result;
  const { year, outcome, sort } = s.rolling;
  const meta = [
    stamp.runId,
    stamp.ruleId,
    stamp.dataId,
    code,
    stamp.simulated ? "合成样本" : "本机数据",
    from,
    to,
    r.span,
    quotes[r.quality],
  ];
  if (detail)
    return csv(
      [
        ...identity,
        "取样",
        "期末年筛选",
        "结果筛选",
        "排序",
        "起点错开(日)",
        "基点收盘日",
        "首个计入日",
        "末日",
        "缺日线(含基点)",
        "停牌日(含基点)",
        "策略期初(元)",
        "策略期末(元)",
        "基准期初(元)",
        "基准期末(元)",
        "纳入",
        "结果或剔除原因",
        "策略净收益(%)",
        "基准净收益(%)",
        "超额(百分点)",
      ],
      rows.map((x) => [
        ...meta,
        phase(r.offset),
        year || "全部",
        scopes[outcome],
        order[sort],
        x.offset,
        x.anchor,
        x.from,
        x.until,
        x.gaps,
        x.stops,
        ...[x.opening, x.closing, x.baseOpening, x.baseClosing].map(asMoney),
        x.excess == null ? "否" : "是",
        reasons[x.verdict],
        x.net,
        x.benchmark,
        x.excess,
      ]),
    );
  return csv(
    [...identity, "分组", "取样", "期末年", "首个完整窗口基点", ...summaryKeys],
    [
      [...meta, "全部", phase(-1), "", r.all.first, ...fields(r.all)],
      ...r.groups.map((x) => [...meta, "组内不重叠", phase(x.offset), "", x.first, ...fields(x)]),
      ...r.years.map((x) => [...meta, "按期末年", phase(r.offset), x.year, x.first, ...fields(x)]),
    ],
  );
}

function phaseCheck(r) {
  const phases = r.groups.filter((x) => x.n).sort((a, b) => a.ahead * b.n - b.ahead * a.n);
  if (!phases.length) return note("没有可核对的区间。可缩短窗口，或检查日线和两账户的期初权益。");
  const link = (key, row) =>
    btn(
      "rolling-group",
      key + " " + rate(row.rate) + " · " + phase(row.offset) + "（" + row.ahead + "/" + row.n + "）",
      { arg: row.offset, cls: "text", after: "arrow" },
    );
  const tied = phases[0].rate === phases.at(-1).rate;
  let range = link(phases.length === 1 ? "仅一组" : tied ? "各组占比相同" : "跑赢占比最低", phases[0]);
  if (!tied) range += link("最高", phases.at(-1));
  if (r.offset !== -1) range += btn("rolling-group", "恢复逐日滚动", { arg: -1, cls: "quiet" });
  return (
    flex(range, "wrap roll-span") +
    note(
      "每隔 " +
        r.span +
        " 日取一次，组内不重叠。" +
        phases.length +
        " 组有可用区间，各组之间共用行情。样本最少的一组含 " +
        Math.min(...phases.map((x) => x.n)) +
        " 个有效区间。",
    )
  );
}

function mix(x) {
  return (
    '<span class="roll-bar" aria-hidden="true">' +
    ["ahead", "even", "behind", "skip"]
      .map(
        (key) =>
          '<i class="' + key + '" style="width:' + ((key === "skip" ? x.excluded : x[key]) * 100) / x.total + '%"></i>',
      )
      .join("") +
    "</span>"
  );
}

function byYear(r) {
  return panel(
    heading("哪些年份更容易落后", "", "按末日归年，区间可能跨年。色带与右侧计数顺序一致。") +
      table(
        ["期末年", "窗口构成", "跑赢", "持平", "落后", "剔除", "跑赢占比", "超额中位", "最弱区间末日"],
        r.years
          .slice()
          .reverse()
          .map((x) => [
            btn("rolling-year", x.year, { cls: "text", arg: x.year, title: "查看 " + x.year + " 年结束的窗口" }),
            mix(x),
            x.ahead,
            x.even,
            x.behind,
            x.excluded,
            rate(x.rate),
            pp(x.median),
            x.worst ? btn("window-open", x.worst.until, { arg: id(x.worst), cls: "text", after: "arrow" }) : "—",
          ]),
        "滚动超额按期末年份分布",
        "roll-years",
      ),
  );
}

function ledger(s, r, rows) {
  const years = Object.fromEntries([["all", "全部年份"], ...r.years.map((x) => ["y" + x.year, x.year + " 年"])]);
  const { year, outcome, sort } = s.rolling;
  const controls = flex(
    select("rolling~year", years, year ? "y" + year : "all", "按区间末年筛选") +
      select("rolling~outcome", scopes, outcome, "按区间结果筛选") +
      select("rolling~sort", order, sort, "区间排序"),
    "wrap roll-filter",
  );
  const list = slice(rows, s).map((x) => [
    x.excess == null ? h(x.until) : btn("window-open", x.until, { cls: "text", arg: id(x), after: "arrow" }),
    pp(x.excess),
    ret(x.net),
    ret(x.benchmark),
    h(reasons[x.verdict]),
    jump(x.anchor),
    x.from,
    x.gaps,
    x.stops,
    x.offset,
    money(asMoney(x.opening)),
    money(asMoney(x.closing)),
    money(asMoney(x.baseOpening)),
    money(asMoney(x.baseClosing)),
  ]);
  return panel(
    heading(
      "逐窗核对",
      btn("rolling-csv", "导出明细", { arg: "detail", icon: "down", disabled: !rows.length }),
      "点末日复盘整个区间，点基点查看期初账户。筛选及排序只影响本表和明细导出。",
    ) +
      controls +
      (rows.length
        ? table(
            [
              "末日",
              "超额（百分点）",
              "策略净收益",
              "基准净收益",
              "结果",
              "基点收盘日",
              "首个计入日",
              "缺日线",
              "停牌日",
              "起点错开",
              "策略期初",
              "策略期末",
              "基准期初",
              "基准期末",
            ],
            list,
            "滚动窗口明细",
            "roll-details",
          ) + pager(s, rows.length)
        : empty("当前筛选没有区间", "可改选全部结果或切换年份。")),
    "roll-ledger",
  );
}

export function rollingView(s) {
  const { report: r, rows } = selection(s);
  const z = r.scope;
  const offsets = { any: "逐日滚动" };
  for (const x of r.groups) if (x.total) offsets["o" + x.offset] = phase(x.offset) + " · " + x.first;
  const head = panel(
    heading(
      "滚动区间",
      btn("test-tab", "回分段检验", { arg: "segments", cls: "text" }),
      "从基点收盘起算，比较随后 " + r.span + " 个交易日的策略与买入持有收益。沿用连续账户。",
    ) +
      flex(
        label("窗口长度", select("rolling~span", periods, r.span, "窗口长度")) +
          label("首个基点", select("rolling~offset", offsets, r.offset < 0 ? "any" : "o" + r.offset, "首个基点")) +
          label("行情口径", select("rolling~quality", quotes, r.quality, "行情口径")) +
          btn("rolling-csv", "导出分组", { arg: "groups", icon: "down", disabled: !r.all.total }),
        "wrap roll-config",
      ) +
      (r.all.total
        ? stats(
            [
              ["跑赢占比", rate(z.rate), z.ahead + " 胜 · " + z.even + " 平 · " + z.behind + " 负"],
              ["策略净赚占比", rate(z.n ? (z.gains * 100) / z.n : null), "纳入 " + z.n + " · 剔除 " + z.excluded],
              ["超额中位", pretty(z.median), "百分点", color(z.median)],
              [
                "最低超额",
                pretty(z.worst?.excess),
                z.worst?.until ? "截至 " + z.worst.until : "无可用区间",
                color(z.worst?.excess),
              ],
            ],
            "roll-stats",
          ) + phaseCheck(r)
        : empty("还没有完整区间", "本研究只有 " + (s.result.days.length - 1) + " 次日间变动，请缩短窗口。")) +
      (z.n
        ? note(
            "纳入 " +
              num(z.n, 0) +
              " 个窗口，共计 " +
              num(z.n * r.span, 0) +
              " 次日间变动。去重后覆盖 " +
              num(z.covered, 0) +
              " 个交易日。窗口数不能当作独立样本数。",
          )
        : "") +
      details(
        "收益分母、行情与样本范围",
        "<p>策略和基准各用本账户基点收盘权益作分母，保留已有持仓、费用与分红应收。区间内策略净收益减基准净收益为超额，单位为百分点。按分交叉相乘判断胜负，持平也计入分母。</p>" +
          "<p>缺日线与停牌检查包括基点。默认剔除缺日线的窗口，保留已提供停牌估值的窗口。选含沿用估值时保留缺日线窗口，仍剔除期初权益为零的窗口。只统计完整区间，不填补尾部。</p>" +
          "<p>从研究首日错开若干交易日，再按窗口长度向后取样。先定起点再剔除，保留下一个原定基点。分组导出包含全部起点和当前取样的期末年汇总。</p>",
      ),
  );
  return head + (z.total ? byYear(r) + ledger(s, r, rows) : "");
}
