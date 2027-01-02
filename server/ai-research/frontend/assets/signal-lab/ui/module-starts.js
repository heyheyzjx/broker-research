import {
  h,
  heading,
  panel,
  btn,
  note,
  details,
  table,
  tag,
  pct,
  num,
  compact,
  paint,
} from "./elements.js?v=825085204486";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import { describeModule } from "../engine/modules.js?v=40a5c215bd63";

const label = (s) => (!s.first ? "区间过短" : s.rateGap == null ? "缺一组" : s.enough ? "可对照" : "样本少");
function gap(value) {
  if (value == null) return "—";
  const text = (value > 0 ? "+" : "") + (Math.abs(value) < 0.01 ? compact(value, 6) : num(value));
  return paint(value, text + " 个百分点");
}

function measure(title, counts) {
  const { higher, equal, lower, middle } = counts;
  const n = higher + equal + lower;
  const parts = [
    [higher, "higher", "更高"],
    [equal, "equal", "持平"],
    [lower, "lower", "更低"],
  ];
  return (
    '<div class="ms-measure"><div><strong>' +
    title +
    "</strong><span>差值中位数 " +
    gap(middle) +
    "</span></div>" +
    '<div class="ms-scale" aria-hidden="true">' +
    parts
      .filter(([v]) => v)
      .map(([v, cls]) => '<i class="' + cls + '" style="flex:' + v + '"></i>')
      .join("") +
    "</div>" +
    '<div class="ms-key">' +
    (n
      ? parts.map(([v, cls, text]) => '<span class="' + cls + '">' + text + " " + v + "</span>").join("")
      : "暂无足够样本") +
    "</div></div>"
  );
}

function card(t) {
  const { usable, rates, returns } = t.sensitivity;
  return (
    '<section><div class="ms-start-head"><h4>' +
    t.horizon +
    " 日</h4>" +
    tag(usable + " / " + t.step + " 个起点可对照", usable ? "indigo" : "") +
    "</div>" +
    measure("上涨占比", rates) +
    measure("平均收益", returns) +
    "</section>"
  );
}

function breakdown(t) {
  return details(
    t.horizon + " 日明细 · 每隔 " + t.step + " 个交易日取样",
    table(
      [
        "推迟天数",
        "首次取样",
        "样本",
        "触发 / 未触发",
        "触发上涨占比",
        "未触发上涨占比",
        "上涨占比差",
        "触发均值",
        "未触发均值",
        "均值差",
      ],
      t.sensitivity.starts.map((s) => [
        s.offset ? s.offset + " 日" : "原起点",
        h(s.first ?? "—"),
        label(s),
        s.on.n + " / " + s.off.n,
        pct(s.on.winRate, 1, false),
        pct(s.off.winRate, 1, false),
        gap(s.rateGap),
        paint(s.on.mean),
        paint(s.off.mean),
        gap(s.diff),
      ]),
      t.horizon + " 日逐起点对照",
      "",
      0,
    ),
  );
}

export function startPanel(r) {
  return (
    '<div class="ms-starts">' +
    heading(
      "换个起点，结论还一致吗？",
      btn("mod-starts", "导出起点明细", { icon: "down" }),
      "从原起点起逐个交易日推迟，比较触发组相对未触发组的表现。",
    ) +
    '<div class="ms-start-grid">' +
    r.horizons.map(card).join("") +
    "</div>" +
    note(
      "每个起点内的窗口互不重叠。触发和未触发各满 10 个有效窗口才计入图中。不同起点会共用行情，不能把它们当成独立检验。差值均为触发组减未触发组，风险信号也可关注更低的一侧。",
    ) +
    r.horizons.map(breakdown).join("") +
    "</div>"
  );
}

export function startsCSV(r, source, condition) {
  const formula = describeModule(r.item).formula;
  return csv(
    [
      "数据类型",
      "数据编号",
      "标的",
      "区间开始",
      "区间结束",
      "决策时间",
      "指标",
      "公式",
      "复核间隔",
      "持有期",
      "取样间隔",
      "推迟交易日",
      "首次取样",
      "样本",
      "全部窗口",
      "信号待定",
      "未到期",
      "买入受阻",
      "行情不全",
      "触发样本",
      "未触发样本",
      "触发上涨占比%",
      "未触发上涨占比%",
      "上涨占比差(百分点)",
      "触发均值%",
      "未触发均值%",
      "均值差(百分点)",
    ],
    r.horizons.flatMap((t) =>
      t.sensitivity.starts.map((s) => [
        source.simulated ? "合成样本" : "导入行情",
        source.dataId,
        r.code,
        r.from,
        r.to,
        r.clock,
        condition,
        formula,
        r.interval,
        t.horizon,
        t.step,
        s.offset,
        s.first,
        label(s),
        s.total,
        s.counts.unknown,
        s.counts.immature,
        s.counts.blocked,
        s.counts.missing,
        s.on.n,
        s.off.n,
        s.on.winRate,
        s.off.winRate,
        s.rateGap,
        s.on.mean,
        s.off.mean,
        s.diff,
      ]),
    ),
  );
}

const accounts = { base: "原组合", filtered: "低频筛选" };

function moneyResult(stats) {
  if (!stats.filled) return "未成交";
  return paint(stats.returnPct);
}

function accountRows(r, key) {
  const values = r.starts.map((row) => row[key]);
  const funded = values.filter((s) => s.filled);
  const sampled = values.filter((s) => s.n >= r.rule.minimum);
  const returns = funded.map((s) => s.returnPct);
  return [
    accounts[key],
    moneyResult(values[0]),
    funded.length + " / " + values.length,
    funded.length ? funded.filter((s) => s.equity > r.settings.capital).length + " / " + funded.length : "—",
    funded.length ? paint(Math.min(...returns)) + " 至 " + paint(Math.max(...returns)) : "—",
    funded.length ? pct(Math.max(...funded.map((s) => s.drawdown)), 2, false) : "—",
    sampled.length + " / " + values.length,
    sampled.length
      ? pct(Math.min(...sampled.map((s) => s.winRate)), 1, false) +
        " 至 " +
        pct(Math.max(...sampled.map((s) => s.winRate)), 1, false)
      : "—",
  ];
}

export function reviewPanel(r) {
  const rows = r.starts;
  const title = heading(
    "复核日换一天，交易结果会变吗？",
    rows
      ? btn("mod-review-export", "导出逐组账本摘要", { icon: "down" })
      : btn("mod-review-starts", "检验全部起点", { icon: "play" }),
    "每 " + r.settings.interval + " 个交易日复核。只调整首次复核日，资金、行情区间、费用和买卖规则不变。",
  );
  if (!rows)
    return panel(
      title +
        note("每个起点独立重算原组合和低频账户，重新积累平仓样本。结果只作对照，不会自动挑选或采用表现最好的日期。"),
      "ms-report ms-review-starts",
    );
  return panel(
    title +
      table(
        [
          "账户",
          "原起点净收益",
          "有成交 / 起点",
          "盈利 / 有成交",
          "有成交净收益范围",
          "最深回撤",
          "样本足 / 起点",
          "样本足的平仓胜率范围",
        ],
        Object.keys(accounts).map((k) => accountRows(r, k)),
        "复核起点汇总",
      ) +
      note(
        "仅计区间内有复核日的 " +
          rows.length +
          " 个起点。净收益含期末持仓浮盈亏，已扣费用。胜率范围仅统计至少 " +
          r.rule.minimum +
          " 笔平仓的起点，避免一笔盈利就显示 100%。各组使用相同行情，不能合并计算胜率。",
      ) +
      details(
        "逐个核对成交与平仓",
        table(
          ["首次复核", "推迟交易日", "账户", "净收益", "最大回撤", "盈利 / 平仓", "平仓胜率", "交易成本", "期末份额"],
          rows.flatMap((row) =>
            Object.entries(accounts).map(([k, name]) => {
              const s = row[k];
              return [
                h(row.first),
                row.offset || "原起点",
                name,
                moneyResult(s),
                pct(s.drawdown, 2, false),
                s.n ? s.wins + " / " + s.n : s.filled ? "未平仓" : "未成交",
                pct(s.winRate, 1, false) + (s.n && s.n < r.rule.minimum ? " · 样本少" : ""),
                num(s.cost) + " 元",
                num(s.qty, 0),
              ];
            }),
          ),
          "复核起点账户明细",
        ),
      ),
    "ms-report ms-review-starts",
  );
}

export function reviewCSV(r, source) {
  return csv(
    [
      "数据类型",
      "数据编号",
      "组合编号",
      "组合",
      "标的",
      "区间开始",
      "区间结束",
      "决策时间",
      "复核间隔",
      "推迟交易日",
      "首次复核",
      "账户",
      "成交单数",
      "净收益%",
      "最大回撤%",
      "平仓笔数",
      "盈利笔数",
      "胜率%",
      "最低样本",
      "交易成本",
      "期末份额",
      "低频评估",
      "低频放行",
      "规则与费用",
      "低频门槛",
    ],
    r.starts.flatMap((row) =>
      Object.entries(accounts).map(([key, name]) => {
        const s = row[key];
        return [
          source.simulated ? "合成样本" : "导入行情",
          source.dataId,
          r.id,
          r.recipe.name,
          r.code,
          r.from,
          r.to,
          r.settings.clock,
          r.settings.interval,
          row.offset,
          row.first,
          name,
          s.filled,
          s.returnPct,
          s.drawdown,
          s.n,
          s.wins,
          s.winRate,
          r.rule.minimum,
          s.cost,
          s.qty,
          key === "base" ? null : row.tested,
          key === "base" ? null : row.passed,
          JSON.stringify({ ...r.settings, offset: row.offset }),
          JSON.stringify(r.rule),
        ];
      }),
    ),
  );
}
